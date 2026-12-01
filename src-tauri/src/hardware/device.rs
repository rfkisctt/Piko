//! Connected Bluetooth audio devices and their battery level.
//!
//! Windows stores the battery a Bluetooth device reports in the devnode property
//! `{104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2`. There is no friendly public API,
//! so Piko reads it through the Configuration Manager. Everything runs on the
//! local machine and costs one small enumeration every few seconds.

use serde::Serialize;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    pub connected: bool,
    pub name: String,
    pub percent: i32,
}

#[derive(Clone)]
pub struct DeviceHandle {
    latest: Arc<Mutex<DeviceInfo>>,
}

impl DeviceHandle {
    pub fn latest(&self) -> DeviceInfo {
        self.latest.lock().map(|v| v.clone()).unwrap_or_default()
    }
}

#[repr(C)]
struct DevPropGuid {
    data1: u32,
    data2: u16,
    data3: u16,
    data4: [u8; 8],
}

#[repr(C)]
struct DevPropKey {
    fmtid: DevPropGuid,
    pid: u32,
}

const BATTERY_KEY: DevPropKey = DevPropKey {
    fmtid: DevPropGuid {
        data1: 0x104E_A319,
        data2: 0x6EE2,
        data3: 0x4701,
        data4: [0xBD, 0x47, 0x8D, 0xDB, 0xF4, 0x25, 0xBB, 0xE5],
    },
    pid: 2,
};

const FRIENDLY_NAME_KEY: DevPropKey = DevPropKey {
    fmtid: DevPropGuid {
        data1: 0xA45C_254E,
        data2: 0xDF1C,
        data3: 0x4EFD,
        data4: [0x80, 0x20, 0x67, 0xD1, 0x46, 0xA8, 0x50, 0xE0],
    },
    pid: 14,
};

const CR_SUCCESS: u32 = 0;
const CM_GETIDLIST_FILTER_PRESENT: u32 = 0x0000_0100;
const CM_GETIDLIST_FILTER_ENUMERATOR: u32 = 0x0000_0001;
const CM_LOCATE_DEVNODE_NORMAL: u32 = 0;
const DN_STARTED: u32 = 0x0000_0008;
const DEVPROP_TYPE_BYTE: u32 = 0x0000_0003;
const DEVPROP_TYPE_STRING: u32 = 0x0000_0012;

#[link(name = "cfgmgr32")]
extern "system" {
    fn CM_Get_Device_ID_List_SizeW(len: *mut u32, filter: *const u16, flags: u32) -> u32;
    fn CM_Get_Device_ID_ListW(filter: *const u16, buffer: *mut u16, len: u32, flags: u32) -> u32;
    fn CM_Locate_DevNodeW(dev: *mut u32, id: *const u16, flags: u32) -> u32;
    fn CM_Get_DevNode_Status(status: *mut u32, problem: *mut u32, dev: u32, flags: u32) -> u32;
    fn CM_Get_DevNode_PropertyW(
        dev: u32,
        key: *const DevPropKey,
        property_type: *mut u32,
        buffer: *mut u8,
        size: *mut u32,
        flags: u32,
    ) -> u32;
}

