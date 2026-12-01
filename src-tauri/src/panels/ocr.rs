//! Ctrl+Alt+T — copy text straight out of the screen.
//!
//! The screen is frozen into a bitmap with GDI, the user drags a box over the
//! overlay, and the pixels inside it are read by the Windows OCR engine. That
//! engine ships with Windows and runs on the machine, so nothing is uploaded
//! and it keeps working with the network off. The recognised text is left on
//! the clipboard, which also makes it show up in Piko's clipboard history.

use base64::Engine as _;
use image::RgbaImage;
use windows::core::HSTRING;
use windows::Graphics::Imaging::BitmapDecoder;
use windows::Media::Ocr::OcrEngine;
use windows::Storage::{FileAccessMode, StorageFile};
use windows::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
    ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS, SRCCOPY,
};
use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN};

pub struct Frame {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

/// The frozen screen, captured once per press so the overlay can crop from it
/// while the user drags. It never leaves memory except as the PNG that the
/// overlay displays.
static FRAME: std::sync::Mutex<Option<Frame>> = std::sync::Mutex::new(None);

unsafe impl Send for Frame {}

unsafe fn grab(width: i32, height: i32) -> Result<Frame, String> {
    let screen = GetDC(None);
    if screen.is_invalid() {
        return Err("Could not read the screen.".into());
    }
    let memory = CreateCompatibleDC(Some(screen));
    let bitmap = CreateCompatibleBitmap(screen, width, height);
    if bitmap.is_invalid() {
        let _ = ReleaseDC(None, screen);
        return Err("Could not prepare the screen bitmap.".into());
    }
    let previous = SelectObject(memory, bitmap.into());

    let copied = BitBlt(memory, 0, 0, width, height, Some(screen), 0, 0, SRCCOPY);

    let mut info = BITMAPINFO::default();
    info.bmiHeader = BITMAPINFOHEADER {
        biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
        biWidth: width,
        // A negative height asks for top-down rows, matching image's layout.
        biHeight: -height,
        biPlanes: 1,
        biBitCount: 32,
        biCompression: 0, // BI_RGB
        ..Default::default()
    };
    let mut pixels = vec![0u8; (width as usize) * (height as usize) * 4];
    let lines = GetDIBits(
        memory,
        bitmap,
        0,
        height as u32,
        Some(pixels.as_mut_ptr() as *mut std::ffi::c_void),
        &mut info,
        DIB_RGB_COLORS,
    );

    SelectObject(memory, previous);
    let _ = DeleteObject(bitmap.into());
    let _ = DeleteDC(memory);
    let _ = ReleaseDC(None, screen);

    if copied.is_err() || lines == 0 {
        return Err("Could not capture the screen.".into());
    }
    // GDI hands back BGRA; image wants RGBA.
    for pixel in pixels.chunks_exact_mut(4) {
        pixel.swap(0, 2);
        pixel[3] = 255;
    }
    Ok(Frame {
        width: width as u32,
        height: height as u32,
        rgba: pixels,
    })
}

/// Freeze the primary screen and return it to the overlay as a data URL.
pub fn capture_screen() -> Result<(String, u32, u32), String> {
    let width = unsafe { GetSystemMetrics(SM_CXSCREEN) };
    let height = unsafe { GetSystemMetrics(SM_CYSCREEN) };
    if width <= 0 || height <= 0 {
        return Err("Could not read the screen size.".into());
    }
    let frame = unsafe { grab(width, height)? };
    let image = RgbaImage::from_raw(frame.width, frame.height, frame.rgba.clone())
        .ok_or_else(|| "The screen bitmap is invalid.".to_string())?;
    let rgb = image::DynamicImage::ImageRgba8(image).to_rgb8();
    let mut jpg = std::io::Cursor::new(Vec::new());
    let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpg, 82);
    encoder
        .encode_image(&rgb)
        .map_err(|error| format!("Could not pack the screen frame: {error}"))?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(jpg.into_inner());
    let (width, height) = (frame.width, frame.height);
    if let Ok(mut slot) = FRAME.lock() {
        *slot = Some(frame);
    }
    Ok((format!("data:image/jpeg;base64,{encoded}"), width, height))
}

pub fn forget() {
    if let Ok(mut slot) = FRAME.lock() {
        *slot = None;
    }
}

/// Crop the frozen screen to the dragged box. The overlay reports CSS pixels,
/// so the factor turns them back into the real screen pixels the frame holds.
pub fn crop(x: f64, y: f64, width: f64, height: f64, factor: f64) -> Result<Frame, String> {
    let slot = FRAME.lock().map_err(|_| "The screen is unavailable.".to_string())?;
    let frame = slot.as_ref().ok_or_else(|| "OCR frame unavailable.".to_string())?;
    let factor = if factor > 0.0 { factor } else { 1.0 };
    let left = (x * factor).round().max(0.0) as u32;
    let top = (y * factor).round().max(0.0) as u32;
    let right = (((x + width) * factor).round() as u32).min(frame.width);
    let bottom = (((y + height) * factor).round() as u32).min(frame.height);
    if right <= left + 1 || bottom <= top + 1 {
        return Err("The selection is too small.".into());
    }
    let (w, h) = (right - left, bottom - top);
    let mut rgba = Vec::with_capacity((w * h * 4) as usize);
    for row in top..bottom {
        let start = ((row * frame.width + left) * 4) as usize;
        let end = start + (w * 4) as usize;
        rgba.extend_from_slice(&frame.rgba[start..end]);
    }
    Ok(Frame {
        width: w,
        height: h,
        rgba,
    })
}

