mod agent;
mod hardware;
mod media;
mod tools;
mod panels;
mod glass;
mod sys_monitor;

pub(crate) use agent::{agent_desktop, agents};
pub(crate) use hardware::{audio, battery, brightness, device, notifications, system_diag};
pub(crate) use media::{lyrics, spectrum};
pub(crate) use tools::{integrations, web_tools};
pub(crate) use panels::{ocr, shelf};

#[doc(hidden)]
pub mod approval_probe {
    pub use crate::agent::agents::{answer, approvals, decide};
}

use base64::Engine as _;
use battery::{BatteryHandle, BatteryInfo};
use device::DeviceHandle;
use media::MediaHandle;
use serde::{Deserialize, Serialize};
use shelf::{ClipItem, ClipStore, ShelfItem, ShelfStore};
use std::cell::RefCell;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::TrayIconBuilder;
use tauri::{
    AppHandle, DragDropEvent, Emitter, Manager, State, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent, Wry,
};
use windows::core::{BOOL, PCWSTR};
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, POINT, RECT, ERROR_SUCCESS};
use windows::Win32::System::Registry::{
    RegCloseKey, RegDeleteValueW, RegGetValueW, RegOpenKeyExW, RegSetValueExW, HKEY,
    HKEY_CURRENT_USER, KEY_QUERY_VALUE, KEY_SET_VALUE, REG_SZ, RRF_RT_REG_SZ,
};
use windows::Win32::System::Threading::{
    GetCurrentProcessId, OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
    PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, GetKeyState, VK_CONTROL, VK_LBUTTON, VK_LWIN, VK_MENU, VK_SHIFT,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};
use windows::Win32::System::Variant::VARIANT;
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationCondition, IUIAutomationElement,
    UIA_ControlTypePropertyId, UIA_TabControlTypeId, UIA_TabItemControlTypeId,
    TreeScope_Children, TreeScope_Descendants,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetClassNameW, GetCursorPos, GetDesktopWindow, GetForegroundWindow,
    GetShellWindow, GetWindowRect, GetWindowThreadProcessId, HWND_TOPMOST, IsWindowVisible, IsZoomed,
    GetWindowLongPtrW, SetWindowDisplayAffinity, SetWindowLongPtrW, SetWindowPos,
    GWL_EXSTYLE, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW,
    WINDOW_DISPLAY_AFFINITY, WS_EX_NOACTIVATE, WS_EX_TRANSPARENT,
};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
};

const DRAG_PREVIEW: &[u8] = include_bytes!("../icons/32x32.png");

const SYSTEM_PROMPT: &str = include_str!("../../system_prompts/models/piko.md");
const ENV_CONTEXT: &str = include_str!("../../system_prompts/context/env.md");
const LANGUAGE_KNOWN: &str = include_str!("../../system_prompts/context/language-known.md");
const LANGUAGE_UNKNOWN: &str = include_str!("../../system_prompts/context/language-unknown.md");
const MODEL_IDENTITY: &str = include_str!("../../system_prompts/context/model-identity.md");

fn current_message(prompt: &str) -> &str {
    match prompt.rfind("User: ") {
        Some(at) => &prompt[at + "User: ".len()..],
        None => prompt,
    }
}

const ID_MARKERS: &[&str] = &[
    "yang", "dan", "di", "ke", "dari", "ini", "itu", "dengan", "untuk", "tidak",
    "nggak", "gak", "kenapa", "gitu", "gini", "dah", "udah", "sudah", "banget",
    "kok", "sih", "nih", "tuh", "kalau", "jadi", "apa", "bagaimana", "bisa",
    "harus", "saya", "aku", "kamu", "anda", "dia", "kita", "mereka", "jangan",
    "mau", "lagi", "saja", "bikin", "kasih", "tolong", "ngapain", "gapapa",
    "gajelas", "bener", "wkwk", "iya", "enggak", "sini", "sana", "sekarang",
    "gw", "gue", "gua", "lu", "lo", "siapa", "nama", "dong", "deh", "kalo",
    "aja", "yg", "gimana", "mana", "kapan", "terus", "biar", "tahu", "tau",
    "maksud", "perlu", "ada", "juga", "sama", "orang", "emang", "memang",
];
const EN_MARKERS: &[&str] = &[
    "the", "and", "you", "why", "using", "this", "that", "these", "those",
    "is", "are", "was", "were", "do", "does", "did", "can", "could", "would",
    "should", "have", "has", "had", "with", "for", "from", "it", "to", "of",
    "in", "on", "at", "not", "no", "please", "help", "what", "how", "when",
    "where", "which", "who", "my", "your", "we", "they", "he", "she", "about",
    "just", "like", "really", "thanks", "u", "ur", "dont", "doesnt", "isnt",
];

fn detect_reply_language(text: &str) -> Option<&'static str> {
    let lower = text.to_lowercase();
    let words: Vec<&str> = lower
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .collect();
    let id = words.iter().filter(|word| ID_MARKERS.contains(word)).count();
    let en = words.iter().filter(|word| EN_MARKERS.contains(word)).count();

    if id != en && (id > 0 || en > 0) {
        return Some(if id > en { "Indonesian" } else { "English" });
    }

    if words.len() < 4 {
        return None;
    }
    let info = whatlang::detect(text)?;
    if !info.is_reliable() {
        return None;
    }
    Some(info.lang().name())
}

fn user_message_only(prompt: &str) -> &str {
    if prompt.starts_with("You are Piko Desktop Agent") {
        if let Some(start) = prompt.find("\n\nTASK: ") {
            let after_task = &prompt[start + "\n\nTASK: ".len()..];
            return match after_task.find("\n\nSTEP: ") {
                Some(end) => &after_task[..end],
                None => after_task,
            };
        }
    }
    let message = current_message(prompt);
    for marker in [
        "\n\n[REAL STORAGE DIAGNOSTICS",
        "\n\n[DATA REAL DIAGNOSTIK",
        "\n\n[LIVE WEB DATA",
        "\n\n[BROWSING TOOLS]",
        "\n\n<file name=",
    ] {
        if let Some(at) = message.find(marker) {
            return &message[..at];
        }
    }
    message
}

fn system_prompt_for(prompt: &str, model: &str) -> String {
    let base = SYSTEM_PROMPT;
    let username = std::env::var("USERNAME").unwrap_or_else(|_| "User".to_string());
    let userprofile = std::env::var("USERPROFILE").unwrap_or_else(|_| format!("C:\\Users\\{}", username));
    let system_context = format!(
        "\n{}",
        ENV_CONTEXT
            .replace("{username}", &username)
            .replace("{userprofile}", &userprofile)
    );
    let model_name = if model.trim().is_empty() {
        "the model selected in Settings"
    } else {
        model.trim()
    };
    let model_context = format!("\n{}", MODEL_IDENTITY.replace("{model}", model_name));

    match detect_reply_language(user_message_only(prompt)) {
        Some(language) => format!(
            "{base}{system_context}{model_context}{}",
            LANGUAGE_KNOWN.replace("{language}", language)
        ),
        None => format!("{base}{system_context}{model_context}{LANGUAGE_UNKNOWN}"),
    }
}

static SHELF_ADD_QUEUE: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AppSnapshot {
    media: media::MediaInfo,
    battery: BatteryInfo,
    device: device::DeviceInfo,
    agents: Vec<agents::AgentSession>,
    shelf: Vec<ShelfItem>,
    clips: Vec<ClipItem>,
}

struct UiState {
    footprint_width: AtomicI32,
    footprint_height: AtomicI32,
    is_ai_mode: AtomicBool,
}

impl UiState {
    fn new() -> Self {
        Self {
            footprint_width: AtomicI32::new(420),
            footprint_height: AtomicI32::new(44),
            is_ai_mode: AtomicBool::new(false),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AttachmentData {
    name: String,
    mime: String,
    data: String,
    preview: Option<String>,
}

#[tauri::command]
fn set_ai_mode(state: State<'_, AppState>, active: bool) {
    state.ui.is_ai_mode.store(active, Ordering::Relaxed);
}

#[tauri::command]
async fn read_file_attachment(path: String) -> Result<AttachmentData, String> {
    let p = std::path::Path::new(&path);
    if !p.exists() {
        return Err("File not found.".into());
    }
    let name = p
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file")
        .to_string();
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    let bytes = std::fs::read(p).map_err(|e| format!("Could not read file: {e}"))?;
    if bytes.len() > 16 * 1024 * 1024 {
        return Err("Ukuran file melebihi 16 MB.".into());
    }

    let is_image = matches!(
        ext.as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "svg"
    );
    let mime = match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "csv" => "text/csv",
        "tsv" => "text/tab-separated-values",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "xls" => "application/vnd.ms-excel",
        "json" => "application/json",
        "md" => "text/markdown",
        "txt" => "text/plain",
        _ => "text/plain",
    };

    if is_image {
        let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
        let preview = format!("data:{mime};base64,{b64}");
        Ok(AttachmentData {
            name,
            mime: mime.into(),
            data: b64,
            preview: Some(preview),
        })
    } else if ext == "xlsx" || ext == "xls" {
        let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
        Ok(AttachmentData {
            name,
            mime: mime.into(),
            data: b64,
            preview: None,
        })
    } else {
        let text = String::from_utf8_lossy(&bytes).to_string();
        Ok(AttachmentData {
            name,
            mime: mime.into(),
            data: text,
            preview: None,
        })
    }
}

struct AppState {
    media: MediaHandle,
    battery: BatteryHandle,
    device: DeviceHandle,
    shelf: Arc<ShelfStore>,
    clips: Arc<ClipStore>,
    lyrics: lyrics::LyricsService,
    ui: Arc<UiState>,
}

#[tauri::command]
fn get_snapshot(state: State<'_, AppState>) -> AppSnapshot {
    AppSnapshot {
        media: state.media.latest(),
        battery: state.battery.latest(),
        device: state.device.latest(),
        agents: agents::sessions(),
        shelf: state.shelf.list(),
        clips: state.clips.list(),
    }
}

#[tauri::command]
fn media_control(state: State<'_, AppState>, action: String) {
    state.media.control(&action);
}

#[tauri::command]
fn media_seek(state: State<'_, AppState>, seconds: f64) {
    state.media.seek(seconds);
}

#[tauri::command]
fn audio_state() -> audio::AudioInfo {
    audio::state()
}

#[tauri::command]
fn set_audio_volume(volume: f64, muted: bool) -> audio::AudioInfo {
    audio::set(volume, muted)
}

#[tauri::command]
async fn brightness_state() -> brightness::BrightnessInfo {
    tauri::async_runtime::spawn_blocking(brightness::state)
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn fetch_lyrics(
    state: State<'_, AppState>,
    title: String,
    artist: String,
    album: String,
    duration: f64,
) -> Result<lyrics::Lyrics, String> {
    Ok(state.lyrics.fetch(title, artist, album, duration).await)
}

#[tauri::command]
fn dismiss_agent(app: AppHandle, id: String) {
    agents::dismiss(&id);
    let _ = app.emit("piko://agents", agents::sessions());
}

#[tauri::command]
fn agent_approvals() -> Vec<agents::AgentApproval> {
    agents::approvals()
}

#[tauri::command]
fn agent_approval_answer(app: AppHandle, id: String, decision: String) -> bool {
    agents::answer(&app, &id, &decision)
}

#[tauri::command]
fn set_agent_access(mode: String) {
    agents::set_access_mode(&mode);
}

#[tauri::command]
fn open_path(path: String) -> Result<(), String> {
    shelf::open(&path)
}

#[tauri::command]
fn open_settings(uri: Option<String>) -> Result<(), String> {
    let target = uri.unwrap_or_else(|| "ms-settings:notifications".into());
    let _ = std::process::Command::new("cmd")
        .args(["/c", "start", "", &target])
        .spawn();
    Ok(())
}

#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    let target = url.trim();
    if !(target.starts_with("https://") || target.starts_with("http://")) {
        return Err("Only http and https links can be opened.".into());
    }
    std::process::Command::new("cmd")
        .args(["/c", "start", "", target])
        .spawn()
        .map(|_| ())
        .map_err(|error| format!("Could not open the link: {error}"))
}

#[tauri::command]
fn shelf_remove(app: AppHandle, state: State<'_, AppState>, path: String) -> Vec<ShelfItem> {
    let items = state.shelf.remove(&path);
    let _ = app.emit("piko://shelf", items.clone());
    items
}

#[tauri::command]
fn shelf_clear(app: AppHandle, state: State<'_, AppState>) -> Vec<ShelfItem> {
    let items = state.shelf.clear();
    let _ = app.emit("piko://shelf", items.clone());
    items
}

#[tauri::command]
fn clip_remove(app: AppHandle, state: State<'_, AppState>, id: String) -> Vec<ClipItem> {
    let items = state.clips.remove(&id);
    let _ = app.emit("piko://clips", items.clone());
    items
}

#[tauri::command]
fn clip_clear(app: AppHandle, state: State<'_, AppState>) -> Vec<ClipItem> {
    let items = state.clips.clear();
    let _ = app.emit("piko://clips", items.clone());
    items
}

#[tauri::command]
async fn shelf_drag_out(app: AppHandle, paths: Vec<String>) -> Result<bool, String> {
    if paths.is_empty() {
        return Ok(false);
    }
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| "main window is missing".to_string())?;
    let (tx, rx) = std::sync::mpsc::channel::<Result<bool, String>>();
    app.run_on_main_thread(move || {
        let items = drag::DragItem::Files(paths.into_iter().map(PathBuf::from).collect());
        let dropped = std::sync::Arc::new(AtomicBool::new(false));
        let flag = dropped.clone();
        let result = drag::start_drag(
            &window,
            items,
            drag::Image::Raw(DRAG_PREVIEW.to_vec()),
            move |result, _position| {
                flag.store(
                    matches!(result, drag::DragResult::Dropped),
                    Ordering::Relaxed,
                );
            },
            drag::Options::default(),
        )
        .map_err(|error| error.to_string())
        .map(|_| dropped.load(Ordering::Relaxed));
        let _ = tx.send(result);
    })
    .map_err(|error| error.to_string())?;
    rx.recv().map_err(|error| error.to_string())?
}

fn default_endpoint(provider: &str) -> &'static str {
    match provider {
        "google" => "https://generativelanguage.googleapis.com/v1beta",
        "anthropic" => "https://api.anthropic.com/v1",
        "openai" => "https://api.openai.com/v1",
        "xai" => "https://api.x.ai/v1",
        "openrouter" => "https://openrouter.ai/api/v1",
        "nvidia" => "https://integrate.api.nvidia.com/v1",
        "groq" => "https://api.groq.com/openai/v1",
        "deepseek" => "https://api.deepseek.com",
        "mistral" => "https://api.mistral.ai/v1",
        "togetherai" => "https://api.together.xyz/v1",
        "fireworks-ai" => "https://api.fireworks.ai/inference/v1",
        "cerebras" => "https://api.cerebras.ai/v1",
        "perplexity" => "https://api.perplexity.ai",
        "moonshotai" => "https://api.moonshot.ai/v1",
        "zhipuai" => "https://open.bigmodel.cn/api/paas/v4",
        "alibaba" => "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
        "siliconflow" => "https://api.siliconflow.com/v1",
        "opencode" => "https://opencode.ai/inference/openai/v1",
        "chutes" => "https://llm.chutes.ai/v1",
        "nebius" => "https://api.tokenfactory.nebius.com/v1",
        "novita-ai" => "https://api.novita.ai/openai",
        "sambanova" => "https://api.sambanova.ai/v1",
        "deepinfra" => "https://api.deepinfra.com/v1/openai",
        "vercel" => "https://ai-gateway.vercel.sh/v1",
        "lmstudio" => "http://127.0.0.1:1234/v1",
        "ollama" => "http://localhost:11434/v1",
        _ => "https://api.openai.com/v1",
    }
}

fn default_model(provider: &str) -> &'static str {
    match provider {
        "google" => "gemini-flash-latest",
        "anthropic" => "claude-haiku-5-5",
        "openai" => "gpt-6.1-terra",
        "xai" => "grok-4.7",
        "openrouter" => "google/gemini-4-hydrogen",
        "nvidia" => "openai/gpt-oss-120b",
        "groq" => "openai/gpt-oss-120b",
        "deepseek" => "deepseek-v4-pro",
        "mistral" => "mistral-large-4",
        "togetherai" => "moonshotai/Kimi-K3.1-Pro",
        "fireworks-ai" => "accounts/fireworks/models/kimi-k3p1-pro",
        "cerebras" => "gpt-oss-120b",
        "perplexity" => "sonar-pro",
        "moonshotai" => "kimi-k3.1-pro",
        "zhipuai" => "glm-5.3",
        "alibaba" => "qwen3.8-max",
        "siliconflow" => "zai-org/GLM-5.3",
        "opencode" => "gemini-4-hydrogen",
        "chutes" => "deepseek-ai/DeepSeek-V4.1-Flash-1017",
        "nebius" => "zai-org/GLM-5.3",
        "novita-ai" => "moonshotai/kimi-k3.1-pro",
        "sambanova" => "MiniMax-M3",
        "deepinfra" => "moonshotai/Kimi-K3.1-Pro",
        "vercel" => "google/gemini-4-hydrogen",
        "lmstudio" => "openai/gpt-oss-20b",
        "ollama" => "llama3.3",
        _ => "gpt-6.1-terra",
    }
}

fn connect_error(label: &str, error: reqwest::Error) -> String {
    let detail = std::error::Error::source(&error)
        .map(|source| source.to_string())
        .unwrap_or_default();
    if detail.is_empty() {
        format!("{label} connection error: {error}")
    } else {
        format!("{label} connection error: {error} ({detail})")
    }
}

fn api_error(label: &str, status: reqwest::StatusCode, body: &str) -> String {
    let parsed: Option<serde_json::Value> = serde_json::from_str(body).ok();
    let message = parsed
        .as_ref()
        .and_then(|value| {
            value
                .pointer("/error/message")
                .or_else(|| value.pointer("/message"))
                .or_else(|| value.pointer("/error"))
        })
        .and_then(|value| value.as_str())
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string);

    match message {
        Some(text) => format!("{label} API error ({status}): {text}"),
        None => {
            let flat = body.split_whitespace().collect::<Vec<_>>().join(" ");
            let clipped: String = flat.chars().take(240).collect();
            if clipped.is_empty() {
                format!("{label} API error ({status})")
            } else {
                format!("{label} API error ({status}): {clipped}")
            }
        }
    }
}

