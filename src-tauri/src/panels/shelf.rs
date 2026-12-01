use base64::Engine as _;
use image::imageops::FilterType;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter};

const THUMB_VERSION: u32 = 3;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShelfItem {
    pub name: String,
    pub path: String,
    pub ext: String,
    pub is_dir: bool,
    pub size: u64,
    /// data URL thumbnail for image files, None otherwise
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumbnail: Option<String>,
    /// older shelves persisted 88px art; missing means version 0
    #[serde(default)]
    pub thumb_version: u32,
}

pub struct ShelfStore {
    items: Mutex<Vec<ShelfItem>>,
    file: PathBuf,
}

impl ShelfStore {
    pub fn load(file: PathBuf) -> Self {
        let mut items = std::fs::read(&file)
            .ok()
            .and_then(|bytes| {
                let body = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
                serde_json::from_slice::<Vec<ShelfItem>>(body).ok()
            })
            .unwrap_or_default();

        // A shelf persisted by an older build still carries 88px thumbnails.
        // Refresh them once, then record the version so a normal launch does
        // not re-decode every image again.
        let mut refreshed = false;
        for item in items.iter_mut() {
            if item.thumb_version >= THUMB_VERSION {
                continue;
            }
            if item.is_dir {
                item.thumbnail = None;
            } else {
                let path = PathBuf::from(&item.path);
                if !path.exists() {
                    continue;
                }
                let Some(thumbnail) = make_thumbnail(&path, &item.ext) else {
                    // Shell extraction can fail transiently; leave the version
                    // alone so the next launch tries again.
                    continue;
                };
                item.thumbnail = Some(thumbnail);
            }
            item.thumb_version = THUMB_VERSION;
            refreshed = true;
        }

        let store = Self {
            items: Mutex::new(items),
            file,
        };
        if refreshed {
            store.persist();
        }
        store
    }

    pub fn list(&self) -> Vec<ShelfItem> {
        self.items.lock().map(|v| v.clone()).unwrap_or_default()
    }

    /// Insert dropped files without decoding any artwork. The snapshot is
    /// emitted immediately so the card appears on the same frame as the drop;
    /// decoding before this call was what made a big photo look like the file
    /// had not been dropped at all. `refresh_thumbnails` fills the pictures in
    /// right after, photos first.
    pub fn add_quick(&self, paths: Vec<PathBuf>) -> Vec<ShelfItem> {
        {
            let mut items = match self.items.lock() {
                Ok(items) => items,
                Err(_) => return Vec::new(),
            };
            for path in paths {
                if items.len() >= 30 {
                    break;
                }
                let Ok(metadata) = std::fs::metadata(&path) else {
                    continue;
                };
                let path_string = path.to_string_lossy().to_string();
                if items.iter().any(|item| item.path == path_string) {
                    continue;
                }
                let name = path
                    .file_name()
                    .map(|value| value.to_string_lossy().to_string())
                    .filter(|value| !value.is_empty())
                    .unwrap_or_else(|| path_string.clone());
                let ext = path
                    .extension()
                    .map(|value| value.to_string_lossy().to_lowercase())
                    .unwrap_or_default();
                let is_dir = metadata.is_dir();
                items.push(ShelfItem {
                    name,
                    path: path_string,
                    ext,
                    is_dir,
                    size: metadata.len(),
                    thumbnail: None,
                    // Folders have no artwork; mark them done so the preview
                    // pass never tries to extract one.
                    thumb_version: if is_dir { THUMB_VERSION } else { 0 },
                });
            }
        }
        self.persist();
        self.list()
    }

