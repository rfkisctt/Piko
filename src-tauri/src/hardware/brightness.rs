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

fn read_level() -> Option<f64> {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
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
    #[test]
    fn level_is_a_fraction_when_supported() {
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