#[derive(serde::Deserialize, Clone)]
struct Attachment {
    name: String,
    mime: String,
    data: String,
}

fn gemini_parts(prompt: &str, images: &[Attachment]) -> Vec<serde_json::Value> {
    let mut parts = vec![serde_json::json!({ "text": prompt })];
    for image in images {
        parts.push(serde_json::json!({
            "inline_data": { "mime_type": image.mime, "data": image.data }
        }));
    }
    parts
}

fn claude_blocks(prompt: &str, images: &[Attachment]) -> Vec<serde_json::Value> {
    let mut blocks = vec![serde_json::json!({ "type": "text", "text": prompt })];
    for image in images {
        blocks.push(serde_json::json!({
            "type": "image",
            "source": {
                "type": "base64",
                "media_type": image.mime,
                "data": image.data
            }
        }));
    }
    blocks
}

fn openai_content(prompt: &str, images: &[Attachment]) -> serde_json::Value {
    if images.is_empty() {
        return serde_json::Value::String(prompt.to_string());
    }
    let mut parts = vec![serde_json::json!({ "type": "text", "text": prompt })];
    for image in images {
        parts.push(serde_json::json!({
            "type": "image_url",
            "image_url": { "url": format!("data:{};base64,{}", image.mime, image.data) }
        }));
    }
    serde_json::Value::Array(parts)
}

fn image_attachments(attachments: &Option<Vec<Attachment>>) -> Vec<Attachment> {
    attachments
        .as_ref()
        .map(|list| {
            list.iter()
                .filter(|file| file.mime.starts_with("image/"))
                .take(4)
                .cloned()
                .collect()
        })
        .unwrap_or_default()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AiAnswer {
    text: String,
    input_tokens: u32,
    output_tokens: u32,
    context_window: u32,
}

#[tauri::command]
async fn ask_ai(
    provider: String,
    api_key: String,
    model: String,
    prompt: String,
    endpoint: Option<String>,
    attachments: Option<Vec<Attachment>>,
) -> Result<AiAnswer, String> {
    let p = match provider.trim().to_lowercase().as_str() {
        "gemini" => "google",
        "claude" => "anthropic",
        "grok" => "xai",
        "together" => "togetherai",
        "fireworks" => "fireworks-ai",
        "novita" => "novita-ai",
        other => other,
    }
    .to_string();
    let local = p == "lmstudio" || p == "ollama";

    if api_key.trim().is_empty() && !local {
        return Err("No API key yet. Open Settings > Piko AI, pick a provider, then paste your API key.".into());
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(45))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {e}"))?;

    let hint = endpoint.unwrap_or_default();
    let base = if hint.trim().is_empty() {
        default_endpoint(&p).to_string()
    } else {
        hint.trim().trim_end_matches('/').to_string()
    };
    let images = image_attachments(&attachments);
    let mut prompt = prompt;
    if !images.is_empty() {
        let names: Vec<String> = images.iter().map(|file| file.name.clone()).collect();
        prompt.push_str(&format!(
            "

(Attached images: {})",
            names.join(", ")
        ));
    }
    let label = if p.is_empty() { "AI".to_string() } else { p.clone() };
    let identity_model = if model.trim().is_empty() {
        default_model(&p).to_string()
    } else {
        model.trim().to_string()
    };
    let system = system_prompt_for(&prompt, &identity_model);

    match p.as_str() {
        "google" => {
            let m = if model.trim().is_empty() { default_model(&p) } else { model.trim() };
            let url = format!(
                "{}/models/{}:generateContent?key={}",
                base.trim_end_matches('/'),
                m,
                api_key.trim()
            );
            let body = serde_json::json!({
                "system_instruction": {
                    "parts": [{"text": system.as_str()}]
                },
                "contents": [
                    {
                        "role": "user",
                        "parts": gemini_parts(&prompt, &images)
                    }
                ],
                "generationConfig": {
                    "temperature": 0.7,
                    "maxOutputTokens": 4096
                }
            });
            let resp = client.post(&url)
                .json(&body)
                .send()
                .await
                .map_err(|e| connect_error(&label, e))?;

            if !resp.status().is_success() {
                let status = resp.status();
                let txt = resp.text().await.unwrap_or_default();
                return Err(api_error(&label, status, &txt));
            }

            let data: serde_json::Value = resp.json().await.map_err(|e| format!("Invalid JSON: {e}"))?;
            let answer = data["candidates"][0]["content"]["parts"]
                .as_array()
                .map(|parts| {
                    parts
                        .iter()
                        .filter(|part| part["thought"].as_bool() != Some(true))
                        .filter_map(|part| part["text"].as_str())
                        .collect::<Vec<_>>()
                        .join("")
                })
                .unwrap_or_default();
            if answer.trim().is_empty() {
                let block = data["promptFeedback"]["blockReason"]
                    .as_str()
                    .unwrap_or("");
                let finish = data["candidates"][0]["finishReason"]
                    .as_str()
                    .unwrap_or("");
                let reason = if block.is_empty() { finish } else { block };
                return Err(match reason {
                    "" => format!(
                        "{label} returned an empty answer. Try again, or pick another model in Settings > Piko AI."
                    ),
                    "SAFETY" | "PROHIBITED_CONTENT" | "BLOCKLIST" => format!(
                        "{label} blocked this answer for safety ({reason}). Rephrase the request, or pick another model."
                    ),
                    "MAX_TOKENS" => format!(
                        "{label} ran out of output tokens before writing an answer (MAX_TOKENS). Shorten the request or pick another model."
                    ),
                    other => format!(
                        "{label} returned no text ({other}). Try again, or pick another model."
                    ),
                });
            }
            let input_tokens = data["usageMetadata"]["promptTokenCount"].as_u64().unwrap_or(0) as u32;
            let output_tokens = data["usageMetadata"]["candidatesTokenCount"].as_u64().unwrap_or(0) as u32;
            let context_window: u32 = if m.contains("gemini-2.0-flash") {
                1048576
            } else if m.contains("gemini-1.5-pro") {
                2097152
            } else if m.contains("gemini-1.5-flash") {
                1048576
            } else {
                1000000
            };
            Ok(AiAnswer { text: answer, input_tokens, output_tokens, context_window })
        }
        "anthropic" => {
            let m = if model.trim().is_empty() { default_model(&p) } else { model.trim() };
            let url = if base.ends_with("/messages") {
                base.clone()
            } else {
                format!("{}/messages", base.trim_end_matches('/'))
            };
            let body = serde_json::json!({
                "model": m,
                "max_tokens": 4096,
                "system": system.as_str(),
                "messages": [
                    {"role": "user", "content": claude_blocks(&prompt, &images)}
                ]
            });
            let resp = client.post(&url)
                .header("x-api-key", api_key.trim())
                .header("anthropic-version", "2023-06-01")
                .header("content-type", "application/json")
                .json(&body)
                .send()
                .await
                .map_err(|e| connect_error(&label, e))?;

            if !resp.status().is_success() {
                let status = resp.status();
                let txt = resp.text().await.unwrap_or_default();
                return Err(api_error(&label, status, &txt));
            }

            let data: serde_json::Value = resp.json().await.map_err(|e| format!("Invalid JSON: {e}"))?;
            let answer = data["content"][0]["text"]
                .as_str()
                .unwrap_or("No response from Claude")
                .to_string();
            let input_tokens = data["usage"]["input_tokens"].as_u64().unwrap_or(0) as u32;
            let output_tokens = data["usage"]["output_tokens"].as_u64().unwrap_or(0) as u32;
            let context_window: u32 = 200000;
            Ok(AiAnswer { text: answer, input_tokens, output_tokens, context_window })
        }
        _ => {
            let m = if model.trim().is_empty() { default_model(&p) } else { model.trim() };
            let url = if base.ends_with("/chat/completions") {
                base.clone()
            } else {
                format!("{}/chat/completions", base.trim_end_matches('/'))
            };
            let body = serde_json::json!({
                "model": m,
                "messages": [
                    {
                        "role": "system",
                        "content": system.as_str()
                    },
                    {"role": "user", "content": openai_content(&prompt, &images)}
                ]
            });
            let mut request = client.post(&url).json(&body);
            if !api_key.trim().is_empty() {
                request = request.bearer_auth(api_key.trim());
            }
            let resp = request
                .send()
                .await
                .map_err(|e| connect_error(&label, e))?;

            if !resp.status().is_success() {
                let status = resp.status();
                let txt = resp.text().await.unwrap_or_default();
                return Err(api_error(&label, status, &txt));
            }

            let data: serde_json::Value = resp.json().await.map_err(|e| format!("Invalid JSON: {e}"))?;
            let answer = data["choices"][0]["message"]["content"]
                .as_str()
                .unwrap_or("No response")
                .to_string();
            let input_tokens = data["usage"]["prompt_tokens"].as_u64().unwrap_or(0) as u32;
            let output_tokens = data["usage"]["completion_tokens"].as_u64().unwrap_or(0) as u32;
            let context_window: u32 = 0;
            Ok(AiAnswer { text: answer, input_tokens, output_tokens, context_window })
        }
    }
}

fn output_dir(app: &AppHandle) -> PathBuf {
    let base = app
        .path()
        .download_dir()
        .or_else(|_| app.path().document_dir())
        .unwrap_or_else(|_| std::env::temp_dir());
    let dir = base.join("Piko");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn unique_path(dir: &std::path::Path, hint: &str, extension: &str) -> PathBuf {
    let mut slug: String = hint
        .chars()
        .map(|ch| if ch.is_alphanumeric() { ch } else { '-' })
        .collect();
    while slug.contains("--") {
        slug = slug.replace("--", "-");
    }
    let slug = slug.trim_matches('-').chars().take(48).collect::<String>();
    let base = if slug.is_empty() {
        "piko-answer".to_string()
    } else {
        slug
    };
    let mut candidate = dir.join(format!("{base}.{extension}"));
    let mut index = 2;
    while candidate.exists() {
        candidate = dir.join(format!("{base}-{index}.{extension}"));
        index += 1;
    }
    candidate
}

#[tauri::command]
fn save_output(
    app: AppHandle,
    text: String,
    name_hint: String,
    extension: Option<String>,
) -> Result<String, String> {
    if text.trim().is_empty() {
        return Err("There is no text to save.".into());
    }
    let ext = extension
        .unwrap_or_else(|| "md".into())
        .trim_start_matches('.')
        .to_string();
    let path = unique_path(&output_dir(&app), &name_hint, if ext.is_empty() { "md" } else { &ext });
    std::fs::write(&path, text).map_err(|error| format!("Gagal menyimpan: {error}"))?;
    Ok(path.to_string_lossy().to_string())
}

/* files the model writes */

#[derive(Deserialize, Clone)]
struct OutFile {
    path: String,
    content: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct SavedArtifact {
    path: String,
    kind: String,
    names: Vec<String>,
    bytes: u64,
}

fn safe_member(path: &str) -> String {
    let parts: Vec<String> = path
        .replace('\\', "/")
        .split('/')
        .filter(|part| !part.is_empty() && *part != "." && *part != "..")
        .map(|part| part.replace(':', "_").trim().to_string())
        .filter(|part| !part.is_empty())
        .collect();
    if parts.is_empty() {
        "file.txt".into()
    } else {
        parts.join("/")
    }
}

#[tauri::command]
fn save_files(app: AppHandle, _hint: String, files: Vec<OutFile>) -> Result<SavedArtifact, String> {
    let files: Vec<(String, String)> = files
        .into_iter()
        .map(|file| (safe_member(&file.path), file.content))
        .filter(|(_, content)| !content.trim().is_empty())
        .collect();
    if files.is_empty() {
        return Err("This answer has no file, or the file body is empty.".into());
    }
    let dir = output_dir(&app);

    if files.len() == 1 {
        let (name, content) = &files[0];
        let (stem, ext) = match name.rsplit_once('.') {
            Some((stem, ext)) if !stem.is_empty() && !ext.is_empty() => (stem.to_string(), ext.to_string()),
            _ => (name.clone(), "txt".to_string()),
        };
        let leaf = stem.rsplit('/').next().unwrap_or(&stem).to_string();
        let target = unique_path(&dir, &leaf, &ext);

        let is_bin = matches!(ext.to_lowercase().as_str(), "xlsx" | "xls" | "zip" | "pdf" | "png" | "jpg" | "jpeg");
        let mut wrote_bytes = None;
        if is_bin {
            use base64::Engine;
            if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(content.trim()) {
                if std::fs::write(&target, &bytes).is_ok() {
                    wrote_bytes = Some(bytes.len() as u64);
                }
            }
        }
        if wrote_bytes.is_none() {
            std::fs::write(&target, content).map_err(|error| format!("Gagal menyimpan: {error}"))?;
        }

        let saved_name = target.file_name().and_then(|n| n.to_str()).unwrap_or(name).to_string();
        return Ok(SavedArtifact {
            path: target.to_string_lossy().to_string(),
            kind: "file".into(),
            names: vec![saved_name],
            bytes: wrote_bytes.unwrap_or_else(|| content.len() as u64),
        });
    }

    let zip_name = {
        let first_path = &files[0].0;
        if let Some((root, _)) = first_path.split_once('/') {
            if !root.is_empty() && root != "." {
                root.to_string()
            } else {
                "project".to_string()
            }
        } else if let Some((stem, _)) = first_path.rsplit_once('.') {
            if !stem.is_empty() && stem != "index" && stem != "main" {
                format!("{stem}-bundle")
            } else {
                "project".to_string()
            }
        } else {
            "project".to_string()
        }
    };
    let target = unique_path(&dir, &zip_name, "zip");
    write_zip(&target, &files)?;

    Ok(SavedArtifact {
        path: target.to_string_lossy().to_string(),
        kind: "zip".into(),
        names: files.iter().map(|(name, _)| name.clone()).collect(),
        bytes: std::fs::metadata(&target).map(|m| m.len()).unwrap_or(0),
    })
}

fn write_zip(target: &std::path::Path, files: &[(String, String)]) -> Result<(), String> {
    let handle = std::fs::File::create(target).map_err(|error| format!("Gagal membuat file: {error}"))?;
    let mut zipper = zip::ZipWriter::new(handle);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Stored);
    for (name, content) in files {
        zipper
            .start_file(name.as_str(), options)
            .map_err(|error| format!("Gagal menulis zip: {error}"))?;
        let is_bin = matches!(name.rsplit('.').next().unwrap_or("").to_lowercase().as_str(), "xlsx" | "xls" | "zip" | "pdf" | "png" | "jpg" | "jpeg");
        let mut written = false;
        if is_bin {
            use base64::Engine;
            if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(content.trim()) {
                if std::io::Write::write_all(&mut zipper, &bytes).is_ok() {
                    written = true;
                }
            }
        }
        if !written {
            std::io::Write::write_all(&mut zipper, content.as_bytes())
                .map_err(|error| format!("Gagal menulis zip: {error}"))?;
        }
    }
    zipper.finish().map_err(|error| format!("Gagal menutup zip: {error}"))?;
    Ok(())
}

#[tauri::command]
fn reveal_path(path: String) -> Result<(), String> {
    let target = std::path::PathBuf::from(&path);
    if !target.exists() {
        return Err("That file is no longer on disk.".into());
    }
    let mut command = std::process::Command::new("explorer.exe");
    if target.is_dir() {
        command.arg(&path);
    } else {
        command.arg(format!("/select,{path}"));
    }
    command
        .spawn()
        .map_err(|error| format!("Could not open folder: {error}"))?;
    Ok(())
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct GeneratedImage {
    path: String,
    data_url: String,
}

#[tauri::command]
async fn generate_image(
    app: AppHandle,
    provider: String,
    api_key: String,
    model: String,
    prompt: String,
    endpoint: Option<String>,
) -> Result<GeneratedImage, String> {
    let p = provider.trim().to_lowercase();
    let p = match p.as_str() {
        "gemini" => "google".to_string(),
        other => other.to_string(),
    };
    if prompt.trim().is_empty() {
        return Err("Describe the image you want first.".into());
    }
    if api_key.trim().is_empty() {
        return Err("No API key yet. Open Settings > Piko AI.".into());
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {e}"))?;
    let hint = endpoint.unwrap_or_default();
    let base = if hint.trim().is_empty() {
        default_endpoint(&p).to_string()
    } else {
        hint.trim().trim_end_matches('/').to_string()
    };

    let (bytes, mime) = match p.as_str() {
        "google" => {
            let m = if model.trim().is_empty() {
                "gemini-2.5-flash-image"
            } else {
                model.trim()
            };
            let url = format!(
                "{}/models/{}:generateContent?key={}",
                base.trim_end_matches('/'),
                m,
                api_key.trim()
            );
            let body = serde_json::json!({
                "contents": [{ "role": "user", "parts": [{ "text": prompt }] }],
                "generationConfig": { "responseModalities": ["TEXT", "IMAGE"] }
            });
            let resp = client.post(&url).json(&body).send().await
                .map_err(|e| connect_error("Image", e))?;
            if !resp.status().is_success() {
                let status = resp.status();
                let txt = resp.text().await.unwrap_or_default();
                return Err(api_error("Google image", status, &txt));
            }
            let data: serde_json::Value = resp.json().await.map_err(|e| format!("Invalid JSON: {e}"))?;
            let parts = data["candidates"][0]["content"]["parts"]
                .as_array()
                .cloned()
                .unwrap_or_default();
            let mut found = None;
            for part in parts {
                if let Some(blob) = part.get("inlineData") {
                    let encoded = blob["data"].as_str().unwrap_or_default();
                    if !encoded.is_empty() {
                        let mime = blob["mimeType"].as_str().unwrap_or("image/png").to_string();
                        found = Some((encoded.to_string(), mime));
                        break;
                    }
                }
            }
            let (encoded, mime) = found.ok_or_else(|| {
                "This model does not return images. Use an image model such as gemini-2.5-flash-image.".to_string()
            })?;
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(encoded.as_bytes())
                .map_err(|e| format!("Unreadable image: {e}"))?;
            (bytes, mime)
        }
        "openai" | "xai" | "openrouter" => {
            let m = if model.trim().is_empty() { "gpt-image-1" } else { model.trim() };
            let url = format!("{}/images/generations", base.trim_end_matches('/'));
            let body = serde_json::json!({
                "model": m,
                "prompt": prompt,
                "n": 1,
                "size": "1024x1024"
            });
            let resp = client.post(&url).bearer_auth(api_key.trim()).json(&body).send().await
                .map_err(|e| connect_error("Image", e))?;
            if !resp.status().is_success() {
                let status = resp.status();
                let txt = resp.text().await.unwrap_or_default();
                return Err(api_error("Image", status, &txt));
            }
            let data: serde_json::Value = resp.json().await.map_err(|e| format!("Invalid JSON: {e}"))?;
            let first = &data["data"][0];
            if let Some(encoded) = first["b64_json"].as_str() {
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(encoded.as_bytes())
                    .map_err(|e| format!("Unreadable image: {e}"))?;
                (bytes, "image/png".to_string())
            } else if let Some(link) = first["url"].as_str() {
                let resp = client.get(link).send().await
                    .map_err(|e| connect_error("Image", e))?;
                let mime = resp
                    .headers()
                    .get("content-type")
                    .and_then(|value| value.to_str().ok())
                    .unwrap_or("image/png")
                    .to_string();
                let bytes = resp.bytes().await.map_err(|e| format!("Image download failed: {e}"))?.to_vec();
                (bytes, mime)
            } else {
                return Err("The provider returned no image. Try another image provider or model.".into());
            }
        }
        _ => {
            return Err(
                "Image generation is not supported by this provider. Use Google (gemini image) or OpenAI/xAI/OpenRouter."
                    .to_string(),
            )
        }
    };

    let extension = match mime.as_str() {
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        _ => "png",
    };
    let path = unique_path(&output_dir(&app), &prompt, extension);
    std::fs::write(&path, &bytes).map_err(|error| format!("Could not save the image: {error}"))?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(GeneratedImage {
        path: path.to_string_lossy().to_string(),
        data_url: format!("data:{mime};base64,{encoded}"),
    })
}

#[derive(Serialize, Clone)]
struct WebHit {
    title: String,
    url: String,
    snippet: String,
}

fn strip_tags(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut in_tag = false;
    for ch in text.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out
}

fn decode_numeric_entities(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("&#") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let Some(end) = after.find(';') else {
            out.push_str(&rest[start..]);
            return out;
        };
        let body = &after[..end];
        let code = if let Some(hex) = body.strip_prefix('x').or_else(|| body.strip_prefix('X')) {
            u32::from_str_radix(hex, 16).ok()
        } else {
            body.parse::<u32>().ok()
        };
        match code.and_then(char::from_u32) {
            Some(ch) => out.push(ch),
            None => out.push_str(&rest[start..start + 2 + end + 1]),
        }
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    out
}

fn decode_entities(text: &str) -> String {
    let text = decode_numeric_entities(text);
    text.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#x27;", "'")
        .replace("&#39;", "'")
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' if i + 2 < bytes.len() => {
                let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok();
                match hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                    Some(value) => {
                        out.push(value);
                        i += 3;
                    }
                    None => {
                        out.push(bytes[i]);
                        i += 1;
                    }
                }
            }
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            byte => {
                out.push(byte);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).to_string()
}

fn normalize_hit_url(href: &str) -> String {
    let raw = href.trim();
    if raw.is_empty() {
        return String::new();
    }
    let target = match raw.find("uddg=") {
        Some(at) => {
            let tail = &raw[at + 5..];
            let end = tail.find('&').unwrap_or(tail.len());
            percent_decode(&tail[..end])
        }
        None => raw.to_string(),
    };
    if target.starts_with("http://") || target.starts_with("https://") {
        target
    } else if target.starts_with("//") {
        format!("https:{target}")
    } else {
        String::new()
    }
}

fn base64url_decode(input: &str) -> Option<String> {
    let mut out: Vec<u8> = Vec::with_capacity(input.len());
    let mut buf: u32 = 0;
    let mut bits: u32 = 0;
    for ch in input.chars() {
        let value = match ch {
            'A'..='Z' => ch as u32 - 'A' as u32,
            'a'..='z' => ch as u32 - 'a' as u32 + 26,
            '0'..='9' => ch as u32 - '0' as u32 + 52,
            '-' | '+' => 62,
            '_' | '/' => 63,
            '=' => break,
            _ => return None,
        };
        buf = (buf << 6) | value;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xFF) as u8);
        }
    }
    String::from_utf8(out).ok()
}