    /// Decode the missing thumbnails off the UI thread. Items keep their place
    /// and identity; only the artwork is attached. This is the slow half of a
    /// drop, so it runs after `add_quick` has already put the files on screen.
    /// Images go first, then shell previews, so a slow PDF can never keep a
    /// photo behind it as a generic icon. The callback fires with the finished
    /// item after each file, so a preview cannot overwrite a newer snapshot.
    pub fn refresh_thumbnails<F: FnMut(ShelfItem)>(&self, mut on_filled: F) -> Vec<ShelfItem> {
        let mut pending: Vec<(String, String)> = match self.items.lock() {
            Ok(items) => items
                .iter()
                .filter(|item| item.thumb_version < THUMB_VERSION && !item.is_dir)
                .map(|item| (item.path.clone(), item.ext.clone()))
                .collect(),
            Err(_) => return Vec::new(),
        };
        // A pixel decode is fast and must never wait for a shell preview that
        // may block on a PDF handler.
        pending.sort_by_key(|(_, ext)| {
            if is_image_type(ext) {
                0
            } else if is_preview_type(ext) {
                1
            } else {
                2
            }
        });

        // Build outside the lock, one item at a time: a large cover must not
        // block a remove, a selection snapshot, or a second drop while it is
        // being resized, and a stuck shell handler must not hide every
        // thumbnail that comes after it.
        for (path, ext) in pending {
            let file = PathBuf::from(&path);
            if !file.exists() {
                continue;
            }
            let Some(thumbnail) = make_thumbnail(&file, &ext) else {
                // Shell extraction can fail transiently; leave the version
                // alone so the next launch tries again.
                continue;
            };
            let updated = if let Ok(mut items) = self.items.lock() {
                match items.iter_mut().find(|item| item.path == path) {
                    Some(item) if item.thumb_version < THUMB_VERSION => {
                        item.thumbnail = Some(thumbnail);
                        item.thumb_version = THUMB_VERSION;
                        Some(item.clone())
                    }
                    _ => None,
                }
            } else {
                None
            };
            if let Some(item) = updated {
                self.persist();
                on_filled(item);
            }
        }
        self.list()
    }

    pub fn remove(&self, path: &str) -> Vec<ShelfItem> {
        if let Ok(mut items) = self.items.lock() {
            items.retain(|item| item.path != path);
        }
        self.persist();
        self.list()
    }

    pub fn clear(&self) -> Vec<ShelfItem> {
        if let Ok(mut items) = self.items.lock() {
            items.clear();
        }
        self.persist();
        Vec::new()
    }

    fn persist(&self) {
        let Some(parent) = self.file.parent() else {
            return;
        };
        let _ = std::fs::create_dir_all(parent);
        if let Ok(items) = self.items.lock() {
            if let Ok(json) = serde_json::to_string_pretty(&*items) {
                let _ = std::fs::write(&self.file, format!("{json}\n"));
            }
        }
    }
}

// ---------- clipboard history ----------
// Kept apart from the shelf: dropped files and copied text are two different
// shelves, so each gets its own page in the notch.

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipItem {
    pub id: String,
    pub text: String,
    /// first non-empty line, used as the card label
    pub label: String,
    pub is_path: bool,
    pub created_at: u64,
}

pub struct ClipStore {
    items: Mutex<Vec<ClipItem>>,
    file: PathBuf,
}

impl ClipStore {
    pub fn load(file: PathBuf) -> Self {
        let items = std::fs::read(&file)
            .ok()
            .and_then(|bytes| {
                let body = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
                serde_json::from_slice::<Vec<ClipItem>>(body).ok()
            })
            .unwrap_or_default();
        Self {
            items: Mutex::new(items),
            file,
        }
    }

    pub fn list(&self) -> Vec<ClipItem> {
        self.items.lock().map(|v| v.clone()).unwrap_or_default()
    }

    pub fn add(&self, lines: Vec<String>) -> Vec<ClipItem> {
        {
            let mut items = match self.items.lock() {
                Ok(items) => items,
                Err(_) => return Vec::new(),
            };
            // One clipboard paste becomes one clip, newline-joined, like Win+V.
            let joined = lines
                .iter()
                .map(|line| line.trim().trim_matches('"'))
                .filter(|line| !line.is_empty())
                .collect::<Vec<_>>()
                .join("\n");
            if joined.is_empty() {
                return self.list();
            }
            // Pasting the same text again just bumps the existing clip to the
            // top. Reusing its id matters: Piko itself writes the text back
            // when a card is clicked, and the watcher sees that copy. A new id
            // would make the card disappear and fly in again.
            if let Some(index) = items.iter().position(|item| item.text == joined) {
                let mut item = items.remove(index);
                item.created_at = now_millis();
                items.insert(0, item);
            } else {
                let label = joined
                    .lines()
                    .find(|line| !line.trim().is_empty())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                let is_path = looks_like_path(&label);
                items.insert(
                    0,
                    ClipItem {
                        id: new_clip_id(),
                        text: joined,
                        label,
                        is_path,
                        created_at: now_millis(),
                    },
                );
            }
            // Keep the history short and the file small: only the text matters.
            items.truncate(30);
        }
        self.persist();
        self.list()
    }

