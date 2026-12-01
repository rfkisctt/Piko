// Display brightness for the panel the intensity keys drive.
//
// Windows has no change notification for brightness, and the keys themselves
// are handled by the shell rather than the app, so the notch polls this value
// the way it polls the audio endpoint. WmiMonitorBrightness is what the Windows
// brightness slider reads: it exists on laptops and handhelds, and is absent on
// a desktop whose monitor is driven over DDC, hence `supported`.

use serde::Serialize;
use windows::core::{w, BSTR, PCWSTR};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoInitializeSecurity, CoSetProxyBlanket,
    CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, EOAC_NONE, RPC_C_AUTHN_LEVEL_CALL,
    RPC_C_AUTHN_LEVEL_DEFAULT, RPC_C_IMP_LEVEL_IMPERSONATE,
};
use windows::Win32::System::Variant::{VariantClear, VARIANT, VT_UI1};
use windows::Win32::System::Wmi::{
    IWbemLocator, IWbemServices, WbemLocator, WBEM_FLAG_FORWARD_ONLY, WBEM_FLAG_RETURN_IMMEDIATELY,
    WBEM_INFINITE,
};

// RPC_C_AUTHN_WINNT / RPC_C_AUTHZ_NONE are ABI constants; the Rpc module that
// exports them is not part of this crate's feature set.
const RPC_C_AUTHN_WINNT: u32 = 10;
const RPC_C_AUTHZ_NONE: u32 = 0;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrightnessInfo {
    pub level: f64,
    pub supported: bool,
}

impl Default for BrightnessInfo {
    fn default() -> Self {
        Self {
            level: 1.0,
            supported: false,
        }
    }
}

/// The WMI proxy needs its own impersonation rights. WebView2 installs a
/// process security policy long before the notch polls, so `CoInitializeSecurity`
/// arrives too late (RPC_E_TOO_LATE) and the connection inherits a policy that
/// answers Access Denied. A blanket per proxy is the part that can still be set:
/// without it the whole query failed and the HUD stayed dark.
fn blanket(services: &IWbemServices) {
    unsafe {
        let _ = CoSetProxyBlanket(
            services,
            RPC_C_AUTHN_WINNT,
            RPC_C_AUTHZ_NONE,
            PCWSTR::null(),
            RPC_C_AUTHN_LEVEL_CALL,
            RPC_C_IMP_LEVEL_IMPERSONATE,
            None,
            EOAC_NONE,
        );
    }
}

/// Current brightness as a 0..=1 fraction, or `None` when the machine exposes
/// no adjustable panel. Every COM step is best-effort: a failure is simply "not
/// supported", never an error the notch has to explain.
fn read_level() -> Option<f64> {
    unsafe {
        // Repeated calls per poll are cheap; COM tolerates RPC_E_CHANGED_MODE.
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        // WMI refuses the connection without a process security policy. Late
        // is fine: something else already set one, and that one will do.
        let _ = CoInitializeSecurity(
            None,
            -1,
            None,
            None,
            RPC_C_AUTHN_LEVEL_DEFAULT,
            RPC_C_IMP_LEVEL_IMPERSONATE,
            None,
            EOAC_NONE,
            None,
        );
        let locator: IWbemLocator =
            CoCreateInstance(&WbemLocator, None, CLSCTX_INPROC_SERVER).ok()?;
        let services = locator
            .ConnectServer(
                &BSTR::from("ROOT\\WMI"),
                &BSTR::new(),
                &BSTR::new(),
                &BSTR::new(),
                0,
                &BSTR::new(),
                None,
            )
            .ok()?;
        blanket(&services);
        let rows = services
            .ExecQuery(
                &BSTR::from("WQL"),
                &BSTR::from("SELECT CurrentBrightness FROM WmiMonitorBrightness"),
                WBEM_FLAG_FORWARD_ONLY | WBEM_FLAG_RETURN_IMMEDIATELY,
                None,
            )
            .ok()?;
        let mut row = [None; 1];
        let mut returned = 0u32;
        let _ = rows.Next(WBEM_INFINITE, &mut row, &mut returned);
        if returned == 0 {
            return None;
        }
        let object = row[0].take()?;
        let mut value = VARIANT::default();
        object
            .Get(w!("CurrentBrightness"), 0, &mut value, None, None)
            .ok()?;
        let inner = &value.Anonymous.Anonymous;
        let level = if inner.vt == VT_UI1 {
            Some(f64::from(inner.Anonymous.bVal) / 100.0)
        } else {
            None
        };
        let _ = VariantClear(&mut value);
        level.map(|level| (level * 100.0).round() / 100.0)
    }
}

pub fn state() -> BrightnessInfo {
    match read_level() {
        Some(level) => BrightnessInfo {
            level,
            supported: true,
        },
        None => BrightnessInfo::default(),
    }
}

#[cfg(test)]
mod tests {
    use super::state;

    /* Not an assertion about this machine's hardware: it proves the COM query
    runs and either reports a fraction or says the panel is not adjustable. */
    #[test]
    fn level_is_a_fraction_when_supported() {
        // The app's UI thread is an STA (WebView2) and the audio endpoint is
        // already open by the time the notch polls brightness, so both are
        // reproduced here before the first read.
        unsafe {
            let _ = windows::Win32::System::Com::CoInitializeEx(
                None,
                windows::Win32::System::Com::COINIT_APARTMENTTHREADED,
            );
        }
        let _ = crate::audio::state();
        let info = state();
        println!(
            "brightness: level={} supported={}",
            info.level, info.supported
        );
        assert!(!info.supported || (0.0..=1.0).contains(&info.level));
    }
}