fn bing_hit_url(href: &str) -> String {
    let href = decode_entities(href);
    if let Some(at) = href.find("u=a1") {
        let tail = &href[at + 2..];
        let end = tail.find('&').unwrap_or(tail.len());
        let encoded = &tail[..end];
        let encoded = encoded.strip_prefix("a1").unwrap_or(encoded);
        if let Some(url) = base64url_decode(encoded) {
            if url.starts_with("http://") || url.starts_with("https://") {
                return url;
            }
        }
    }
    normalize_hit_url(&href)
}

fn parse_search_results(html: &str, limit: usize) -> Vec<WebHit> {
    let marker = "class='result-link'>";
    let parts: Vec<&str> = html.split(marker).collect();
    let mut hits: Vec<WebHit> = Vec::new();
    for (index, chunk) in parts.iter().enumerate().skip(1) {
        let title_end = chunk.find("</a>").unwrap_or(0);
        let title = decode_entities(&strip_tags(&chunk[..title_end]))
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        if title.is_empty() {
            continue;
        }

        let previous = parts[index - 1];
        let href = previous
            .rfind("href=\"")
            .map(|at| {
                let tail = &previous[at + 6..];
                let end = tail.find('"').unwrap_or(0);
                tail[..end].to_string()
            })
            .unwrap_or_default();
        let url = normalize_hit_url(&href);
        if url.is_empty() {
            continue;
        }

        let rest = &chunk[title_end..];
        let snippet = match rest.find("class='result-snippet'>") {
            Some(at) => {
                let tail = &rest[at + "class='result-snippet'>".len()..];
                let end = tail.find("</td>").unwrap_or(tail.len());
                decode_entities(&strip_tags(&tail[..end]))
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
            }
            None => String::new(),
        };

        if hits.iter().any(|hit| hit.url == url) {
            continue;
        }
        hits.push(WebHit { title, url, snippet });
        if hits.len() >= limit {
            break;
        }
    }
    hits
}

fn parse_bing_results(html: &str, limit: usize) -> Vec<WebHit> {
    let mut hits: Vec<WebHit> = Vec::new();
    for block in html.split("<li class=\"b_algo\"").skip(1) {
        let head = match block.find("<h2") {
            Some(at) => &block[at..],
            None => continue,
        };
        let title_end = head.find("</h2>").unwrap_or(0);
        let heading = &head[..title_end];
        let title = decode_entities(&strip_tags(heading))
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        if title.is_empty() {
            continue;
        }

        let href = heading
            .find("href=\"")
            .map(|at| {
                let tail = &heading[at + 6..];
                let end = tail.find('"').unwrap_or(0);
                tail[..end].to_string()
            })
            .unwrap_or_default();
        let mut url = bing_hit_url(&href);
        if url.is_empty() {
            if let Some(at) = block.find("<cite") {
                let tail = &block[at..];
                if let Some(gt) = tail.find('>') {
                    let body = &tail[gt + 1..];
                    let end = body.find("</cite>").unwrap_or(0);
                    let cite = decode_entities(&strip_tags(&body[..end]))
                        .replace(" › ", "/")
                        .trim()
                        .to_string();
                    if cite.starts_with("http") {
                        url = cite;
                    }
                }
            }
        }
        if url.is_empty() {
            continue;
        }

        let snippet = match block.find("<p") {
            Some(at) => {
                let tail = &block[at..];
                match tail.find('>') {
                    Some(gt) => {
                        let body = &tail[gt + 1..];
                        let end = body.find("</p>").unwrap_or(body.len());
                        decode_entities(&strip_tags(&body[..end]))
                            .split_whitespace()
                            .collect::<Vec<_>>()
                            .join(" ")
                    }
                    None => String::new(),
                }
            }
            None => String::new(),
        };

        if hits.iter().any(|hit| hit.url == url) {
            continue;
        }
        hits.push(WebHit { title, url, snippet });
        if hits.len() >= limit {
            break;
        }
    }
    hits
}

/*  social profiles */

fn social_username(value: &str) -> Result<String, String> {
    let name = value.trim().trim_start_matches('@');
    if name.is_empty() {
        return Err("Type a username first.".into());
    }
    if name.len() > 30
        || !name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_')
    {
        return Err("A username only carries letters, numbers, dots and underscores.".into());
    }
    Ok(name.to_string())
}

fn social_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
             (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        )
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {e}"))
}

fn brace_object(html: &str, marker: &str) -> Option<String> {
    let start = html.find(marker)? + marker.len();
    let rest = &html[start..];
    let open = rest.find('{')?;
    let mut depth = 0usize;
    let mut in_string = false;
    let mut escaped = false;
    for (index, ch) in rest[open..].char_indices() {
        if in_string {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            continue;
        }
        match ch {
            '"' => in_string = true,
            '{' => depth += 1,
            '}' => {
                depth -= 1;
                if depth == 0 {
                    return Some(rest[open..open + index + 1].to_string());
                }
            }
            _ => {}
        }
    }
    None
}

fn social_count(user: &serde_json::Value, key: &str) -> serde_json::Value {
    match user.get(key).and_then(|value| value.as_i64()) {
        Some(count) => serde_json::json!(count.abs()),
        None => serde_json::Value::Null,
    }
}

fn parse_tiktok_user(html: &str, fallback: &str) -> Result<serde_json::Value, String> {
    let object = brace_object(html, "\"userInfo\":")
        .ok_or_else(|| format!("TikTok returned no profile for @{fallback}."))?;
    let user: serde_json::Value = serde_json::from_str(&object)
        .map_err(|_| "TikTok sent a profile Piko could not read.".to_string())?;
    let handle = user
        .get("uniqueId")
        .and_then(|value| value.as_str())
        .unwrap_or(fallback)
        .to_string();
    let nickname = user
        .get("nickname")
        .and_then(|value| value.as_str())
        .unwrap_or(handle.as_str())
        .to_string();
    Ok(serde_json::json!({
        "platform": "tiktok",
        "username": handle,
        "name": nickname,
        "handle": handle,
        "avatar": user.get("avatarThumbUrl").and_then(|v| v.as_str()).unwrap_or(""),
        "bio": user.get("signature").and_then(|v| v.as_str()).unwrap_or(""),
        "verified": user.get("verified").and_then(|v| v.as_bool()).unwrap_or(false),
        "stats": {
            "followers": social_count(&user, "followerCount"),
            "following": social_count(&user, "followingCount"),
            "posts": social_count(&user, "videoCount"),
            "likes": social_count(&user, "heartCount"),
        },
        "url": format!("https://www.tiktok.com/@{handle}"),
    }))
}

fn parse_x_user(payload: &serde_json::Value, fallback: &str) -> Result<serde_json::Value, String> {
    let user = payload
        .get("user")
        .ok_or_else(|| format!("X returned no profile for @{fallback}."))?;
    let handle = user
        .get("screen_name")
        .and_then(|value| value.as_str())
        .unwrap_or(fallback)
        .to_string();
    let nickname = user
        .get("name")
        .and_then(|value| value.as_str())
        .unwrap_or(handle.as_str())
        .to_string();
    let verified = user
        .get("verification")
        .and_then(|value| value.get("verified"))
        .and_then(|value| value.as_bool())
        .or_else(|| user.get("verified").and_then(|value| value.as_bool()))
        .unwrap_or(false);
    Ok(serde_json::json!({
        "platform": "x",
        "username": handle,
        "name": nickname,
        "handle": handle,
        "avatar": user.get("avatar_url").and_then(|v| v.as_str()).unwrap_or(""),
        "bio": user.get("description").and_then(|v| v.as_str()).unwrap_or(""),
        "verified": verified,
        "stats": {
            "followers": social_count(user, "followers"),
            "following": social_count(user, "following"),
            "posts": social_count(user, "tweets"),
            "likes": social_count(user, "likes"),
        },
        "url": format!("https://x.com/{handle}"),
    }))
}

fn social_crawler_client_as(agent: &str) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(18))
        .user_agent(agent)
        .redirect(reqwest::redirect::Policy::limited(8))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {e}"))
}

fn social_crawler_client() -> Result<reqwest::Client, String> {
    social_crawler_client_as(LINK_PREVIEW_AGENT)
}

const LINK_PREVIEW_AGENT: &str =
    "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)";
const BOT_AGENT: &str =
    "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";
const BROWSER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

async fn social_page(
    client: &reqwest::Client,
    url: &str,
    label: &str,
) -> Result<String, String> {
    let response = client
        .get(url)
        .header(reqwest::header::ACCEPT_LANGUAGE, "en-US,en;q=0.9")
        .send()
        .await
        .map_err(|error| connect_error(label, error))?;
    if response.status() == reqwest::StatusCode::TOO_MANY_REQUESTS {
        return Err(format!("{label} is rate-limiting right now. Try Refresh in a minute."));
    }
    if !response.status().is_success() {
        return Err(format!("{label} answered {}.", response.status()));
    }
    response
        .text()
        .await
        .map_err(|error| format!("{label}: unreadable page ({error})"))
}

fn meta_content(html: &str, property: &str) -> Option<String> {
    let needle = format!("property=\"{property}\"");
    let mut from = 0;
    while let Some(found) = html[from..].find(&needle) {
        let at = from + found;
        let tag_start = html[..at].rfind("<meta").unwrap_or(at);
        let tag_end = html[at..]
            .find('>')
            .map(|end| at + end)
            .unwrap_or(html.len());
        let tag = &html[tag_start..tag_end];
        if let Some(open) = tag.find("content=\"") {
            let rest = &tag[open + 9..];
            if let Some(end) = rest.find('"') {
                return Some(decode_entities(&rest[..end]));
            }
        }
        from = at + needle.len();
    }
    None
}

fn compact_count(text: &str) -> Option<i64> {
    let trimmed = text.trim();
    let token: String = trimmed
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == ',' || *c == '.')
        .collect();
    if token.is_empty() {
        return None;
    }
    let suffix = trimmed[token.len()..].chars().next().map(|c| c.to_ascii_uppercase());
    let number: f64 = token.replace(',', "").parse().ok()?;
    let scale = match suffix {
        Some('K') => 1_000.0,
        Some('M') => 1_000_000.0,
        Some('B') => 1_000_000_000.0,
        _ => 1.0,
    };
    Some((number * scale).round() as i64)
}

fn description_counts(description: &str) -> (Option<i64>, Option<i64>, Option<i64>) {
    let head = description.split(" - ").next().unwrap_or(description);
    let cleaned = head.replace(", ", "\u{1}");
    let mut followers = None;
    let mut following = None;
    let mut posts = None;
    for part in cleaned.split(['\u{1}', '\u{2022}']) {
        let mut words = part.split_whitespace();
        let Some(value) = words.next().and_then(compact_count) else {
            continue;
        };
        let label = words.next().unwrap_or("").to_ascii_lowercase();
        if label.starts_with("following") {
            following = Some(value);
        } else if label.starts_with("follower") {
            followers = Some(value);
        } else if label.starts_with("post") || label.starts_with("thread") {
            posts = Some(value);
        }
    }
    (followers, following, posts)
}

fn parse_meta_profile(
    html: &str,
    platform: &str,
    label: &str,
    fallback: &str,
) -> Result<serde_json::Value, String> {
    let description = meta_content(html, "og:description")
        .ok_or_else(|| format!("{label} returned no public profile for @{fallback}."))?;
    let title = meta_content(html, "og:title").unwrap_or_default();
    let name = title
        .split(" (")
        .next()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(fallback)
        .to_string();
    let handle = title
        .find("(@")
        .and_then(|start| {
            let rest = &title[start + 2..];
            rest.find(')').map(|end| rest[..end].to_string())
        })
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| fallback.to_string());
    if name.is_empty() && description.is_empty() {
        return Err(format!("{label} returned no public profile for @{fallback}."));
    }
    let (followers, following, posts) = description_counts(&description);
    let looks_like_profile = description.to_ascii_lowercase().contains("photos and videos from")
        || followers.is_some()
        || following.is_some()
        || posts.is_some();
    if !looks_like_profile {
        return Err(format!("{label} returned no public profile for @{fallback}."));
    }
    let url = match platform {
        "threads" => format!("https://www.threads.com/@{handle}"),
        _ => format!("https://www.instagram.com/{handle}/"),
    };
    Ok(serde_json::json!({
        "platform": platform,
        "username": handle,
        "name": name,
        "handle": handle,
        "avatar": meta_content(html, "og:image").unwrap_or_default(),
        "bio": "",
        "verified": false,
        "stats": {
            "followers": followers.map(serde_json::Value::from).unwrap_or(serde_json::Value::Null),
            "following": following.map(serde_json::Value::from).unwrap_or(serde_json::Value::Null),
            "posts": posts.map(serde_json::Value::from).unwrap_or(serde_json::Value::Null),
            "likes": serde_json::Value::Null,
        },
        "url": url,
    }))
}

fn social_has_counts(profile: &Option<serde_json::Value>) -> bool {
    profile
        .as_ref()
        .map(|profile| {
            ["followers", "following", "posts"]
                .iter()
                .any(|field| !profile["stats"][field].is_null())
        })
        .unwrap_or(false)
}

async fn instagram_api_profile(client: &reqwest::Client, name: &str) -> Option<serde_json::Value> {
    let response = client
        .get(format!(
            "https://www.instagram.com/api/v1/users/web_profile_info/?username={name}"
        ))
        .header("x-ig-app-id", "936619743392459")
        .header(reqwest::header::ACCEPT, "*/*")
        .header(reqwest::header::REFERER, format!("https://www.instagram.com/{name}/"))
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let payload = response.json::<serde_json::Value>().await.ok()?;
    let user = payload.get("data")?.get("user")?;
    let handle = user
        .get("username")
        .and_then(|value| value.as_str())
        .unwrap_or(name)
        .to_string();
    if handle.is_empty() {
        return None;
    }
    let count = |key: &str| -> serde_json::Value {
        user.get(key)
            .and_then(|edge| edge.get("count"))
            .and_then(|value| value.as_i64())
            .map(serde_json::Value::from)
            .unwrap_or(serde_json::Value::Null)
    };
    let name_text = user
        .get("full_name")
        .and_then(|value| value.as_str())
        .filter(|value| !value.trim().is_empty())
        .unwrap_or(&handle)
        .to_string();
    Some(serde_json::json!({
        "platform": "instagram",
        "username": handle,
        "name": name_text,
        "handle": handle,
        "avatar": user
            .get("profile_pic_url_hd")
            .or_else(|| user.get("profile_pic_url"))
            .and_then(|value| value.as_str())
            .unwrap_or_default(),
        "bio": user.get("biography").and_then(|value| value.as_str()).unwrap_or_default(),
        "verified": user.get("is_verified").and_then(|value| value.as_bool()).unwrap_or(false),
        "stats": {
            "followers": count("edge_followed_by"),
            "following": count("edge_follow"),
            "posts": count("edge_owner_to_timeline_media"),
            "likes": serde_json::Value::Null,
        },
        "url": format!("https://www.instagram.com/{handle}/"),
    }))
}

