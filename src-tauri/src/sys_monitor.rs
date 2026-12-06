use serde::Serialize;
use std::sync::Mutex;
use std::time::Instant;
use sysinfo::{Components, Disks, Networks, System};

#[derive(Serialize, Clone)]
pub struct SystemMetrics {
    pub cpu_usage: f32,
    pub cpu_cores: usize,
    pub cpu_name: String,
    pub ram_used_gb: f64,
    pub ram_total_gb: f64,
    pub ram_percent: f32,
    pub gpu_temp_c: Option<f32>,
    pub net_rx_kbps: f64,
    pub net_tx_kbps: f64,
    pub battery_percent: Option<u8>,
    pub battery_charging: bool,
    pub battery_health: String,
    pub disk_used_gb: f64,
    pub disk_total_gb: f64,
    pub disk_percent: f32,
    pub uptime_secs: u64,
    pub process_count: usize,
}

struct MonitorState {
    sys: System,
    networks: Networks,
    last_net_at: Option<Instant>,
}

static MONITOR_STATE: Mutex<Option<MonitorState>> = Mutex::new(None);

fn read_gpu_temp() -> Option<f32> {
    let components = Components::new_with_refreshed_list();
    for comp in &components {
        let label = comp.label().to_lowercase();
        if label.contains("gpu") || label.contains("nvidia") || label.contains("radeon") || label.contains("amd") {
            if let Some(t) = comp.temperature() {
                if t > 0.0 && t < 130.0 {
                    return Some(t);
                }
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        if let Ok(out) = std::process::Command::new("nvidia-smi")
            .args(["--query-gpu=temperature.gpu", "--format=csv,noheader,nounits"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            if out.status.success() {
                let s = String::from_utf8_lossy(&out.stdout);
                if let Some(first) = s.lines().next() {
                    if let Ok(val) = first.trim().parse::<f32>() {
                        return Some(val);
                    }
                }
            }
        }
    }

    None
}

fn read_battery() -> (Option<u8>, bool, String) {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
        let mut status = SYSTEM_POWER_STATUS::default();
        if unsafe { GetSystemPowerStatus(&mut status) }.is_ok() {
            // 128 = No system battery, 255 = Unknown
            if status.BatteryFlag & 128 != 0 || status.BatteryLifePercent == 255 {
                return (None, status.ACLineStatus == 1, "AC Power".to_string());
            }
            let pct = status.BatteryLifePercent.min(100);
            let charging = status.ACLineStatus == 1;
            let health = if status.BatteryFlag & 4 != 0 {
                "Critical".to_string()
            } else if status.BatteryFlag & 2 != 0 {
                "Low".to_string()
            } else {
                "Good".to_string()
            };
            return (Some(pct), charging, health);
        }
    }
    (None, true, "AC Power".to_string())
}

#[tauri::command]
pub fn get_system_metrics() -> SystemMetrics {
    let mut guard = MONITOR_STATE.lock().unwrap_or_else(|e| e.into_inner());
    let state = guard.get_or_insert_with(|| {
        let mut sys = System::new_all();
        sys.refresh_cpu_usage();
        let networks = Networks::new_with_refreshed_list();
        MonitorState {
            sys,
            networks,
            last_net_at: Some(Instant::now()),
        }
    });

    state.sys.refresh_cpu_usage();
    state.sys.refresh_memory();
    state.sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
    state.networks.refresh(true);

    let now = Instant::now();
    let elapsed = state
        .last_net_at
        .map(|prev| now.duration_since(prev).as_secs_f64())
        .unwrap_or(1.0)
        .max(0.1);
    state.last_net_at = Some(now);

    let mut rx_bytes: u64 = 0;
    let mut tx_bytes: u64 = 0;
    for (_name, data) in &state.networks {
        rx_bytes = rx_bytes.saturating_add(data.received());
        tx_bytes = tx_bytes.saturating_add(data.transmitted());
    }
    let net_rx_kbps = (rx_bytes as f64 / 1024.0) / elapsed;
    let net_tx_kbps = (tx_bytes as f64 / 1024.0) / elapsed;

    let cpu_usage = state.sys.global_cpu_usage();
    let cpu_cores = state.sys.cpus().len();
    let cpu_name = state
        .sys
        .cpus()
        .first()
        .map(|c| c.brand().trim().to_string())
        .unwrap_or_else(|| "CPU".to_string());

    let ram_total_bytes = state.sys.total_memory();
    let ram_used_bytes = state.sys.used_memory();
    let ram_total_gb = ram_total_bytes as f64 / 1_073_741_824.0;
    let ram_used_gb = ram_used_bytes as f64 / 1_073_741_824.0;
    let ram_percent = if ram_total_bytes > 0 {
        ((ram_used_bytes as f64 / ram_total_bytes as f64) * 100.0) as f32
    } else {
        0.0
    };

    let disks = Disks::new_with_refreshed_list();
    let mut disk_total_bytes: u64 = 0;
    let mut disk_avail_bytes: u64 = 0;
    for d in &disks {
        disk_total_bytes = disk_total_bytes.saturating_add(d.total_space());
        disk_avail_bytes = disk_avail_bytes.saturating_add(d.available_space());
    }
    let disk_used_bytes = disk_total_bytes.saturating_sub(disk_avail_bytes);
    let disk_total_gb = disk_total_bytes as f64 / 1_073_741_824.0;
    let disk_used_gb = disk_used_bytes as f64 / 1_073_741_824.0;
    let disk_percent = if disk_total_bytes > 0 {
        ((disk_used_bytes as f64 / disk_total_bytes as f64) * 100.0) as f32
    } else {
        0.0
    };

    let gpu_temp_c = read_gpu_temp();
    let (battery_percent, battery_charging, battery_health) = read_battery();
    let uptime_secs = System::uptime();
    let process_count = state.sys.processes().len();

    SystemMetrics {
        cpu_usage,
        cpu_cores,
        cpu_name,
        ram_used_gb,
        ram_total_gb,
        ram_percent,
        gpu_temp_c,
        net_rx_kbps,
        net_tx_kbps,
        battery_percent,
        battery_charging,
        battery_health,
        disk_used_gb,
        disk_total_gb,
        disk_percent,
        uptime_secs,
        process_count,
    }
}
