//! Desktop pixels for the liquid glass.
//!
//! A webview can only refract what is painted inside its own page, and Windows
//! will not let a transparent Tauri window host a DirectComposition visual
//! underneath it (tao makes the window layered for click-through, and DComp is
//! a no-op on layered windows). So the desktop arrives the only way that always
//! works: DXGI Desktop Duplication reads it on the GPU, we copy just the notch
//! rectangle back into system memory, and the page paints it into a canvas that
//! the glass kit sits on top of.
//!
//! Only the notch rectangle is ever read back, and nothing runs while the panel
//! is closed. The notch is excluded from capture, so Desktop Duplication reads
//! the real desktop behind it.

use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use windows::core::Interface;
use windows::Win32::Foundation::{HWND, POINT};
use windows::Win32::Graphics::Direct3D::{
    D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_UNKNOWN, D3D_FEATURE_LEVEL_11_0,
};
use windows::Win32::Graphics::Direct3D11::{
    D3D11_BOX, D3D11_CPU_ACCESS_READ, D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_MAP_READ,
    D3D11_SDK_VERSION, D3D11_TEXTURE2D_DESC, D3D11_USAGE_STAGING, D3D11CreateDevice,
    ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D,
};
use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC};
use windows::Win32::Graphics::Dxgi::{
    CreateDXGIFactory1, DXGI_OUTDUPL_FRAME_INFO, IDXGIAdapter, IDXGIAdapter1, IDXGIDevice,
    IDXGIFactory1, IDXGIOutput1, IDXGIOutput5, IDXGIResource,
};
use windows::Win32::Graphics::Gdi::{
    BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BitBlt, ClientToScreen, CreateCompatibleBitmap,
    CreateCompatibleDC, DIB_RGB_COLORS, DeleteDC, DeleteObject, GetDC, GetDIBits,
    ReleaseDC, SRCCOPY, SelectObject,
};
use windows::Win32::UI::HiDpi::GetDpiForWindow;

pub const SHARED_BUFFER_SIZE: usize = 16 * 1024 * 1024;
const SHARED_SLOT0_OFFSET: usize = 64;
const SHARED_SLOT1_OFFSET: usize = 8 * 1024 * 1024;
const SHARED_SLOT_MAX_BYTES: usize = SHARED_SLOT1_OFFSET - SHARED_SLOT0_OFFSET;

#[derive(Clone, Copy)]
struct SharedRing {
    base: usize,
    size: usize,
}

impl SharedRing {
    unsafe fn write_frame<F>(&self, seq: u32, width: u32, height: u32, fill: F) -> bool
    where
        F: FnOnce(*mut u8),
    {
        let byte_len = (width as usize).saturating_mul(height as usize).saturating_mul(4);
        if byte_len == 0 || byte_len > SHARED_SLOT_MAX_BYTES || self.size < SHARED_BUFFER_SIZE {
            return false;
        }
        let header = self.base as *const AtomicU32;
        let current_slot = (*header.add(0)).load(Ordering::Relaxed);
        let next_slot = if current_slot == 0 { 1 } else { 0 };
        let offset = if next_slot == 0 { SHARED_SLOT0_OFFSET } else { SHARED_SLOT1_OFFSET };
        let dst = (self.base as *mut u8).add(offset);
        fill(dst);
        (*header.add(2)).store(width, Ordering::Relaxed);
        (*header.add(3)).store(height, Ordering::Relaxed);
        std::sync::atomic::fence(Ordering::Release);
        (*header.add(0)).store(next_slot, Ordering::Release);
        (*header.add(1)).store(seq, Ordering::Release);
        true
    }
}

/// One desktop frame with 12-byte `[seq:u32][w:u32][h:u32]` header + BGRA pixels.
pub struct Frame {
    pub seq: u32,
    pub payload: Vec<u8>,
}

struct Shared {
    hwnd: Mutex<isize>,
    /// Capture rectangle in device pixels, relative to the client area.
    region: Mutex<(u32, u32, u32, u32)>,
    frame: Mutex<Option<Arc<Frame>>>,
    shared_ring: Mutex<Option<SharedRing>>,
    frame_seq: AtomicU32,
    visible: AtomicBool,
    /// Drop the cached desktop and rebuild duplication before the next read.
    /// Set when the window becomes visible, so the first frame is fresh.
    dxgi_reset: AtomicBool,
    /// Force an immediate frame publish on the next capture iteration.
    force_next: AtomicBool,
    /// One capture thread per window; this guards against starting a second.
    started: AtomicBool,
    /// The window is going away. The thread stops instead of idling forever.
    closed: AtomicBool,
    wake: (Mutex<bool>, Condvar),
}

impl Shared {
    fn new() -> Self {
        Self {
            hwnd: Mutex::new(0),
            region: Mutex::new((0, 0, 0, 0)),
            frame: Mutex::new(None),
            shared_ring: Mutex::new(None),
            frame_seq: AtomicU32::new(0),
            visible: AtomicBool::new(false),
            dxgi_reset: AtomicBool::new(false),
            force_next: AtomicBool::new(true),
            started: AtomicBool::new(false),
            closed: AtomicBool::new(false),
            wake: (Mutex::new(false), Condvar::new()),
        }
    }
}

// One lens for the notch, keyed by HWND so the Tauri commands stay thin.
static WINDOWS: OnceLock<Mutex<HashMap<isize, Arc<Shared>>>> = OnceLock::new();

fn windows() -> &'static Mutex<HashMap<isize, Arc<Shared>>> {
    WINDOWS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn shared_for(hwnd: isize) -> Arc<Shared> {
    let mut map = windows().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    map.entry(hwnd)
        .or_insert_with(|| Arc::new(Shared::new()))
        .clone()
}

pub fn set_shared_buffer(hwnd: isize, ptr: *mut u8, size: usize) {
    if ptr.is_null() || size < SHARED_BUFFER_SIZE {
        return;
    }
    unsafe {
        std::ptr::write_bytes(ptr, 0, 64);
    }
    let shared = shared_for(hwnd);
    *shared.shared_ring.lock().unwrap() = Some(SharedRing { base: ptr as usize, size });
    shared.force_next.store(true, Ordering::Relaxed);
    wake_capture(&shared);
}

