use base64::Engine as _;
use image::RgbaImage;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::Duration;
use windows::Win32::Foundation::POINT;
use windows::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
    ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS, SRCCOPY,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYBD_EVENT_FLAGS,
    KEYEVENTF_KEYUP, KEYEVENTF_UNICODE, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP,
    MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP,
    MOUSEEVENTF_WHEEL, MOUSEINPUT, MOUSE_EVENT_FLAGS, VIRTUAL_KEY, VK_BACK, VK_CONTROL,
    VK_DOWN, VK_ESCAPE, VK_LEFT, VK_MENU, VK_RETURN, VK_RIGHT, VK_SHIFT, VK_SPACE, VK_TAB, VK_UP,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorPos, GetSystemMetrics, SetCursorPos, SM_CXSCREEN, SM_CYSCREEN,
};

static CANCEL_REQUESTED: AtomicBool = AtomicBool::new(false);

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ScreenSnapshot {
    pub image_base64: String,
    pub width: u32,
    pub height: u32,
    pub scale_factor: f64,
}

#[allow(dead_code)]
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct AgentAction {
    pub action_type: String, // "click", "double_click", "right_click", "type", "key", "scroll", "move"
    pub x: Option<i32>,
    pub y: Option<i32>,
    pub text: Option<String>,
    pub key: Option<String>,
    pub delta: Option<i32>,
    pub label: Option<String>,
}

pub fn reset_cancel() {
    CANCEL_REQUESTED.store(false, Ordering::SeqCst);
}

pub fn request_cancel() {
    CANCEL_REQUESTED.store(true, Ordering::SeqCst);
}

pub fn is_canceled() -> bool {
    CANCEL_REQUESTED.load(Ordering::SeqCst)
}

/// Captures the full primary screen into a JPEG Base64 string for Vision AI processing.
pub fn capture_screen_snapshot(scale_factor: f64) -> Result<ScreenSnapshot, String> {
    let width = unsafe { GetSystemMetrics(SM_CXSCREEN) };
    let height = unsafe { GetSystemMetrics(SM_CYSCREEN) };
    if width <= 0 || height <= 0 {
        return Err("Could not read the screen size.".into());
    }

    let screen_dc = unsafe { GetDC(None) };
    if screen_dc.is_invalid() {
        return Err("Could not open the screen context.".into());
    }

    let mem_dc = unsafe { CreateCompatibleDC(Some(screen_dc)) };
    let bitmap = unsafe { CreateCompatibleBitmap(screen_dc, width, height) };
    if bitmap.is_invalid() {
        unsafe {
            let _ = ReleaseDC(None, screen_dc);
        }
        return Err("Could not create the screen bitmap.".into());
    }

    let prev_obj = unsafe { SelectObject(mem_dc, bitmap.into()) };
    let copied = unsafe { BitBlt(mem_dc, 0, 0, width, height, Some(screen_dc), 0, 0, SRCCOPY) };

    let mut info = BITMAPINFO::default();
    info.bmiHeader = BITMAPINFOHEADER {
        biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
        biWidth: width,
        biHeight: -height, // top-down
        biPlanes: 1,
        biBitCount: 32,
        biCompression: 0,
        ..Default::default()
    };

    let mut pixels = vec![0u8; (width as usize) * (height as usize) * 4];
    let lines = unsafe {
        GetDIBits(
            mem_dc,
            bitmap,
            0,
            height as u32,
            Some(pixels.as_mut_ptr() as *mut std::ffi::c_void),
            &mut info,
            DIB_RGB_COLORS,
        )
    };

    unsafe {
        SelectObject(mem_dc, prev_obj);
        let _ = DeleteObject(bitmap.into());
        let _ = DeleteDC(mem_dc);
        let _ = ReleaseDC(None, screen_dc);
    }

    if copied.is_err() || lines == 0 {
        return Err("Could not copy the screen buffer.".into());
    }

    // Convert BGRA -> RGBA
    for pixel in pixels.chunks_exact_mut(4) {
        pixel.swap(0, 2);
        pixel[3] = 255;
    }

    let raw_img = RgbaImage::from_raw(width as u32, height as u32, pixels)
        .ok_or_else(|| "The image buffer format is invalid.".to_string())?;

    // Downscale to max 1280px width to save tokens, bandwidth, and latency.
    // At 1280px with 75% quality, vision AI models consume ~75% fewer tokens (~258 tokens vs ~1000+)
    // while keeping UI labels, buttons, and text crisp and accurate.
    let rgb_img = if width > 1280 {
        let target_w = 1280;
        let target_h = (height as f64 * (1280.0 / width as f64)).round() as u32;
        let resized = image::imageops::resize(
            &raw_img,
            target_w,
            target_h,
            image::imageops::FilterType::Triangle,
        );
        image::DynamicImage::ImageRgba8(resized).to_rgb8()
    } else {
        image::DynamicImage::ImageRgba8(raw_img).to_rgb8()
    };

    let mut jpg_bytes = std::io::Cursor::new(Vec::new());
    let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpg_bytes, 75);
    encoder
        .encode_image(&rgb_img)
        .map_err(|e| format!("Could not compress the screen image: {e}"))?;

    let base64_str = base64::engine::general_purpose::STANDARD.encode(jpg_bytes.into_inner());

    Ok(ScreenSnapshot {
        image_base64: format!("data:image/jpeg;base64,{base64_str}"),
        width: width as u32,
        height: height as u32,
        scale_factor: if scale_factor > 0.0 { scale_factor } else { 1.0 },
    })
}