/// A 2x upscale helps the engine on small UI text, which is exactly what a
/// notch tool is usually pointed at.
fn upscale(frame: &Frame) -> Frame {
    // A big selection is already readable; doubling it would only cost memory.
    if frame.width >= 1200 {
        return Frame {
            width: frame.width,
            height: frame.height,
            rgba: frame.rgba.clone(),
        };
    }
    let image = match RgbaImage::from_raw(frame.width, frame.height, frame.rgba.clone()) {
        Some(image) => image,
        None => return Frame {
            width: frame.width,
            height: frame.height,
            rgba: frame.rgba.clone(),
        },
    };
    let scaled = image::imageops::resize(
        &image,
        frame.width * 2,
        frame.height * 2,
        image::imageops::FilterType::Lanczos3,
    );
    Frame {
        width: scaled.width(),
        height: scaled.height(),
        rgba: scaled.into_raw(),
    }
}

#[allow(unused_unsafe)]
async fn recognise(path: &std::path::Path) -> Result<String, String> {
    unsafe {
        let file: StorageFile =
            StorageFile::GetFileFromPathAsync(&HSTRING::from(path.as_os_str().to_string_lossy().to_string()))
                .map_err(|error| format!("Berkas OCR: {error}"))?
                .await
                .map_err(|error| format!("Berkas OCR: {error}"))?;
        let stream = file
            .OpenAsync(FileAccessMode::Read)
            .map_err(|error| format!("Stream OCR: {error}"))?
            .await
            .map_err(|error| format!("Stream OCR: {error}"))?;
        let decoder = BitmapDecoder::CreateAsync(&stream)
            .map_err(|error| format!("Decoder OCR: {error}"))?
            .await
            .map_err(|error| format!("Decoder OCR: {error}"))?;
        let bitmap = decoder
            .GetSoftwareBitmapAsync()
            .map_err(|error| format!("Bitmap OCR: {error}"))?
            .await
            .map_err(|error| format!("Bitmap OCR: {error}"))?;
        let engine = OcrEngine::TryCreateFromUserProfileLanguages().map_err(|_| {
            "Windows OCR has no language pack. Open Settings › Time & language › Language to add one.".to_string()
        })?;
        let result = engine
            .RecognizeAsync(&bitmap)
            .map_err(|error| format!("OCR: {error}"))?
            .await
            .map_err(|error| format!("OCR: {error}"))?;
        let lines = result.Lines().map_err(|error| format!("OCR: {error}"))?;
        let mut out = String::new();
        for line in lines {
            let text = line.Text().map_err(|error| format!("OCR: {error}"))?;
            let text = text.to_string();
            if text.trim().is_empty() {
                continue;
            }
            if !out.is_empty() {
                out.push('\n');
            }
            out.push_str(text.trim_end());
        }
        Ok(out)
    }
}

/// Polls a future to completion on the current thread. WinRT hands back
/// `IAsyncOperations` with no blocking accessor, and the OCR path has no other
/// work to interleave, so a tiny executor is enough.
///
/// Returns `None` when the deadline passes: a completion that never arrives
/// would otherwise spin here forever, and the whole shell is hidden behind the
/// overlay while it does. The message queue is drained between polls because a
/// COM apartment that ended up single-threaded delivers its completions
/// through exactly that queue.
fn block_on<F: std::future::Future>(future: F) -> Option<F::Output> {
    use std::sync::Arc;
    use std::task::{Context, Poll, Wake, Waker};
    use std::time::{Duration, Instant};
    use windows::Win32::UI::WindowsAndMessaging::{
        DispatchMessageW, PeekMessageW, TranslateMessage, MSG, PM_REMOVE,
    };
    struct Waker0;
    impl Wake for Waker0 {
        fn wake(self: Arc<Self>) {}
    }
    let waker = Waker::from(Arc::new(Waker0));
    let mut context = Context::from_waker(&waker);
    let mut future = std::pin::pin!(future);
    let deadline = Instant::now() + Duration::from_secs(30);
    let mut message = MSG::default();
    loop {
        match future.as_mut().poll(&mut context) {
            Poll::Ready(value) => return Some(value),
            Poll::Pending => {
                if Instant::now() >= deadline {
                    return None;
                }
                unsafe {
                    while PeekMessageW(&mut message, None, 0, 0, PM_REMOVE).as_bool() {
                        let _ = TranslateMessage(&message);
                        let _ = DispatchMessageW(&message);
                    }
                }
                std::thread::sleep(Duration::from_millis(4));
            }
        }
    }
}

/// Runs on a worker thread: WinRT needs its own COM apartment, and the OCR
/// itself blocks while the engine reads the bitmap.
pub fn read_text(frame: Frame) -> Result<String, String> {
    let _ = unsafe {
        windows::Win32::System::Com::CoInitializeEx(
            None,
            windows::Win32::System::Com::COINIT_MULTITHREADED,
        )
    };
    let scaled = upscale(&frame);
    let image = RgbaImage::from_raw(scaled.width, scaled.height, scaled.rgba)
        .ok_or_else(|| "The screen capture is invalid.".to_string())?;
    let path = std::env::temp_dir().join(format!(
        "piko-ocr-{}-{}.png",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0)
    ));
    image
        .save(&path)
        .map_err(|error| format!("Could not prepare the OCR image: {error}"))?;
    // The WinRT call chain is a future, but this whole job runs on a worker
    // thread that has nothing else to do, so it waits for it inline — with a
    // deadline, so a completion that never arrives becomes an error the overlay
    // can report instead of a session nobody can leave.
    let outcome = block_on(recognise(&path))
        .unwrap_or_else(|| Err("Reading the selection timed out.".into()));
    let _ = std::fs::remove_file(&path);
    outcome
}