fn wake_capture(shared: &Shared) {
    let (lock, cvar) = &shared.wake;
    *lock.lock().unwrap() = true;
    cvar.notify_one();
}

fn start(hwnd: isize) {
    let shared = shared_for(hwnd);
    *shared.hwnd.lock().unwrap() = hwnd;
    if shared.started.swap(true, Ordering::SeqCst) {
        return;
    }
    prewarm_wallpaper(hwnd);
    let running = shared.clone();
    let spawned = std::thread::Builder::new()
        .name("piko-glass".into())
        .spawn(move || run(running));
    if spawned.is_err() {
        shared.started.store(false, Ordering::SeqCst);
    }
}

pub fn set_visible(hwnd: isize, visible: bool) {
    start(hwnd);
    let shared = shared_for(hwnd);
    shared.visible.store(visible, Ordering::Relaxed);
    let window = HWND(hwnd as *mut std::ffi::c_void);
    exclude_from_capture(window, false);
    if visible {
        shared.force_next.store(true, Ordering::Relaxed);
        shared.dxgi_reset.store(true, Ordering::Relaxed);
        wake_capture(&shared);
    } else {
        *shared.frame.lock().unwrap() = None;
    }
}

pub fn set_region(hwnd: isize, x: f32, y: f32, width: f32, height: f32) {
    start(hwnd);
    let shared = shared_for(hwnd);
    let scale = dpi_scale(HWND(hwnd as *mut std::ffi::c_void));
    let region = (
        (x * scale).max(0.0).round() as u32,
        (y * scale).max(0.0).round() as u32,
        (width * scale).max(0.0).round() as u32,
        (height * scale).max(0.0).round() as u32,
    );
    let mut guard = shared.region.lock().unwrap();
    if *guard != region {
        *guard = region;
        drop(guard);
        shared.force_next.store(true, Ordering::Relaxed);
        wake_capture(&shared);
    }
}

/// Returns the latest frame immediately if newer than `last_seq`, never blocks.
pub fn frame_if_newer(hwnd: isize, last_seq: Option<u32>) -> Option<Arc<Frame>> {
    let current = shared_for(hwnd).frame.lock().unwrap().clone()?;
    if last_seq == Some(current.seq) {
        return None;
    }
    Some(current)
}