/// Smoothly moves cursor to target (x, y) to look human and trigger UI hover states reliably.
pub fn smooth_move(target_x: i32, target_y: i32, steps: usize) -> Result<(), String> {
    let mut pt = POINT::default();
    unsafe {
        let _ = GetCursorPos(&mut pt);
    }
    let start_x = pt.x;
    let start_y = pt.y;

    if steps <= 1 {
        unsafe {
            let _ = SetCursorPos(target_x, target_y);
        }
        return Ok(());
    }

    for i in 1..=steps {
        if is_canceled() {
            return Err("Action cancelled by the user.".into());
        }
        let t = i as f64 / steps as f64;
        // Ease-in-out cubic curve
        let ease = if t < 0.5 {
            4.0 * t * t * t
        } else {
            1.0 - (-2.0 * t + 2.0).powi(3) / 2.0
        };
        let current_x = (start_x as f64 + (target_x - start_x) as f64 * ease).round() as i32;
        let current_y = (start_y as f64 + (target_y - start_y) as f64 * ease).round() as i32;
        unsafe {
            let _ = SetCursorPos(current_x, current_y);
        }
        thread::sleep(Duration::from_millis(6));
    }

    unsafe {
        let _ = SetCursorPos(target_x, target_y);
    }
    Ok(())
}

/// Executes mouse click at current cursor position or specific (x, y).
pub fn mouse_click(x: i32, y: i32, button: &str, double_click: bool) -> Result<(), String> {
    if is_canceled() {
        return Err("Action cancelled by the user.".into());
    }

    smooth_move(x, y, 12)?;
    thread::sleep(Duration::from_millis(40));

    let (down_flag, up_flag) = match button.to_lowercase().as_str() {
        "right" => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
        "middle" => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
        _ => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
    };

    let send_click = |flag_down: MOUSE_EVENT_FLAGS, flag_up: MOUSE_EVENT_FLAGS| {
        let down_input = INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dwFlags: flag_down,
                    ..Default::default()
                },
            },
        };
        let up_input = INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dwFlags: flag_up,
                    ..Default::default()
                },
            },
        };
        unsafe {
            SendInput(&[down_input], std::mem::size_of::<INPUT>() as i32);
            thread::sleep(Duration::from_millis(35));
            SendInput(&[up_input], std::mem::size_of::<INPUT>() as i32);
        }
    };

    send_click(down_flag, up_flag);

    if double_click {
        thread::sleep(Duration::from_millis(80));
        send_click(down_flag, up_flag);
    }

    Ok(())
}

