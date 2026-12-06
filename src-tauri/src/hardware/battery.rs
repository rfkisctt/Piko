use serde::Serialize;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use windows::Win32::Networking::WinInet::{InternetGetConnectedState, INTERNET_CONNECTION};
use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatteryInfo {
    pub percent: i32,
    pub charging: bool,
    pub online: bool,
}

impl Default for BatteryInfo {
    fn default() -> Self {
        Self {
            percent: -1,
            charging: false,
            online: true,
        }
    }
}

#[derive(Clone)]
pub struct BatteryHandle {
    latest: Arc<Mutex<BatteryInfo>>,
}

impl BatteryHandle {
    pub fn latest(&self) -> BatteryInfo {
        self.latest.lock().map(|v| v.clone()).unwrap_or_default()
    }
}

fn read() -> BatteryInfo {
    let mut status = SYSTEM_POWER_STATUS::default();
    if unsafe { GetSystemPowerStatus(&mut status) }.is_err() {
        return BatteryInfo::default();
    }

    let percent = if status.BatteryLifePercent == 255 {
        -1
    } else {
        i32::from(status.BatteryLifePercent)
    };
    let mut flags = unsafe { std::mem::zeroed::<INTERNET_CONNECTION>() };
    let online = unsafe { InternetGetConnectedState(&mut flags, None) }.is_ok();

    BatteryInfo {
        percent,
        charging: status.ACLineStatus == 1,
        online,
    }
}

pub fn start(app: AppHandle) -> BatteryHandle {
    let latest = Arc::new(Mutex::new(read()));
    let handle = BatteryHandle {
        latest: latest.clone(),
    };

    thread::spawn(move || {
        let mut previous: Option<BatteryInfo> = None;
        loop {
            let info = read();
            {
                if let Ok(mut guard) = latest.lock() {
                    *guard = info.clone();
                }
            }
            let changed = previous
                .as_ref()
                .map(|old| {
                    old.percent != info.percent
                        || old.charging != info.charging
                        || old.online != info.online
                })
                .unwrap_or(true);
            if changed {
                let _ = app.emit("piko://battery", &info);
                previous = Some(info);
            }
            thread::sleep(Duration::from_secs(2));
        }
    });

    handle
}