fn unescape_once(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '\\' && i + 1 < chars.len() {
            match chars[i + 1] {
                '"' => {
                    out.push('"');
                    i += 2;
                    continue;
                }
                '/' => {
                    out.push('/');
                    i += 2;
                    continue;
                }
                '\\' => {
                    out.push('\\');
                    i += 2;
                    continue;
                }
                _ => {}
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

fn unescape_json_ish(html: &str) -> String {
    let mut text = html.to_string();
    for _ in 0..3 {
        text = unescape_once(&text);
    }
    text
}

fn number_after(text: &str, marker: &str) -> Option<i64> {
    let start = text.find(marker)? + marker.len();
    let digits: String = text[start..]
        .chars()
        .skip_while(|c| c.is_whitespace())
        .take_while(|c| c.is_ascii_digit())
        .collect();
    digits.parse().ok()
}

fn string_after(text: &str, marker: &str) -> Option<String> {
    let start = text.find(marker)? + marker.len();
    let rest = &text[start..];
    let end = rest.find('"')?;
    let value = decode_entities(&rest[..end]);
    Some(value)
}

fn parse_instagram_embed(html: &str, fallback: &str) -> Option<serde_json::Value> {
    let text = unescape_json_ish(html);
    let followers = number_after(&text, "\"followers_count\":")
        .or_else(|| number_after(&text, "\"edge_followed_by\":{\"count\":"));
    let posts = number_after(&text, "\"posts_count\":")
        .or_else(|| number_after(&text, "\"edge_owner_to_timeline_media\":{\"count\":"));
    let name = string_after(&text, "\"full_name\":\"")
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    if followers.is_none() && posts.is_none() && name.is_none() {
        return None;
    }
    let handle = string_after(&text, "\"username\":\"")
        .filter(|value| value.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_'))
        .unwrap_or_else(|| fallback.to_string());
    let avatar = string_after(&text, "\"profile_pic_url\":\"").unwrap_or_default();
    Some(serde_json::json!({
        "platform": "instagram",
        "username": handle,
        "name": name.unwrap_or_else(|| fallback.to_string()),
        "handle": handle,
        "avatar": avatar,
        "bio": "",
        "verified": false,
        "stats": {
            "followers": followers.map(serde_json::Value::from).unwrap_or(serde_json::Value::Null),
            "following": serde_json::Value::Null,
            "posts": posts.map(serde_json::Value::from).unwrap_or(serde_json::Value::Null),
            "likes": serde_json::Value::Null,
        },
        "url": format!("https://www.instagram.com/{handle}/"),
    }))
}

fn merge_social_profiles(
    base: Option<serde_json::Value>,
    extra: Option<serde_json::Value>,
) -> Option<serde_json::Value> {
    let (mut base, extra) = match (base, extra) {
        (Some(base), Some(extra)) => (base, extra),
        (Some(base), None) => return Some(base),
        (None, Some(extra)) => return Some(extra),
        (None, None) => return None,
    };
    let Some(extra) = extra.as_object() else {
        return Some(base);
    };
    let Some(slots) = base.as_object_mut() else {
        return Some(base);
    };
    for (key, value) in extra {
        if key == "stats" {
            if let (Some(target), Some(source)) = (
                slots.get_mut("stats").and_then(|value| value.as_object_mut()),
                value.as_object(),
            ) {
                for (field, number) in source {
                    let missing = target.get(field).map(|held| held.is_null()).unwrap_or(true);
                    if missing && !number.is_null() {
                        target.insert(field.clone(), number.clone());
                    }
                }
            }
            continue;
        }
        let empty = slots
            .get(key)
            .map(|held| held.is_null() || held.as_str() == Some(""))
            .unwrap_or(true);
        if empty {
            slots.insert(key.clone(), value.clone());
        }
    }
    Some(base)
}

fn parse_bluesky_profile(
    payload: &serde_json::Value,
    fallback: &str,
) -> Result<serde_json::Value, String> {
    let handle = payload
        .get("handle")
        .and_then(|value| value.as_str())
        .unwrap_or(fallback)
        .to_string();
    if payload.get("did").is_none() {
        return Err(format!("Bluesky returned no profile for @{fallback}."));
    }
    let name = payload
        .get("displayName")
        .and_then(|value| value.as_str())
        .filter(|value| !value.is_empty())
        .unwrap_or(handle.as_str())
        .to_string();
    let verified = payload
        .get("verification")
        .and_then(|value| value.get("verifiedStatus"))
        .and_then(|value| value.as_str())
        .map(|status| status == "valid")
        .unwrap_or(false);
    Ok(serde_json::json!({
        "platform": "bluesky",
        "username": handle,
        "name": name,
        "handle": handle,
        "avatar": payload.get("avatar").and_then(|v| v.as_str()).unwrap_or(""),
        "bio": payload.get("description").and_then(|v| v.as_str()).unwrap_or(""),
        "verified": verified,
        "stats": {
            "followers": social_count(payload, "followersCount"),
            "following": social_count(payload, "followsCount"),
            "posts": social_count(payload, "postsCount"),
            "likes": serde_json::Value::Null,
        },
        "url": format!("https://bsky.app/profile/{handle}"),
    }))
}

#[tauri::command]
async fn social_stats(
    platform: String,
    username: String,
) -> Result<serde_json::Value, String> {
    let name = social_username(&username)?;
    let client = social_client()?;
    match platform.as_str() {
        "tiktok" => {
            let url = format!("https://www.tiktok.com/embed/@{name}");
            let response = client
                .get(&url)
                .header(reqwest::header::ACCEPT_LANGUAGE, "en-US,en;q=0.9")
                .send()
                .await
                .map_err(|error| connect_error("TikTok", error))?;
            if !response.status().is_success() {
                return Err(format!("TikTok answered {}.", response.status()));
            }
            let html = response
                .text()
                .await
                .map_err(|error| format!("TikTok: unreadable page ({error})"))?;
            parse_tiktok_user(&html, &name)
        }
        "x" => {
            let response = client
                .get(format!("https://api.fxtwitter.com/{name}"))
                .send()
                .await
                .map_err(|error| connect_error("X", error))?;
            if !response.status().is_success() {
                return Err(format!("X answered {}.", response.status()));
            }
            let payload = response
                .json::<serde_json::Value>()
                .await
                .map_err(|error| format!("X: unreadable answer ({error})"))?;
            parse_x_user(&payload, &name)
        }
        "instagram" | "threads" => {
            let (url, label) = if platform == "threads" {
                (format!("https://www.threads.com/@{name}"), "Threads")
            } else {
                (format!("https://www.instagram.com/{name}/"), "Instagram")
            };
            let mut merged: Option<serde_json::Value> = None;
            let mut failure = String::new();
            for agent in [LINK_PREVIEW_AGENT, BOT_AGENT] {
                if social_has_counts(&merged) {
                    break;
                }
                let Ok(crawler) = social_crawler_client_as(agent) else {
                    continue;
                };
                match social_page(&crawler, &url, label).await {
                    Ok(html) => {
                        merged = merge_social_profiles(
                            merged,
                            parse_meta_profile(&html, &platform, label, &name).ok(),
                        );
                    }
                    Err(error) => failure = error,
                }
            }
            if platform == "instagram" && !social_has_counts(&merged) {
                if let Ok(client) = social_crawler_client_as(BROWSER_AGENT) {
                    merged = merge_social_profiles(
                        merged,
                        instagram_api_profile(&client, &name).await,
                    );
                }
            }
            if platform == "instagram" && !social_has_counts(&merged) {
                if let Ok(crawler) = social_crawler_client() {
                    let embed_url = format!("https://www.instagram.com/{name}/embed/");
                    match social_page(&crawler, &embed_url, label).await {
                        Ok(html) => {
                            merged = merge_social_profiles(
                                merged,
                                parse_instagram_embed(&html, &name),
                            );
                        }
                        Err(error) => {
                            if failure.is_empty() {
                                failure = error;
                            }
                        }
                    }
                }
            }
            merged.ok_or_else(|| {
                if failure.is_empty() {
                    format!("{label} returned no public profile for @{name}.")
                } else {
                    failure
                }
            })
        }
        "bluesky" => {
            let response = client
                .get("https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile")
                .query(&[("actor", name.as_str())])
                .send()
                .await
                .map_err(|error| connect_error("Bluesky", error))?;
            if !response.status().is_success() {
                return Err(format!("Bluesky answered {}.", response.status()));
            }
            let payload = response
                .json::<serde_json::Value>()
                .await
                .map_err(|error| format!("Bluesky: unreadable answer ({error})"))?;
            parse_bluesky_profile(&payload, &name)
        }
        _ => Err(format!("{platform} has no public profile feed.")),
    }
}

#[tauri::command]
async fn web_search(query: String) -> Result<Vec<WebHit>, String> {
    let q = query.trim().to_string();
    if q.is_empty() {
        return Err("Empty search.".into());
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
             (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        )
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {e}"))?;

    let mut failure = String::new();
    match client
        .get("https://lite.duckduckgo.com/lite/")
        .query(&[("q", q.as_str())])
        .send()
        .await
    {
        Ok(response) if response.status().is_success() => {
            if let Ok(html) = response.text().await {
                let hits = parse_search_results(&html, 6);
                if !hits.is_empty() {
                    return Ok(hits);
                }
            }
        }
        Ok(response) => failure = format!("DuckDuckGo answered {}.", response.status()),
        Err(error) => failure = connect_error("Web search", error),
    }

    match client
        .get("https://www.bing.com/search")
        .query(&[("q", q.as_str()), ("setlang", "en"), ("cc", "US")])
        .send()
        .await
    {
        Ok(response) if response.status().is_success() => {
            let html = response
                .text()
                .await
                .map_err(|e| format!("Web search: unreadable response ({e})"))?;
            let hits = parse_bing_results(&html, 6);
            if !hits.is_empty() {
                return Ok(hits);
            }
            return Err(format!("No web results for \"{q}\". {failure}").trim().to_string());
        }
        Ok(response) => {
            failure = format!("{failure} Bing answered {}.", response.status());
        }
        Err(error) => failure = format!("{failure} {}", connect_error("Bing", error)),
    }

    Err(format!(
        "Search failed. {}\nCheck the connection and try again.",
        failure.trim()
    ))
}

#[tauri::command]
async fn fetch_web_page(url: String) -> Result<String, String> {
    web_tools::fetch_page(&url).await
}

#[tauri::command]
async fn web_weather(location: Option<String>) -> Result<String, String> {
    web_tools::weather(location.as_deref().unwrap_or("")).await
}

#[tauri::command]
async fn web_finance(query: String) -> Result<String, String> {
    web_tools::finance(&query).await
}

#[tauri::command]
async fn web_news(query: Option<String>) -> Result<String, String> {
    web_tools::news(query.as_deref().unwrap_or("")).await
}

fn github_repo_path(repo_url: &str) -> Result<String, String> {
    let url = reqwest::Url::parse(repo_url)
        .map_err(|_| "Enter a valid GitHub repository URL.".to_string())?;
    if url.scheme() != "https"
        || url.host_str() != Some("github.com")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
    {
        return Err("Contributor source must be a GitHub repository URL.".into());
    }

    let segments: Vec<_> = url
        .path_segments()
        .ok_or_else(|| "Enter a valid GitHub repository URL.".to_string())?
        .filter(|segment| !segment.is_empty())
        .collect();
    if segments.len() != 2 {
        return Err("Use a repository URL in the form https://github.com/owner/repo.".into());
    }

    let owner = segments[0];
    let repo = segments[1].strip_suffix(".git").unwrap_or(segments[1]);
    let valid_segment = |segment: &str| {
        !segment.is_empty()
            && segment.len() <= 100
            && segment
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
    };
    if !valid_segment(owner) || !valid_segment(repo) {
        return Err("GitHub repository owner and name contain unsupported characters.".into());
    }

    Ok(format!("{owner}/{repo}"))
}

#[derive(Deserialize)]
struct GithubGraphContributor {
    author: GithubGraphAuthor,
    total: u64,
}

#[derive(Deserialize)]
struct GithubGraphAuthor {
    login: String,
    avatar: String,
}

#[derive(Serialize)]
struct SettingsContributor {
    login: String,
    avatar_url: String,
    html_url: String,
    commits: u64,
}

#[tauri::command]
async fn fetch_repo_contributors(repo_url: String) -> Result<Vec<SettingsContributor>, String> {
    let repo_path = github_repo_path(&repo_url)?;
    let graph_url = format!("https://github.com/{repo_path}/graphs/contributors-data");
    let referer = format!("https://github.com/{repo_path}/graphs/contributors");
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
             (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        )
        .build()
        .map_err(|error| format!("Failed to create HTTP client: {error}"))?;

    let response = client
        .get(graph_url)
        .header(reqwest::header::ACCEPT, "application/json")
        .header("X-Requested-With", "XMLHttpRequest")
        .header(reqwest::header::REFERER, referer)
        .send()
        .await
        .map_err(|error| connect_error("GitHub contributors", error))?;
    if response.status() == reqwest::StatusCode::ACCEPTED {
        return Err(
            "GitHub is preparing this repository's contributor data. Try again shortly.".into(),
        );
    }
    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        return Err(api_error("GitHub contributors", status, &body));
    }

    let rows: Vec<GithubGraphContributor> = response
        .json()
        .await
        .map_err(|error| format!("GitHub returned invalid contributor data: {error}"))?;
    Ok(rows
        .into_iter()
        .map(|row| SettingsContributor {
            html_url: format!("https://github.com/{}", row.author.login),
            login: row.author.login,
            avatar_url: row.author.avatar,
            commits: row.total,
        })
        .collect())
}

#[tauri::command]
fn update_footprint(state: State<'_, AppState>, width: f64, height: f64) {
    state
        .ui
        .footprint_width
        .store(width.clamp(60.0, 1100.0) as i32, Ordering::Relaxed);
    state
        .ui
        .footprint_height
        .store(height.clamp(14.0, 500.0) as i32, Ordering::Relaxed);
}

#[tauri::command]
fn system_notes(limit: Option<usize>) -> notifications::SystemFeed {
    notifications::read(limit.unwrap_or(8).clamp(1, 20))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CursorSnapshot {
    x: i32,
    y: i32,
    window_x: i32,
    window_y: i32,
    scale_factor: f64,
}

#[tauri::command]
fn cursor_snapshot(window: WebviewWindow) -> Result<CursorSnapshot, String> {
    let mut cursor = POINT::default();
    unsafe { GetCursorPos(&mut cursor) }.map_err(|error| error.to_string())?;
    let origin = window.outer_position().map_err(|error| error.to_string())?;
    let scale_factor = window.scale_factor().map_err(|error| error.to_string())?;
    Ok(CursorSnapshot {
        x: cursor.x,
        y: cursor.y,
        window_x: origin.x,
        window_y: origin.y,
        scale_factor,
    })
}

#[tauri::command]
fn piko_ready(window: tauri::WebviewWindow) {
    let _ = window.set_always_on_top(true);
    let _ = window.show();
}

/* agent aura */

static AURA_STATE: Mutex<Option<serde_json::Value>> = Mutex::new(None);
static CURSOR_STATE: Mutex<Option<serde_json::Value>> = Mutex::new(None);

fn aura_payload() -> Option<serde_json::Value> {
    AURA_STATE.lock().ok().and_then(|state| state.clone())
}

fn cursor_payload() -> Option<serde_json::Value> {
    CURSOR_STATE.lock().ok().and_then(|state| state.clone())
}

fn aura_is_active() -> bool {
    aura_payload()
        .and_then(|payload| payload.get("active").and_then(serde_json::Value::as_bool))
        .unwrap_or(false)
}

fn cursor_is_active() -> bool {
    cursor_payload()
        .and_then(|payload| payload.get("active").and_then(serde_json::Value::as_bool))
        .unwrap_or(false)
}

#[tauri::command]
fn agent_cursor_state() -> Option<serde_json::Value> {
    cursor_payload()
}

#[tauri::command]
fn agent_aura_state() -> Option<serde_json::Value> {
    aura_payload()
}

#[tauri::command]
fn set_agent_aura(
    app: AppHandle,
    active: bool,
    color: String,
    agent: String,
    status: String,
) -> Result<(), String> {
    let payload = serde_json::json!({
        "active": active,
        "color": color,
        "agent": agent,
        "status": status,
    });
    if let Ok(mut state) = AURA_STATE.lock() {
        *state = Some(payload.clone());
    }
    let handle = app.clone();
    app.run_on_main_thread(move || apply_agent_aura(&handle, payload))
        .map_err(|error| error.to_string())
}

fn set_capture_excluded(window: &WebviewWindow, excluded: bool) {
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = HWND(hwnd.0 as *mut std::ffi::c_void);
    unsafe {
        let _ = SetWindowDisplayAffinity(
            hwnd,
            WINDOW_DISPLAY_AFFINITY(if excluded { 0x11 } else { 0x0 }),
        );
    }
}

fn style_aura_window(window: &WebviewWindow) {
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = HWND(hwnd.0 as *mut std::ffi::c_void);
    unsafe {
        let _ = SetWindowDisplayAffinity(hwnd, WINDOW_DISPLAY_AFFINITY(0x11));
        let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let extra = (WS_EX_NOACTIVATE.0 | WS_EX_TRANSPARENT.0) as isize;
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, style | extra);
    }
}

const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion --disable-backgrounding-occluded-windows --disable-renderer-backgrounding";

fn build_aura_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let (width, height, x, y, factor) = match app.primary_monitor().ok().flatten() {
        Some(monitor) => (
            monitor.size().width,
            monitor.size().height,
            monitor.position().x,
            monitor.position().y,
            monitor.scale_factor(),
        ),
        None => (1920, 1080, 0, 0, 1.0),
    };
    let factor = if factor > 0.0 { factor } else { 1.0 };
    let window = WebviewWindowBuilder::new(app, "aura", WebviewUrl::App("aura.html".into()))
        .additional_browser_args(BROWSER_ARGS)
        .title("Piko Agent Aura")
        .inner_size(width as f64 / factor, height as f64 / factor)
        .position(x as f64 / factor, y as f64 / factor)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .focused(false)
        .visible(false)
        .build()?;
    let _ = window.set_ignore_cursor_events(true);
    style_aura_window(&window);
    Ok(window)
}

fn ensure_aura_window(app: &AppHandle) -> Option<WebviewWindow> {
    let window = match app.get_webview_window("aura") {
        Some(window) => window,
        None => match build_aura_window(app) {
            Ok(window) => window,
            Err(error) => {
                eprintln!("piko: aura window unavailable: {error}");
                return None;
            }
        },
    };
    if !window.is_visible().unwrap_or(false) {
        let _ = window.set_ignore_cursor_events(true);
        let _ = window.show();
        style_aura_window(&window);
        let _ = window.set_ignore_cursor_events(true);
    }
    Some(window)
}

fn apply_agent_aura(app: &AppHandle, payload: serde_json::Value) {
    let active = payload
        .get("active")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false);
    if !active {
        if let Some(window) = app.get_webview_window("aura") {
            let _ = window.emit("piko://aura", payload);
            if !cursor_is_active() {
                let _ = window.hide();
            }
        }
        return;
    }
    let Some(window) = ensure_aura_window(app) else {
        return;
    };
    let _ = window.emit("piko://aura", payload);
    if let Some(main) = app.get_webview_window("main") {
        raise_without_focus(&main);
    }
}

#[tauri::command]
fn set_agent_cursor(
    app: AppHandle,
    active: bool,
    x: Option<f64>,
    y: Option<f64>,
    label: Option<String>,
    status: Option<String>,
) -> Result<(), String> {
    let label = label
        .unwrap_or_default()
        .chars()
        .take(64)
        .collect::<String>();
    let payload = serde_json::json!({
        "active": active,
        "x": x.map(|value| value.clamp(0.0, 1.0)),
        "y": y.map(|value| value.clamp(0.0, 1.0)),
        "label": label,
        "status": status.unwrap_or_else(|| "idle".into()),
    });
    if let Ok(mut state) = CURSOR_STATE.lock() {
        *state = Some(payload.clone());
    }
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let window = if active {
            match ensure_aura_window(&handle) {
                Some(window) => window,
                None => return,
            }
        } else {
            match handle.get_webview_window("aura") {
                Some(window) => window,
                None => return,
            }
        };
        let _ = window.emit("piko://cursor", payload);
        if active {
            if let Some(main) = handle.get_webview_window("main") {
                raise_without_focus(&main);
            }
        } else if !aura_is_active() {
            let _ = window.hide();
        }
    })
    .map_err(|error| error.to_string())
}