    pub fn remove(&self, id: &str) -> Vec<ClipItem> {
        if let Ok(mut items) = self.items.lock() {
            items.retain(|item| item.id != id);
        }
        self.persist();
        self.list()
    }

    pub fn clear(&self) -> Vec<ClipItem> {
        if let Ok(mut items) = self.items.lock() {
            items.clear();
        }
        self.persist();
        Vec::new()
    }

    fn persist(&self) {
        let Some(parent) = self.file.parent() else {
            return;
        };
        let _ = std::fs::create_dir_all(parent);
        if let Ok(items) = self.items.lock() {
            if let Ok(json) = serde_json::to_string_pretty(&*items) {
                let _ = std::fs::write(&self.file, format!("{json}\n"));
            }
        }
    }
}

/// Copies made anywhere land in the history on their own, the way Win+V
/// behaves. The clipboard sequence number is free to read; the text is only
/// fetched after it changes, so an idle clipboard costs nothing.
pub fn watch_clipboard(app: AppHandle, clips: Arc<ClipStore>) {
    std::thread::spawn(move || {
        use windows::Win32::System::DataExchange::GetClipboardSequenceNumber;

        let mut sequence = unsafe { GetClipboardSequenceNumber() };
        let mut board = arboard::Clipboard::new().ok();
        loop {
            std::thread::sleep(std::time::Duration::from_millis(200));
            let next = unsafe { GetClipboardSequenceNumber() };
            if next == sequence {
                continue;
            }
            sequence = next;

            if board.is_none() {
                board = arboard::Clipboard::new().ok();
            }
            let Some(clipboard) = board.as_mut() else {
                continue;
            };
            let Ok(text) = clipboard.get_text() else {
                continue;
            };
            if text.trim().is_empty() {
                continue;
            }

            // add() also bumps a re-copy to the top and refreshes its time, so
            // emit whenever the head actually changed.
            let top = clips
                .list()
                .first()
                .map(|clip| (clip.id.clone(), clip.created_at));
            let items = clips.add(text.lines().map(str::to_string).collect());
            if items.first().map(|clip| (clip.id.clone(), clip.created_at)) != top {
                let _ = app.emit("piko://clips", items);
            }
        }
    });
}

fn looks_like_path(text: &str) -> bool {
    let bytes = text.as_bytes();
    (bytes.len() > 3 && bytes[1] == b':' && (bytes[2] == b'\\' || bytes[2] == b'/'))
        || text.starts_with("\\\\")
        || text.starts_with('/')
}

fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|value| value.as_millis() as u64)
        .unwrap_or_default()
}

fn new_clip_id() -> String {
    format!("c{}", now_millis() ^ (std::process::id() as u64) << 16)
}

// Extensions Explorer would execute when handed the path. A dropped installer
// must never launch just because its card was clicked: show it in its folder.
const LAUNCHER_EXTENSIONS: &[&str] = &[
    "exe",
    "msi",
    "msix",
    "appx",
    "bat",
    "cmd",
    "com",
    "scr",
    "pif",
    "cpl",
    "msc",
    "ps1",
    "vbs",
    "vbe",
    "js",
    "jse",
    "wsf",
    "wsh",
    "hta",
    "reg",
    "lnk",
    "url",
    "jar",
    "gadget",
    "application",
    "appref-ms",
];

fn launches_on_open(path: &Path) -> bool {
    if path.is_dir() {
        return false;
    }
    path.extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| {
            let extension = extension.to_ascii_lowercase();
            LAUNCHER_EXTENSIONS.contains(&extension.as_str())
        })
        .unwrap_or(false)
}