fn run(shared: Arc<Shared>) {
    let hwnd = {
        let mut raw = 0;
        for _ in 0..300 {
            raw = *shared.hwnd.lock().unwrap();
            if raw != 0 {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        HWND(raw as *mut std::ffi::c_void)
    };
    if hwnd.0.is_null() {
        return;
    }

    let mut gdi_last = Instant::now() - Duration::from_secs(1);
    let mut last_gdi_hash: Option<u64> = None;
    let mut bufs = CaptureBuffers::default();

    loop {
        if shared.closed.load(Ordering::Relaxed) {
            break;
        }
        if !shared.visible.load(Ordering::Relaxed) {
            last_gdi_hash = None;
            let (lock, cvar) = &shared.wake;
            let guard = lock.lock().unwrap();
            let _ = cvar.wait_timeout(guard, Duration::from_millis(50)).unwrap();
            continue;
        }
        let (x, y, width, height) = *shared.region.lock().unwrap();
        if width < 8 || height < 8 {
            let (lock, cvar) = &shared.wake;
            let guard = lock.lock().unwrap();
            let _ = cvar.wait_timeout(guard, Duration::from_millis(16)).unwrap();
            continue;
        }
        let ring = *shared.shared_ring.lock().unwrap();

        let need_force = shared.force_next.load(Ordering::Relaxed);
        let interval = Duration::from_millis(16);
        if need_force || gdi_last.elapsed() >= interval {
            gdi_last = Instant::now();
            if capture_behind_notch_bgra(hwnd, x, y, width, height, &mut bufs) {
                let hash = hash_bgra(&bufs.pixels, width, height);
                if need_force || last_gdi_hash != Some(hash) {
                    last_gdi_hash = Some(hash);
                    shared.force_next.store(false, Ordering::Relaxed);
                    if let Some(frame) =
                        publish_bgra(width, height, &bufs.pixels, ring, &shared.frame_seq)
                    {
                        *shared.frame.lock().unwrap() = Some(Arc::new(frame));
                    }
                } else {
                    shared.force_next.store(false, Ordering::Relaxed);
                }
            }
        }
        let (lock, cvar) = &shared.wake;
        let guard = lock.lock().unwrap();
        let _ = cvar.wait_timeout(guard, Duration::from_millis(8)).unwrap();
    }
    // Only remove the entry if it is still the one this thread was started for:
    // the window may have been rebuilt under the same label, and that capture is
    // a different instance with its own thread.
    let mut map = windows().lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if map
        .get(&(hwnd.0 as isize))
        .map(|entry| Arc::ptr_eq(entry, &shared))
        .unwrap_or(false)
    {
        map.remove(&(hwnd.0 as isize));
    }
}

#[allow(dead_code)]
fn sample_dxgi(
    shared: &Shared,
    capture: &mut Capture,
    x: u32,
    y: u32,
    width: u32,
    height: u32,
    ring: Option<SharedRing>,
) -> bool {
    let force = shared.force_next.load(Ordering::Relaxed)
        || if ring.is_some() {
            shared.frame_seq.load(Ordering::Relaxed) == 0
        } else {
            shared.frame.lock().unwrap().is_none()
        };
    let seq_before = shared.frame_seq.load(Ordering::Relaxed);
    if let Some(frame) = capture.pump(x, y, width, height, force, ring, &shared.frame_seq) {
        shared.force_next.store(false, Ordering::Relaxed);
        *shared.frame.lock().unwrap() = Some(Arc::new(frame));
        return true;
    }
    let seq_after = shared.frame_seq.load(Ordering::Relaxed);
    if seq_after != seq_before {
        shared.force_next.store(false, Ordering::Relaxed);
        return true;
    }
    false
}

fn hash_bgra(pixels: &[u8], width: u32, height: u32) -> u64 {
    let mut h: u64 = ((width as u64) << 32) ^ (height as u64) ^ 0x9E37_79B9_7F4A_7C15;
    let step = (pixels.len() / 256).max(16);
    let mut i = 0usize;
    while i + 8 <= pixels.len() {
        let word = u64::from_le_bytes(pixels[i..i + 8].try_into().unwrap_or([0; 8]));
        h = h.wrapping_mul(0xBF58_476D_1CE4_E5B9) ^ word;
        i += step;
    }
    h
}

/// Cached desktop wallpaper in monitor-sized BGRA so empty desktop areas behind
/// the notch always refract the real wallpaper (PrintWindow on Progman/WorkerW
/// returns black on Windows 10/11).
struct WallpaperCache {
    path: String,
    width: i32,
    height: i32,
    bgra: Vec<u8>,
}

static WALLPAPER_CACHE: OnceLock<Mutex<Option<WallpaperCache>>> = OnceLock::new();

fn current_wallpaper_path() -> Option<String> {
    use windows::Win32::UI::WindowsAndMessaging::{
        SystemParametersInfoW, SPI_GETDESKWALLPAPER, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
    };
    let mut buf = [0u16; 512];
    let ok = unsafe {
        SystemParametersInfoW(
            SPI_GETDESKWALLPAPER,
            buf.len() as u32,
            Some(buf.as_mut_ptr() as *mut c_void),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
    };
    if ok.is_err() {
        return None;
    }
    let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    let path = String::from_utf16_lossy(&buf[..len]).trim().to_string();
    if path.is_empty() { None } else { Some(path) }
}

static WALLPAPER_LOADING: AtomicBool = AtomicBool::new(false);

fn ensure_wallpaper_loaded(mon_w: i32, mon_h: i32) {
    if mon_w <= 0 || mon_h <= 0 {
        return;
    }
    if WALLPAPER_LOADING.swap(true, Ordering::SeqCst) {
        return;
    }
    let _ = std::thread::Builder::new()
        .name("piko-wallpaper".into())
        .spawn(move || {
            struct ResetGuard;
            impl Drop for ResetGuard {
                fn drop(&mut self) {
                    WALLPAPER_LOADING.store(false, Ordering::SeqCst);
                }
            }
            let _reset = ResetGuard;
            let Some(path) = current_wallpaper_path() else {
                return;
            };
            let cache_lock = WALLPAPER_CACHE.get_or_init(|| Mutex::new(None));
            {
                let guard = cache_lock.lock().unwrap_or_else(|p| p.into_inner());
                if let Some(c) = guard.as_ref() {
                    if c.path == path && c.width == mon_w && c.height == mon_h {
                        return;
                    }
                }
            }
            let decode = |p: &str| -> Option<image::DynamicImage> {
                image::ImageReader::open(p)
                    .ok()?
                    .with_guessed_format()
                    .ok()?
                    .decode()
                    .ok()
            };
            let Some(img) = decode(&path).or_else(|| {
                let appdata = std::env::var("APPDATA").ok()?;
                let transcoded =
                    format!("{}\\Microsoft\\Windows\\Themes\\TranscodedWallpaper", appdata);
                decode(&transcoded)
            }) else {
                return;
            };
            let (iw, ih) = (img.width() as f64, img.height() as f64);
            let scale = (mon_w as f64 / iw).max(mon_h as f64 / ih);
            let rw = (iw * scale).round().max(1.0) as u32;
            let rh = (ih * scale).round().max(1.0) as u32;
            let filter = if iw > 2560.0 || ih > 2560.0 {
                image::imageops::FilterType::Nearest
            } else {
                image::imageops::FilterType::Triangle
            };
            let resized = img.resize_exact(rw, rh, filter);
            let rgba = resized.to_rgba8();
            let ox = ((rw as i32 - mon_w) / 2).max(0) as u32;
            let oy = ((rh as i32 - mon_h) / 2).max(0) as u32;
            let mut bgra = vec![0u8; (mon_w as usize) * (mon_h as usize) * 4];
            for row in 0..mon_h as u32 {
                for col in 0..mon_w as u32 {
                    let px = rgba.get_pixel((col + ox).min(rw - 1), (row + oy).min(rh - 1));
                    let idx = ((row as usize) * (mon_w as usize) + (col as usize)) * 4;
                    bgra[idx] = px[2];
                    bgra[idx + 1] = px[1];
                    bgra[idx + 2] = px[0];
                    bgra[idx + 3] = 255;
                }
            }
            let mut guard = cache_lock.lock().unwrap_or_else(|p| p.into_inner());
            *guard = Some(WallpaperCache {
                path,
                width: mon_w,
                height: mon_h,
                bgra,
            });
        });
}

fn prewarm_wallpaper(hwnd: isize) {
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTOPRIMARY,
    };
    let window = HWND(hwnd as *mut c_void);
    let mut mi = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    let (mon_w, mon_h) = unsafe {
        let monitor = MonitorFromWindow(window, MONITOR_DEFAULTTOPRIMARY);
        if GetMonitorInfoW(monitor, &mut mi).as_bool() {
            (
                mi.rcMonitor.right - mi.rcMonitor.left,
                mi.rcMonitor.bottom - mi.rcMonitor.top,
            )
        } else {
            (1920, 1080)
        }
    };
    ensure_wallpaper_loaded(mon_w, mon_h);
}

fn wallpaper_bgra_region(
    mon_left: i32,
    mon_top: i32,
    mon_w: i32,
    mon_h: i32,
    src_x: i32,
    src_y: i32,
    w: i32,
    h: i32,
) -> Option<Vec<u8>> {
    if mon_w <= 0 || mon_h <= 0 || w <= 0 || h <= 0 {
        return None;
    }
    let cache_lock = WALLPAPER_CACHE.get_or_init(|| Mutex::new(None));
    let guard = cache_lock.try_lock().ok()?;
    let Some(cached) = guard.as_ref() else {
        drop(guard);
        ensure_wallpaper_loaded(mon_w, mon_h);
        return None;
    };
    if cached.width != mon_w || cached.height != mon_h {
        ensure_wallpaper_loaded(mon_w, mon_h);
    }
    let mut out = vec![0u8; (w as usize) * (h as usize) * 4];
    for row in 0..h {
        let wy = src_y - mon_top + row;
        if wy < 0 || wy >= mon_h {
            continue;
        }
        for col in 0..w {
            let wx = src_x - mon_left + col;
            if wx < 0 || wx >= mon_w {
                continue;
            }
            let s_idx = ((wy as usize) * (mon_w as usize) + (wx as usize)) * 4;
            let d_idx = ((row as usize) * (w as usize) + (col as usize)) * 4;
            out[d_idx..d_idx + 4].copy_from_slice(&cached.bgra[s_idx..s_idx + 4]);
        }
    }
    Some(out)
}

struct CaptureBuffers {
    out_dc: windows::Win32::Graphics::Gdi::HDC,
    out_bmp: windows::Win32::Graphics::Gdi::HBITMAP,
    out_size: (i32, i32),
    scratch_dc: windows::Win32::Graphics::Gdi::HDC,
    scratch_bmp: windows::Win32::Graphics::Gdi::HBITMAP,
    scratch_size: (i32, i32),
    pixels: Vec<u8>,
}

impl Default for CaptureBuffers {
    fn default() -> Self {
        Self {
            out_dc: windows::Win32::Graphics::Gdi::HDC::default(),
            out_bmp: windows::Win32::Graphics::Gdi::HBITMAP::default(),
            out_size: (0, 0),
            scratch_dc: windows::Win32::Graphics::Gdi::HDC::default(),
            scratch_bmp: windows::Win32::Graphics::Gdi::HBITMAP::default(),
            scratch_size: (0, 0),
            pixels: Vec::new(),
        }
    }
}

impl Drop for CaptureBuffers {
    fn drop(&mut self) {
        unsafe {
            if !self.out_bmp.0.is_null() {
                let _ = DeleteObject(self.out_bmp.into());
            }
            if !self.out_dc.0.is_null() {
                let _ = DeleteDC(self.out_dc);
            }
            if !self.scratch_bmp.0.is_null() {
                let _ = DeleteObject(self.scratch_bmp.into());
            }
            if !self.scratch_dc.0.is_null() {
                let _ = DeleteDC(self.scratch_dc);
            }
        }
    }
}

/// Composites the desktop wallpaper and all visible windows strictly below
/// `notch_hwnd` in Z-order using `PrintWindow(PW_RENDERFULLCONTENT)`, so the
/// notch itself is never captured into its own Liquid Glass lens even when
/// `WDA_EXCLUDEFROMCAPTURE` is off (keeping the notch visible in screenshots
/// and screen recordings).
fn capture_behind_notch_bgra(
    notch_hwnd: HWND,
    x: u32,
    y: u32,
    width: u32,
    height: u32,
    bufs: &mut CaptureBuffers,
) -> bool {
    use windows::Win32::Foundation::RECT;
    use windows::Win32::Graphics::Dwm::{
        DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS,
    };
    use windows::Win32::Graphics::Gdi::{
        CreateSolidBrush, FillRect, GetMonitorInfoW, MonitorFromWindow, SetDIBitsToDevice, HDC,
        MONITORINFO, MONITOR_DEFAULTTOPRIMARY,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetClassNameW, GetLayeredWindowAttributes, GetShellWindow, GetWindow, GetWindowLongW,
        GetWindowRect, IsIconic, IsWindowVisible, GWL_EXSTYLE, GW_HWNDNEXT, LWA_ALPHA,
        WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT,
    };

    #[link(name = "user32")]
    extern "system" {
        fn PrintWindow(hwnd: HWND, hdc_blt: HDC, flags: u32) -> i32;
    }
    const PW_RENDERFULLCONTENT: u32 = 2;

    if width == 0 || height == 0 {
        return false;
    }
    let (origin_x, origin_y) = client_origin(notch_hwnd);
    let src_x = origin_x.round() as i32 + x as i32;
    let src_y = origin_y.round() as i32 + y as i32;
    let w = width as i32;
    let h = height as i32;
    let target_rect = RECT {
        left: src_x,
        top: src_y,
        right: src_x + w,
        bottom: src_y + h,
    };

    unsafe {
        let mut mi = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        let monitor = MonitorFromWindow(notch_hwnd, MONITOR_DEFAULTTOPRIMARY);
        let (mon_left, mon_top, mon_w, mon_h) = if GetMonitorInfoW(monitor, &mut mi).as_bool() {
            (
                mi.rcMonitor.left,
                mi.rcMonitor.top,
                mi.rcMonitor.right - mi.rcMonitor.left,
                mi.rcMonitor.bottom - mi.rcMonitor.top,
            )
        } else {
            (0, 0, 1920, 1080)
        };

        let screen_dc = GetDC(None);
        if screen_dc.0.is_null() {
            return false;
        }
        if bufs.out_dc.0.is_null() {
            bufs.out_dc = CreateCompatibleDC(Some(screen_dc));
        }
        if bufs.out_dc.0.is_null() {
            let _ = ReleaseDC(None, screen_dc);
            return false;
        }
        if bufs.out_size != (w, h) || bufs.out_bmp.0.is_null() {
            if !bufs.out_bmp.0.is_null() {
                let _ = DeleteObject(bufs.out_bmp.into());
            }
            bufs.out_bmp = CreateCompatibleBitmap(screen_dc, w, h);
            bufs.out_size = if bufs.out_bmp.0.is_null() { (0, 0) } else { (w, h) };
        }
        if bufs.out_bmp.0.is_null() {
            let _ = ReleaseDC(None, screen_dc);
            return false;
        }
        let out_dc = bufs.out_dc;
        let out_bmp = bufs.out_bmp;
        let out_old = SelectObject(out_dc, out_bmp.into());
        let bg_brush = CreateSolidBrush(windows::Win32::Foundation::COLORREF(0x00181414));
        let fill_rect = RECT {
            left: 0,
            top: 0,
            right: w,
            bottom: h,
        };
        let _ = FillRect(out_dc, &fill_rect, bg_brush);
        let _ = DeleteObject(bg_brush.into());

        // Seed `out_dc` with the real desktop wallpaper first.
        if let Some(wp) = wallpaper_bgra_region(mon_left, mon_top, mon_w, mon_h, src_x, src_y, w, h)
        {
            let wp_info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: w,
                    biHeight: -h,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            let _ = SetDIBitsToDevice(
                out_dc,
                0,
                0,
                width,
                height,
                0,
                0,
                0,
                height,
                wp.as_ptr() as *const c_void,
                &wp_info,
                DIB_RGB_COLORS,
            );
        }

        let shell_hwnd = GetShellWindow();
        let mut windows_below: Vec<(HWND, RECT)> = Vec::new();
        let mut cur = GetWindow(notch_hwnd, GW_HWNDNEXT).ok();
        while let Some(win_hwnd) = cur {
            if win_hwnd != notch_hwnd
                && win_hwnd != shell_hwnd
                && IsWindowVisible(win_hwnd).as_bool()
                && !IsIconic(win_hwnd).as_bool()
            {
                let ex_style = GetWindowLongW(win_hwnd, GWL_EXSTYLE) as u32;
                let is_transparent_overlay = (ex_style & WS_EX_TRANSPARENT.0) != 0;
                let is_tool_noactivate =
                    (ex_style & WS_EX_TOOLWINDOW.0) != 0 && (ex_style & WS_EX_NOACTIVATE.0) != 0;
                let mut zero_alpha = false;
                if (ex_style & WS_EX_LAYERED.0) != 0 {
                    let mut alpha = 255u8;
                    let mut flags = Default::default();
                    if GetLayeredWindowAttributes(win_hwnd, None, Some(&mut alpha), Some(&mut flags))
                        .is_ok()
                        && (flags.0 & LWA_ALPHA.0) != 0
                        && alpha == 0
                    {
                        zero_alpha = true;
                    }
                }
                if !is_transparent_overlay && !is_tool_noactivate && !zero_alpha {
                    let mut cls = [0u16; 64];
                    let cls_len = GetClassNameW(win_hwnd, &mut cls) as usize;
                    let cls_name = String::from_utf16_lossy(&cls[..cls_len]);
                    let is_shell_or_desktop = matches!(
                        cls_name.as_str(),
                        "Progman"
                            | "WorkerW"
                            | "Shell_TrayWnd"
                            | "Shell_SecondaryTrayWnd"
                            | "Windows.UI.Core.CoreWindow"
                            | "ApplicationFrameInputSinkWindow"
                            | "DummyDWMListenerWindow"
                            | "ForegroundStaging"
                            | "EdgeUiInputTopWndClass"
                            | "NarratorHelperWindow"
                    );
                    if !is_shell_or_desktop {
                        let mut cloaked = 0u32;
                        let _ = DwmGetWindowAttribute(
                            win_hwnd,
                            DWMWA_CLOAKED,
                            &mut cloaked as *mut u32 as *mut c_void,
                            std::mem::size_of::<u32>() as u32,
                        );
                        if cloaked == 0 {
                            let mut wr = RECT::default();
                            let got_rect = DwmGetWindowAttribute(
                                win_hwnd,
                                DWMWA_EXTENDED_FRAME_BOUNDS,
                                &mut wr as *mut RECT as *mut c_void,
                                std::mem::size_of::<RECT>() as u32,
                            )
                            .is_ok()
                                || GetWindowRect(win_hwnd, &mut wr).is_ok();
                            if got_rect
                                && wr.right > target_rect.left
                                && wr.left < target_rect.right
                                && wr.bottom > target_rect.top
                                && wr.top < target_rect.bottom
                            {
                                windows_below.push((win_hwnd, wr));
                            }
                        }
                    }
                }
            }
            cur = GetWindow(win_hwnd, GW_HWNDNEXT).ok();
        }

        // Paint back-to-front into `out_dc`.
        if bufs.scratch_dc.0.is_null() {
            bufs.scratch_dc = CreateCompatibleDC(Some(screen_dc));
        }
        let scratch_dc = bufs.scratch_dc;
        if !scratch_dc.0.is_null() {
            for (win_hwnd, wr) in windows_below.into_iter().rev() {
                let win_w = (wr.right - wr.left).max(1);
                let win_h = (wr.bottom - wr.top).max(1);
                if bufs.scratch_bmp.0.is_null()
                    || bufs.scratch_size.0 < win_w
                    || bufs.scratch_size.1 < win_h
                {
                    let new_w = bufs.scratch_size.0.max(win_w);
                    let new_h = bufs.scratch_size.1.max(win_h);
                    if !bufs.scratch_bmp.0.is_null() {
                        let _ = DeleteObject(bufs.scratch_bmp.into());
                    }
                    bufs.scratch_bmp = CreateCompatibleBitmap(screen_dc, new_w, new_h);
                    bufs.scratch_size = if bufs.scratch_bmp.0.is_null() {
                        (0, 0)
                    } else {
                        (new_w, new_h)
                    };
                }
                if bufs.scratch_bmp.0.is_null() {
                    continue;
                }
                let scratch_old = SelectObject(scratch_dc, bufs.scratch_bmp.into());
                if PrintWindow(win_hwnd, scratch_dc, PW_RENDERFULLCONTENT) != 0 {
                    let inter_left = wr.left.max(target_rect.left);
                    let inter_top = wr.top.max(target_rect.top);
                    let inter_right = wr.right.min(target_rect.right);
                    let inter_bottom = wr.bottom.min(target_rect.bottom);
                    let cw = inter_right - inter_left;
                    let ch = inter_bottom - inter_top;
                    if cw > 0 && ch > 0 {
                        let _ = BitBlt(
                            out_dc,
                            inter_left - target_rect.left,
                            inter_top - target_rect.top,
                            cw,
                            ch,
                            Some(scratch_dc),
                            inter_left - wr.left,
                            inter_top - wr.top,
                            SRCCOPY,
                        );
                    }
                }
                let _ = SelectObject(scratch_dc, scratch_old);
            }
        }

        let needed = (width as usize).saturating_mul(height as usize).saturating_mul(4);
        if bufs.pixels.len() != needed {
            bufs.pixels.resize(needed, 0);
        }
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -h,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let rows = GetDIBits(
            out_dc,
            out_bmp,
            0,
            height,
            Some(bufs.pixels.as_mut_ptr() as *mut c_void),
            &mut info,
            DIB_RGB_COLORS,
        );
        let _ = SelectObject(out_dc, out_old);
        let _ = ReleaseDC(None, screen_dc);
        rows > 0
    }
}

/// Immediate GDI screen capture behind an excluded window, used when DXGI has
/// not emitted a frame yet (static desktop) or on adapters without duplication.
#[allow(dead_code)]
fn capture_gdi_bgra(hwnd: HWND, x: u32, y: u32, width: u32, height: u32) -> Option<Vec<u8>> {
    if width == 0 || height == 0 {
        return None;
    }
    let (origin_x, origin_y) = client_origin(hwnd);
    let src_x = origin_x.round() as i32 + x as i32;
    let src_y = origin_y.round() as i32 + y as i32;
    let w = width as i32;
    let h = height as i32;

    unsafe {
        let screen_dc = GetDC(None);
        if screen_dc.0.is_null() {
            return None;
        }
        let mem_dc = CreateCompatibleDC(Some(screen_dc));
        if mem_dc.0.is_null() {
            let _ = ReleaseDC(None, screen_dc);
            return None;
        }
        let bmp = CreateCompatibleBitmap(screen_dc, w, h);
        if bmp.0.is_null() {
            let _ = DeleteDC(mem_dc);
            let _ = ReleaseDC(None, screen_dc);
            return None;
        }
        let old = SelectObject(mem_dc, bmp.into());
        let copied = BitBlt(mem_dc, 0, 0, w, h, Some(screen_dc), src_x, src_y, SRCCOPY).is_ok();
        let mut pixels = vec![0u8; (width as usize).saturating_mul(height as usize).saturating_mul(4)];
        let mut ok = false;
        if copied {
            let mut info = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: w,
                    biHeight: -h, // top-down BGRA
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            let rows = GetDIBits(
                mem_dc,
                bmp,
                0,
                height,
                Some(pixels.as_mut_ptr() as *mut c_void),
                &mut info,
                DIB_RGB_COLORS,
            );
            ok = rows > 0;
        }
        let _ = SelectObject(mem_dc, old);
        let _ = DeleteObject(bmp.into());
        let _ = DeleteDC(mem_dc);
        let _ = ReleaseDC(None, screen_dc);
        if ok { Some(pixels) } else { None }
    }
}

/// Hands a tightly packed BGRA buffer to the page: straight into the shared
/// ring when one is mapped, otherwise back as a `Frame` for the IPC path.
///
/// Returns `None` exactly when the frame was written to the ring, so the
/// caller knows the renderer will pick it up from shared memory instead.
fn publish_bgra(
    width: u32,
    height: u32,
    pixels: &[u8],
    ring: Option<SharedRing>,
    frame_seq: &AtomicU32,
) -> Option<Frame> {
    let row_bytes = (width as usize).checked_mul(4)?;
    let byte_len = row_bytes.checked_mul(height as usize)?;
    if byte_len == 0 || pixels.len() < byte_len {
        return None;
    }
    let seq = frame_seq.fetch_add(1, Ordering::Relaxed).wrapping_add(1).max(1);

    if let Some(ring) = ring {
        // `write_frame` hands the closure a raw pointer into shared memory.
        let wrote = unsafe {
            ring.write_frame(seq, width, height, |dst| {
                for line in 0..height as usize {
                    // The capture buffer is tightly packed, so rows land at
                    // `row_bytes` rather than a padded stride.
                    std::ptr::copy_nonoverlapping(
                        pixels.as_ptr().add(line * row_bytes),
                        dst.add(line * row_bytes),
                        row_bytes,
                    );
                }
            })
        };
        if wrote {
            return None;
        }
    }

    let mut payload = vec![0u8; 12 + byte_len];
    payload[0..4].copy_from_slice(&seq.to_le_bytes());
    payload[4..8].copy_from_slice(&width.to_le_bytes());
    payload[8..12].copy_from_slice(&height.to_le_bytes());
    payload[12..].copy_from_slice(&pixels[..byte_len]);
    Some(Frame { seq, payload })
}

#[allow(dead_code)]
struct Capture {
    hwnd: HWND,
    device: ID3D11Device,
    context: ID3D11DeviceContext,
    duplication: Option<windows::Win32::Graphics::Dxgi::IDXGIOutputDuplication>,
    /// Latest desktop frame, kept so a region change can be re-read without
    /// waiting for the desktop itself to change (a static wallpaper would
    /// otherwise leave the old, smaller crop stretched over the panel).
    desktop: Option<ID3D11Texture2D>,
    desktop_size: (u32, u32),
    staging: Option<ID3D11Texture2D>,
    staging_size: (u32, u32),
    last_region: (u32, u32, u32, u32),
    output_origin: (i32, i32),
    output_size: (u32, u32),
}

#[allow(dead_code)]
impl Capture {
    fn create_device(
        adapter: Option<&IDXGIAdapter>,
    ) -> Result<(ID3D11Device, ID3D11DeviceContext), String> {
        unsafe {
            let mut device: Option<ID3D11Device> = None;
            let mut context: Option<ID3D11DeviceContext> = None;
            let driver = if adapter.is_some() {
                D3D_DRIVER_TYPE_UNKNOWN
            } else {
                D3D_DRIVER_TYPE_HARDWARE
            };
            D3D11CreateDevice(
                adapter,
                driver,
                windows::Win32::Foundation::HMODULE::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                Some(&[D3D_FEATURE_LEVEL_11_0]),
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut context),
            )
            .map_err(|error| error.to_string())?;
            Ok((
                device.ok_or("no D3D11 device")?,
                context.ok_or("no D3D11 context")?,
            ))
        }
    }

    fn new(hwnd: HWND) -> Result<Self, String> {
        unsafe {
            let (origin_x, origin_y) = client_origin(hwnd);
            if let Ok(factory) = CreateDXGIFactory1::<IDXGIFactory1>() {
                let mut candidates: Vec<(bool, IDXGIAdapter1, IDXGIOutput1, (i32, i32), (u32, u32))> =
                    Vec::new();
                let mut a_idx = 0u32;
                while let Ok(adapter) = factory.EnumAdapters1(a_idx) {
                    a_idx += 1;
                    let mut o_idx = 0u32;
                    while let Ok(output) = adapter.EnumOutputs(o_idx) {
                        o_idx += 1;
                        let Ok(output1) = output.cast::<IDXGIOutput1>() else {
                            continue;
                        };
                        let Ok(desc) = output1.GetDesc() else {
                            continue;
                        };
                        let rect = desc.DesktopCoordinates;
                        let inside = origin_x >= rect.left as f32
                            && origin_x < rect.right as f32
                            && origin_y >= rect.top as f32
                            && origin_y < rect.bottom as f32;
                        let origin = (rect.left, rect.top);
                        let size = (
                            (rect.right - rect.left).max(1) as u32,
                            (rect.bottom - rect.top).max(1) as u32,
                        );
                        candidates.push((inside, adapter.clone(), output1, origin, size));
                    }
                }
                // Try the output that actually contains this window first.
                candidates.sort_by_key(|(inside, ..)| if *inside { 0u8 } else { 1u8 });

                let mut last_err = String::new();
                for (_, adapter1, output1, origin, size) in candidates {
                    let Ok(adapter) = adapter1.cast::<IDXGIAdapter>() else {
                        continue;
                    };
                    let Ok((device, context)) = Self::create_device(Some(&adapter)) else {
                        continue;
                    };
                    let dup = output1
                        .cast::<IDXGIOutput5>()
                        .and_then(|o5| {
                            o5.DuplicateOutput1(&device, 0, &[DXGI_FORMAT_B8G8R8A8_UNORM])
                        })
                        .or_else(|_| output1.DuplicateOutput(&device));
                    match dup {
                        Ok(duplication) => {
                            return Ok(Self {
                                hwnd,
                                device,
                                context,
                                duplication: Some(duplication),
                                desktop: None,
                                desktop_size: (0, 0),
                                staging: None,
                                staging_size: (0, 0),
                                last_region: (0, 0, 0, 0),
                                output_origin: origin,
                                output_size: size,
                            });
                        }
                        Err(e) => last_err = e.to_string(),
                    }
                }
                if !last_err.is_empty() {
                    return Err(last_err);
                }
            }

            let (device, context) = Self::create_device(None)?;
            let mut capture = Self {
                hwnd,
                device,
                context,
                duplication: None,
                desktop: None,
                desktop_size: (0, 0),
                staging: None,
                staging_size: (0, 0),
                last_region: (0, 0, 0, 0),
                output_origin: (0, 0),
                output_size: (0, 0),
            };
            capture.attach()?;
            Ok(capture)
        }
    }

    /// Duplicates the monitor the notch or clock actually lives on.
    fn attach(&mut self) -> Result<(), String> {
        unsafe {
            self.duplication = None;
            let dxgi_device: IDXGIDevice =
                self.device.cast().map_err(|e: windows::core::Error| e.to_string())?;
            let adapter: IDXGIAdapter1 = dxgi_device
                .GetAdapter()
                .and_then(|adapter| adapter.cast())
                .map_err(|e| e.to_string())?;

            let (origin_x, origin_y) = client_origin(self.hwnd);
            let mut chosen: Option<IDXGIOutput1> = None;
            let mut origin = (0i32, 0i32);
            let mut size = (0u32, 0u32);
            let mut index = 0u32;
            while let Ok(output) = adapter.EnumOutputs(index) {
                index += 1;
                let output1: IDXGIOutput1 = match output.cast() {
                    Ok(output1) => output1,
                    Err(_) => continue,
                };
                let desc = match output1.GetDesc() {
                    Ok(desc) => desc,
                    Err(_) => continue,
                };
                let rect = desc.DesktopCoordinates;
                let inside = origin_x >= rect.left as f32
                    && origin_x < rect.right as f32
                    && origin_y >= rect.top as f32
                    && origin_y < rect.bottom as f32;
                if chosen.is_none() || inside {
                    origin = (rect.left, rect.top);
                    size = (
                        (rect.right - rect.left).max(1) as u32,
                        (rect.bottom - rect.top).max(1) as u32,
                    );
                    let matched = inside;
                    chosen = Some(output1);
                    if matched {
                        break;
                    }
                }
            }

            let Some(output) = chosen else {
                return Err("no monitor output to duplicate".into());
            };
            self.output_origin = origin;
            self.output_size = size;
            let dup = output
                .cast::<IDXGIOutput5>()
                .and_then(|o5| o5.DuplicateOutput1(&self.device, 0, &[DXGI_FORMAT_B8G8R8A8_UNORM]))
                .or_else(|_| output.DuplicateOutput(&self.device))
                .map_err(|e| e.to_string())?;
            self.duplication = Some(dup);
            Ok(())
        }
    }

    /// One capture pass. Writes directly into `ring` at full native resolution
    /// when available, or returns a fallback `Frame` for IPC.
    fn pump(
        &mut self,
        x: u32,
        y: u32,
        width: u32,
        height: u32,
        force: bool,
        ring: Option<SharedRing>,
        frame_seq: &AtomicU32,
    ) -> Option<Frame> {
        let region = (x, y, width, height);
        let region_changed = self.last_region != region || force;

        let Some(duplication) = self.duplication.clone() else {
            let _ = self.attach();
            return None;
        };
        let timeout_ms = if region_changed && self.desktop.is_some() { 0 } else { 16 };
        let mut info = DXGI_OUTDUPL_FRAME_INFO::default();
        let mut resource: Option<IDXGIResource> = None;
        let acquired = unsafe { duplication.AcquireNextFrame(timeout_ms, &mut info, &mut resource) };

        let mut fresh = false;
        match acquired {
            Ok(()) => {
                // Skip mouse-cursor-only updates when we already have a desktop frame.
                if info.LastPresentTime != 0 || self.desktop.is_none() {
                    let texture =
                        resource.and_then(|resource| resource.cast::<ID3D11Texture2D>().ok());
                    if let Some(texture) = texture {
                        fresh = self.keep(&texture);
                    }
                }
                let _ = unsafe { duplication.ReleaseFrame() };
            }
            Err(error) => {
                // Timeout means "nothing changed"; anything else kills the
                // duplication (mode switch, GPU reset) and has to be rebuilt.
                if error.code().0 as u32 != 0x887A_0001 {
                    let _ = self.attach();
                }
            }
        }

        if !fresh && !region_changed {
            return None;
        }
        self.last_region = region;
        let desktop = self.desktop.clone()?;
        self.read(&desktop, x, y, width, height, ring, frame_seq)
    }

    /// Keeps a private copy of the desktop frame on the GPU.
    fn keep(&mut self, frame: &ID3D11Texture2D) -> bool {
        unsafe {
            let mut desc = Default::default();
            frame.GetDesc(&mut desc);
            if self.desktop.is_none() || self.desktop_size != (desc.Width, desc.Height) {
                desc.Usage = windows::Win32::Graphics::Direct3D11::D3D11_USAGE_DEFAULT;
                desc.BindFlags = 0;
                desc.CPUAccessFlags = 0;
                desc.MiscFlags = 0;
                let mut owned: Option<ID3D11Texture2D> = None;
                if self.device.CreateTexture2D(&desc, None, Some(&mut owned)).is_err() {
                    return false;
                }
                self.desktop = owned;
                self.desktop_size = (desc.Width, desc.Height);
            }
            let Some(owned) = &self.desktop else { return false };
            self.context.CopyResource(owned, frame);
            true
        }
    }

    fn read(
        &mut self,
        source: &ID3D11Texture2D,
        x: u32,
        y: u32,
        width: u32,
        height: u32,
        ring: Option<SharedRing>,
        frame_seq: &AtomicU32,
    ) -> Option<Frame> {
        unsafe {
            if self.staging.is_none() || self.staging_size != (width, height) {
                let desc = D3D11_TEXTURE2D_DESC {
                    Width: width,
                    Height: height,
                    MipLevels: 1,
                    ArraySize: 1,
                    Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                    SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                    Usage: D3D11_USAGE_STAGING,
                    BindFlags: 0,
                    CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
                    MiscFlags: 0,
                };
                let mut staging: Option<ID3D11Texture2D> = None;
                self.device.CreateTexture2D(&desc, None, Some(&mut staging)).ok()?;
                self.staging = staging;
                self.staging_size = (width, height);
            }
            let staging = self.staging.clone()?;

            // The captured frame is in monitor space; the notch rect is in
            // client space, so offset by where the client area sits.
            let (origin_x, origin_y) = client_origin(self.hwnd);
            let left = (origin_x as i32 - self.output_origin.0 + x as i32).max(0) as u32;
            let top = (origin_y as i32 - self.output_origin.1 + y as i32).max(0) as u32;
            let right = (left + width).min(self.output_size.0);
            let bottom = (top + height).min(self.output_size.1);
            if right <= left || bottom <= top {
                return None;
            }
            let boxed = D3D11_BOX {
                left,
                top,
                front: 0,
                right,
                bottom,
                back: 1,
            };

            self.context.CopySubresourceRegion(
                &staging,
                0,
                0,
                0,
                0,
                source,
                0,
                Some(&boxed as *const D3D11_BOX),
            );

            let mut mapped = Default::default();
            self.context
                .Map(&staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))
                .ok()?;

            let copy_w = right.saturating_sub(left).min(width) as usize;
            let copy_h = bottom.saturating_sub(top).min(height) as usize;
            let row_bytes = (width * 4) as usize;

            if let Some(ring) = ring {
                let seq = frame_seq.fetch_add(1, Ordering::Relaxed).wrapping_add(1).max(1);
                let wrote = ring.write_frame(seq, width, height, |dst_base| {
                    for line in 0..copy_h {
                        let src = (mapped.pData as *const u8).add(line * mapped.RowPitch as usize);
                        let dst = dst_base.add(line * row_bytes);
                        std::ptr::copy_nonoverlapping(src, dst, copy_w * 4);
                    }
                });
                if wrote {
                    self.context.Unmap(&staging, 0);
                    return None;
                }
            }

            let seq = frame_seq.fetch_add(1, Ordering::Relaxed).wrapping_add(1).max(1);
            let mut payload = vec![0u8; 12 + (width * height * 4) as usize];
            payload[0..4].copy_from_slice(&seq.to_le_bytes());
            payload[4..8].copy_from_slice(&width.to_le_bytes());
            payload[8..12].copy_from_slice(&height.to_le_bytes());
            for line in 0..copy_h {
                let src = (mapped.pData as *const u8).add(line * mapped.RowPitch as usize);
                let dst = payload.as_mut_ptr().add(12 + line * row_bytes);
                // Keep native DXGI BGRA byte order; the WebGL shader swizzles .bgr on the GPU.
                std::ptr::copy_nonoverlapping(src, dst, copy_w * 4);
            }
            self.context.Unmap(&staging, 0);

            Some(Frame { seq, payload })
        }
    }
}

