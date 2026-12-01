// System output level for the default playback device.
// Spotify, YouTube Music, browsers and TikTok all land on this endpoint, so one
// slider covers every source Piko can show.

use serde::Serialize;
use std::ptr;
use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
use windows::Win32::Media::Audio::{eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED,
};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioInfo {
    pub volume: f64,
    pub muted: bool,
}

impl Default for AudioInfo {
    fn default() -> Self {
        Self {
            volume: 0.7,
            muted: false,
        }
    }
}

fn endpoint() -> Option<IAudioEndpointVolume> {
    unsafe {
        // Repeated calls per command are cheap; COM tolerates RPC_E_CHANGED_MODE.
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
        let device = enumerator.GetDefaultAudioEndpoint(eRender, eConsole).ok()?;
        device
            .Activate::<IAudioEndpointVolume>(CLSCTX_ALL, None)
            .ok()
    }
}

pub fn state() -> AudioInfo {
    let Some(volume) = endpoint() else {
        return AudioInfo::default();
    };
    unsafe {
        let level = volume
            .GetMasterVolumeLevelScalar()
            .unwrap_or(AudioInfo::default().volume as f32);
        let muted = volume
            .GetMute()
            .map(|value| value.as_bool())
            .unwrap_or(false);
        AudioInfo {
            volume: (level.clamp(0.0, 1.0) as f64 * 100.0).round() / 100.0,
            muted,
        }
    }
}

pub fn set(volume: f64, muted: bool) -> AudioInfo {
    let Some(endpoint) = endpoint() else {
        return AudioInfo::default();
    };
    let level = volume.clamp(0.0, 1.0) as f32;
    unsafe {
        let _ = endpoint.SetMasterVolumeLevelScalar(level, ptr::null());
        let _ = endpoint.SetMute(muted, ptr::null());
    }
    AudioInfo { volume, muted }
}