pub fn open(path: &str) -> Result<(), String> {
    if path.trim().is_empty() {
        return Err("Empty path".into());
    }
    let path = Path::new(path);
    if !path.exists() {
        return Err("That file has moved or no longer exists.".into());
    }
    let mut command = std::process::Command::new("explorer");
    if launches_on_open(path) {
        // /select opens the containing folder and highlights the file; it does
        // not hand the executable to the shell, so nothing gets installed.
        command.arg(format!("/select,{}", path.display()));
    } else {
        command.arg(path);
    }
    command
        .spawn()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

/// Generate a high-resolution thumbnail as a data URL.
/// Images get their own pixels; documents and video ask the shell's thumbnail
/// handler for a real preview, and everything else falls back to the file's
/// icon, so a dropped .exe or .pdf still shows a picture.
fn make_thumbnail(path: &Path, ext: &str) -> Option<String> {
    if let Some(picture) = image_thumbnail(path, ext) {
        return Some(picture);
    }
    // The image list only carries a type badge — that is what made a TikTok
    // file or a PDF look blurry. These types have a real preview available.
    if is_preview_type(ext) {
        if let Some(preview) = shell_preview_thumbnail(path) {
            return Some(preview);
        }
    }
    shell_icon_thumbnail(path)
}

/// File types whose shell thumbnail handler renders actual content: a frame
/// from a video, the first page of a PDF, a document cover.
fn is_preview_type(ext: &str) -> bool {
    matches!(
        ext,
        "pdf"
            | "mp4"
            | "m4v"
            | "mov"
            | "webm"
            | "mkv"
            | "avi"
            | "wmv"
            | "mpg"
            | "mpeg"
            | "mts"
            | "m2ts"
            | "doc"
            | "docx"
            | "xls"
            | "xlsx"
            | "ppt"
            | "pptx"
            | "rtf"
            | "odt"
            | "ods"
            | "odp"
            | "epub"
            | "psd"
            | "html"
            | "htm"
    )
}

/// Formats whose pixels the image crate can decode directly.
fn is_image_type(ext: &str) -> bool {
    matches!(ext, "jpg" | "jpeg" | "png" | "gif" | "webp" | "bmp" | "ico")
}

/// Pixel thumbnail for image files, or None for anything that is not one.
fn image_thumbnail(path: &Path, ext: &str) -> Option<String> {
    if !is_image_type(ext) {
        return None;
    }
    // Cap file size to 40 MB to avoid stalling on huge raw files
    let meta = std::fs::metadata(path).ok()?;
    if meta.len() > 40 * 1024 * 1024 {
        return None;
    }
    let img = image::open(path).ok()?;
    // The tile is 66 CSS px; 256 covers a 3x display with room to spare and
    // keeps the cover crisp instead of looking like a stretched 88px sprite.
    let thumb = img.resize_to_fill(256, 256, FilterType::Lanczos3);
    let mut buf = std::io::Cursor::new(Vec::new());
    thumb.write_to(&mut buf, image::ImageFormat::Jpeg).ok()?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(buf.into_inner());
    Some(format!("data:image/jpeg;base64,{encoded}"))
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    // Piko writes a clip back to the clipboard on click, and the watcher sees
    // that copy. Re-copying must reuse the id, or the card would disappear and
    // animate in again while the user is looking at it.
    #[test]
    fn recopy_keeps_the_existing_clip_id() {
        let file = std::env::temp_dir().join(format!("piko-clipstore-{}.json", std::process::id()));
        let store = ClipStore::load(file.clone());
        let first = store.add(vec!["alpha".into()]);
        let alpha_id = first[0].id.clone();
        store.add(vec!["beta".into()]);
        let bumped = store.add(vec!["alpha".into()]);
        assert_eq!(bumped.len(), 2);
        assert_eq!(bumped[0].text, "alpha");
        assert_eq!(bumped[0].id, alpha_id);
        let _ = std::fs::remove_file(file);
    }

    // The shell icon path is the only picture a dropped .exe can have: prove it
    // comes back as usable, high-resolution PNG, not a blurry or empty tile.
    // The 256px jumbo list is now rendered at its native size.
    #[test]
    fn shell_icon_becomes_a_png_thumbnail() {
        let path = Path::new("C:\\Windows\\System32\\notepad.exe");
        let thumbnail = make_thumbnail(path, "exe").expect("notepad.exe has a shell icon");
        assert!(thumbnail.starts_with("data:image/png;base64,"));
        let encoded = thumbnail.split(',').nth(1).expect("data URL payload");
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(encoded)
            .expect("valid base64");
        let image = image::load_from_memory(&bytes).expect("valid PNG");
        assert_eq!(image.width(), 256);
        assert_eq!(image.height(), 256);
    }

    // Image covers took the same 88px path in the old build; make sure the
    // cover itself is now generated at the tile's high-resolution size.
    #[test]
    fn image_covers_are_256px() {
        let file = std::env::temp_dir().join(format!("piko-cover-{}.png", std::process::id()));
        let image = image::RgbImage::from_pixel(64, 64, image::Rgb([20, 40, 60]));
        image.save(&file).expect("write test cover");
        let thumbnail = make_thumbnail(&file, "png").expect("png cover thumbnail");
        assert!(thumbnail.starts_with("data:image/jpeg;base64,"));
        let encoded = thumbnail.split(',').nth(1).expect("data URL payload");
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(encoded)
            .expect("valid base64");
        let decoded = image::load_from_memory(&bytes).expect("valid JPEG");
        assert_eq!((decoded.width(), decoded.height()), (256, 256));
        let _ = std::fs::remove_file(file);
    }

    // The card has to appear before its picture is decoded: a big photo used
    // to hold the whole drop back. The preview pass then announces the same
    // item with its picture, without emitting an older full list.
    #[test]
    fn image_thumbnails_fill_after_the_card_appears() {
        let file = std::env::temp_dir().join(format!("piko-drop-{}.png", std::process::id()));
        let shelf_file =
            std::env::temp_dir().join(format!("piko-drop-shelf-{}.json", std::process::id()));
        let image = image::RgbImage::from_pixel(64, 64, image::Rgb([30, 60, 90]));
        image.save(&file).expect("write test image");
        let store = ShelfStore::load(shelf_file.clone());
        let quick = store.add_quick(vec![file.clone()]);
        assert_eq!(quick.len(), 1);
        assert!(quick[0].thumbnail.is_none(), "the card appears first");
        let mut updates = 0;
        let filled = store.refresh_thumbnails(|item| {
            updates += 1;
            assert_eq!(item.path, quick[0].path);
            assert!(item.thumbnail.is_some());
        });
        assert_eq!(updates, 1, "one item event when the picture lands");
        assert!(filled[0].thumbnail.is_some());
        assert_eq!(filled[0].thumb_version, THUMB_VERSION);
        let _ = std::fs::remove_file(file);
        let _ = std::fs::remove_file(shelf_file);
    }

    // Clicking a dropped installer must reveal it, never execute it.
    #[test]
    fn installers_are_not_launched_by_a_click() {
        assert!(launches_on_open(Path::new("C:\\tmp\\setup.exe")));
        assert!(launches_on_open(Path::new("C:\\tmp\\setup.MSI")));
        assert!(!launches_on_open(Path::new("C:\\tmp\\notes.txt")));
    }

    // A shelf written by the old 88px build must upgrade its art on load, not
    // keep looking blurry until the file is dropped a second time.
    #[test]
    fn old_shelf_thumbnails_are_refreshed_on_load() {
        let file = std::env::temp_dir().join(format!("piko-shelf-{}.json", std::process::id()));
        let old = serde_json::json!([{
            "name": "notepad.exe",
            "path": "C:\\Windows\\System32\\notepad.exe",
            "ext": "exe",
            "isDir": false,
            "size": 1
        }]);
        std::fs::write(&file, old.to_string()).unwrap();
        let store = ShelfStore::load(file.clone());
        let items = store.list();
        assert_eq!(items[0].thumb_version, THUMB_VERSION);
        assert!(items[0]
            .thumbnail
            .as_deref()
            .is_some_and(|thumb| thumb.starts_with("data:image/png;base64,")));
        let _ = std::fs::remove_file(file);
    }
}

/// The icon Windows itself shows for a file: executable marks, PDF pages,
/// media badges, app icons. The jumbo system image list carries 256px artwork;
/// SHGFI_ICON alone only ever gives 32px, which is what made the tiles blurry.
/// The shell's own thumbnail provider: a real video frame, a PDF page, a
/// document cover. `SHGetImageList` never returns these — it only knows type
/// icons — so previews are what keep a dropped TikTok or PDF sharp instead of
/// a soft badge.
#[cfg(windows)]
fn shell_preview_thumbnail(path: &Path) -> Option<String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::{Interface, PCWSTR};
    use windows::Win32::Foundation::SIZE;
    use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
    use windows::Win32::UI::Shell::{
        IShellItem, IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_BIGGERSIZEOK,
        SIIGBF_RESIZETOFIT,
    };

    // Thumbnails are extracted on a worker thread that has no apartment yet.
    // S_FALSE (already initialised) and RPC_E_CHANGED_MODE are both harmless.
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
    }

    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let item: IShellItem =
        unsafe { SHCreateItemFromParsingName(PCWSTR(wide.as_ptr()), None) }.ok()?;
    let factory: IShellItemImageFactory = item.cast().ok()?;
    let bitmap = unsafe {
        factory.GetImage(
            SIZE { cx: 256, cy: 256 },
            SIIGBF_RESIZETOFIT | SIIGBF_BIGGERSIZEOK,
        )
    }
    .ok()?;
    let encoded = unsafe { bitmap_data_url(bitmap) };
    unsafe {
        use windows::Win32::Graphics::Gdi::DeleteObject;
        let _ = DeleteObject(bitmap.into());
    }
    encoded
}