pub fn run() {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some("--bt") {
        println!(
            "{}",
            serde_json::to_string(&device::scan()).unwrap_or_else(|_| "{}".into())
        );
        return;
    }
    if args.len() > 1 {
        if let Some(code) = integrations::handle_cli(&args) {
            std::process::exit(code);
        }
    }

    if another_instance_is_running() {
        return;
    }

    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            get_snapshot,
            glass_init_shared,
            glass_set_region,
            glass_frame,
            glass_layer_set_visible,
            media_control,
            media_seek,
            audio_state,
            set_audio_volume,
            brightness_state,
            fetch_lyrics,
            agent_aura_state,
            set_agent_aura,
            dismiss_agent,
            agent_approvals,
            agent_approval_answer,
            set_agent_access,
            open_path,
            open_url,
            open_settings,
            clip_remove,
            clip_clear,
            shelf_remove,
            shelf_clear,
            shelf_drag_out,
            update_footprint,
            system_notes,
            cursor_snapshot,
            open_settings_window,
            ocr_begin,
            ocr_raise_notch,
            ocr_frame,
            ocr_run,
            ocr_cancel,
            set_shortcuts,
            ask_ai,
            save_output,
            save_files,
            reveal_path,
            generate_image,
            web_search,
            fetch_web_page,
            fetch_repo_contributors,
            social_stats,
            web_weather,
            sys_monitor::get_system_metrics,
            get_start_with_windows,
            set_start_with_windows,
            sync_tray_notch_size,
            web_finance,
            web_news,
            piko_ready,
            set_ai_mode,
            read_file_attachment,
            agent_desktop_available,
            agent_desktop_guide,
            agent_desktop_snapshot,
            agent_desktop_action,
            agent_desktop_bounds,
            agent_desktop_session_start,
            agent_desktop_session_end,
            agent_desktop_cancel,
            agent_desktop_reset_target,
            agent_desktop_monitor,
            set_agent_cursor,
            agent_cursor_state,
            diagnose_storage,
            diagnose_network,
        ])
        .setup(|app| {
            let handle = app.handle().clone();

            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("piko"));
            let _ = std::fs::create_dir_all(&data_dir);
            let shelf = Arc::new(ShelfStore::load(data_dir.join("shelf.json")));
            let clips = Arc::new(ClipStore::load(data_dir.join("clips.json")));

            let media = media::start(handle.clone());
            let battery = battery::start(handle.clone());
            let device = device::start(handle.clone());
            let ui = Arc::new(UiState::new());

            app.manage(AppState {
                media,
                battery,
                device,
                shelf: shelf.clone(),
                clips: clips.clone(),
                lyrics: lyrics::LyricsService::new(Some(data_dir.join("lyrics-cache.json"))),
                ui: ui.clone(),
            });

            spectrum::start(handle.clone());
            agents::start(handle.clone());
            integrations::auto_install();
            shelf::watch_clipboard(handle.clone(), clips.clone());

            let Some(window) = app.get_webview_window("main") else {
                eprintln!("piko: main window is missing");
                return Ok(());
            };
            // Window starts visible but parked at x:-32000 (tauri.conf.json) so
            // WebView2 composites and registers its OLE IDropTarget at startup —
            // before any drag ever happens. Without this, dropping files shows
            // a ✕ cursor because the drop target is not yet registered.
            position_window(&window);
            set_capture_excluded(&window, false);
            let _ = window.set_ignore_cursor_events(true);
            let _ = window.set_always_on_top(true);

            setup_drag_drop(handle.clone(), &window, shelf, ui.clone());
            start_hover_loop(handle.clone(), window.clone(), ui);
            if let Err(error) = build_tray(&handle) {
                eprintln!("piko: tray unavailable: {error}");
            }

            if let Err(error) = build_settings_window(&handle) {
                eprintln!("piko: settings window unavailable: {error}");
            }
            let (m_w, m_h, m_x, m_y, factor) = match app.primary_monitor().ok().flatten() {
                Some(monitor) => (
                    monitor.size().width,
                    monitor.size().height,
                    monitor.position().x,
                    monitor.position().y,
                    monitor.scale_factor(),
                ),
                None => (1920, 1080, 0, 0, 1.0),
            };
            if let Err(error) = build_ocr_window(&handle, m_w, m_h, m_x, m_y, factor) {
                eprintln!("piko: ocr window unavailable: {error}");
            }
            if let Err(error) = build_aura_window(&handle) {
                eprintln!("piko: aura window unavailable: {error}");
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                if window.label() == "settings" {
                    let _ = window.emit("settings://hiding", ());
                }
                let _ = window.hide();
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running Piko");
}

fn another_instance_is_running() -> bool {
    use windows::core::HSTRING;
    use windows::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS};
    use windows::Win32::System::Threading::CreateMutexW;
    let name = HSTRING::from("Local\\PikoNotchInstance");
    if unsafe { CreateMutexW(None, false, &name) }.is_err() {
        return false;
    }
    unsafe { GetLastError() == ERROR_ALREADY_EXISTS }
}

fn position_window(window: &tauri::WebviewWindow) {
    let monitor = window
        .primary_monitor()
        .ok()
        .flatten()
        .or_else(|| window.current_monitor().ok().flatten());
    let Some(monitor) = monitor else {
        return;
    };
    let Ok(window_size) = window.outer_size() else {
        return;
    };
    let monitor_size = monitor.size();
    let monitor_position = monitor.position();
    let x =
        monitor_position.x + ((monitor_size.width as i32 - window_size.width as i32) / 2).max(0);
    let _ = window.set_position(tauri::PhysicalPosition::new(x, monitor_position.y));
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum NotchSize {
    Auto,
    Small,
    Medium,
    Large,
    Xlarge,
}

impl NotchSize {
    const ALL: [NotchSize; 5] = [
        NotchSize::Auto,
        NotchSize::Small,
        NotchSize::Medium,
        NotchSize::Large,
        NotchSize::Xlarge,
    ];

    fn zoom(self) -> f64 {
        match self {
            NotchSize::Auto | NotchSize::Small => 1.0,
            NotchSize::Medium => 1.15,
            NotchSize::Large => 1.3,
            NotchSize::Xlarge => 1.5,
        }
    }

    fn scale_and_auto(self) -> (u32, bool) {
        match self {
            NotchSize::Auto => (85, true),
            NotchSize::Small => (100, false),
            NotchSize::Medium => (115, false),
            NotchSize::Large => (130, false),
            NotchSize::Xlarge => (150, false),
        }
    }

    fn from_scale_and_auto(scale: u32, auto: bool) -> Option<NotchSize> {
        if auto {
            return Some(NotchSize::Auto);
        }
        match scale {
            100 => Some(NotchSize::Small),
            115 => Some(NotchSize::Medium),
            130 => Some(NotchSize::Large),
            150 => Some(NotchSize::Xlarge),
            _ => None,
        }
    }

    fn menu_id(self) -> &'static str {
        match self {
            NotchSize::Auto => "size_auto",
            NotchSize::Small => "size_small",
            NotchSize::Medium => "size_medium",
            NotchSize::Large => "size_large",
            NotchSize::Xlarge => "size_xlarge",
        }
    }

    fn from_menu_id(id: &str) -> Option<NotchSize> {
        NotchSize::ALL.into_iter().find(|size| size.menu_id() == id)
    }
}

struct TrayMenu {
    start_with_windows: CheckMenuItem<Wry>,
    sizes: Vec<(NotchSize, CheckMenuItem<Wry>)>,
    current: Mutex<NotchSize>,
    config: PathBuf,
    window_base: Mutex<Option<(f64, f64)>>,
}

#[derive(Default, Serialize, Deserialize)]
struct TrayConfig {
    #[serde(default)]
    notch_size: Option<NotchSize>,
}

fn load_tray_config(path: &Path) -> TrayConfig {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn save_tray_config(path: &Path, size: NotchSize) {
    let config = TrayConfig {
        notch_size: Some(size),
    };
    let Ok(raw) = serde_json::to_string_pretty(&config) else {
        return;
    };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let _ = std::fs::write(path, raw);
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

const AUTOSTART_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const AUTOSTART_NAME: &str = "Piko";

fn autostart_enabled() -> bool {
    let key = wide(AUTOSTART_KEY);
    let name = wide(AUTOSTART_NAME);
    let mut buffer = [0u16; 512];
    let mut size = (buffer.len() * 2) as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            PCWSTR(key.as_ptr()),
            PCWSTR(name.as_ptr()),
            RRF_RT_REG_SZ,
            None,
            Some(buffer.as_mut_ptr() as *mut core::ffi::c_void),
            Some(&mut size),
        )
    };
    status == ERROR_SUCCESS
}

fn set_autostart(enabled: bool) {
    let key = wide(AUTOSTART_KEY);
    let name = wide(AUTOSTART_NAME);
    unsafe {
        let mut handle = HKEY::default();
        let status = RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(key.as_ptr()),
            None,
            KEY_SET_VALUE | KEY_QUERY_VALUE,
            &mut handle,
        );
        if status != ERROR_SUCCESS {
            return;
        }
        if enabled {
            if let Ok(exe) = std::env::current_exe() {
                let path = wide(&format!("\"{}\"", exe.display()));
                let bytes: Vec<u8> = path.iter().flat_map(|unit| unit.to_le_bytes()).collect();
                let _ = RegSetValueExW(handle, PCWSTR(name.as_ptr()), None, REG_SZ, Some(&bytes));
            }
        } else {
            let _ = RegDeleteValueW(handle, PCWSTR(name.as_ptr()));
        }
        let _ = RegCloseKey(handle);
    }
}

fn set_notch_size(app: &AppHandle, size: NotchSize) {
    let Some(tray) = app.try_state::<TrayMenu>() else {
        return;
    };
    for (known, item) in &tray.sizes {
        let _ = item.set_checked(*known == size);
    }
    *tray.current.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = size;
    save_tray_config(&tray.config, size);
    fit_main_window(app, size.zoom());
    let (scale, auto) = size.scale_and_auto();
    let _ = app.emit("piko://notch-size", serde_json::json!({ "scale": scale, "auto": auto }));
}

#[tauri::command]
fn get_start_with_windows() -> bool {
    autostart_enabled()
}

#[tauri::command]
fn set_start_with_windows(app: AppHandle, enabled: bool) -> bool {
    set_autostart(enabled);
    let actual = autostart_enabled();
    if let Some(tray) = app.try_state::<TrayMenu>() {
        let _ = tray.start_with_windows.set_checked(actual);
    }
    let _ = app.emit("piko://autostart", actual);
    actual
}

#[tauri::command]
fn sync_tray_notch_size(app: AppHandle, scale: u32, auto: bool) {
    let matched = NotchSize::from_scale_and_auto(scale, auto);
    if let Some(tray) = app.try_state::<TrayMenu>() {
        for (known, item) in &tray.sizes {
            let _ = item.set_checked(matched == Some(*known));
        }
        if let Some(size) = matched {
            *tray.current.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = size;
            save_tray_config(&tray.config, size);
        }
    }
    let clamped = scale.clamp(50, 150);
    let zoom = if clamped > 100 { clamped as f64 / 100.0 } else { 1.0 };
    fit_main_window(&app, zoom);
}

fn fit_main_window(app: &AppHandle, zoom: f64) {
    let Some(tray) = app.try_state::<TrayMenu>() else {
        return;
    };
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Ok(scale) = window.scale_factor() else {
        return;
    };
    let scale = if scale > 0.0 { scale } else { 1.0 };
    let mut base = tray
        .window_base
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if base.is_none() {
        if let Ok(size) = window.outer_size() {
            *base = Some((size.width as f64 / scale, size.height as f64 / scale));
        }
    }
    let Some((base_w, base_h)) = *base else {
        return;
    };
    let width = base_w * zoom;
    let height = base_h * zoom;
    let _ = window.set_size(tauri::LogicalSize::new(width, height));
    if let Ok(Some(monitor)) = window.primary_monitor() {
        let monitor_scale = monitor.scale_factor();
        let monitor_scale = if monitor_scale > 0.0 {
            monitor_scale
        } else {
            1.0
        };
        let x = (monitor.size().width as f64 / monitor_scale - width) / 2.0;
        let y = monitor.position().y as f64 / monitor_scale;
        let _ = window.set_position(tauri::LogicalPosition::new(x, y));
    }
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let config = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("piko"))
        .join("tray.json");
    let current_size = load_tray_config(&config).notch_size.unwrap_or(NotchSize::Auto);

    let settings = MenuItem::with_id(app, "settings", "Settings…", true, None::<&str>)?;
    let group_top = PredefinedMenuItem::separator(app)?;
    let start_with_windows = CheckMenuItem::with_id(
        app,
        "start_with_windows",
        "Start with Windows",
        true,
        autostart_enabled(),
        None::<&str>,
    )?;
    let minimal =
        CheckMenuItem::with_id(app, "minimal_notch", "Minimal notch", true, false, None::<&str>)?;
    let size_auto =
        CheckMenuItem::with_id(app, "size_auto", "Auto", true, current_size == NotchSize::Auto, None::<&str>)?;
    let size_small = CheckMenuItem::with_id(
        app,
        "size_small",
        "Small (100%)",
        true,
        current_size == NotchSize::Small,
        None::<&str>,
    )?;
    let size_medium = CheckMenuItem::with_id(
        app,
        "size_medium",
        "Medium (115%)",
        true,
        current_size == NotchSize::Medium,
        None::<&str>,
    )?;
    let size_large = CheckMenuItem::with_id(
        app,
        "size_large",
        "Large (130%)",
        true,
        current_size == NotchSize::Large,
        None::<&str>,
    )?;
    let size_xlarge = CheckMenuItem::with_id(
        app,
        "size_xlarge",
        "Extra large (150%)",
        true,
        current_size == NotchSize::Xlarge,
        None::<&str>,
    )?;
    let size_menu = Submenu::with_items(
        app,
        "Notch size",
        true,
        &[&size_auto, &size_small, &size_medium, &size_large, &size_xlarge],
    )?;
    let group_mid = PredefinedMenuItem::separator(app)?;
    let show = MenuItem::with_id(app, "show", "Show Piko", true, None::<&str>)?;
    let ask_ai = MenuItem::with_id(app, "ask_ai", "Ask Piko AI (Ctrl+Shift+Space)", true, None::<&str>)?;
    let group_bottom = PredefinedMenuItem::separator(app)?;
    let about = MenuItem::with_id(app, "about", "About Piko", true, None::<&str>)?;
    let exit = MenuItem::with_id(app, "quit", "Exit", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &settings,
            &group_top,
            &start_with_windows,
            &minimal,
            &size_menu,
            &group_mid,
            &show,
            &ask_ai,
            &group_bottom,
            &about,
            &exit,
        ],
    )?;

    app.manage(TrayMenu {
        start_with_windows,
        sizes: vec![
            (NotchSize::Auto, size_auto),
            (NotchSize::Small, size_small),
            (NotchSize::Medium, size_medium),
            (NotchSize::Large, size_large),
            (NotchSize::Xlarge, size_xlarge),
        ],
        current: Mutex::new(current_size),
        config,
        window_base: Mutex::new(None),
    });

    let mut builder = TrayIconBuilder::with_id("piko-tray")
        .tooltip("Piko")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "quit" => app.exit(0),
            "show" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
            "minimal_notch" => {
                let _ = app.emit("piko://toggle-minimal", ());
            }
            "ask_ai" => {
                let _ = app.emit("piko://open-ai", ());
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }
            "settings" => {
                if let Err(error) = show_settings_window(app) {
                    eprintln!("piko: settings window failed: {error}");
                }
            }
            "start_with_windows" => {
                set_autostart(!autostart_enabled());
                let actual = autostart_enabled();
                if let Some(tray) = app.try_state::<TrayMenu>() {
                    let _ = tray.start_with_windows.set_checked(actual);
                }
                let _ = app.emit("piko://autostart", actual);
            }
            "about" => {
                if let Err(error) = show_settings_window(app) {
                    eprintln!("piko: settings window failed: {error}");
                }
                let _ = app.emit("settings://goto", "about");
            }
            id => {
                if let Some(size) = NotchSize::from_menu_id(id) {
                    set_notch_size(app, size);
                }
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

fn build_settings_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    WebviewWindowBuilder::new(app, "settings", WebviewUrl::App("settings.html".into()))
        .additional_browser_args(BROWSER_ARGS)
        .title("Piko Settings")
        .inner_size(660.0, 580.0)
        .resizable(false)
        .minimizable(true)
        .maximizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .center()
        .visible(false)
        .skip_taskbar(false)
        .build()
}

