//! Reading the Windows notification centre.
//!
//! Windows only hands the user's notification history to a packaged app that
//! declares the `userNotificationListener` capability. Piko is a plain desktop
//! binary, so on a normal install `RequestAccessAsync` answers "denied" and
//! there is nothing to read — this module says so plainly instead of returning
//! an empty list that looks like a broken feature. The ring keeps Piko's own
//! notes (low battery, timer) either way.

use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Serialize, Clone)]
pub struct SystemNote {
    pub id: String,
    pub app: String,
    pub title: String,
    pub body: String,
    pub at: u64,
    /// The app's own mark, as a data URL: Windows already has the icon its
    /// toast wears, so the notch shows WhatsApp's, Discord's, and so on.
    pub icon: Option<String>,
    /// The app's package id ("WhatsApp.Desktop_...!App"): it still names the
    /// app when the display name is blank, localized or just an id.
    pub aumid: String,
}

/// Icons are the same bytes every poll: read once per app, remembered for the
/// life of the process (a rejected read is remembered too, so it is not tried
/// again every nine seconds).
fn icon_cache() -> &'static Mutex<HashMap<String, Option<String>>> {
    static CACHE: OnceLock<Mutex<HashMap<String, Option<String>>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Serialize)]
pub struct SystemFeed {
    pub available: bool,
    pub status: String,
    pub items: Vec<SystemNote>,
}

/// 0 = not asked yet, 1 = allowed, 2 = denied, 3 = unspecified.
static ACCESS: AtomicU8 = AtomicU8::new(0);

pub fn read(limit: usize) -> SystemFeed {
    // WinRT wants COM on the calling thread; the command thread is a pool
    // thread we do not own, so the whole read runs on one of our own.
    std::thread::spawn(move || read_inner(limit))
        .join()
        .unwrap_or_else(|_| SystemFeed {
            available: false,
            status: "listener-failed".into(),
            items: Vec::new(),
        })
}

fn unavailable(status: &str) -> SystemFeed {
    SystemFeed {
        available: false,
        status: status.into(),
        items: Vec::new(),
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

/// Windows FILETIME (100-ns ticks since 1601) to unix milliseconds.
fn filetime_to_ms(ticks: i64) -> u64 {
    const EPOCH_DIFF_100NS: i64 = 11_644_473_600 * 10_000_000;
    if ticks <= EPOCH_DIFF_100NS {
        return 0;
    }
    ((ticks - EPOCH_DIFF_100NS) / 10_000) as u64
}

/// The toast's own app icon, read once per app name and kept as a data URL.
/// A 512 KiB ceiling keeps a drawing from taking the feed with it; only PNG and
/// JPEG are passed on, since a webview cannot paint the rest from a data URL.
#[cfg(windows)]
fn app_icon(app_info: &windows::ApplicationModel::AppInfo, app: &str) -> Option<String> {
    use base64::Engine;
    use windows::Foundation::Size;
    use windows::Storage::Streams::DataReader;

    let key = if app.trim().is_empty() {
        return None;
    } else {
        app.trim().to_lowercase()
    };
    if let Ok(cache) = icon_cache().lock() {
        if let Some(cached) = cache.get(&key) {
            return cached.clone();
        }
    }

    let icon = (|| -> Option<String> {
        let display = app_info.DisplayInfo().ok()?;
        // The size the toast's own header asks Windows for.
        let logo = display
            .GetLogo(Size {
                Width: 64.0,
                Height: 64.0,
            })
            .ok()?;
        let stream = logo.OpenReadAsync().ok()?.join().ok()?;
        let size = stream.Size().ok()? as usize;
        if size == 0 || size > 512 * 1024 {
            return None;
        }
        let input = stream.GetInputStreamAt(0).ok()?;
        let reader = DataReader::CreateDataReader(&input).ok()?;
        reader.LoadAsync(size as u32).ok()?.join().ok()?;
        let mut bytes = vec![0u8; size];
        reader.ReadBytes(&mut bytes).ok()?;
        let mime = if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
            "image/png"
        } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
            "image/jpeg"
        } else {
            return None;
        };
        Some(format!(
            "data:{mime};base64,{}",
            base64::engine::general_purpose::STANDARD.encode(&bytes)
        ))
    })();

    if let Ok(mut cache) = icon_cache().lock() {
        cache.insert(key, icon.clone());
    }
    icon
}

#[cfg(windows)]
fn read_inner(limit: usize) -> SystemFeed {
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};

    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let feed = read_uninit(limit);
        CoUninitialize();
        feed
    }
}