/// BGRA rows out of a shell bitmap, then the smallest file that keeps it sharp:
/// JPEG when the preview is fully opaque, PNG when it carries an alpha edge.
/// Anything under 96px is worse than the jumbo icon, so it is dropped and the
/// icon path takes over.
#[cfg(windows)]
unsafe fn bitmap_data_url(bitmap: windows::Win32::Graphics::Gdi::HBITMAP) -> Option<String> {
    use std::ffi::c_void;
    use windows::Win32::Graphics::Gdi::{
        GetDIBits, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HDC,
    };

    let mut info: BITMAPINFO = std::mem::zeroed();
    info.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
    // First pass with no buffer: the driver fills width, height and depth.
    if GetDIBits(
        HDC::default(),
        bitmap,
        0,
        0,
        None,
        &mut info,
        DIB_RGB_COLORS,
    ) == 0
    {
        return None;
    }
    let width = info.bmiHeader.biWidth;
    let height = info.bmiHeader.biHeight.abs();
    if width < 96 || height < 96 {
        return None;
    }
    info.bmiHeader.biBitCount = 32;
    info.bmiHeader.biCompression = BI_RGB.0 as u32;
    info.bmiHeader.biHeight = -height;
    let mut bits = vec![0u8; width as usize * height as usize * 4];
    let rows = GetDIBits(
        HDC::default(),
        bitmap,
        0,
        height as u32,
        Some(bits.as_mut_ptr().cast::<c_void>()),
        &mut info,
        DIB_RGB_COLORS,
    );
    if rows == 0 {
        return None;
    }

    let mut rgba = Vec::with_capacity(bits.len());
    let mut opaque = true;
    for pixel in bits.chunks_exact(4) {
        rgba.extend_from_slice(&[pixel[2], pixel[1], pixel[0], pixel[3]]);
        if pixel[3] != 255 {
            opaque = false;
        }
    }
    let (mut buf, mut marker) = (std::io::Cursor::new(Vec::new()), "png");
    if opaque {
        let mut rgb = Vec::with_capacity(width as usize * height as usize * 3);
        for pixel in rgba.chunks_exact(4) {
            rgb.extend_from_slice(&pixel[..3]);
        }
        let flat = image::RgbImage::from_raw(width as u32, height as u32, rgb)?;
        image::DynamicImage::ImageRgb8(flat)
            .write_to(&mut buf, image::ImageFormat::Jpeg)
            .ok()?;
        marker = "jpeg";
    } else {
        let picture = image::RgbaImage::from_raw(width as u32, height as u32, rgba)?;
        image::DynamicImage::ImageRgba8(picture)
            .write_to(&mut buf, image::ImageFormat::Png)
            .ok()?;
    }
    let encoded = base64::engine::general_purpose::STANDARD.encode(buf.into_inner());
    Some(format!("data:image/{marker};base64,{encoded}"))
}