fn reveal_settings_window(window: &WebviewWindow) -> tauri::Result<()> {
    let was_minimized = window.is_minimized().unwrap_or(false);
    let already_visible = window.is_visible().unwrap_or(false);
    window.show()?;
    center_settings_window(window);
    let _ = window.unminimize();
    let _ = window.set_focus();
    let _ = window.emit("settings://shown", was_minimized || already_visible);
    Ok(())
}

fn show_settings_window(app: &AppHandle) -> tauri::Result<()> {
    let window = match app.get_webview_window("settings") {
        Some(window) => window,
        None => build_settings_window(app)?,
    };
    if let Err(error) = reveal_settings_window(&window) {
        eprintln!("piko: settings window show failed: {error}");
        let _ = window.destroy();
        let rebuilt = build_settings_window(app)?;
        reveal_settings_window(&rebuilt)?;
    }
    Ok(())
}

fn center_settings_window(window: &tauri::WebviewWindow) {
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| window.primary_monitor().ok().flatten());
    let (Some(monitor), Ok(size)) = (monitor, window.outer_size()) else {
        return;
    };
    let area = monitor.size();
    let origin = monitor.position();
    let x = origin.x + (area.width as i32 - size.width as i32) / 2;
    let y = origin.y + (area.height as i32 - size.height as i32) / 2;
    let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
}

#[tauri::command]
fn open_settings_window(app: AppHandle) -> Result<(), String> {
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let result = show_settings_window(&handle).map_err(|error| error.to_string());
        if let Err(error) = &result {
            eprintln!("piko: settings window failed: {error}");
        }
        let _ = tx.send(result);
    })
    .map_err(|error| error.to_string())?;
    rx.recv().map_err(|error| error.to_string())?
}

/* offline OCR */

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct OcrFrame {
    data: String,
    width: u32,
    height: u32,
}

static OCR_FRAME: std::sync::Mutex<Option<OcrFrame>> = std::sync::Mutex::new(None);

static OCR_BEGIN: AtomicBool = AtomicBool::new(false);

static OCR_SESSION: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Copy)]
struct Accel {
    ctrl: bool,
    alt: bool,
    shift: bool,
    win: bool,
    vk: i32,
}

impl Accel {
    const NONE: Accel = Accel {
        ctrl: false,
        alt: false,
        shift: false,
        win: false,
        vk: 0,
    };

    fn parse(value: &str) -> Accel {
        let raw = value.trim().to_ascii_lowercase();
        let separator = if raw.contains('+') { '+' } else { '-' };
        let mut accel = Accel::NONE;
        for token in raw.split(separator).map(str::trim).filter(|t| !t.is_empty()) {
            match token {
                "ctrl" | "control" => accel.ctrl = true,
                "alt" | "option" => accel.alt = true,
                "shift" => accel.shift = true,
                "win" | "meta" | "cmd" | "super" => accel.win = true,
                key => accel.vk = vk_for(key).unwrap_or(0),
            }
        }
        accel
    }

    fn down(&self, ctrl: bool, alt: bool, shift: bool, win: bool) -> bool {
        self.vk != 0
            && self.ctrl == ctrl
            && self.alt == alt
            && self.shift == shift
            && self.win == win
            && unsafe { GetAsyncKeyState(self.vk) } as u16 & 0x8000 != 0
    }
}

fn vk_for(key: &str) -> Option<i32> {
    let named = match key {
        "space" => 0x20,
        "tab" => 0x09,
        "enter" | "return" => 0x0D,
        "escape" | "esc" => 0x1B,
        "backspace" => 0x08,
        "delete" | "del" => 0x2E,
        "insert" | "ins" => 0x2D,
        "home" => 0x24,
        "end" => 0x23,
        "pageup" | "pgup" => 0x21,
        "pagedown" | "pgdn" => 0x22,
        "up" | "arrowup" => 0x26,
        "down" | "arrowdown" => 0x28,
        "left" | "arrowleft" => 0x25,
        "right" | "arrowright" => 0x27,
        "minus" => 0xBD,
        "equal" => 0xBB,
        "comma" => 0xBC,
        "period" => 0xBE,
        "slash" => 0xBF,
        "backslash" => 0xDC,
        "semicolon" => 0xBA,
        "quote" => 0xDE,
        "bracketleft" => 0xDB,
        "bracketright" => 0xDD,
        "backquote" => 0xC0,
        _ => 0,
    };
    if named != 0 {
        return Some(named);
    }
    if key.len() == 1 {
        let ch = key.chars().next()?;
        if ch.is_ascii_alphanumeric() {
            return Some(ch.to_ascii_uppercase() as i32);
        }
        return None;
    }
    if let Some(number) = key.strip_prefix('f').and_then(|n| n.parse::<i32>().ok()) {
        if (1..=24).contains(&number) {
            return Some(0x6F + number);
        }
    }
    None
}

static AI_HOTKEY: Mutex<Accel> = Mutex::new(Accel::NONE);
static AGENT_HOTKEY: Mutex<Accel> = Mutex::new(Accel::NONE);
static AI_ENABLED: AtomicBool = AtomicBool::new(true);

#[tauri::command]
fn set_shortcuts(ai: String, agent: String, enabled: bool) {
    if let Ok(mut slot) = AI_HOTKEY.lock() {
        *slot = Accel::parse(&ai);
    }
    if let Ok(mut slot) = AGENT_HOTKEY.lock() {
        *slot = Accel::parse(&agent);
    }
    AI_ENABLED.store(enabled, Ordering::Relaxed);
}

fn watched_hotkey(slot: &Mutex<Accel>) -> Accel {
    match slot.lock() {
        Ok(guard) => *guard,
        Err(poisoned) => *poisoned.into_inner(),
    }
}

fn restore_shell(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(window) = handle.get_webview_window("ocr") {
            let _ = window.hide();
        }
        if let Some(main_window) = handle.get_webview_window("main") {
            let _ = main_window.show();
            let _ = main_window.set_focus();
        }
        if let Some(aura) = handle.get_webview_window("aura") {
            if let Some(state) = aura_payload() {
                if state
                    .get("active")
                    .and_then(serde_json::Value::as_bool)
                    .unwrap_or(false)
                {
                    let _ = aura.show();
                    style_aura_window(&aura);
                    let _ = aura.set_ignore_cursor_events(true);
                    let _ = aura.emit("piko://aura", state);
                }
            }
        }
        if let Some(main_window) = handle.get_webview_window("main") {
            raise_without_focus(&main_window);
        }
    });
}

fn raise_without_focus(window: &WebviewWindow) {
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = HWND(hwnd.0 as *mut std::ffi::c_void);
    unsafe {
        let _ = SetWindowPos(
            hwnd,
            Some(HWND_TOPMOST),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );
    }
}

fn build_ocr_window(app: &AppHandle, width: u32, height: u32, x: i32, y: i32, factor: f64) -> tauri::Result<WebviewWindow> {
    let factor = if factor > 0.0 { factor } else { 1.0 };
    WebviewWindowBuilder::new(app, "ocr", WebviewUrl::App("ocr.html".into()))
        .additional_browser_args(BROWSER_ARGS)
        .title("Piko OCR")
        .inner_size(width as f64 / factor, height as f64 / factor)
        .position(x as f64 / factor, y as f64 / factor)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .visible(false)
        .build()
}

async fn begin_ocr(app: &AppHandle) -> Result<(), String> {
    if OCR_BEGIN.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    let outcome = begin_ocr_inner(app).await;
    OCR_BEGIN.store(false, Ordering::SeqCst);
    outcome
}

async fn begin_ocr_inner(app: &AppHandle) -> Result<(), String> {
    let handle_hide = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(ocr_win) = handle_hide.get_webview_window("ocr") {
            let _ = ocr_win.hide();
        }
        if let Some(main_win) = handle_hide.get_webview_window("main") {
            let _ = main_win.hide();
        }
        if let Some(aura) = handle_hide.get_webview_window("aura") {
            let _ = aura.hide();
        }
    });

    ocr::forget();
    if let Ok(mut slot) = OCR_FRAME.lock() {
        *slot = None;
    }

    tokio::time::sleep(std::time::Duration::from_millis(80)).await;

    let (data, width, height) = match tauri::async_runtime::spawn_blocking(ocr::capture_screen).await {
        Ok(Ok(res)) => res,
        Ok(Err(e)) => {
            restore_shell(app);
            return Err(e);
        }
        Err(join_err) => {
            restore_shell(app);
            return Err(join_err.to_string());
        }
    };

    if let Ok(mut slot) = OCR_FRAME.lock() {
        *slot = Some(OcrFrame {
            data,
            width,
            height,
        });
    }

    let (x, y, factor) = match app.primary_monitor().ok().flatten() {
        Some(monitor) => (
            monitor.position().x,
            monitor.position().y,
            monitor.scale_factor(),
        ),
        None => (0, 0, 1.0),
    };
    let factor = if factor > 0.0 { factor } else { 1.0 };

    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(main_window) = handle.get_webview_window("main") {
            let _ = main_window.show();
            let _ = main_window.set_always_on_top(true);
        }
        if let Some(aura) = handle.get_webview_window("aura") {
            if let Some(state) = aura_payload() {
                if state
                    .get("active")
                    .and_then(serde_json::Value::as_bool)
                    .unwrap_or(false)
                {
                    let _ = aura.show();
                    style_aura_window(&aura);
                    let _ = aura.set_ignore_cursor_events(true);
                    let _ = aura.emit("piko://aura", state);
                }
            }
        }
        if let Some(main_window) = handle.get_webview_window("main") {
            raise_without_focus(&main_window);
        }
        if let Some(window) = handle.get_webview_window("ocr") {
            let _ = window.set_size(tauri::LogicalSize::new(
                width as f64 / factor,
                height as f64 / factor,
            ));
            let _ = window.set_position(tauri::LogicalPosition::new(
                x as f64 / factor,
                y as f64 / factor,
            ));
            let _ = window.show();
            let _ = window.set_focus();
            let _ = window.emit("ocr://refresh", ());
        } else {
            match build_ocr_window(&handle, width, height, x, y, factor) {
                Ok(window) => {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
                Err(error) => {
                    eprintln!("piko: build ocr window failed: {error}");
                    if let Some(main_window) = handle.get_webview_window("main") {
                        let _ = main_window.set_focus();
                    }
                }
            }
        }
        if let Some(main_window) = handle.get_webview_window("main") {
            raise_without_focus(&main_window);
        }
    });

    let session = OCR_SESSION.fetch_add(1, Ordering::SeqCst) + 1;
    let watch = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(180)).await;
        if OCR_SESSION.load(Ordering::SeqCst) == session {
            eprintln!("piko: ocr session never ended — restoring the shell");
            restore_shell(&watch);
            OCR_SESSION.fetch_add(1, Ordering::SeqCst);
        }
    });

    let keeper = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_millis(100)).await;
            if OCR_SESSION.load(Ordering::SeqCst) != session {
                break;
            }
            let handle = keeper.clone();
            let _ = keeper.run_on_main_thread(move || {
                if let Some(main_window) = handle.get_webview_window("main") {
                    raise_without_focus(&main_window);
                }
            });
        }
    });

    Ok(())
}

#[tauri::command]
fn ocr_raise_notch(app: AppHandle) {
    if let Some(main_window) = app.get_webview_window("main") {
        raise_without_focus(&main_window);
    }
}

#[tauri::command]
async fn ocr_begin(app: AppHandle) -> Result<(), String> {
    begin_ocr(&app).await
}

#[tauri::command]
fn ocr_frame() -> Result<OcrFrame, String> {
    OCR_FRAME
        .lock()
        .ok()
        .and_then(|slot| slot.clone())
        .ok_or_else(|| "OCR frame unavailable.".to_string())
}

async fn run_ocr_selection(
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    factor: f64,
) -> Result<String, String> {
    let crop = ocr::crop(x, y, width, height, factor)?;
    let text = tauri::async_runtime::spawn_blocking(move || ocr::read_text(crop))
        .await
        .map_err(|error| error.to_string())??;
    if text.trim().is_empty() {
        return Err("No text could be read in that area.".into());
    }
    if let Ok(mut board) = arboard::Clipboard::new() {
        let _ = board.set_text(text.clone());
    }
    Ok(text)
}

#[tauri::command]
async fn ocr_run(
    app: AppHandle,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    factor: f64,
) -> Result<String, String> {
    let outcome = run_ocr_selection(x, y, width, height, factor).await;
    if let Ok(text) = &outcome {
        let _ = app.emit("piko://ocr-done", serde_json::json!({ "text": text }));
        tokio::time::sleep(Duration::from_millis(480)).await;
        OCR_SESSION.fetch_add(1, Ordering::SeqCst);
        restore_shell(&app);
    }
    outcome
}

#[tauri::command]
fn ocr_cancel(app: AppHandle) {
    ocr::forget();
    if let Some(mut slot) = OCR_FRAME.lock().ok() {
        *slot = None;
    }
    OCR_SESSION.fetch_add(1, Ordering::SeqCst);
    restore_shell(&app);
    let _ = app.emit("piko://ocr-cancelled", ());
}

#[tauri::command]
fn glass_layer_set_visible(window: WebviewWindow, visible: bool) -> Result<(), String> {
    set_capture_excluded(&window, false);
    if let Ok(hwnd) = window.hwnd() {
        glass::set_visible(hwnd.0 as isize, visible);
    }
    Ok(())
}

#[tauri::command]
fn glass_init_shared(window: WebviewWindow) -> Result<bool, String> {
    let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
    let hwnd = window
        .hwnd()
        .map(|handle| handle.0 as isize)
        .map_err(|error| error.to_string())?;
    window
        .with_webview(move |wv| {
            let res = (|| -> Result<(), String> {
                use webview2_com::Microsoft::Web::WebView2::Win32::{
                    COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY, ICoreWebView2Environment12,
                    ICoreWebView2_17,
                };
                use windows::core::{Interface, w};

                unsafe {
                    let env12: ICoreWebView2Environment12 = wv
                        .environment()
                        .cast()
                        .map_err(|e| format!("ICoreWebView2Environment12: {e}"))?;
                    let shared_buf = env12
                        .CreateSharedBuffer(glass::SHARED_BUFFER_SIZE as u64)
                        .map_err(|e| format!("CreateSharedBuffer: {e}"))?;
                    let mut ptr: *mut u8 = std::ptr::null_mut();
                    shared_buf
                        .Buffer(&mut ptr)
                        .map_err(|e| format!("SharedBuffer::Buffer: {e}"))?;
                    let core = wv
                        .controller()
                        .CoreWebView2()
                        .map_err(|e| format!("CoreWebView2: {e}"))?;
                    let wv17: ICoreWebView2_17 = core
                        .cast()
                        .map_err(|e| format!("ICoreWebView2_17: {e}"))?;
                    wv17.PostSharedBufferToScript(
                        &shared_buf,
                        COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_ONLY,
                        w!("{\"kind\":\"piko-glass\"}"),
                    )
                    .map_err(|e| format!("PostSharedBufferToScript: {e}"))?;
                    glass::set_shared_buffer(hwnd, ptr, glass::SHARED_BUFFER_SIZE);
                    std::mem::forget(shared_buf);
                }
                Ok(())
            })();
            let _ = tx.send(res);
        })
        .map_err(|e| e.to_string())?;
    match rx.recv() {
        Ok(Ok(())) => Ok(true),
        Ok(Err(_)) | Err(_) => Ok(false),
    }
}

#[tauri::command]
fn glass_set_region(window: WebviewWindow, x: f64, y: f64, width: f64, height: f64) {
    if let Ok(hwnd) = window.hwnd() {
        glass::set_region(hwnd.0 as isize, x as f32, y as f32, width as f32, height as f32);
    }
}

#[tauri::command]
async fn glass_frame(
    window: WebviewWindow,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    last_seq: Option<u32>,
) -> tauri::ipc::Response {
    let hwnd = if let Ok(hwnd) = window.hwnd() {
        let raw = hwnd.0 as isize;
        glass::set_region(raw, x as f32, y as f32, width as f32, height as f32);
        raw
    } else {
        0
    };
    let Some(frame) = glass::frame_if_newer(hwnd, last_seq) else {
        return tauri::ipc::Response::new(Vec::new());
    };
    tauri::ipc::Response::new(frame.payload.clone())
}

#[tauri::command]
async fn agent_desktop_available() -> bool {
    tauri::async_runtime::spawn_blocking(agent_desktop::available)
        .await
        .unwrap_or(false)
}