// The frame the magnifier most recently handed over: BGRA pixels plus a
// counter that only grows, which is how `sample` tells a fresh frame from one
// it has already given out.
//
// The magnifier's scaling callback carries no user-data argument, so this has
// to live in thread-local state on the thread that owns the magnifier window
// — always the capture thread that pumps it.
fn exclude_from_capture(hwnd: HWND, excluded: bool) {
    // Diagnostic escape hatch: with the window capturable it appears in a
    // screenshot, which is the only way to inspect the panel on a live desktop.
    if std::env::var_os("PIKO_GLASS_CAPTURABLE").is_some() {
        return;
    }
    unsafe {
        let _ = windows::Win32::UI::WindowsAndMessaging::SetWindowDisplayAffinity(
            hwnd,
            windows::Win32::UI::WindowsAndMessaging::WINDOW_DISPLAY_AFFINITY(if excluded {
                0x11
            } else {
                0x0
            }),
        );
    }
}

fn client_origin(hwnd: HWND) -> (f32, f32) {
    let mut point = POINT { x: 0, y: 0 };
    let _ = unsafe { ClientToScreen(hwnd, &mut point) };
    (point.x as f32, point.y as f32)
}

fn dpi_scale(hwnd: HWND) -> f32 {
    let dpi = unsafe { GetDpiForWindow(hwnd) };
    if dpi == 0 {
        1.0
    } else {
        dpi as f32 / 96.0
    }
}
