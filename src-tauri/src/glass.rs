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
//! is closed. With "show in screen capture" off, the window is excluded from
//! capture and Desktop Duplication reads the real desktop behind it. With the
//! switch on, the window stays visible to screenshots, and a magnifier that
//! filters this window out supplies the same live backdrop — Desktop
//! Duplication would otherwise photograph the notch and the glass would freeze
//! on that feedback frame.

use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use windows::core::{w, BOOL, Interface};
use windows::Win32::Foundation::{HWND, POINT, RECT};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS};
use windows::Win32::Graphics::Imaging::GUID_WICPixelFormat32bppBGRA;
use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};
use windows::Win32::UI::Magnification::{
    MagInitialize, MagSetImageScalingCallback, MagSetWindowFilterList, MagSetWindowSource,
    MagSetWindowTransform, MagUninitialize, MAGIMAGEHEADER, MAGTRANSFORM, MW_FILTERMODE_EXCLUDE,
    WC_MAGNIFIER,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DestroyWindow, DispatchMessageW, GetClassNameW, GetWindow, GetWindowLongW,
    GetWindowRect, GetWindowTextW, IsIconic, IsWindowVisible, PeekMessageW, SetWindowPos,
    SystemParametersInfoW, TranslateMessage, GWL_EXSTYLE, GW_HWNDNEXT, HWND_BOTTOM, MSG,
    PM_REMOVE, SPI_GETDESKWALLPAPER, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER,
    WS_CHILD, WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT, WS_VISIBLE,
};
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
    GetMonitorInfoW, GetSysColor, InvalidateRect, MonitorFromWindow, ReleaseDC, SRCCOPY,
    SelectObject, SetDIBits, UpdateWindow, COLOR_DESKTOP, HRGN, MONITORINFO,
    MONITOR_DEFAULTTONEAREST,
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
    capturable: AtomicBool,
    /// When true (Desktop Clock), never hide the window from capture (so the
    /// Notch can refract the Clock) and composite only windows strictly below it
    /// in Z-order (so upper windows / Notch never bleed into Clock glass).
    below_only: AtomicBool,
    /// Drop the cached desktop and rebuild duplication before the next read.
    /// Set when the window goes from "in screenshots" back to excluded, so the
    /// first published frame is the desktop behind Piko rather than Piko itself.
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
            capturable: AtomicBool::new(false),
            below_only: AtomicBool::new(false),
            dxgi_reset: AtomicBool::new(false),
            force_next: AtomicBool::new(true),
            started: AtomicBool::new(false),
            closed: AtomicBool::new(false),
            wake: (Mutex::new(false), Condvar::new()),
        }
    }
}

// One lens per window. The notch owns the strip at the top of the screen and
// the Desktop Clock owns its own rectangle somewhere else on the desktop; each
// needs its own capture thread, region and frame, because the magnifier source
// and the DXGI crop are per window. Keyed by HWND so the Tauri commands stay
// thin — the page only says "this window".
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
    let capturable = shared.capturable.load(Ordering::Relaxed);
    let below_only = shared.below_only.load(Ordering::Relaxed);
    // Excluded windows are invisible to Desktop Duplication, which is what
    // makes the Notch's live glass possible. `below_only` windows (Desktop
    // Clock) never use WDA_EXCLUDEFROMCAPTURE so Notch sees them.
    exclude_from_capture(window, !capturable && !below_only);
    if visible {
        shared.force_next.store(true, Ordering::Relaxed);
        if !capturable && !below_only {
            shared.dxgi_reset.store(true, Ordering::Relaxed);
        }
        wake_capture(&shared);
    } else {
        *shared.frame.lock().unwrap() = None;
    }
}

pub fn set_capturable(hwnd: isize, capturable: bool) {
    start(hwnd);
    let shared = shared_for(hwnd);
    let prev = shared.capturable.swap(capturable, Ordering::Relaxed);
    if prev == capturable {
        return;
    }
    let window = HWND(hwnd as *mut std::ffi::c_void);
    let below_only = shared.below_only.load(Ordering::Relaxed);
    exclude_from_capture(window, !capturable && !below_only);
    shared.force_next.store(true, Ordering::Relaxed);
    if !capturable && !below_only {
        shared.dxgi_reset.store(true, Ordering::Relaxed);
    }
    wake_capture(&shared);
}

