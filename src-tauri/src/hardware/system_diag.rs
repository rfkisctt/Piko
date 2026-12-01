use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::Instant;
use windows::core::HSTRING;
use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct DriveInfo {
    pub name: String,
    pub total_gb: f64,
    pub free_gb: f64,
    pub used_gb: f64,
    pub percent_used: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct FolderSizeInfo {
    pub path: String,
    pub name: String,
    pub size_mb: f64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct StorageReport {
    pub drives: Vec<DriveInfo>,
    pub heavy_folders: Vec<FolderSizeInfo>,
    pub summary: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct NetworkReport {
    pub online: bool,
    pub ping_ms: Option<u64>,
    pub status_label: String,
    pub summary: String,
}

fn dir_size(path: &Path, depth: usize) -> u64 {
    if depth == 0 || !path.exists() {
        return 0;
    }
    let mut total = 0u64;
    if let Ok(entries) = std::fs::read_dir(path) {
        for entry in entries.flatten() {
            if let Ok(meta) = entry.metadata() {
                if meta.is_file() {
                    total += meta.len();
                } else if meta.is_dir() && depth > 1 {
                    total += dir_size(&entry.path(), depth - 1);
                }
            }
        }
    }
    total
}

/// Inspects local disk storage and large user directories.
pub fn inspect_storage() -> StorageReport {
    let mut drives = Vec::new();

    // Check common drive letters C: through Z:
    for letter in b'C'..=b'Z' {
        let root = format!("{}:\\", letter as char);
        let path = Path::new(&root);
        if !path.exists() {
            continue;
        }

        let wide = HSTRING::from(&root);
        let mut free_bytes_avail = 0u64;
        let mut total_bytes = 0u64;
        let mut total_free = 0u64;

        unsafe {
            let res = GetDiskFreeSpaceExW(
                &wide,
                Some(&mut free_bytes_avail),
                Some(&mut total_bytes),
                Some(&mut total_free),
            );
            if res.is_ok() && total_bytes > 0 {
                let total_gb = (total_bytes as f64) / (1024.0 * 1024.0 * 1024.0);
                let free_gb = (total_free as f64) / (1024.0 * 1024.0 * 1024.0);
                let used_gb = total_gb - free_gb;
                let percent_used = (used_gb / total_gb) * 100.0;

                drives.push(DriveInfo {
                    name: root,
                    total_gb: (total_gb * 10.0).round() / 10.0,
                    free_gb: (free_gb * 10.0).round() / 10.0,
                    used_gb: (used_gb * 10.0).round() / 10.0,
                    percent_used: (percent_used * 10.0).round() / 10.0,
                });
            }
        }
    }

    // Inspect user directories
    let mut heavy_folders = Vec::new();
    let home = std::env::var("USERPROFILE").unwrap_or_default();
    let local_app_data = std::env::var("LOCALAPPDATA").unwrap_or_default();
    let temp_dir = std::env::var("TEMP").unwrap_or_default();

    let check_targets = [
        ("Downloads", if !home.is_empty() { Some(PathBuf::from(&home).join("Downloads")) } else { None }),
        ("Desktop", if !home.is_empty() { Some(PathBuf::from(&home).join("Desktop")) } else { None }),
        ("Documents", if !home.is_empty() { Some(PathBuf::from(&home).join("Documents")) } else { None }),
        ("Videos", if !home.is_empty() { Some(PathBuf::from(&home).join("Videos")) } else { None }),
        ("Temp Folder", if !temp_dir.is_empty() { Some(PathBuf::from(&temp_dir)) } else { None }),
        ("AppData Local Temp", if !local_app_data.is_empty() { Some(PathBuf::from(&local_app_data).join("Temp")) } else { None }),
    ];

    for (name, opt_path) in check_targets {
        if let Some(path) = opt_path {
            if path.exists() {
                let bytes = dir_size(&path, 2);
                let mb = (bytes as f64) / (1024.0 * 1024.0);
                if mb > 10.0 {
                    heavy_folders.push(FolderSizeInfo {
                        path: path.to_string_lossy().to_string(),
                        name: name.to_string(),
                        size_mb: (mb * 10.0).round() / 10.0,
                    });
                }
            }
        }
    }

    heavy_folders.sort_by(|a, b| b.size_mb.partial_cmp(&a.size_mb).unwrap_or(std::cmp::Ordering::Equal));

    // Build human-friendly summary
    let mut lines = Vec::new();
    for d in &drives {
        let alert = if d.percent_used >= 90.0 {
            " [HAMPIR PENUH - PERINGATAN!]"
        } else if d.percent_used >= 80.0 {
            " [Mulai Menipis]"
        } else {
            " [Kapasitas Aman]"
        };
        lines.push(format!(
            "- Drive {}: {:.1} GB free of {:.1} GB ({:.1}% used){}",
            d.name, d.free_gb, d.total_gb, d.percent_used, alert
        ));
    }

    if !heavy_folders.is_empty() {
        lines.push("\nLargest user folders:".into());
        for f in &heavy_folders {
            if f.size_mb >= 1024.0 {
                lines.push(format!("* {}: {:.2} GB ({})", f.name, f.size_mb / 1024.0, f.path));
            } else {
                lines.push(format!("* {}: {:.1} MB ({})", f.name, f.size_mb, f.path));
            }
        }
    }

    StorageReport {
        drives,
        heavy_folders,
        summary: lines.join("\n"),
    }
}

/// Diagnoses real network latency and connectivity.
pub async fn inspect_network() -> NetworkReport {
    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(3000))
        .build()
    {
        Ok(c) => c,
        Err(_) => {
            return NetworkReport {
                online: false,
                ping_ms: None,
                status_label: "Gagal membuat klien jaringan".into(),
                summary: "Could not initialize the network socket.".into(),
            }
        }
    };

    let start = Instant::now();
    // Test Cloudflare & Google DNS HTTP endpoints
    let resp = client.get("https://1.1.1.1").send().await;

    match resp {
        Ok(r) if r.status().is_success() || r.status().is_redirection() => {
            let elapsed_ms = start.elapsed().as_millis() as u64;
            let quality = if elapsed_ms < 60 {
                "Sangat Cepat & Stabil (Lancar)"
            } else if elapsed_ms < 150 {
                "Normal / Cukup Baik"
            } else if elapsed_ms < 300 {
                "Agak Lambat (Sedikit Lag)"
            } else {
                "Sangat Lemot / Latency Tinggi (Lag Parah)"
            };

            NetworkReport {
                online: true,
                ping_ms: Some(elapsed_ms),
                status_label: quality.to_string(),
                summary: format!(
                    "- Status Internet: TERHUBUNG (Online)\n- Latency / Ping: {} ms\n- Kualitas Jaringan: {}\n- Target Test: Cloudflare Backbone (1.1.1.1)",
                    elapsed_ms, quality
                ),
            }
        }
        _ => {
            // Secondary test: Google
            let start2 = Instant::now();
            let resp2 = client.get("https://www.google.com").send().await;
            match resp2 {
                Ok(_) => {
                    let elapsed_ms = start2.elapsed().as_millis() as u64;
                    NetworkReport {
                        online: true,
                        ping_ms: Some(elapsed_ms),
                        status_label: "Terhubung (Google OK)".into(),
                        summary: format!(
                            "- Status Internet: TERHUBUNG\n- Latency ke Google: {} ms\n- Target Test: Google HTTP",
                            elapsed_ms
                        ),
                    }
                }
                Err(e) => NetworkReport {
                    online: false,
                    ping_ms: None,
                    status_label: "Tidak Terhubung (Offline / RTO)".into(),
                    summary: format!(
                        "- Status Internet: TIDAK ADA KONEKSI / TIMEOUT (Offline)\n- Error: {}",
                        e
                    ),
                },
            }
        }
    }
}