#[cfg(windows)]
fn shell_icon_thumbnail(path: &Path) -> Option<String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_NORMAL;
    use windows::Win32::UI::Controls::IImageList;
    use windows::Win32::UI::Shell::{
        SHGetFileInfoW, SHGetImageList, SHFILEINFOW, SHGFI_ICON, SHGFI_LARGEICON,
        SHGFI_SYSICONINDEX,
    };
    use windows::Win32::UI::WindowsAndMessaging::DestroyIcon;

    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();

    let mut info = SHFILEINFOW::default();
    let mut icon = None;
    let found = unsafe {
        SHGetFileInfoW(
            PCWSTR(wide.as_ptr()),
            FILE_ATTRIBUTE_NORMAL,
            Some(&mut info as *mut _),
            std::mem::size_of::<SHFILEINFOW>() as u32,
            SHGFI_SYSICONINDEX,
        )
    };
    if found != 0 {
        // 4 is SHIL_JUMBO: the 256px list. GetIcon hands back a stand-alone
        // HICON, so the list can be dropped right after.
        if let Ok(list) = unsafe { SHGetImageList::<IImageList>(4) } {
            if let Ok(jumbo) = unsafe { list.GetIcon(info.iIcon, 0) } {
                icon = Some(jumbo);
            }
        }
    }

    // Older shell setups may not expose the jumbo list; keep the old 32px icon
    // path as a fallback rather than showing an empty tile.
    if icon.is_none() {
        let mut fallback = SHFILEINFOW::default();
        let found = unsafe {
            SHGetFileInfoW(
                PCWSTR(wide.as_ptr()),
                FILE_ATTRIBUTE_NORMAL,
                Some(&mut fallback as *mut _),
                std::mem::size_of::<SHFILEINFOW>() as u32,
                SHGFI_ICON | SHGFI_LARGEICON,
            )
        };
        if found != 0 && !fallback.hIcon.is_invalid() {
            icon = Some(fallback.hIcon);
        }
    }

    let icon = icon?;
    let png = unsafe { icon_png(icon) };
    unsafe {
        let _ = DestroyIcon(icon);
    }
    let encoded = base64::engine::general_purpose::STANDARD.encode(png?);
    Some(format!("data:image/png;base64,{encoded}"))
}