#[cfg(windows)]
fn read_uninit(limit: usize) -> SystemFeed {
    use windows::UI::Notifications::Management::{
        UserNotificationListener, UserNotificationListenerAccessStatus,
    };
    use windows::UI::Notifications::{
        KnownNotificationBindings, NotificationBinding, NotificationKinds,
    };

    // A toast can carry more than two text elements (sender, message, extra
    // line), and the first element is not always a title. Keep every line the
    // app actually wrote, so the notch can show the message itself instead of
    // only the generic heading Windows shows above it.
    fn texts_into(binding: &NotificationBinding, lines: &mut Vec<String>) {
        let Ok(texts) = binding.GetTextElements() else {
            return;
        };
        for text in texts {
            let Ok(value) = text.Text() else {
                continue;
            };
            let value = value.to_string();
            let value = value.trim();
            if value.is_empty() || lines.iter().any(|line| line == value) {
                continue;
            }
            lines.push(value.to_string());
        }
    }

    fn status_name(status: UserNotificationListenerAccessStatus) -> &'static str {
        match status.0 {
            1 => "allowed",
            2 => "denied",
            _ => "unspecified",
        }
    }

    let listener = match UserNotificationListener::Current() {
        Ok(listener) => listener,
        Err(_) => return unavailable("no-listener"),
    };

    let cached = ACCESS.load(Ordering::Relaxed);
    let status = if cached == 0 {
        let asked = listener
            .RequestAccessAsync()
            .and_then(|operation| operation.join())
            .unwrap_or(UserNotificationListenerAccessStatus(0));
        let code = if asked.0 == 1 {
            1
        } else if asked.0 == 2 {
            2
        } else {
            3
        };
        ACCESS.store(code, Ordering::Relaxed);
        asked
    } else if cached == 1 {
        UserNotificationListenerAccessStatus(1)
    } else {
        UserNotificationListenerAccessStatus(if cached == 2 { 2 } else { 0 })
    };

    if status.0 != 1 {
        return unavailable(status_name(status));
    }

    let Ok(list) = listener
        .GetNotificationsAsync(NotificationKinds::Toast)
        .and_then(|operation| operation.join())
    else {
        return unavailable("read-failed");
    };

    let mut items: Vec<SystemNote> = Vec::new();
    let size = list.Size().unwrap_or(0);
    // Newest last in the WinRT list; walk backwards for the freshest few.
    for index in (0..size).rev() {
        if items.len() >= limit.max(1) {
            break;
        }
        let Ok(note) = list.GetAt(index) else {
            continue;
        };
        let raw_id = note.Id().map(|value| value.to_string()).unwrap_or_default();
        let app_info = note.AppInfo().ok();
        let app = app_info
            .as_ref()
            .and_then(|info| info.DisplayInfo().ok())
            .and_then(|display| display.DisplayName().ok())
            .map(|name| name.to_string())
            .unwrap_or_default();
        let icon = app_info
            .as_ref()
            .and_then(|info| app_icon(info, &app));
        let aumid = app_info
            .as_ref()
            .and_then(|info| info.AppUserModelId().ok())
            .map(|id| id.to_string())
            .unwrap_or_default();
        let at = note
            .CreationTime()
            .map(|when| filetime_to_ms(when.UniversalTime))
            .unwrap_or_else(|_| now_ms());

        let mut lines: Vec<String> = Vec::new();
        if let Ok(notification) = note.Notification() {
            if let Ok(visual) = notification.Visual() {
                if let Ok(binding) = KnownNotificationBindings::ToastGeneric()
                    .and_then(|kind| visual.GetBinding(&kind))
                {
                    texts_into(&binding, &mut lines);
                }
                // Not every app fills the generic toast template; the first
                // binding it did fill is still better than an empty row.
                if lines.is_empty() {
                    if let Ok(bindings) = visual.Bindings() {
                        if bindings.Size().unwrap_or(0) > 0 {
                            if let Ok(binding) = bindings.GetAt(0) {
                                texts_into(&binding, &mut lines);
                            }
                        }
                    }
                }
            }
        }
        if lines.is_empty() {
            continue;
        }
        let title = lines.remove(0);
        let body = lines.join(" · ");
        // Windows hands every toast an id, but some apps leave it 0: keying on
        // that made every one of their notes look like the same one. Fall back
        // to what it says and when.
        let id = if raw_id.is_empty() || raw_id == "0" {
            format!("{at}:{app}:{title}:{body}")
        } else {
            raw_id
        };
        items.push(SystemNote {
            id,
            app,
            title,
            body,
            at,
            icon,
            aumid,
        });
    }

    items.reverse();
    SystemFeed {
        available: true,
        status: "allowed".into(),
        items,
    }
}

#[cfg(not(windows))]
fn read_inner(_limit: usize) -> SystemFeed {
    unavailable("unsupported")
}