#[tauri::command]
async fn agent_desktop_guide() -> String {
    tauri::async_runtime::spawn_blocking(agent_desktop::guide)
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn agent_desktop_snapshot(session: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || agent_desktop::snapshot(session.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn agent_desktop_session_start(
    accent: Option<String>,
    native_cursor: Option<bool>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        agent_desktop::start_session(accent.as_deref(), native_cursor.unwrap_or(false))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn agent_desktop_cancel() {
    agent_desktop::cancel();
}

#[tauri::command]
fn agent_desktop_reset_target() {
    agent_desktop::reset_target();
}

#[tauri::command]
fn agent_desktop_monitor(app: AppHandle) -> serde_json::Value {
    let (x, y, width, height, scale) = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|monitor| {
            (
                monitor.position().x as f64,
                monitor.position().y as f64,
                monitor.size().width as f64,
                monitor.size().height as f64,
                monitor.scale_factor(),
            )
        })
        .unwrap_or((0.0, 0.0, 1.0, 1.0, 1.0));
    serde_json::json!({
        "x": x,
        "y": y,
        "width": width,
        "height": height,
        "scale": scale,
    })
}

#[tauri::command]
async fn agent_desktop_session_end(session: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || agent_desktop::end_session(&session))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn agent_desktop_action(
    kind: String,
    action_ref: Option<String>,
    text: Option<String>,
    key: Option<String>,
    direction: Option<String>,
    amount: Option<i32>,
    app: Option<String>,
    session: Option<String>,
    headed: Option<bool>,
) -> Result<String, String> {
    let mut args = agent_desktop::action_args(
        &kind,
        action_ref.as_deref(),
        text.as_deref(),
        key.as_deref(),
        direction.as_deref(),
        amount,
        app.as_deref(),
        headed.unwrap_or(false),
    )?;
    if let Some(id) = session.filter(|value| agent_desktop::valid_session(value)) {
        args.push("--session".into());
        args.push(id);
    }
    tauri::async_runtime::spawn_blocking(move || agent_desktop::run(&args))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn agent_desktop_bounds(
    app: AppHandle,
    action_ref: String,
    session: Option<String>,
) -> Result<serde_json::Value, String> {
    let bounds = tauri::async_runtime::spawn_blocking(move || {
        agent_desktop::bounds(&action_ref, session.as_deref())
    })
    .await
    .map_err(|e| e.to_string())??;
    let (left, top, width, height) = app
        .primary_monitor()
        .ok()
        .flatten()
        .map(|monitor| {
            (
                monitor.position().x as f64,
                monitor.position().y as f64,
                monitor.size().width as f64,
                monitor.size().height as f64,
            )
        })
        .filter(|(_, _, width, height)| *width > 0.0 && *height > 0.0)
        .unwrap_or((0.0, 0.0, 1.0, 1.0));
    let center_x = bounds.x + bounds.width / 2.0;
    let center_y = bounds.y + bounds.height / 2.0;
    Ok(serde_json::json!({
        "x": bounds.x,
        "y": bounds.y,
        "width": bounds.width,
        "height": bounds.height,
        "nx": ((center_x - left) / width).clamp(0.0, 1.0),
        "ny": ((center_y - top) / height).clamp(0.0, 1.0),
    }))
}

#[tauri::command]
async fn diagnose_storage() -> Result<system_diag::StorageReport, String> {
    tauri::async_runtime::spawn_blocking(system_diag::inspect_storage)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn diagnose_network() -> Result<system_diag::NetworkReport, String> {
    Ok(system_diag::inspect_network().await)
}

fn setup_drag_drop(
    app: AppHandle,
    window: &tauri::WebviewWindow,
    shelf: Arc<ShelfStore>,
    ui: Arc<UiState>,
) {

    let last_over = std::cell::Cell::new(Instant::now() - Duration::from_millis(80));
    window.on_window_event(move |event| {
        let WindowEvent::DragDrop(drag) = event else {
            return;
        };
        match drag {
            DragDropEvent::Enter { position, .. } => {
                let _ = app.emit("piko://shelf-drag", true);
                let _ = app.emit(
                    "piko://shelf-over",
                    serde_json::json!({ "x": position.x, "y": position.y }),
                );
            }
            DragDropEvent::Over { position } => {
                let now = Instant::now();
                if now.duration_since(last_over.get()) >= Duration::from_millis(48) {
                    last_over.set(now);
                    let _ = app.emit(
                        "piko://shelf-over",
                        serde_json::json!({ "x": position.x, "y": position.y }),
                    );
                }
            }
            DragDropEvent::Leave => {
                let _ = app.emit("piko://shelf-drag", false);
            }
            DragDropEvent::Drop { paths, position } => {
                let dropped: Vec<String> = paths
                    .iter()
                    .map(|path| path.to_string_lossy().to_string())
                    .collect();
                let is_ai = ui.is_ai_mode.load(Ordering::Relaxed);
                let _ = app.emit(
                    "piko://shelf-drop",
                    serde_json::json!({ "x": position.x, "y": position.y, "paths": dropped, "isAi": is_ai }),
                );
                let _ = app.emit("piko://shelf-drag", false);
                if !is_ai {
                    let app = app.clone();
                    let shelf = shelf.clone();
                    let paths = paths.to_vec();
                    std::thread::spawn(move || {
                        {
                            let _order = SHELF_ADD_QUEUE
                                .lock()
                                .unwrap_or_else(|poisoned| poisoned.into_inner());
                            let quick = shelf.add_quick(paths);
                            let _ = app.emit("piko://shelf", quick);
                        }
                        let _ = shelf.refresh_thumbnails(|item| {
                            let _ = app.emit("piko://shelf-thumb", item);
                        });
                    });
                }
            }
            _ => {}
        }
    });
}

fn window_class(hwnd: HWND) -> Option<String> {
    let mut buf = [0u16; 256];
    let len = unsafe { GetClassNameW(hwnd, &mut buf) };
    if len <= 0 {
        return None;
    }
    Some(String::from_utf16_lossy(&buf[..len as usize]).to_lowercase())
}

fn get_window_exe_name(hwnd: HWND) -> Option<String> {
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    if pid == 0 {
        return None;
    }
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }.ok()?;
    let mut buf = [0u16; 260];
    let mut size = buf.len() as u32;
    let res = unsafe {
        QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            windows::core::PWSTR(buf.as_mut_ptr()),
            &mut size,
        )
    };
    let _ = unsafe { CloseHandle(handle) };
    if res.is_ok() && size > 0 {
        let full_path = String::from_utf16_lossy(&buf[..size as usize]);
        let exe = full_path
            .rsplit(&['\\', '/'][..])
            .next()
            .unwrap_or(&full_path)
            .to_lowercase();
        return Some(exe);
    }
    None
}

fn monitor_rect(hwnd: HWND) -> Option<RECT> {
    let monitor = unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) };
    if monitor.0.is_null() {
        return None;
    }
    let mut info = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    if unsafe { GetMonitorInfoW(monitor, &mut info) }.as_bool() {
        Some(info.rcMonitor)
    } else {
        None
    }
}

fn same_monitor(a: HWND, b: HWND) -> bool {
    let ma = unsafe { MonitorFromWindow(a, MONITOR_DEFAULTTONEAREST) };
    let mb = unsafe { MonitorFromWindow(b, MONITOR_DEFAULTTONEAREST) };
    !ma.0.is_null() && ma.0 == mb.0
}

struct UiaCache {
    automation: Option<IUIAutomation>,
    item_condition: Option<IUIAutomationCondition>,
    hwnd: isize,
    tab: Option<IUIAutomationElement>,
    scanned_at: Option<Instant>,
}

thread_local! {
    static UIA_CACHE: RefCell<UiaCache> = RefCell::new(UiaCache {
        automation: None,
        item_condition: None,
        hwnd: 0,
        tab: None,
        scanned_at: None,
    });
}

fn browser_tab_rects(hwnd: HWND) -> Option<Vec<RECT>> {
    UIA_CACHE.with(|cell| unsafe {
        let mut cache = cell.borrow_mut();

        if cache.automation.is_none() {
            cache.automation =
                CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok();
        }
        let automation = cache.automation.clone()?;

        if cache.item_condition.is_none() {
            cache.item_condition = automation
                .CreatePropertyCondition(
                    UIA_ControlTypePropertyId,
                    &VARIANT::from(UIA_TabItemControlTypeId.0),
                )
                .ok();
        }
        let item_condition = cache.item_condition.clone()?;

        let mut window = RECT::default();
        if GetWindowRect(hwnd, &mut window).is_err() {
            return None;
        }

        let same_window = cache.hwnd == hwnd.0 as isize;
        let fresh = cache
            .scanned_at
            .map(|at| at.elapsed() < Duration::from_secs(2))
            .unwrap_or(false);

        if same_window && fresh {
            match cache.tab.clone() {
                Some(tab) => {
                    if let Some(rects) = tab_item_rects(&tab, &item_condition) {
                        if strip_offset(&rects, &window).is_some() {
                            return Some(rects);
                        }
                    }
                }
                None => return None,
            }
        }

        let root = automation.ElementFromHandle(hwnd).ok()?;
        let tab_condition = automation
            .CreatePropertyCondition(
                UIA_ControlTypePropertyId,
                &VARIANT::from(UIA_TabControlTypeId.0),
            )
            .ok()?;
        let tabs = root.FindAll(TreeScope_Descendants, &tab_condition).ok()?;
        let tab_count = tabs.Length().unwrap_or(0);

        let mut best: Option<(IUIAutomationElement, Vec<RECT>)> = None;
        let mut best_offset = i32::MAX;
        for index in 0..tab_count {
            let Ok(tab) = tabs.GetElement(index) else {
                continue;
            };
            let Some(items) = tab_item_rects(&tab, &item_condition) else {
                continue;
            };
            let Some(offset) = strip_offset(&items, &window) else {
                continue;
            };
            if offset < best_offset {
                best_offset = offset;
                best = Some((tab, items));
            }
        }

        cache.hwnd = hwnd.0 as isize;
        cache.scanned_at = Some(Instant::now());
        match best {
            Some((tab, rects)) => {
                cache.tab = Some(tab);
                Some(rects)
            }
            None => {
                cache.tab = None;
                None
            }
        }
    })
}

fn strip_offset(items: &[RECT], window: &RECT) -> Option<i32> {
    let top = items.iter().map(|rect| rect.top).min()?;
    let offset = top - window.top;
    (0..=24).contains(&offset).then_some(offset)
}

unsafe fn tab_item_rects(
    tab: &IUIAutomationElement,
    condition: &IUIAutomationCondition,
) -> Option<Vec<RECT>> {
    let items = tab.FindAll(TreeScope_Children, condition).ok()?;
    let count = items.Length().unwrap_or(0);
    let mut rects = Vec::new();
    for index in 0..count {
        let Ok(item) = items.GetElement(index) else {
            continue;
        };
        let Ok(rect) = item.CurrentBoundingRectangle() else {
            continue;
        };
        if rect.right > rect.left && rect.bottom > rect.top {
            rects.push(rect);
        }
    }
    if rects.is_empty() {
        None
    } else {
        Some(rects)
    }
}

fn tab_hit(tab: &RECT, window: &RECT, notch: &RECT) -> bool {
    if tab.top - window.top > 24 || tab.bottom - tab.top > 56 {
        return false;
    }
    let padded = RECT {
        left: tab.left - 2,
        top: tab.top,
        right: tab.right + 2,
        bottom: tab.bottom,
    };
    let overlap_w = notch.right.min(padded.right) - notch.left.max(padded.left);
    let overlap_h = notch.bottom.min(padded.bottom) - notch.top.max(padded.top);
    overlap_w >= 6 && overlap_h >= 6
}

struct UnderNotchProbe {
    centre: POINT,
    skip: HWND,
    pid: u32,
    found: Option<HWND>,
}

unsafe extern "system" fn under_notch_probe(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let probe = &mut *(lparam.0 as *mut UnderNotchProbe);
    if hwnd == probe.skip || hwnd == GetDesktopWindow() || hwnd == GetShellWindow() {
        return BOOL(1);
    }
    if !IsWindowVisible(hwnd).as_bool() || is_cloaked(hwnd) {
        return BOOL(1);
    }
    let mut pid = 0;
    let _ = GetWindowThreadProcessId(hwnd, Some(&mut pid));
    if pid == probe.pid {
        return BOOL(1);
    }
    let mut rect = RECT::default();
    if GetWindowRect(hwnd, &mut rect).is_err()
        || rect.right <= rect.left
        || rect.bottom <= rect.top
    {
        return BOOL(1);
    }
    if probe.centre.x >= rect.left
        && probe.centre.x <= rect.right
        && probe.centre.y >= rect.top
        && probe.centre.y <= rect.bottom
    {
        probe.found = Some(hwnd);
        return BOOL(0);
    }
    BOOL(1)
}

fn is_cloaked(hwnd: HWND) -> bool {
    let mut cloaked = 0u32;
    let result = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            &mut cloaked as *mut u32 as *mut std::ffi::c_void,
            std::mem::size_of::<u32>() as u32,
        )
    };
    result.is_ok() && cloaked != 0
}

fn window_under_notch(piko_hwnd: Option<isize>, notch: RECT) -> Option<HWND> {
    let mut probe = UnderNotchProbe {
        centre: POINT {
            x: notch.left + (notch.right - notch.left) / 2,
            y: notch.top + (notch.bottom - notch.top) / 2,
        },
        skip: piko_hwnd
            .map(|handle| HWND(handle as *mut std::ffi::c_void))
            .unwrap_or(HWND(std::ptr::null_mut())),
        pid: unsafe { GetCurrentProcessId() },
        found: None,
    };
    unsafe {
        let _ = EnumWindows(
            Some(under_notch_probe),
            LPARAM(&mut probe as *mut UnderNotchProbe as isize),
        );
    }
    probe.found
}

fn check_auto_minimize(piko_hwnd: Option<isize>, notch: RECT) -> bool {
    let fg = unsafe { GetForegroundWindow() };
    check_auto_minimize_inner(piko_hwnd, notch, fg)
}

fn check_auto_minimize_inner(piko_hwnd: Option<isize>, notch: RECT, fg: HWND) -> bool {
    if fg.0.is_null() {
        return false;
    }
    let piko = piko_hwnd.map(|handle| HWND(handle as *mut std::ffi::c_void));
    if let Some(piko) = piko {
        if fg == piko {
            return false;
        }
        if !same_monitor(fg, piko) {
            return false;
        }
    }
    let desktop = unsafe { GetDesktopWindow() };
    let shell = unsafe { GetShellWindow() };
    if fg == desktop || fg == shell {
        return false;
    }

    let Some(exe) = get_window_exe_name(fg) else {
        return false;
    };

    let mut rect = RECT::default();
    if unsafe { GetWindowRect(fg, &mut rect) }.is_err() {
        return false;
    }
    let Some(monitor) = monitor_rect(fg) else {
        return false;
    };

    let is_work_app = matches!(
        exe.as_str(),
        "explorer.exe"
            | "code.exe"
            | "devenv.exe"
            | "cmd.exe"
            | "powershell.exe"
            | "windowsterminal.exe"
            | "taskmgr.exe"
            | "slack.exe"
            | "discord.exe"
            | "spotify.exe"
            | "teams.exe"
            | "notion.exe"
            | "notepad.exe"
    );
    if is_work_app {
        return false;
    }

    let under = window_under_notch(piko_hwnd, notch).unwrap_or(fg);
    let under_exe = get_window_exe_name(under).unwrap_or_default();
    let under_class = window_class(under).unwrap_or_default();
    let under_is_browser = matches!(
        under_exe.as_str(),
        "chrome.exe"
            | "msedge.exe"
            | "brave.exe"
            | "firefox.exe"
            | "opera.exe"
            | "vivaldi.exe"
            | "arc.exe"
    ) || under_class.starts_with("chrome_widgetwin")
        || under_class == "mozillawindowclass";
    if under_is_browser {
        let mut under_rect = RECT::default();
        if unsafe { GetWindowRect(under, &mut under_rect) }.is_err() {
            return false;
        }
        let rects = browser_tab_rects(under).unwrap_or_default();
        return rects.iter().any(|tab| tab_hit(tab, &under_rect, &notch));
    }

    let covers_monitor = rect.left <= monitor.left + 2
        && rect.top <= monitor.top + 2
        && rect.right >= monitor.right - 2
        && rect.bottom >= monitor.bottom - 2;
    if !covers_monitor {
        return false;
    }
    if unsafe { IsZoomed(fg) }.as_bool() {
        return false;
    }

    true
}