pub fn set_below_only(hwnd: isize, below_only: bool) {
    start(hwnd);
    let shared = shared_for(hwnd);
    let prev = shared.below_only.swap(below_only, Ordering::Relaxed);
    let window = HWND(hwnd as *mut std::ffi::c_void);
    let capturable = shared.capturable.load(Ordering::Relaxed);
    exclude_from_capture(window, !capturable && !below_only);
    if prev != below_only {
        shared.force_next.store(true, Ordering::Relaxed);
        wake_capture(&shared);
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

    let mut capture = match Capture::new(hwnd) {
        Ok(capture) => Some(capture),
        Err(error) => {
            eprintln!("piko: DXGI liquid glass capture unavailable, using GDI fallback: {error}");
            None
        }
    };
    let mut behind: Option<BehindSampler> = None;
    let mut mag_started_at: Option<Instant> = None;
    let mut mag_down_until = Instant::now();
    let mut gdi_last = Instant::now() - Duration::from_secs(1);
    let mut last_gdi_hash: Option<u64> = None;
    let mut wallpaper = WallpaperCache::default();

    loop {
        if shared.closed.load(Ordering::Relaxed) {
            break;
        }
        if !shared.visible.load(Ordering::Relaxed) {
            // The panel is closed. Drop the magnifier so the next open starts
            // from a fresh source rectangle instead of a frame that went stale
            // while the notch was hidden.
            behind = None;
            mag_started_at = None;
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
        let below_only = shared.below_only.load(Ordering::Relaxed);
        let capturable = shared.capturable.load(Ordering::Relaxed);

        if below_only {
            // Strictly-below-HWND capture for Desktop Clock: never hides Clock
            // from screenshots/Notch (WDA_NONE) and never captures Notch or any
            // window sitting above the Clock.
            behind = None;
            mag_started_at = None;
            let need_force = shared.force_next.load(Ordering::Relaxed);
            if need_force || gdi_last.elapsed() >= Duration::from_millis(66) {
                gdi_last = Instant::now();
                if let Some(pixels) =
                    capture_below_window_bgra(hwnd, x, y, width, height, &mut wallpaper)
                {
                    let hash = hash_bgra(&pixels, width, height);
                    if need_force || last_gdi_hash != Some(hash) {
                        last_gdi_hash = Some(hash);
                        shared.force_next.store(false, Ordering::Relaxed);
                        if let Some(frame) =
                            publish_bgra(width, height, &pixels, ring, &shared.frame_seq)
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
            let _ = cvar.wait_timeout(guard, Duration::from_millis(32)).unwrap();
            continue;
        }

        if capturable {
            // Sample the desktop with this window filtered out, so the lens
            // stays live and does not refract a picture of itself. The notch
            // window itself stays in screenshots and recordings.
            if behind.is_none() && Instant::now() >= mag_down_until {
                match BehindSampler::new(hwnd, x, y, width, height) {
                    Ok(sampler) => {
                        behind = Some(sampler);
                        mag_started_at = Some(Instant::now());
                    }
                    Err(error) => {
                        eprintln!("piko: live glass while capturing is unavailable: {error}");
                        mag_down_until = Instant::now() + Duration::from_secs(10);
                    }
                }
            }
            if let Some(sampler) = behind.as_mut() {
                match sampler.sample(hwnd, x, y, width, height) {
                    Ok(Some(pixels)) => {
                        if let Some(frame) =
                            publish_bgra(width, height, &pixels, ring, &shared.frame_seq)
                        {
                            *shared.frame.lock().unwrap() = Some(Arc::new(frame));
                        }
                    }
                    Ok(None) => {
                        if sampler.seen == 0
                            && mag_started_at
                                .map(|t| t.elapsed() >= Duration::from_millis(220))
                                .unwrap_or(false)
                        {
                            behind = None;
                            mag_started_at = None;
                            mag_down_until = Instant::now() + Duration::from_secs(30);
                        }
                    }
                    Err(error) => {
                        eprintln!("piko: live glass while capturing stopped: {error}");
                        behind = None;
                        mag_started_at = None;
                        mag_down_until = Instant::now() + Duration::from_secs(10);
                    }
                }
            }
            if behind.is_some() {
                let (lock, cvar) = &shared.wake;
                let guard = lock.lock().unwrap();
                let _ = cvar.wait_timeout(guard, Duration::from_millis(16)).unwrap();
                continue;
            }
            // Magnifier unavailable while `capturable` is on: composite strictly
            // below Notch so Notch stays in screenshots and never hides itself.
            let need_force = shared.force_next.load(Ordering::Relaxed);
            if need_force || gdi_last.elapsed() >= Duration::from_millis(66) {
                gdi_last = Instant::now();
                if let Some(pixels) =
                    capture_below_window_bgra(hwnd, x, y, width, height, &mut wallpaper)
                {
                    let hash = hash_bgra(&pixels, width, height);
                    if need_force || last_gdi_hash != Some(hash) {
                        last_gdi_hash = Some(hash);
                        shared.force_next.store(false, Ordering::Relaxed);
                        if let Some(frame) =
                            publish_bgra(width, height, &pixels, ring, &shared.frame_seq)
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
            let _ = cvar.wait_timeout(guard, Duration::from_millis(32)).unwrap();
            continue;
        } else {
            // The switch is off: Desktop Duplication sees the desktop because
            // this window is excluded, so the magnifier only costs frames.
            behind = None;
            mag_started_at = None;
        }

        if shared.dxgi_reset.swap(false, Ordering::Relaxed) {
            std::thread::sleep(Duration::from_millis(25));
            if let Some(cap) = capture.as_mut() {
                cap.desktop = None;
                cap.last_region = (0, 0, 0, 0);
                let _ = cap.attach();
            }
        }

        let mut published = false;
        if let Some(cap) = capture.as_mut() {
            published = sample_dxgi(&shared, cap, x, y, width, height, ring);
        }

        // If DXGI has not yielded a frame yet (e.g., static desktop after
        // reopen, or DXGI unavailable on hybrid GPU), seed immediately with GDI
        // BitBlt so the notch and clock never stall in solid fallback.
        let need_force = shared.force_next.load(Ordering::Relaxed);
        let need_seed = need_force
            || capture.as_ref().map(|c| c.desktop.is_none()).unwrap_or(true);
        let gdi_interval = if capture.is_none() {
            Duration::from_millis(66)
        } else {
            Duration::from_millis(32)
        };
        if !published && need_seed && (need_force || gdi_last.elapsed() >= gdi_interval) {
            gdi_last = Instant::now();
            if let Some(pixels) = capture_gdi_bgra(hwnd, x, y, width, height) {
                let hash = hash_bgra(&pixels, width, height);
                if need_force || last_gdi_hash != Some(hash) {
                    last_gdi_hash = Some(hash);
                    shared.force_next.store(false, Ordering::Relaxed);
                    if let Some(frame) = publish_bgra(width, height, &pixels, ring, &shared.frame_seq) {
                        *shared.frame.lock().unwrap() = Some(Arc::new(frame));
                    }
                } else {
                    shared.force_next.store(false, Ordering::Relaxed);
                }
            }
        }
        if capture.is_none() {
            let (lock, cvar) = &shared.wake;
            let guard = lock.lock().unwrap();
            let _ = cvar.wait_timeout(guard, Duration::from_millis(32)).unwrap();
        }
    }

    drop(behind);
    drop(capture);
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

#[derive(Default)]
struct WallpaperCache {
    path: String,
    checked_at: Option<Instant>,
    mon_rect: (i32, i32, u32, u32),
    bgra: Vec<u8>,
}

fn current_wallpaper_path() -> String {
    let mut buf = [0u16; 520];
    let ok = unsafe {
        SystemParametersInfoW(
            SPI_GETDESKWALLPAPER,
            buf.len() as u32,
            Some(buf.as_mut_ptr() as *mut c_void),
            Default::default(),
        )
    };
    if ok.is_err() {
        return String::new();
    }
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end])
}

fn monitor_rect_for(hwnd: HWND) -> (i32, i32, u32, u32) {
    unsafe {
        let mon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        if !mon.0.is_null() {
            let mut info = MONITORINFO {
                cbSize: std::mem::size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            if GetMonitorInfoW(mon, &mut info).as_bool() {
                let r = info.rcMonitor;
                return (
                    r.left,
                    r.top,
                    (r.right - r.left).max(1) as u32,
                    (r.bottom - r.top).max(1) as u32,
                );
            }
        }
    }
    (0, 0, 1920, 1080)
}

fn ensure_wallpaper_cache<'a>(cache: &'a mut WallpaperCache, mon_rect: (i32, i32, u32, u32)) -> &'a [u8] {
    let (_, _, mon_w, mon_h) = mon_rect;
    let should_check = cache
        .checked_at
        .map(|t| t.elapsed() >= Duration::from_secs(2))
        .unwrap_or(true);
    let path = if should_check {
        cache.checked_at = Some(Instant::now());
        current_wallpaper_path()
    } else {
        cache.path.clone()
    };

    if cache.bgra.len() == (mon_w as usize * mon_h as usize * 4) && cache.mon_rect == mon_rect && cache.path == path {
        return &cache.bgra;
    }

    cache.path = path.clone();
    cache.mon_rect = mon_rect;
    let total = (mon_w as usize).saturating_mul(mon_h as usize).saturating_mul(4);
    cache.bgra.resize(total, 0);

    if !path.is_empty() {
        if let Ok(reader) = image::ImageReader::open(&path) {
            if let Ok(img) = reader.decode() {
                let (iw, ih) = (img.width().max(1), img.height().max(1));
                let target_ratio = mon_w as f64 / mon_h as f64;
                let src_ratio = iw as f64 / ih as f64;
                let (crop_x, crop_y, crop_w, crop_h) = if src_ratio > target_ratio {
                    let cw = ((ih as f64 * target_ratio).round() as u32).clamp(1, iw);
                    ((iw - cw) / 2, 0, cw, ih)
                } else {
                    let ch = ((iw as f64 / target_ratio).round() as u32).clamp(1, ih);
                    (0, (ih - ch) / 2, iw, ch)
                };
                let cropped = img.crop_imm(crop_x, crop_y, crop_w, crop_h);
                let resized = cropped.resize_exact(
                    mon_w,
                    mon_h,
                    image::imageops::FilterType::Triangle,
                );
                let rgba = resized.to_rgba8();
                let src = rgba.as_raw();
                for i in 0..(mon_w as usize * mon_h as usize) {
                    let s = i * 4;
                    cache.bgra[s] = src[s + 2];
                    cache.bgra[s + 1] = src[s + 1];
                    cache.bgra[s + 2] = src[s];
                    cache.bgra[s + 3] = 255;
                }
                return &cache.bgra;
            }
        }
    }

    // Fallback to Windows desktop background color if no wallpaper image decodes.
    let sys_col = unsafe { GetSysColor(COLOR_DESKTOP) };
    let r = (sys_col & 0xff) as u8;
    let g = ((sys_col >> 8) & 0xff) as u8;
    let b = ((sys_col >> 16) & 0xff) as u8;
    for chunk in cache.bgra.chunks_exact_mut(4) {
        chunk[0] = b;
        chunk[1] = g;
        chunk[2] = r;
        chunk[3] = 255;
    }
    &cache.bgra
}

fn window_class_is_shell_or_skip(win: HWND) -> bool {
    let mut cls = [0u16; 64];
    let len = unsafe { GetClassNameW(win, &mut cls) } as usize;
    let class_name = String::from_utf16_lossy(&cls[..len]);
    if matches!(
        class_name.as_str(),
        "Progman"
            | "WorkerW"
            | "Shell_TrayWnd"
            | "Shell_SecondaryTrayWnd"
            | "Windows.UI.Core.CoreWindow"
            | "EdgeUiInputTopWndClass"
            | "SysShadow"
            | "TaskManagerWindow"
    ) {
        return true;
    }
    let mut title = [0u16; 64];
    let tlen = unsafe { GetWindowTextW(win, &mut title) } as usize;
    let title_str = String::from_utf16_lossy(&title[..tlen]);
    if title_str == "Piko Aura" {
        return true;
    }
    let ex = unsafe { GetWindowLongW(win, GWL_EXSTYLE) } as u32;
    let is_click_through_layered =
        (ex & WS_EX_LAYERED.0 != 0) && (ex & WS_EX_TRANSPARENT.0 != 0) && (ex & WS_EX_TOOLWINDOW.0 != 0);
    // Skip non-Piko click-through layered overlays (e.g. invisible HUD helpers);
    // keep Piko's visible Notch/Clock windows if they appear below in Z-order.
    if is_click_through_layered && !title_str.starts_with("Piko") {
        return true;
    }
    false
}

fn visible_window_rect(win: HWND) -> Option<RECT> {
    let mut rect = RECT::default();
    let dwm_ok = unsafe {
        DwmGetWindowAttribute(
            win,
            DWMWA_EXTENDED_FRAME_BOUNDS,
            &mut rect as *mut RECT as *mut c_void,
            std::mem::size_of::<RECT>() as u32,
        )
    };
    if dwm_ok.is_err() {
        unsafe {
            GetWindowRect(win, &mut rect).ok()?;
        }
    }
    if rect.right <= rect.left || rect.bottom <= rect.top {
        return None;
    }
    Some(rect)
}

/// Composites strictly the wallpaper + visible windows *below* `hwnd` in Win32
/// Z-order (`GW_HWNDNEXT`). Never captures `hwnd` itself (so no `WDA_EXCLUDEFROMCAPTURE`
/// hiding from Notch is needed) and never leaks windows sitting above `hwnd`.
fn capture_below_window_bgra(
    hwnd: HWND,
    x: u32,
    y: u32,
    width: u32,
    height: u32,
    wallpaper: &mut WallpaperCache,
) -> Option<Vec<u8>> {
    if width == 0 || height == 0 {
        return None;
    }
    let mon = monitor_rect_for(hwnd);
    let (mon_x, mon_y, mon_w, mon_h) = mon;
    let (origin_x, origin_y) = client_origin(hwnd);
    let src_x = origin_x.round() as i32 + x as i32;
    let src_y = origin_y.round() as i32 + y as i32;
    let cap_right = src_x + width as i32;
    let cap_bottom = src_y + height as i32;

    let wall = ensure_wallpaper_cache(wallpaper, mon);
    let mut pixels = vec![0u8; (width as usize).saturating_mul(height as usize).saturating_mul(4)];
    let wall_stride = mon_w as usize * 4;
    let dst_stride = width as usize * 4;
    for row in 0..height as usize {
        let sy = (src_y + row as i32 - mon_y).clamp(0, mon_h as i32 - 1) as usize;
        let dst_row = row * dst_stride;
        let sx_start = src_x - mon_x;
        let sx_end = sx_start + width as i32;
        if sx_start >= 0 && sx_end <= mon_w as i32 {
            let src_off = sy * wall_stride + sx_start as usize * 4;
            pixels[dst_row..dst_row + dst_stride].copy_from_slice(&wall[src_off..src_off + dst_stride]);
        } else {
            for col in 0..width as usize {
                let sx = (sx_start + col as i32).clamp(0, mon_w as i32 - 1) as usize;
                let s_off = sy * wall_stride + sx * 4;
                let d_off = dst_row + col * 4;
                pixels[d_off..d_off + 4].copy_from_slice(&wall[s_off..s_off + 4]);
            }
        }
    }

    // Walk windows strictly BELOW `hwnd` in Z-order.
    let mut below_windows: Vec<(HWND, RECT, i32, i32, i32, i32)> = Vec::new();
    unsafe {
        let mut cur = GetWindow(hwnd, GW_HWNDNEXT).unwrap_or_default();
        let mut steps = 0;
        while !cur.0.is_null() && steps < 256 {
            steps += 1;
            if IsWindowVisible(cur).as_bool() && !IsIconic(cur).as_bool() {
                let mut cloaked: u32 = 0;
                let _ = DwmGetWindowAttribute(
                    cur,
                    DWMWA_CLOAKED,
                    &mut cloaked as *mut u32 as *mut c_void,
                    std::mem::size_of::<u32>() as u32,
                );
                if cloaked == 0 && !window_class_is_shell_or_skip(cur) {
                    if let Some(rect) = visible_window_rect(cur) {
                        let il = rect.left.max(src_x);
                        let it = rect.top.max(src_y);
                        let ir = rect.right.min(cap_right);
                        let ib = rect.bottom.min(cap_bottom);
                        if ir > il && ib > it {
                            below_windows.push((cur, rect, il, it, ir, ib));
                        }
                    }
                }
            }
            cur = GetWindow(cur, GW_HWNDNEXT).unwrap_or_default();
        }
    }

    if below_windows.is_empty() {
        return Some(pixels);
    }

    // Paint windows strictly below `hwnd` bottom-to-top over the wallpaper base.
    let w = width as i32;
    let h = height as i32;
    unsafe {
        let screen_dc = GetDC(None);
        if screen_dc.0.is_null() {
            return Some(pixels);
        }
        let dst_dc = CreateCompatibleDC(Some(screen_dc));
        let win_dc = CreateCompatibleDC(Some(screen_dc));
        if dst_dc.0.is_null() || win_dc.0.is_null() {
            if !dst_dc.0.is_null() {
                let _ = DeleteDC(dst_dc);
            }
            if !win_dc.0.is_null() {
                let _ = DeleteDC(win_dc);
            }
            let _ = ReleaseDC(None, screen_dc);
            return Some(pixels);
        }
        let dst_bmp = CreateCompatibleBitmap(screen_dc, w, h);
        if dst_bmp.0.is_null() {
            let _ = DeleteDC(win_dc);
            let _ = DeleteDC(dst_dc);
            let _ = ReleaseDC(None, screen_dc);
            return Some(pixels);
        }
        let old_dst = SelectObject(dst_dc, dst_bmp.into());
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
        let _ = SetDIBits(
            Some(dst_dc),
            dst_bmp,
            0,
            height,
            pixels.as_ptr() as *const c_void,
            &info,
            DIB_RGB_COLORS,
        );

        for (win, w_rect, il, it, ir, ib) in below_windows.into_iter().rev() {
            let mut full_rect = RECT::default();
            if GetWindowRect(win, &mut full_rect).is_err() {
                full_rect = w_rect;
            }
            let ww = (full_rect.right - full_rect.left).max(1);
            let wh = (full_rect.bottom - full_rect.top).max(1);
            if ww > 4096 || wh > 4096 {
                continue;
            }
            let win_bmp = CreateCompatibleBitmap(screen_dc, ww, wh);
            if win_bmp.0.is_null() {
                continue;
            }
            let old_win = SelectObject(win_dc, win_bmp.into());
            let printed = PrintWindow(win, win_dc, PRINT_WINDOW_FLAGS(2)).as_bool()
                || PrintWindow(win, win_dc, PRINT_WINDOW_FLAGS(0)).as_bool();
            if printed {
                let _ = BitBlt(
                    dst_dc,
                    il - src_x,
                    it - src_y,
                    ir - il,
                    ib - it,
                    Some(win_dc),
                    il - full_rect.left,
                    it - full_rect.top,
                    SRCCOPY,
                );
            }
            let _ = SelectObject(win_dc, old_win);
            let _ = DeleteObject(win_bmp.into());
        }

        let rows = GetDIBits(
            dst_dc,
            dst_bmp,
            0,
            height,
            Some(pixels.as_mut_ptr() as *mut c_void),
            &mut info,
            DIB_RGB_COLORS,
        );
        let _ = SelectObject(dst_dc, old_dst);
        let _ = DeleteObject(dst_bmp.into());
        let _ = DeleteDC(win_dc);
        let _ = DeleteDC(dst_dc);
        let _ = ReleaseDC(None, screen_dc);
        if rows > 0 {
            Some(pixels)
        } else {
            None
        }
    }
}

/// Immediate GDI screen capture behind an excluded window, used when DXGI has
/// not emitted a frame yet (static desktop) or on adapters without duplication.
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
                    // The magnifier hands back a tight buffer, so rows land at
                    // `row_bytes` here rather than at a padded stride.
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
thread_local! {
    static SAMPLE: RefCell<(Vec<u8>, u32)> = RefCell::new((Vec::new(), 0));
}

/// Sanity ceiling for a single magnifier frame. The notch is a strip along the
/// top of the screen; anything larger than this is a corrupt header rather
/// than a real rectangle.
const MAX_SAMPLE_BYTES: usize = 64 * 1024 * 1024;

/// Desktop pixels for the on state of "show in screen capture".
///
/// Desktop Duplication photographs every window, so while the notch is allowed
/// into screenshots it would hand the glass a picture of the notch itself and
/// the lens would then refract its own previous frame forever. The magnifier is
/// the one capture path that can leave a single window out of the picture
/// (`MagSetWindowFilterList`, `MW_FILTERMODE_EXCLUDE`), which keeps the
/// backdrop live without taking the notch out of the user's screenshots.
struct BehindSampler {
    /// Created, pumped and destroyed entirely on the capture thread.
    mag: HWND,
    /// Client rectangle the magnifier covers, in device pixels.
    window: (i32, i32, i32, i32),
    /// Screen rectangle the magnifier samples. Always the same size as
    /// `window`, so the two stay pixel for pixel identical.
    source: (i32, i32, i32, i32),
    /// Last frame `sample` handed out, so each one is published exactly once.
    seen: u32,
}

impl BehindSampler {
    fn new(parent: HWND, x: u32, y: u32, width: u32, height: u32) -> Result<Self, String> {
        unsafe {
            // Paired with the MagUninitialize in `Drop`. Every branch below
            // tears down what it built before returning.
            if !MagInitialize().as_bool() {
                return Err("MagInitialize failed".into());
            }
            let mag = match create_magnifier(parent, x, y, width, height) {
                Ok(mag) => mag,
                Err(error) => {
                    let _ = MagUninitialize();
                    return Err(error);
                }
            };
            // Drop whatever the previous sampler left behind: the panel has
            // been closed since, so that frame is not the desktop behind the
            // notch any more.
            SAMPLE.with(|sample| {
                let mut sample = sample.borrow_mut();
                sample.0.clear();
                sample.1 = 0;
            });
            let mut sampler = Self {
                mag,
                window: (0, 0, 0, 0),
                source: (0, 0, 0, 0),
                seen: 0,
            };
            if let Err(error) = sampler.place(parent, x, y, width, height) {
                drop(sampler);
                return Err(error);
            }
            Ok(sampler)
        }
    }

    /// Moves the magnifier and its source rectangle together so they stay the
    /// same size. Any scale at all would show as a doubled or blurred strip
    /// wherever the page lets the magnifier through.
    fn place(&mut self, parent: HWND, x: u32, y: u32, width: u32, height: u32) -> Result<(), String> {
        let window = (x as i32, y as i32, width as i32, height as i32);
        let (origin_x, origin_y) = client_origin(parent);
        let left = origin_x.round() as i32 + window.0;
        let top = origin_y.round() as i32 + window.1;
        let source = (left, top, left + window.2, top + window.3);
        unsafe {
            if self.window != window {
                SetWindowPos(
                    self.mag,
                    None,
                    window.0,
                    window.1,
                    window.2,
                    window.3,
                    SWP_NOZORDER | SWP_NOACTIVATE,
                )
                .map_err(|error| error.to_string())?;
                self.window = window;
            }
            if self.source != source {
                let rect = RECT {
                    left: source.0,
                    top: source.1,
                    right: source.2,
                    bottom: source.3,
                };
                if !MagSetWindowSource(self.mag, rect).as_bool() {
                    return Err("magnifier cannot sample that rectangle".into());
                }
                self.source = source;
            }
        }
        Ok(())
    }

    /// The newest desktop frame behind the notch, or `None` when nothing has
    /// arrived since the previous call. Never blocks: `run` paces itself.
    fn sample(
        &mut self,
        parent: HWND,
        x: u32,
        y: u32,
        width: u32,
        height: u32,
    ) -> Result<Option<Vec<u8>>, String> {
        self.place(parent, x, y, width, height)?;
        unsafe {
            // The magnifier lives on this thread and has no message loop of its
            // own. Without this pump its window procedure never runs, and the
            // scaling callback with it — the glass would simply never update.
            pump_magnifier(self.mag);
            let _ = InvalidateRect(Some(self.mag), None, false);
            let _ = UpdateWindow(self.mag);
            pump_magnifier(self.mag);
        }
        let seq = SAMPLE.with(|sample| sample.borrow().1);
        if seq == self.seen {
            return Ok(None);
        }
        let pixels = SAMPLE.with(|sample| sample.borrow().0.clone());
        if pixels.is_empty() {
            return Ok(None);
        }
        self.seen = seq;
        Ok(Some(pixels))
    }
}

impl Drop for BehindSampler {
    fn drop(&mut self) {
        unsafe {
            // DestroyWindow has to run on the thread that created the window,
            // and MagUninitialize pairs the MagInitialize in `new`.
            let _ = DestroyWindow(self.mag);
            let _ = MagUninitialize();
        }
    }
}

/// Creates the magnifier over the capture rectangle and wires it up: the notch
/// is filtered out of its capture, the transform is identity, and every frame
/// goes through `sample_scaling`.
fn create_magnifier(parent: HWND, x: u32, y: u32, width: u32, height: u32) -> Result<HWND, String> {
    unsafe {
        let mag = CreateWindowExW(
            // A tool window never appears in Alt-Tab, the transparent style
            // lets the pointer fall through, and no-activate keeps it from
            // ever taking focus away from the page.
            WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT,
            WC_MAGNIFIER,
            w!(""),
            WS_CHILD | WS_VISIBLE,
            x as i32,
            y as i32,
            width as i32,
            height as i32,
            Some(parent),
            None,
            None,
            None,
        )
        .map_err(|error| format!("magnifier window: {error}"))?;

        // Bottom of the parent's child list, so the webview paints over it.
        // The only pixels it can show through are the ones where the page is
        // transparent, and there it is painting an identical copy of the
        // desktop that sits behind the notch anyway.
        let _ = SetWindowPos(
            mag,
            Some(HWND_BOTTOM),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        );

        // The whole reason this exists: read the screen with this window left
        // out of the picture, so the backdrop stays live while the notch stays
        // in the user's screenshots and recordings.
        let mut exclude = [parent];
        if !MagSetWindowFilterList(mag, MW_FILTERMODE_EXCLUDE, 1, exclude.as_mut_ptr()).as_bool() {
            let _ = DestroyWindow(mag);
            return Err("magnifier refused to filter the notch out of its capture".into());
        }

        let mut identity = MAGTRANSFORM::default();
        identity.v = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
        let _ = MagSetWindowTransform(mag, &mut identity);

        if !MagSetImageScalingCallback(mag, Some(sample_scaling)).as_bool() {
            let _ = DestroyWindow(mag);
            return Err("magnifier rejected the frame callback".into());
        }
        Ok(mag)
    }
}

/// Drains this thread's queue. The magnifier has no message loop of its own,
/// so nothing about it runs until its messages are pulled.
unsafe fn pump_magnifier(hwnd: HWND) {
    let mut msg = MSG::default();
    while PeekMessageW(&mut msg, Some(hwnd), 0, 0, PM_REMOVE).as_bool() {
        let _ = TranslateMessage(&msg);
        let _ = DispatchMessageW(&msg);
    }
}

/// Keeps the frame for the glass and hands the window back the same pixels so
/// it paints what it just read.
///
/// Returning `TRUE` means "I filled `destdata`", which is why the source is
/// mirrored into the destination as well: otherwise the window would paint
/// whatever happened to sit in that buffer, exactly where the page lets the
/// magnifier show through.
unsafe extern "system" fn sample_scaling(
    _hwnd: HWND,
    srcdata: *mut c_void,
    srcheader: MAGIMAGEHEADER,
    destdata: *mut c_void,
    destheader: MAGIMAGEHEADER,
    _unclipped: RECT,
    _clipped: RECT,
    _dirty: HRGN,
) -> BOOL {
    let src_row = srcheader.width as usize * 4;
    let dst_row = destheader.width as usize * 4;
    let sane = !srcdata.is_null()
        && !destdata.is_null()
        && srcheader.width > 0
        && srcheader.height > 0
        && destheader.width > 0
        && destheader.height > 0
        && srcheader.stride as usize >= src_row
        && destheader.stride as usize >= dst_row;
    if !sane {
        // Hand the decision back to the magnifier rather than paint a buffer
        // we refused to fill.
        return BOOL(0);
    }
    let byte_len = match src_row.checked_mul(srcheader.height as usize) {
        Some(total) if total > 0 => total,
        _ => return BOOL(0),
    };

    // Keep the frame only in the byte order the WebGL shader expects; every
    // other format is still mirrored so the window itself paints correctly.
    if srcheader.format == GUID_WICPixelFormat32bppBGRA && byte_len <= MAX_SAMPLE_BYTES {
        SAMPLE.with(|sample| {
            let mut sample = sample.borrow_mut();
            let (buffer, seq) = &mut *sample;
            if buffer.len() != byte_len {
                buffer.resize(byte_len, 0);
            }
            let src = srcdata as *const u8;
            let stride = srcheader.stride as usize;
            for line in 0..srcheader.height as usize {
                std::ptr::copy_nonoverlapping(
                    src.add(line * stride),
                    buffer.as_mut_ptr().add(line * src_row),
                    src_row,
                );
            }
            *seq = seq.wrapping_add(1);
        });
    }

    mirror_bgra(srcdata as *const u8, &srcheader, destdata as *mut u8, &destheader);
    BOOL(1)
}

/// Copies the source image into the magnifier's destination buffer, nearest
/// neighbour when the two differ in size. They are the same rectangle in
/// practice, so this is a straight row copy.
unsafe fn mirror_bgra(src: *const u8, src_header: &MAGIMAGEHEADER, dst: *mut u8, dst_header: &MAGIMAGEHEADER) {
    if src_header.width == dst_header.width && src_header.height == dst_header.height {
        let row = src_header.width as usize * 4;
        for line in 0..src_header.height as usize {
            std::ptr::copy_nonoverlapping(
                src.add(line * src_header.stride as usize),
                dst.add(line * dst_header.stride as usize),
                row,
            );
        }
        return;
    }
    for line in 0..dst_header.height as usize {
        let src_line = line * src_header.height as usize / dst_header.height as usize;
        for column in 0..dst_header.width as usize {
            let src_column = column * src_header.width as usize / dst_header.width as usize;
            std::ptr::copy_nonoverlapping(
                src.add(src_line * src_header.stride as usize + src_column * 4),
                dst.add(line * dst_header.stride as usize + column * 4),
                4,
            );
        }
    }
}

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