/// Simulates typing text using universal Unicode keystrokes.
pub fn type_text(text: &str) -> Result<(), String> {
    if is_canceled() {
        return Err("Action cancelled by the user.".into());
    }

    for ch in text.chars() {
        if is_canceled() {
            return Err("Action cancelled by the user.".into());
        }

        if ch == '\n' {
            press_key("enter")?;
            continue;
        }

        let mut utf16_buf = [0u16; 2];
        let encoded = ch.encode_utf16(&mut utf16_buf);

        for &code_unit in encoded.iter() {
            let down = INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: VIRTUAL_KEY(0),
                        wScan: code_unit,
                        dwFlags: KEYEVENTF_UNICODE,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            };
            let up = INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: VIRTUAL_KEY(0),
                        wScan: code_unit,
                        dwFlags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            };
            unsafe {
                SendInput(&[down], std::mem::size_of::<INPUT>() as i32);
                thread::sleep(Duration::from_millis(15));
                SendInput(&[up], std::mem::size_of::<INPUT>() as i32);
                thread::sleep(Duration::from_millis(10));
            }
        }
    }

    Ok(())
}

/// Simulates pressing a special key or shortcut.
pub fn press_key(key: &str) -> Result<(), String> {
    if is_canceled() {
        return Err("Action cancelled by the user.".into());
    }

    let normalized = key.trim().to_lowercase();

    // Check for combinations like ctrl+a, ctrl+c, ctrl+v
    if normalized.contains('+') {
        let parts: Vec<&str> = normalized.split('+').map(|s| s.trim()).collect();
        let mut modifiers: Vec<VIRTUAL_KEY> = Vec::new();
        let mut main_key: Option<VIRTUAL_KEY> = None;

        for part in parts {
            match part {
                "ctrl" | "control" => modifiers.push(VK_CONTROL),
                "shift" => modifiers.push(VK_SHIFT),
                "alt" => modifiers.push(VK_MENU),
                "a" => main_key = Some(VIRTUAL_KEY(0x41)),
                "c" => main_key = Some(VIRTUAL_KEY(0x43)),
                "v" => main_key = Some(VIRTUAL_KEY(0x56)),
                "x" => main_key = Some(VIRTUAL_KEY(0x58)),
                "z" => main_key = Some(VIRTUAL_KEY(0x5A)),
                "y" => main_key = Some(VIRTUAL_KEY(0x59)),
                _ => {}
            }
        }

        if let Some(vk) = main_key {
            // Key down for modifiers
            for &m in &modifiers {
                send_vk(m, false);
            }
            thread::sleep(Duration::from_millis(25));
            // Key down & up for main
            send_vk(vk, false);
            thread::sleep(Duration::from_millis(30));
            send_vk(vk, true);
            thread::sleep(Duration::from_millis(25));
            // Key up for modifiers in reverse
            for &m in modifiers.iter().rev() {
                send_vk(m, true);
            }
            return Ok(());
        }
    }

    let vk = match normalized.as_str() {
        "enter" | "return" => VK_RETURN,
        "tab" => VK_TAB,
        "escape" | "esc" => VK_ESCAPE,
        "backspace" | "back" => VK_BACK,
        "space" => VK_SPACE,
        "up" | "arrowup" => VK_UP,
        "down" | "arrowdown" => VK_DOWN,
        "left" | "arrowleft" => VK_LEFT,
        "right" | "arrowright" => VK_RIGHT,
        _ => return Err(format!("Unknown key: {key}")),
    };

    send_vk(vk, false);
    thread::sleep(Duration::from_millis(35));
    send_vk(vk, true);
    Ok(())
}

fn send_vk(vk: VIRTUAL_KEY, up: bool) {
    let mut flags = KEYBD_EVENT_FLAGS(0);
    if up {
        flags |= KEYEVENTF_KEYUP;
    }
    let input = INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: 0,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    unsafe {
        SendInput(&[input], std::mem::size_of::<INPUT>() as i32);
    }
}

/// Simulates mouse wheel scroll.
pub fn mouse_scroll(delta: i32) -> Result<(), String> {
    if is_canceled() {
        return Err("Action cancelled by the user.".into());
    }

    let input = INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                mouseData: delta as u32,
                dwFlags: MOUSEEVENTF_WHEEL,
                ..Default::default()
            },
        },
    };
    unsafe {
        SendInput(&[input], std::mem::size_of::<INPUT>() as i32);
    }
    Ok(())
}