#[cfg(windows)]
unsafe fn icon_png(icon: windows::Win32::UI::WindowsAndMessaging::HICON) -> Option<Vec<u8>> {
    use std::ffi::c_void;
    use windows::Win32::Graphics::Gdi::{
        CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, SelectObject, BITMAPINFO,
        BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
    };
    use windows::Win32::UI::WindowsAndMessaging::{DrawIconEx, DI_NORMAL};

    const SIZE: i32 = 256;
    let header = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: SIZE,
            biHeight: -SIZE,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    let mut bits: *mut c_void = std::ptr::null_mut();
    let bitmap = CreateDIBSection(None, &header, DIB_RGB_COLORS, &mut bits, None, 0).ok()?;
    if bits.is_null() {
        let _ = DeleteObject(bitmap.into());
        return None;
    }
    let dc = CreateCompatibleDC(None);
    let previous = SelectObject(dc, bitmap.into());
    let drawn = DrawIconEx(dc, 0, 0, icon, SIZE, SIZE, 0, None, DI_NORMAL).is_ok();
    let _ = SelectObject(dc, previous);
    let _ = DeleteDC(dc);

    let mut pixels = Vec::with_capacity((SIZE * SIZE * 4) as usize);
    let mut coloured = false;
    for index in 0..(SIZE * SIZE) as usize {
        let pixel = std::slice::from_raw_parts((bits as *const u8).add(index * 4), 4);
        let alpha = pixel[3];
        coloured |= alpha != 0;
        // the bitmap is BGRA; the encoder wants RGBA
        pixels.extend_from_slice(&[pixel[2], pixel[1], pixel[0], alpha]);
    }
    let _ = DeleteObject(bitmap.into());
    if !drawn {
        return None;
    }
    // a legacy icon carries no alpha channel: keep the mark fully opaque
    if !coloured {
        for pixel in pixels.chunks_exact_mut(4) {
            pixel[3] = 255;
        }
    }

    let image = image::RgbaImage::from_raw(SIZE as u32, SIZE as u32, pixels)?;
    let mut out = std::io::Cursor::new(Vec::new());
    image::DynamicImage::ImageRgba8(image)
        .write_to(&mut out, image::ImageFormat::Png)
        .ok()?;
    Some(out.into_inner())
}