fn start_hover_loop(app: AppHandle, window: tauri::WebviewWindow, ui: Arc<UiState>) {
    let piko_hwnd = window.hwnd().ok().map(|h| h.0 as isize);
    thread::spawn(move || {
        let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        let mut was_inside = false;
        let mut was_auto_min = false;
        let mut was_lbutton = false;
        let mut drag_from_below = false;
        let mut min_anchor: Option<(f64, f64)> = None;
        let mut hotkey_pressed = false;
        let mut agent_hotkey_pressed = false;
        let mut last_event = Instant::now() - Duration::from_secs(10);
        let mut last_auto_check = Instant::now() - Duration::from_secs(10);
        let mut geom: Option<(i32, i32, u32, u32, f64)> = None;
        let mut geometry_at = Instant::now() - Duration::from_secs(10);
        loop {
            thread::sleep(Duration::from_millis(30));

            let ctrl_down = unsafe { GetAsyncKeyState(VK_CONTROL.0 as i32) } as u16 & 0x8000 != 0;
            let shift_down = unsafe { GetAsyncKeyState(VK_SHIFT.0 as i32) } as u16 & 0x8000 != 0;
            let alt_down = unsafe { GetAsyncKeyState(VK_MENU.0 as i32) } as u16 & 0x8000 != 0;
            let win_down = unsafe { GetAsyncKeyState(VK_LWIN.0 as i32) } as u16 & 0x8000 != 0;
            let ai_hotkey = watched_hotkey(&AI_HOTKEY);
            let focused = window.is_focused().unwrap_or(false);
            let hotkey_match = AI_ENABLED.load(Ordering::Relaxed)
                && !focused
                && ai_hotkey.down(ctrl_down, alt_down, shift_down, win_down);
            if hotkey_match {
                if !hotkey_pressed {
                    hotkey_pressed = true;
                    let _ = app.emit("piko://open-ai", ());
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            } else {
                hotkey_pressed = false;
            }

            let agent_hotkey = watched_hotkey(&AGENT_HOTKEY);
            let agent_match = AI_ENABLED.load(Ordering::Relaxed)
                && agent_hotkey.down(ctrl_down, alt_down, shift_down, win_down);
            if agent_match {
                if !agent_hotkey_pressed {
                    agent_hotkey_pressed = true;
                    let _ = app.emit("piko://open-agent", ());
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            } else {
                agent_hotkey_pressed = false;
            }

            if geom.is_none() || geometry_at.elapsed() >= Duration::from_millis(150) {
                let Ok(position) = window.outer_position() else {
                    continue;
                };
                let Ok(size) = window.outer_size() else {
                    continue;
                };
                geom = Some((
                    position.x,
                    position.y,
                    size.width,
                    size.height,
                    window.scale_factor().unwrap_or(1.0),
                ));
                geometry_at = Instant::now();
            }
            let Some((pos_x, pos_y, size_w, size_h, scale)) = geom else {
                continue;
            };
            let footprint_width = ui.footprint_width.load(Ordering::Relaxed) as f64 * scale;
            let footprint_height = ui.footprint_height.load(Ordering::Relaxed) as f64 * scale;
            let left = pos_x as f64 + (size_w as f64 - footprint_width) / 2.0;
            let top = pos_y as f64;

            if last_auto_check.elapsed() >= Duration::from_millis(400) {
                last_auto_check = Instant::now();
                let (probe_w, probe_h) =
                    min_anchor.unwrap_or((footprint_width, footprint_height));
                let probe_left = pos_x as f64 + (size_w as f64 - probe_w) / 2.0;
                let probe_rect = RECT {
                    left: probe_left as i32,
                    top: top as i32,
                    right: (probe_left + probe_w) as i32,
                    bottom: (top + probe_h) as i32,
                };
                let should_min = check_auto_minimize(piko_hwnd, probe_rect);
                if !should_min {
                    min_anchor = None;
                } else if !was_auto_min {
                    min_anchor = Some((footprint_width, footprint_height));
                }
                if should_min != was_auto_min {
                    was_auto_min = should_min;
                    let _ = app.emit("piko://auto-minimize", should_min);
                }
            }
            let mut point = POINT::default();
            if unsafe { GetCursorPos(&mut point) }.is_err() {
                continue;
            }

            let lbutton_down =
                unsafe { GetKeyState(VK_LBUTTON.0 as i32) } & (u16::MAX as i16 + 1) != 0;
            if lbutton_down && !was_lbutton {
                drag_from_below = (point.y as f64) > top + size_h as f64;
            } else if !lbutton_down {
                drag_from_below = false;
            }
            was_lbutton = lbutton_down;

            let (check_left, check_width, check_height) = if lbutton_down && drag_from_below {
                (pos_x as f64, size_w as f64, size_h as f64)
            } else {
                (left, footprint_width, footprint_height)
            };

            let inside = point.x as f64 >= check_left
                && point.x as f64 <= check_left + check_width
                && point.y as f64 >= top
                && point.y as f64 <= top + check_height;

            if inside != was_inside {
                was_inside = inside;
                let _ = window.set_ignore_cursor_events(!inside);
                if !lbutton_down {
                    let _ = app.emit("piko://hover", inside);
                }
                last_event = Instant::now();
            } else if inside && !lbutton_down && last_event.elapsed() > Duration::from_secs(2) {
                let _ = app.emit("piko://hover", true);
                last_event = Instant::now();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::{
        bing_hit_url, detect_reply_language, github_repo_path, normalize_hit_url,
        parse_bing_results, parse_search_results, tab_hit, user_message_only,
    };
    use windows::Win32::Foundation::RECT;

    fn rect(left: i32, top: i32, right: i32, bottom: i32) -> RECT {
        RECT {
            left,
            top,
            right,
            bottom,
        }
    }

    fn maximized() -> RECT {
        rect(-8, -8, 1928, 1040)
    }

    fn notch() -> RECT {
        rect(846, 0, 1074, 40)
    }

    #[test]
    fn accepts_only_github_repository_urls_for_contributor_data() {
        assert_eq!(
            github_repo_path("https://github.com/example/project.git").unwrap(),
            "example/project"
        );
        assert!(github_repo_path("https://github.com.evil/example/project").is_err());
        assert!(github_repo_path("https://github.com/example/project/tree/main").is_err());
    }

    #[test]
    fn shrinks_when_a_real_tab_sits_under_the_notch() {

        let tabs = [
            rect(28, 0, 210, 41),
            rect(210, 0, 392, 41),
            rect(392, 0, 574, 41),
            rect(574, 0, 756, 41),
            rect(756, 0, 938, 41),
            rect(938, 0, 1120, 41),
        ];
        let hit = tabs.iter().any(|tab| tab_hit(tab, &maximized(), &notch()));
        assert!(hit, "a tab at x=756..1120 overlaps the notch at 846..1074");
    }

    #[test]
    fn stays_put_in_the_empty_tail_of_the_tab_strip() {
        let tabs = [rect(28, 0, 210, 41), rect(210, 0, 392, 41)];
        let hit = tabs.iter().any(|tab| tab_hit(tab, &maximized(), &notch()));
        assert!(!hit, "empty tab-strip space must not shrink the notch");
    }

    #[test]
    fn ignores_editor_tabs_from_electron_apps() {
        let editor_tabs = [rect(266, 35, 386, 65), rect(386, 35, 506, 65)];
        let hit = editor_tabs
            .iter()
            .any(|tab| tab_hit(tab, &maximized(), &notch()));
        assert!(!hit, "editor tabs must not be mistaken for browser tabs");
    }

    #[test]
    fn ignores_sidebar_rows_that_are_tall_and_left_aligned() {
        let rows = [rect(0, 35, 42, 77), rect(0, 77, 42, 119)];
        let hit = rows.iter().any(|tab| tab_hit(tab, &maximized(), &notch()));
        assert!(!hit);
    }

    #[test]
    fn needs_six_pixels_of_contact_on_both_axes() {
        let window = maximized();
        let notch = notch();
        assert!(!tab_hit(&rect(1076, 0, 1200, 41), &window, &notch));
        assert!(!tab_hit(&rect(1066, -20, 1200, 4), &window, &notch));
        assert!(tab_hit(&rect(1066, 0, 1200, 50), &window, &notch));
    }

    #[test]
    fn the_language_comes_from_the_typed_text_only() {
        let prompt = "User: hello there, can you explain how this works\n\n\
[LIVE WEB DATA]\n\
Prioritaskan penghematan token maksimal dan sajikan dokumentasi yang langsung tepat sasaran.";
        assert_eq!(user_message_only(prompt), "hello there, can you explain how this works");

        let with_context = detect_reply_language(user_message_only(prompt));
        let bare = detect_reply_language(user_message_only(
            "User: hello there, can you explain how this works",
        ));
        assert_eq!(with_context, bare);
        assert_ne!(with_context, Some("Indonesian"));

        let indonesian = detect_reply_language(user_message_only(
            "User: halo, tolong jelaskan cara kerja fitur ini dong, saya belum paham sama sekali",
        ));
        assert_ne!(indonesian, Some("English"));

        assert_eq!(detect_reply_language("nama gw siapa"), Some("Indonesian"));
        assert_eq!(detect_reply_language("lu siapa ya"), Some("Indonesian"));

        let mixed = detect_reply_language("why u using this, kenapa gitu dah gajelas banget");
        assert_eq!(mixed, Some("Indonesian"));

        let agent_prompt = "You are Piko Desktop Agent, controlling the user's Windows desktop.\n\n\
WINDOW: Notepad (5 addressable elements)\n\n\
TASK: buka notepad dan tulis pesan selamat pagi buat tim\n\n\
STEP: 1.\n\n\
WHAT HAS HAPPENED SO FAR:\nNothing has happened yet.\n\n\
Rules: act only on refs printed above.";
        assert_eq!(
            user_message_only(agent_prompt),
            "buka notepad dan tulis pesan selamat pagi buat tim"
        );
        assert_eq!(
            detect_reply_language(user_message_only(agent_prompt)),
            Some("Indonesian")
        );
    }

    #[test]
    fn only_the_control_at_the_top_edge_counts_as_the_tab_strip() {

        let window = rect(-8, -8, 1928, 1040);
        assert_eq!(super::strip_offset(&[rect(28, 0, 199, 41)], &window), Some(8));
        assert_eq!(
            super::strip_offset(&[rect(33, 227, 339, 281)], &window),
            None
        );
        assert_eq!(
            super::strip_offset(&[rect(33, -173, 339, -119)], &window),
            None
        );
        assert_eq!(super::strip_offset(&[], &window), None);
    }

    #[test]
    fn a_tab_strip_far_below_the_window_top_is_not_a_browser_tab() {
        let window = rect(111, 128, 1407, 936);
        let notch = rect(846, 100, 1074, 140);
        let tab = rect(805, 183, 987, 211);
        assert!(!tab_hit(&tab, &window, &notch));
    }

    #[test]
    fn decodes_the_duckduckgo_redirect_into_the_real_url() {
        let href = "//duckduckgo.com/l/?uddg=https%3A%2F%2Ftauri.app%2Fstart%2F&rut=abc";
        assert_eq!(normalize_hit_url(href), "https://tauri.app/start/");
        assert_eq!(normalize_hit_url("https://example.com/a"), "https://example.com/a");
        assert_eq!(normalize_hit_url("//example.com/b"), "https://example.com/b");
        assert_eq!(normalize_hit_url("/settings"), "");
    }

    #[test]
    fn reads_search_rows_out_of_the_lite_page() {
        let html = r#"
            <tr><td><a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Ftauri.app%2F&amp;rut=1" class='result-link'>Tauri 2.0 | Tauri</a></td></tr>
            <tr><td class='result-snippet'>The cross-platform <b>app</b> toolkit &amp; more.</td></tr>
            <tr><td><a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fgithub.com%2Ftauri-apps%2Ftauri&amp;rut=2" class='result-link'>tauri-apps/tauri</a></td></tr>
            <tr><td class='result-snippet'>Build smaller, faster, more secure desktop apps.</td></tr>
        "#;
        let hits = parse_search_results(html, 6);
        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0].title, "Tauri 2.0 | Tauri");
        assert_eq!(hits[0].url, "https://tauri.app/");
        assert_eq!(hits[0].snippet, "The cross-platform app toolkit & more.");
        assert_eq!(hits[1].url, "https://github.com/tauri-apps/tauri");
        assert!(hits[1].snippet.starts_with("Build smaller"));
    }

    #[test]
    fn caps_search_rows_and_drops_duplicates() {
        let rows: String = (0..6)
            .map(|i| {
                format!(
                    r#"<a href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fsite{i}.example%2F&amp;rut=1" class='result-link'>Site {i}</a><td class='result-snippet'>row {i}</td>"#
                )
            })
            .collect();
        assert_eq!(parse_search_results(&rows, 4).len(), 4);

        let duplicate = r#"<a href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fsame.example%2F&amp;rut=1" class='result-link'>Same</a><td class='result-snippet'>x</td>"#;
        assert_eq!(
            parse_search_results(&duplicate.repeat(9), 6).len(),
            1,
            "the same url must appear once"
        );
    }

    #[test]
    fn bing_results_survive_its_redirect_wrapper() {
        let html = r#"<ol id="b_results"><li class="b_algo" data-id iid=SERP.1><div class="b_tpcn"><a class="tilk" href="https://www.bing.com/ck/a?!&amp;&amp;p=1&amp;u=a1aHR0cHM6Ly9vcGVuYWkuY29tLw&amp;ntb=1"></a></div><h2><a target="_blank" href="https://www.bing.com/ck/a?!&amp;&amp;p=2&amp;u=a1aHR0cHM6Ly9vcGVuYWkuY29tLw&amp;ntb=1" h="ID=SERP,5127.2">OpenAI</a></h2><p class="b_lineclamp4">AI research &amp; deployment.</p><cite>https://openai.com</cite></li><li class="b_algo" data-id iid=SERP.2><h2><a href="https://www.bing.com/ck/a?!&amp;p=3&amp;u=a1aHR0cHM6Ly9jaGF0Z3B0LmNvbS8&amp;ntb=1">ChatGPT</a></h2><p>Talk to the model.</p></li></ol>"#;
        let hits = parse_bing_results(html, 6);
        assert_eq!(hits.len(), 2, "{} hit(s)", hits.len());
        assert_eq!(hits[0].title, "OpenAI");
        assert_eq!(hits[0].url, "https://openai.com/");
        assert!(hits[0].snippet.contains("AI research & deployment"), "{}", hits[0].snippet);
        assert_eq!(hits[1].url, "https://chatgpt.com/");
        assert_eq!(
            bing_hit_url("https://example.com/direct"),
            "https://example.com/direct"
        );
    }

    #[test]
    #[ignore = "hits the live internet"]
    fn live_search_answers_even_when_duckduckgo_is_blocked() {
        let hits = tauri::async_runtime::block_on(super::web_search("openai".into()))
            .expect("search should fall back to another engine");
        assert!(!hits.is_empty(), "search returned nothing");
        assert!(
            hits.iter().all(|hit| hit.url.starts_with("http")),
            "every hit needs a real destination"
        );
    }
}

#[cfg(test)]
mod artifact_tests {
    use super::*;

    #[test]
    fn paths_cannot_escape_the_output_folder() {
        assert_eq!(safe_member("../../etc/passwd"), "etc/passwd");
        assert_eq!(safe_member(r"C:\Windows\system32\x.dll"), "C_/Windows/system32/x.dll");
        assert_eq!(safe_member("./src/App.tsx"), "src/App.tsx");
        assert_eq!(safe_member(""), "file.txt");
    }

    #[test]
    fn a_project_zip_reads_back_with_every_file() {
        let dir = std::env::temp_dir().join("piko-artifact-test");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("bundle.zip");
        let files = vec![
            ("src/App.tsx".to_string(), "export default function App() {}\n".to_string()),
            ("README.md".to_string(), "# demo\n".to_string()),
        ];
        write_zip(&target, &files).unwrap();

        let mut archive = zip::ZipArchive::new(std::fs::File::open(&target).unwrap()).unwrap();
        assert_eq!(archive.len(), 2);

        let mut body = String::new();
        std::io::Read::read_to_string(&mut archive.by_name("src/App.tsx").unwrap(), &mut body)
            .unwrap();
        assert_eq!(body, "export default function App() {}\n");

        let mut readme = String::new();
        std::io::Read::read_to_string(&mut archive.by_name("README.md").unwrap(), &mut readme)
            .unwrap();
        assert_eq!(readme, "# demo\n");

        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod social_tests {
    use super::*;

    const TIKTOK_EMBED: &str = r#"<html><body><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">{"__DEFAULT_SCOPE__":{"webapp.user-detail":{"userInfo":{"id":"5831967","uniqueId":"charlidamelio","nickname":"charli d\u2019amelio","avatarThumbUrl":"https://p16.tiktokcdn.com/a.jpeg?x=1&y=2","verified":true,"followingCount":1461,"followerCount":160500000,"heartCount":-479365975,"signature":"orca enthusiast"}},"statusCode":0}}}</script></body></html>"#;

    #[test]
    fn tiktok_embed_reads_the_profile_and_its_stats() {
        let profile = parse_tiktok_user(TIKTOK_EMBED, "charlidamelio").unwrap();
        assert_eq!(profile["platform"], "tiktok");
        assert_eq!(profile["name"], "charli d\u{2019}amelio");
        assert_eq!(profile["handle"], "charlidamelio");
        assert_eq!(profile["stats"]["followers"], 160_500_000);
        assert_eq!(profile["stats"]["following"], 1461);
        assert_eq!(profile["stats"]["likes"], 479_365_975);
        assert!(profile["stats"]["posts"].is_null());
        assert_eq!(profile["url"], "https://www.tiktok.com/@charlidamelio");
    }

    #[test]
    fn a_page_without_a_profile_says_so() {
        let error = parse_tiktok_user("<html>login</html>", "nobody").unwrap_err();
        assert!(error.contains("@nobody"), "{error}");
    }

    #[test]
    fn braces_inside_strings_do_not_end_the_object() {
        let html = r#"{"userInfo":{"signature":"a } b","followerCount":7}}"#;
        assert_eq!(
            brace_object(html, "\"userInfo\":").as_deref(),
            Some(r#"{"signature":"a } b","followerCount":7}"#)
        );
    }

    const INSTAGRAM_PAGE: &str = r#"<html><head>
<meta property="og:type" content="profile">
<meta property="og:image" content="https://scontent.cdninstagram.com/a.jpg?v=1&amp;x=2">
<meta property="og:title" content="NASA (&#064;nasa) &#x2022; Instagram photos and videos">
<meta property="og:description" content="104M Followers, 95 Following, 5,038 Posts - See Instagram photos and videos from NASA (&#064;nasa)">
</head></html>"#;

    #[test]
    fn instagram_reads_counts_from_the_crawler_page() {
        let profile = parse_meta_profile(INSTAGRAM_PAGE, "instagram", "Instagram", "nasa").unwrap();
        assert_eq!(profile["platform"], "instagram");
        assert_eq!(profile["name"], "NASA");
        assert_eq!(profile["handle"], "nasa");
        assert_eq!(profile["avatar"], "https://scontent.cdninstagram.com/a.jpg?v=1&x=2");
        assert_eq!(profile["stats"]["followers"], 104_000_000);
        assert_eq!(profile["stats"]["following"], 95);
        assert_eq!(profile["stats"]["posts"], 5_038);
        assert_eq!(profile["url"], "https://www.instagram.com/nasa/");
    }

    #[test]
    fn threads_reads_followers_and_threads() {
        let page = r#"<meta property="og:title" content="Mark Zuckerberg (&#064;zuck) &#x2022; Threads, Say more">
<meta property="og:description" content="5.8M Followers &#x2022; 181 Threads &#x2022; Mostly superintelligence and MMA takes.">"#;
        let profile = parse_meta_profile(page, "threads", "Threads", "zuck").unwrap();
        assert_eq!(profile["name"], "Mark Zuckerberg");
        assert_eq!(profile["stats"]["followers"], 5_800_000);
        assert_eq!(profile["stats"]["posts"], 181);
        assert!(profile["stats"]["following"].is_null());
        assert_eq!(profile["url"], "https://www.threads.com/@zuck");
    }

    #[test]
    fn a_private_instagram_page_is_an_error_not_zeros() {
        let error =
            parse_meta_profile("<html><title>Login</title></html>", "instagram", "Instagram", "nasa")
                .unwrap_err();
        assert!(error.contains("@nasa"), "{error}");
    }

    #[test]
    fn bluesky_reads_the_public_profile() {
        let payload = serde_json::json!({
            "did": "did:plc:z72i7hdynmk6r22z27h6tvur",
            "handle": "bsky.app",
            "displayName": "Bluesky",
            "description": "Social media as it should be.",
            "avatar": "https://cdn.bsky.app/avatar.jpg",
            "followersCount": 4_120_000,
            "followsCount": 312,
            "postsCount": 9_870,
            "verification": { "verifiedStatus": "valid" }
        });
        let profile = parse_bluesky_profile(&payload, "bsky.app").unwrap();
        assert_eq!(profile["name"], "Bluesky");
        assert_eq!(profile["stats"]["followers"], 4_120_000);
        assert_eq!(profile["stats"]["following"], 312);
        assert_eq!(profile["stats"]["posts"], 9_870);
        assert_eq!(profile["verified"], true);
        assert_eq!(profile["url"], "https://bsky.app/profile/bsky.app");
    }

    #[test]
    fn counts_accept_abbreviations_and_separators() {
        assert_eq!(compact_count("104M"), Some(104_000_000));
        assert_eq!(compact_count("1.2B"), Some(1_200_000_000));
        assert_eq!(compact_count("5,038"), Some(5_038));
        assert_eq!(compact_count("95"), Some(95));
        assert_eq!(compact_count("Followers"), None);
    }

    #[test]
    fn usernames_are_checked_before_a_request() {
        assert_eq!(social_username("@charlidamelio").unwrap(), "charlidamelio");
        assert!(social_username(" ").is_err());
        assert!(social_username("bad name").is_err());
        assert!(social_username(&"a".repeat(31)).is_err());
    }
}