fn wide(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

fn device_ids(enumerator: &str) -> Vec<Vec<u16>> {
    let filter = wide(enumerator);
    let flags = CM_GETIDLIST_FILTER_ENUMERATOR | CM_GETIDLIST_FILTER_PRESENT;
    let mut len = 0u32;
    unsafe {
        if CM_Get_Device_ID_List_SizeW(&mut len, filter.as_ptr(), flags) != CR_SUCCESS || len == 0 {
            return Vec::new();
        }
        let mut buffer = vec![0u16; len as usize];
        if CM_Get_Device_ID_ListW(filter.as_ptr(), buffer.as_mut_ptr(), len, flags) != CR_SUCCESS {
            return Vec::new();
        }
        let mut ids = Vec::new();
        let mut start = 0usize;
        for index in 0..buffer.len() {
            if buffer[index] == 0 {
                if index == start {
                    break;
                }
                let mut id = buffer[start..index].to_vec();
                id.push(0);
                ids.push(id);
                start = index + 1;
            }
        }
        ids
    }
}

fn read_property(dev: u32, key: &DevPropKey, expected: u32) -> Option<Vec<u8>> {
    let mut property_type = 0u32;
    let mut size = 0u32;
    unsafe {
        let first = CM_Get_DevNode_PropertyW(
            dev,
            key,
            &mut property_type,
            std::ptr::null_mut(),
            &mut size,
            0,
        );
        if first != CR_SUCCESS && (size == 0 || property_type != expected) {
            return None;
        }
        if size == 0 || property_type != expected || size > 4096 {
            return None;
        }
        let mut buffer = vec![0u8; size as usize];
        if CM_Get_DevNode_PropertyW(
            dev,
            key,
            &mut property_type,
            buffer.as_mut_ptr(),
            &mut size,
            0,
        ) != CR_SUCCESS
            || property_type != expected
        {
            return None;
        }
        buffer.truncate(size as usize);
        Some(buffer)
    }
}

fn friendly_name(dev: u32) -> String {
    let Some(bytes) = read_property(dev, &FRIENDLY_NAME_KEY, DEVPROP_TYPE_STRING) else {
        return String::new();
    };
    let mut units = Vec::with_capacity(bytes.len() / 2);
    for chunk in bytes.chunks_exact(2) {
        let unit = u16::from_le_bytes([chunk[0], chunk[1]]);
        if unit == 0 {
            break;
        }
        units.push(unit);
    }
    String::from_utf16_lossy(&units).trim().to_string()
}

fn battery(dev: u32) -> Option<i32> {
    let bytes = read_property(dev, &BATTERY_KEY, DEVPROP_TYPE_BYTE)?;
    let value = i32::from(*bytes.first()?);
    if (0..=100).contains(&value) {
        Some(value)
    } else {
        None
    }
}

fn is_started(dev: u32) -> bool {
    let mut status = 0u32;
    let mut problem = 0u32;
    unsafe {
        CM_Get_DevNode_Status(&mut status, &mut problem, dev, 0) == CR_SUCCESS
            && status & DN_STARTED != 0
            && problem == 0
    }
}

fn clean_name(raw: &str) -> String {
    let mut name = raw.trim().to_string();
    for _ in 0..2 {
        for suffix in [
            " Avrcp Transport",
            " Hands-Free AG Audio",
            " Stereo",
            " (Bluetooth)",
        ] {
            if let Some(stripped) = name.strip_suffix(suffix) {
                name = stripped.trim().to_string();
            }
        }
    }
    name
}

fn looks_like_audio(name: &str, instance: &str) -> bool {
    let name = name.to_lowercase();
    let instance = instance.to_lowercase();
    let audio_words = [
        "airpods",
        "buds",
        "earbud",
        "earphone",
        "headphone",
        "headset",
        "speaker",
        "beats",
        "soundcore",
        "momentum",
        "freebuds",
        "wh-",
        "wf-",
        "sony",
        "bose",
        "jbl",
        "sennheiser",
        "audio",
    ];
    let blocked = [
        "mouse",
        "keyboard",
        "controller",
        "trackpad",
        "touchpad",
        "watch",
        "band",
        "pen",
        "printer",
    ];
    if blocked.iter().any(|word| name.contains(word)) {
        return false;
    }
    if audio_words.iter().any(|word| name.contains(word)) {
        return true;
    }
    // A2DP sink/source and hands-free service nodes are audio too.
    ["0000110a", "0000110b", "00001108", "0000111e"]
        .iter()
        .any(|service| instance.contains(service))
}

fn device_key(instance: &str) -> String {
    instance
        .split('\\')
        .find(|part| part.to_ascii_uppercase().starts_with("DEV_"))
        .unwrap_or(instance)
        .to_ascii_lowercase()
}

/// Returns the first connected Bluetooth audio device. Prefer a device that
/// reports a battery level, then the first audio device.
pub fn scan() -> DeviceInfo {
    let mut candidates: Vec<(bool, String, i32, String)> = Vec::new();
    for enumerator in ["BTHENUM", "BTHLE"] {
        for id in device_ids(enumerator) {
            let id_text = String::from_utf16_lossy(
                &id.iter()
                    .copied()
                    .take_while(|unit| *unit != 0)
                    .collect::<Vec<_>>(),
            );
            let mut dev = 0u32;
            unsafe {
                if CM_Locate_DevNodeW(&mut dev, id.as_ptr(), CM_LOCATE_DEVNODE_NORMAL) != CR_SUCCESS
                {
                    continue;
                }
            }
            if !is_started(dev) {
                continue;
            }
            let name = clean_name(&friendly_name(dev));
            if !looks_like_audio(&name, &id_text) {
                continue;
            }
            let percent = battery(dev).unwrap_or(-1);
            // An unnamed service node is only interesting if it carries a
            // battery value; otherwise there is nothing to show.
            if name.is_empty() && percent < 0 {
                continue;
            }
            candidates.push((percent >= 0, name, percent, id_text));
        }
    }

    // Some AirPods service nodes only expose the battery and an A2DP GUID,
    // while the friendly name lives on a sibling node. Borrow that name.
    let named: Vec<(String, String)> = candidates
        .iter()
        .filter(|(_, name, _, _)| !name.is_empty())
        .map(|(_, name, _, id)| (device_key(id), name.clone()))
        .collect();
    for (_, name, _, id) in candidates.iter_mut() {
        if !name.is_empty() {
            continue;
        }
        if let Some((_, borrowed)) = named.iter().find(|(key, _)| *key == device_key(id)) {
            *name = borrowed.clone();
        }
        if name.is_empty() {
            *name = "Bluetooth audio".into();
        }
    }

    let mut unique: Vec<(bool, String, i32, String)> = Vec::new();
    for candidate in candidates {
        if unique
            .iter()
            .any(|(_, name, _, _)| name.eq_ignore_ascii_case(&candidate.1))
        {
            continue;
        }
        unique.push(candidate);
    }

    unique.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| b.2.cmp(&a.2))
            .then_with(|| a.1.cmp(&b.1))
    });
    if let Some((_, name, percent, _)) = unique.into_iter().next() {
        DeviceInfo {
            connected: true,
            name,
            percent,
        }
    } else {
        DeviceInfo::default()
    }
}

pub fn start(app: AppHandle) -> DeviceHandle {
    let latest = Arc::new(Mutex::new(DeviceInfo::default()));
    let handle = DeviceHandle {
        latest: latest.clone(),
    };
    thread::spawn(move || {
        let mut previous = DeviceInfo::default();
        loop {
            let info = scan();
            {
                if let Ok(mut guard) = latest.lock() {
                    *guard = info.clone();
                }
            }
            if info.connected != previous.connected
                || info.name != previous.name
                || info.percent != previous.percent
            {
                let _ = app.emit("piko://device", &info);
                previous = info;
            }
            thread::sleep(Duration::from_secs(12));
        }
    });
    handle
}
