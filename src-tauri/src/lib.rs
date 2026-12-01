mod agent;
mod hardware;
mod media;
mod tools;
mod panels;
mod glass;

// One flat namespace at the crate root, so the command layer below keeps
// reading `media::…`, `agents::…`, `shelf::…` while the files sit in folders.
pub(crate) use agent::{agent_desktop, agents, screen_agent};
pub(crate) use hardware::{audio, battery, brightness, device, notifications, system_diag};
pub(crate) use media::{lyrics, spectrum};
pub(crate) use tools::{integrations, web_tools};
pub(crate) use panels::{ocr, shelf};

use base64::Engine as _;
use battery::{BatteryHandle, BatteryInfo};
use device::DeviceHandle;
use integrations::InstallResult;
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

// Preview image for a file dragged back out of the shelf.
const DRAG_PREVIEW: &[u8] = include_bytes!("../icons/32x32.png");

// All prompt text lives in ../system_prompts, so changing a prompt never
// means editing Rust. One file, one prompt, no numbered profiles.
const SYSTEM_PROMPT: &str = include_str!("../../system_prompts/models/piko.md");
const ENV_CONTEXT: &str = include_str!("../../system_prompts/context/env.md");
const LANGUAGE_KNOWN: &str = include_str!("../../system_prompts/context/language-known.md");
const LANGUAGE_UNKNOWN: &str = include_str!("../../system_prompts/context/language-unknown.md");
const MODEL_IDENTITY: &str = include_str!("../../system_prompts/context/model-identity.md");

// The notch sends the previous turns as `User: … / Piko: …` lines and the
// settings window sends a bare prompt, so the language is read from the last
// thing the user actually wrote.
fn current_message(prompt: &str) -> &str {
    match prompt.rfind("User: ") {
        Some(at) => &prompt[at + "User: ".len()..],
        None => prompt,
    }
}

// Common words in each language, used to count which one dominates a mixed
// message. "why u using this, kenapa gitu dah gajelas banget" is mostly
// Indonesian even though it starts in English, so the answer is Indonesian.
const ID_MARKERS: &[&str] = &[
    "yang", "dan", "di", "ke", "dari", "ini", "itu", "dengan", "untuk", "tidak",
    "nggak", "gak", "kenapa", "gitu", "gini", "dah", "udah", "sudah", "banget",
    "kok", "sih", "nih", "tuh", "kalau", "jadi", "apa", "bagaimana", "bisa",
    "harus", "saya", "aku", "kamu", "anda", "dia", "kita", "mereka", "jangan",
    "mau", "lagi", "saja", "bikin", "kasih", "tolong", "ngapain", "gapapa",
    "gajelas", "bener", "wkwk", "iya", "enggak", "sini", "sana", "sekarang",
    // Short chat messages are mostly pronouns and question words. Without
    // these, "nama gw siapa" had no marker at all and whatlang guessed it was
    // Icelandic, so the whole answer came back in Icelandic.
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

/// The reply follows the language used most in the user's own message, not the
/// first few words and not a saved setting. Word markers decide mixed Latin
/// text; whatlang handles anything with no common markers or an exact tie.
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

    // A handful of words carries too little signal for a statistical guess:
    // whatlang once read the three-word "nama gw siapa" as Icelandic with
    // enough confidence to pass as reliable. Below this size the reply is
    // better left to the "unclear" rule, which follows the user's own words.
    if words.len() < 4 {
        return None;
    }
    let info = whatlang::detect(text)?;
    if !info.is_reliable() {
        return None;
    }
    Some(info.lang().name())
}

/// The notch appends context blocks after the typed text — live diagnostics,
/// the active skills, attachments. Those are not the user's words, so the
/// language has to be read from the message alone: a skill written in another
/// language used to outvote an English question and drag the reply with it.
fn user_message_only(prompt: &str) -> &str {
    // Desktop agent prompts wrap the user's Indonesian/English TASK inside a
    // long English instruction and accessibility-tree block without `User: `.
    // Reading only the TASK line prevents the English wrapper from overriding
    // the user's language.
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
        "\n[ACTIVE SKILLS & MCP EXTENSIONS]",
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

// Only the insertion is serialized. This keeps two quick drops from emitting
// their lists out of order, without making the second drop wait for the first
// one's (possibly very slow) thumbnail previews.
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
    // A WMI query costs a few milliseconds, and the notch polls it: off the
    // main thread so a slow provider can never stall the shell's frames.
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
fn agent_sessions() -> Vec<agents::AgentSession> {
    agents::sessions()
}

#[tauri::command]
fn dismiss_agent(app: AppHandle, id: String) {
    agents::dismiss(&id);
    let _ = app.emit("piko://agents", agents::sessions());
}

#[tauri::command]
fn install_agent_hooks() -> InstallResult {
    integrations::install("all")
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

/// Opens a web link in the user's own browser. The scheme is validated here so
/// a model can never hand the shell a `file:` or `shell:` target.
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

// Clipboard history lives apart from the shelf: copied text is a log you
// review and re-copy, dropped files are things you open.
#[tauri::command]
fn clip_add(app: AppHandle, state: State<'_, AppState>, lines: Vec<String>) -> Vec<ClipItem> {
    let items = state.clips.add(lines);
    let _ = app.emit("piko://clips", items.clone());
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

/// Drag shelf files back out into Explorer, a chat window, anywhere.
///
/// Windows runs the native drag loop on the UI thread, so the work is handed
/// over there and this command waits until the drop (or cancel) returns. The
/// boolean is true only for a real drop: the frontend uses it to decide whether
/// the card should leave the tray (a cancelled drag must not delete anything).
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
    // reqwest's Display stops at "error sending request"; the source carries
    // the real reason (DNS, proxy, TLS), which is what makes it fixable.
    let detail = std::error::Error::source(&error)
        .map(|source| source.to_string())
        .unwrap_or_default();
    if detail.is_empty() {
        format!("{label} connection error: {error}")
    } else {
        format!("{label} connection error: {error} ({detail})")
    }
}

/// Providers answer errors with a JSON envelope. Dumping the whole body into
/// the chat bubble (as the first build did) buries the one sentence that
/// matters, so pull `error.message` out and clip anything left over.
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

/// One file the user attached to a question. Images go to the model as image
/// parts; text and spreadsheets are already folded into the prompt by the UI.
#[derive(serde::Deserialize, Clone)]
struct Attachment {
    name: String,
    mime: String,
    /// Base64, without the `data:` prefix.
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

/// A bare string when there is nothing attached keeps the request in the shape
/// every OpenAI-compatible endpoint understands.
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
    context_window: u32, // model's total context window size (0 if unknown)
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
    // The catalogue speaks models.dev ids; old saved picks used short aliases.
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
    // Naming the pictures in the text lets the model refer to them ("the
    // second screenshot") and keeps the attachment list visible in history.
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
    // Every provider gets the identity rules plus this turn's language, so the
    // answer follows whoever is typing, not the last saved setting.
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
            let answer = data["candidates"][0]["content"]["parts"][0]["text"]
                .as_str()
                .unwrap_or("No response from Gemini")
                .to_string();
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

/// Where answers and generated images land: a Piko folder inside Downloads (or
/// Documents on a machine without one).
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

/// Files are named after the chat, never overwriting: `cara-install-node.md`,
/// then `cara-install-node-2.md`.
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

// ---------- files the model writes ----------

/// One file out of a `<<<FILE path>>>` block in an answer.
#[derive(Deserialize, Clone)]
struct OutFile {
    path: String,
    content: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct SavedArtifact {
    path: String,
    /// "zip" when several files were bundled, "file" for a single one.
    kind: String,
    names: Vec<String>,
    bytes: u64,
}

/// A model-supplied path is untrusted: keep it relative, drop `..`, and strip
/// the drive colon, so nothing can land outside the Piko folder.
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

/// Writes the files an answer carries. A single file lands as itself; a whole
/// project is bundled into one `.zip` named after the chat, so the card in the
/// bubble is always one thing to open.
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

    // Multiple files: bundle into a zip using root directory or clean project name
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
    // Stored, not deflated: source files are already small, and skipping the
    // compressor keeps this dependency small (no C, no extra build time).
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

/// The card in the bubble opens Windows Explorer on the file it just wrote.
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

    // Both routes answer with base64 bytes; everything after that is shared.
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

/// Everything between `<` and `>` is markup; the visible text is what is left.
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

/// `&amp;` decodes last: doing it first would turn `&amp;lt;` into a real tag.
fn decode_entities(text: &str) -> String {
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

/// DuckDuckGo wraps every hit in `/l/?uddg=<encoded>&rut=...`; the real
/// destination is the `uddg` parameter, not the wrapper.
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

/// Decode the base64url payload Bing puts in its redirect links. It is plain
/// base64url (no padding), so a tiny loop is enough and no dependency is
/// needed for the fallback search.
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

/// Bing hides the destination in `/ck/a?...&u=a1<base64>`; the `a1` marks a
/// normal result. Anything that is not a redirect is used as-is.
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

/// The lite page is the one search surface that still answers a plain GET with
/// readable HTML and no key. Each hit is an `<a class='result-link'>` followed
/// by a `<td class='result-snippet'>`, so the rows can be walked with two
/// markers instead of pulling in an HTML parser.
///
/// DuckDuckGo is the primary engine, but it blocks some networks outright, so
/// `parse_bing_results` below keeps search alive when that happens.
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

        // The opening `<a href="...">` is the tail of the previous chunk.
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

/// Bing's organic results are `<li class="b_algo">` blocks: the title sits in
/// the `<h2>` anchor, the destination in the redirect href, and the snippet in
/// the first `<p>`. No script runs, so this walks those three markers.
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
            // The grey breadcrumb under the title still names the site.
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

#[tauri::command]
async fn web_search(query: String) -> Result<Vec<WebHit>, String> {
    let q = query.trim().to_string();
    if q.is_empty() {
        return Err("Empty search.".into());
    }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        // The lite endpoint answers a plain browser UA; reqwest's default one
        // gets the JS-only page.
        .user_agent(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
             (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        )
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {e}"))?;

    // Engine one: DuckDuckGo lite. Fast and clean when the network allows it.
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

    // Engine two: Bing's plain HTML. Some networks block DuckDuckGo entirely.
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

#[tauri::command]
async fn skills_marketplace(
    mode: String,
    query: String,
    page: u32,
) -> Result<serde_json::Value, String> {
    let url = match mode.as_str() {
        "all-time" | "trending" | "hot" if (1..=50).contains(&page) => {
            format!("https://www.skills.sh/api/skills/{mode}/{page}")
        }
        "search" if query.trim().chars().count() >= 2 => {
            "https://www.skills.sh/api/search".to_string()
        }
        "all-time" | "trending" | "hot" => {
            return Err("Invalid skills marketplace page.".into());
        }
        "search" => return Err("Search query must contain at least two characters.".into()),
        _ => return Err("Invalid skills marketplace mode.".into()),
    };

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent("Piko Settings")
        .build()
        .map_err(|error| format!("Failed to create HTTP client: {error}"))?;

    let mut request = client.get(url);
    if mode == "search" {
        request = request.query(&[("q", query.trim()), ("limit", "100")]);
    }

    let response = request
        .send()
        .await
        .map_err(|error| connect_error("Skills marketplace", error))?;
    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        return Err(api_error("Skills marketplace", status, &body));
    }

    response
        .json()
        .await
        .map_err(|error| format!("Skills marketplace returned invalid JSON: {error}"))
}

/* mcpmarket.com has no public list API (its /api routes answer 403 to
   anything but the site itself), but every category page server-renders the
   servers it contains inside its Next.js payload. Reading each category gives
   the whole public directory instead of a list we would have to curate. */

fn flight_unescape(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut chars = html.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch != '\\' {
            out.push(ch);
            continue;
        }
        match chars.peek() {
            Some('"') => {
                chars.next();
                out.push('"');
            }
            Some('\\') => {
                chars.next();
                out.push('\\');
            }
            // \n, \t and friends are left alone: the slice is parsed by
            // serde_json, which understands them.
            _ => out.push('\\'),
        }
    }
    out
}

/* Returns the raw JSON text of the `"<key>":[` array, honouring nested
   brackets and quoted strings so a description full of punctuation cannot end
   the slice early. */
fn embedded_array<'a>(text: &'a str, key: &str) -> Option<&'a str> {
    let marker = format!("\"{key}\":[");
    let start = text.find(&marker)? + marker.len() - 1;
    let bytes = text.as_bytes();
    let mut depth = 0usize;
    let mut in_string = false;
    let mut escaped = false;
    for index in start..bytes.len() {
        let byte = bytes[index];
        if in_string {
            if escaped {
                escaped = false;
            } else if byte == b'\\' {
                escaped = true;
            } else if byte == b'"' {
                in_string = false;
            }
            continue;
        }
        match byte {
            b'"' => in_string = true,
            b'[' => depth += 1,
            b']' => {
                depth -= 1;
                if depth == 0 {
                    return Some(&text[start..=index]);
                }
            }
            _ => {}
        }
    }
    None
}

fn category_slugs(text: &str) -> Vec<String> {
    let mut slugs: Vec<String> = Vec::new();
    let marker = "/categories/";
    let mut at = 0usize;
    while let Some(found) = text[at..].find(marker) {
        let from = at + found + marker.len();
        let slug: String = text[from..]
            .chars()
            .take_while(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == '-')
            .collect();
        if !slug.is_empty() && !slugs.iter().any(|known| known == &slug) {
            slugs.push(slug);
        }
        at = from;
    }
    slugs
}

async fn fetch_directory_page(client: &reqwest::Client, path: &str) -> Result<String, String> {
    let url = format!("https://mcpmarket.com{path}");
    let response = client
        .get(&url)
        .send()
        .await
        .map_err(|error| connect_error("MCP marketplace", error))?;
    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        return Err(api_error("MCP marketplace", status, &body));
    }
    response
        .text()
        .await
        .map_err(|error| format!("MCP marketplace: response could not be read ({error})"))
}

fn directory_servers(html: &str) -> Vec<serde_json::Value> {
    let text = flight_unescape(html);
    let Some(raw) = embedded_array(&text, "tools") else {
        return Vec::new();
    };
    let Ok(rows) = serde_json::from_str::<Vec<serde_json::Value>>(raw) else {
        return Vec::new();
    };

    let text_of = |row: &serde_json::Value, key: &str| -> String {
        row.get(key).and_then(|value| value.as_str()).unwrap_or("").to_string()
    };

    rows.into_iter()
        .filter(|row| row.get("slug").and_then(|s| s.as_str()).is_some())
        .map(|row| {
            let slug = text_of(&row, "slug");
            let category = text_of(&row, "category");
            serde_json::json!({
                "id": format!("mcpmarket:{slug}"),
                "name": text_of(&row, "name"),
                "description": text_of(&row, "description"),
                "category": category,
                "author": text_of(&row, "owner_name"),
                "pageUrl": format!("https://mcpmarket.com/server/{slug}"),
                "mcpUrl": row.get("mcpUrl").and_then(|v| v.as_str()).unwrap_or(""),
            })
        })
        .collect()
}

static DIRECTORY_CACHE: std::sync::OnceLock<std::sync::Mutex<Option<(std::time::Instant, serde_json::Value)>>> =
    std::sync::OnceLock::new();

const DIRECTORY_TTL: Duration = Duration::from_secs(600);

#[tauri::command]
async fn mcp_marketplace_list() -> Result<serde_json::Value, String> {
    let cache = DIRECTORY_CACHE.get_or_init(|| std::sync::Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((at, value)) = guard.as_ref() {
            if at.elapsed() < DIRECTORY_TTL {
                return Ok(value.clone());
            }
        }
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent("Piko Settings")
        .build()
        .map_err(|error| format!("Failed to create HTTP client: {error}"))?;

    // The landing page is only used to learn which categories exist, so a
    // failure there still leaves the list of servers usable.
    let index = fetch_directory_page(&client, "/server").await?;
    let mut servers: Vec<serde_json::Value> = directory_servers(&index);
    let mut seen: Vec<String> = servers
        .iter()
        .filter_map(|row| row.get("id").and_then(|id| id.as_str()).map(str::to_string))
        .collect();

    let slugs = category_slugs(&flight_unescape(&index));
    let mut handles = Vec::with_capacity(slugs.len());
    for slug in slugs {
        let client = client.clone();
        handles.push(tauri::async_runtime::spawn(async move {
            let path = format!("/categories/{slug}");
            fetch_directory_page(&client, &path).await.ok()
        }));
    }

    for handle in handles {
        let Ok(Some(html)) = handle.await else { continue };
        for row in directory_servers(&html) {
            let Some(id) = row.get("id").and_then(|id| id.as_str()).map(str::to_string) else {
                continue;
            };
            if seen.iter().any(|known| known == &id) {
                continue;
            }
            seen.push(id);
            servers.push(row);
        }
    }

    if servers.is_empty() {
        return Err("MCP Market returned an empty server directory.".into());
    }

    let value = serde_json::json!({ "servers": servers });
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((std::time::Instant::now(), value.clone()));
    }
    Ok(value)
}

#[tauri::command]
async fn mcp_marketplace_count() -> Result<u64, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent("Piko Settings")
        .build()
        .map_err(|error| format!("Failed to create HTTP client: {error}"))?;

    let response = client
        .get("https://mcpmarket.com/")
        .send()
        .await
        .map_err(|error| connect_error("MCP marketplace", error))?;
    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        return Err(api_error("MCP marketplace", status, &body));
    }

    let html = response
        .text()
        .await
        .map_err(|error| format!("MCP marketplace: unreadable response ({error})"))?;

    // The home page embeds `\"toolStats\":{\"totalCount\":54595,...}` inside a
    // Next.js flight payload. Read that first; the hero number is a fallback
    // for the days the payload changes shape.
    const MARKER: &str = "\\\"toolStats\\\":{\\\"totalCount\\\":";
    if let Some(at) = html.find(MARKER) {
        let tail = &html[at + MARKER.len()..];
        let digits: String = tail.chars().take_while(|c| c.is_ascii_digit()).collect();
        if let Ok(total) = digits.parse::<u64>() {
            if total > 0 {
                return Ok(total);
            }
        }
    }

    const HERO: &str = "<strong class=\"font-semibold text-foreground\">";
    if let Some(at) = html.find(HERO) {
        let tail = &html[at + HERO.len()..];
        let end = tail.find("</strong>").unwrap_or(0);
        let digits: String = tail[..end]
            .chars()
            .filter(|c| c.is_ascii_digit())
            .collect();
        if let Ok(total) = digits.parse::<u64>() {
            if total > 0 {
                return Ok(total);
            }
        }
    }

    Err("MCP Market did not return a server count.".into())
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

/* ---------- agent aura ---------- */

// The glow is its own transparent, click-through window over the whole
// display. Rust owns it because only the native side can make a window that
// ignores the pointer, refuses focus, and stays out of screen captures; the
// page inside only paints the colour it is handed.
static AURA_STATE: Mutex<Option<serde_json::Value>> = Mutex::new(None);
// The pointer agent-desktop draws itself is macOS-only, so Piko paints its own
// inside the aura window: a presentation-only cursor that never touches the
// user's real pointer. Its state is held here so a aura page that loads late
// can ask for the current position. The page paints only the arrow and the
// fixed "Piko" pill; no hand, ripple or shadow.
static CURSOR_STATE: Mutex<Option<serde_json::Value>> = Mutex::new(None);

fn aura_payload() -> Option<serde_json::Value> {
    AURA_STATE.lock().ok().and_then(|state| state.clone())
}

fn cursor_payload() -> Option<serde_json::Value> {
    // Kept here (not only in the page) so a aura window created after the move
    // can ask for the pointer's latest position instead of starting at centre.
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

// Full screen, above ordinary windows, and invisible to every capture API:
// Ctrl+Alt+T freezes the desktop with GDI, and the aura must not be part of
// that frozen frame. `WS_EX_NOACTIVATE` keeps the window from ever taking the
// keyboard, and `WS_EX_TRANSPARENT` lets the pointer fall through even where
// the glow is painted.
/// Hide or reveal one window in capture APIs without touching its position,
/// focus or z-order. Used for the notch while an agent takes its screenshot;
/// the aura window keeps this on permanently.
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

/// WebView2 keeps one browser environment per user-data folder, and a window
/// whose options differ from the one that created that environment is refused
/// outright (ERROR_INVALID_STATE, 0x8007139F). The notch never takes focus, and
/// Chromium throttles frame production and stops painting windows it believes
/// are occluded, which turns every morph into a slideshow. The switches have to
/// be byte-identical on every window, or the extra panels fail to build at all.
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

/// Bring the aura window up (or build it) without giving it focus. The cursor
/// and the glow share this window: one full-screen, click-through surface is
/// cheaper than a second transparent WebView.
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
    let _ = window.set_ignore_cursor_events(true);
    let _ = window.show();
    // `show` re-applies the native window styles and drops
    // WS_EX_NOACTIVATE, so the no-focus bit is restored after it, not before.
    style_aura_window(&window);
    let _ = window.set_ignore_cursor_events(true);
    Some(window)
}

fn apply_agent_aura(app: &AppHandle, payload: serde_json::Value) {
    let active = payload
        .get("active")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false);
    if !active {
        if let Some(window) = app.get_webview_window("aura") {
            // The page turns its glow off from this payload. The window only
            // goes away when no presentation cursor is still using it.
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
    // The notch keeps the top of the always-on-top band, as it does over the
    // OCR overlay. Without this the glow covered the collapsed bar.
    if let Some(main) = app.get_webview_window("main") {
        raise_without_focus(&main);
    }
}

/// Move, label or hide Piko's own agent cursor.
///
/// `x` and `y` are normalised to the primary monitor (0..1), so the page can
/// place the pointer without knowing the pixel size or DPI scale. The aura
/// window is created on demand and stays click-through and capture-excluded:
/// this cursor is painted, never delivered as input.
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

    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            get_snapshot,
            glass_init_shared,
            glass_set_region,
            glass_frame,
            glass_layer_set_visible,
            glass_layer_set_capturable,
            glass_layer_set_below_only,
            desktop_clock_open,
            desktop_clock_edit,
            desktop_clock_close,
            desktop_clock_editing,
            desktop_clock_set_editing,
            clock_fullscreen_active,
            clock_app_active,
            clock_cursor_over,
            media_control,
            media_seek,
            audio_state,
            set_audio_volume,
            brightness_state,
            fetch_lyrics,
            agent_sessions,
            agent_aura_state,
            set_agent_aura,
            dismiss_agent,
            install_agent_hooks,
            open_path,
            open_url,
            open_settings,
            clip_add,
            clip_remove,
            clip_clear,
            shelf_remove,
            shelf_clear,
            shelf_drag_out,
            update_footprint,
            get_notch_zoom,
            tray_set_minimal,
            system_notes,
            cursor_snapshot,
            open_settings_window,
            open_translate_window,
            translate_seed,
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
            web_weather,
            web_finance,
            web_news,
            skills_marketplace,
            mcp_marketplace_list,
            mcp_marketplace_count,
            piko_ready,
            set_ai_mode,
            read_file_attachment,
            screen_agent_snapshot,
            screen_agent_click,
            screen_agent_type,
            screen_agent_key,
            screen_agent_scroll,
            screen_agent_cancel,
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
            // "Show in screen capture" has been removed: the notch is excluded
            // from capture from its very first frame, so Desktop Duplication
            // never photographs the glass it is sampling behind the lens.
            set_capture_excluded(&window, true);
            let _ = window.set_ignore_cursor_events(true);
            let _ = window.set_always_on_top(true);

            setup_drag_drop(handle.clone(), &window, shelf, ui.clone());
            start_hover_loop(handle.clone(), window.clone(), ui);
            if let Err(error) = build_tray(&handle) {
                eprintln!("piko: tray unavailable: {error}");
            }

            // Build the settings window up front and keep it hidden. WebView2
            // only finishes attaching its controller while the main thread is
            // pumping messages, so a window first built from inside an IPC call
            // can come up as an empty grey rectangle with no page in it. Having
            // it ready also makes the gear feel instant the first time.
            if let Err(error) = build_settings_window(&handle) {
                eprintln!("piko: settings window unavailable: {error}");
            }
            if let Err(error) = build_translate_window(&handle) {
                eprintln!("piko: translate window unavailable: {error}");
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
            // The aura is built here, hidden, like the other secondary
            // windows: creating a webview for the first time inside an IPC
            // handler deadlocked the main thread for several seconds.
            if let Err(error) = build_aura_window(&handle) {
                eprintln!("piko: aura window unavailable: {error}");
            }
            // Same story for the Desktop Clock. Built on the first toggle it
            // came up as a window that existed, sat at its default corner and
            // never painted — the widget then looked simply missing. It is
            // built here, hidden, so turning the switch on only has to show
            // a webview that has already attached.
            if let Err(error) = build_clock_window(&handle) {
                eprintln!("piko: desktop clock window unavailable: {error}");
            }

            // Ctrl+Alt+T OCR is triggered explicitly when in Ask Piko.

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running Piko");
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

/// The tray's "Notch size" submenu. `auto` is the app's natural sizing; the
/// rest scale the whole notch up from there. The value is kept on the Rust
/// side (tray.json in the data dir) so the checkmark survives a restart and
/// the notch can ask for it on boot.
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

/// The checkmark-bearing items of the tray menu, kept alive so a click (or a
/// change the notch reports) can move a tick in place instead of rebuilding
/// the whole menu under an open popup.
struct TrayMenu {
    minimal: CheckMenuItem<Wry>,
    start_with_windows: CheckMenuItem<Wry>,
    sizes: Vec<(NotchSize, CheckMenuItem<Wry>)>,
    current: Mutex<NotchSize>,
    config: PathBuf,
    /// The main window's unscaled size, latched before the first zoom fit so
    /// zooming back to 100% restores the exact frame from tauri.conf.json.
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

/// "Start with Windows" reads and writes the per-user Run key — the same
/// mechanism every startup app uses, and no elevation is ever involved.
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
            // Quoted so a path with spaces survives the command line.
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
    let _ = app.emit("piko://notch-size", size.zoom());
}

/// The main window is one fixed transparent stage that has to fit the widest
/// notch card, so it grows with the zoom — otherwise the expanded AI panel at
/// 150% would clip against its own frame. It is re-centred horizontally on
/// the primary monitor, where `position_window` put it at boot.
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

/// The menu the tray opens on either click. Left click shows it too — the
/// panel behind it is one item away at the top, so nothing is lost and the
/// icon behaves like every other tray icon on Windows.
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
        minimal,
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
                if let Some(tray) = app.try_state::<TrayMenu>() {
                    let _ = tray.start_with_windows.set_checked(autostart_enabled());
                }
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

/// The zoom the notch should render at, read from the tray's saved choice.
/// Fitting the window happens here too: boot is the first moment the notch
/// asks, and the frame is still the untouched one from tauri.conf.json.
#[tauri::command]
fn get_notch_zoom(app: AppHandle) -> f64 {
    let zoom = app
        .try_state::<TrayMenu>()
        .and_then(|tray| tray.current.lock().ok().map(|size| size.zoom()))
        .unwrap_or(1.0);
    fit_main_window(&app, zoom);
    zoom
}

/// Keeps the tray's "Minimal notch" tick in step with the notch itself, which
/// is the only side that knows whether the bar is actually collapsed.
#[tauri::command]
fn tray_set_minimal(app: AppHandle, minimal: bool) {
    if let Some(tray) = app.try_state::<TrayMenu>() {
        let _ = tray.minimal.set_checked(minimal);
    }
}

/// The settings panel is its own window, not a page inside the notch. It is
/// built once, hidden, at startup and then reused: showing it again replays the
/// blur-in instead of building a second webview.
fn build_settings_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    WebviewWindowBuilder::new(app, "settings", WebviewUrl::App("settings.html".into()))
        .additional_browser_args(BROWSER_ARGS)
        .title("Piko Settings")
        // The reference panel: 660x580, flush to the window edges. The page
        // paints its own 12px rounded frame inside a transparent native window.
        .inner_size(660.0, 580.0)
        // A Windows panel with one caption button: no resize, no maximise. The
        // close button lives in the page, not in a native frame. Minimise stays
        // enabled on purpose: Windows only minimises from the taskbar button
        // when the window is minimizable, and that is the default click users
        // expect on the taskbar.
        .resizable(false)
        .minimizable(true)
        .maximizable(false)
        .decorations(false)
        .transparent(true)
        // The frame is drawn in CSS (soft shadow + 1px outline) so it matches
        // the pane's rounded corners; a native one would be a square halo.
        // The window stays opaque behind the page: Windows' system backdrop
        // paints its own caption bar on a borderless webview and blurs nothing
        // in the client area, so the material is built in CSS instead.
        .shadow(false)
        .center()
        .visible(false)
        .skip_taskbar(false)
        .build()
}

fn reveal_settings_window(window: &WebviewWindow) -> tauri::Result<()> {
    // Show first, then place and focus: a window shown after being minimised
    // keeps its old spot otherwise, and every one of these used to swallow its
    // error, so a refused show looked exactly like a dead gear.
    window.show()?;
    center_settings_window(window);
    let _ = window.unminimize();
    let _ = window.set_focus();
    let _ = window.emit("settings://shown", ());
    Ok(())
}

fn show_settings_window(app: &AppHandle) -> tauri::Result<()> {
    let window = match app.get_webview_window("settings") {
        Some(window) => window,
        None => build_settings_window(app)?,
    };
    // A window built before WebView2 attached its controller can exist but
    // never paint. Rebuilding once recovers that case instead of leaving the
    // panel invisible for the rest of the session.
    if let Err(error) = reveal_settings_window(&window) {
        eprintln!("piko: settings window show failed: {error}");
        let _ = window.destroy();
        let rebuilt = build_settings_window(app)?;
        reveal_settings_window(&rebuilt)?;
    }
    Ok(())
}

/// `.center()` in the builder is applied while the window is still hidden at
/// startup, which on some setups parks it at the very top of the work area.
/// Re-place it explicitly every time it is shown, on the monitor it lives on.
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
    // Window work belongs on the main thread. Building a webview from the IPC
    // thread is what produced an empty grey Settings window: WebView2 only
    // finishes attaching its controller while the main loop pumps messages.
    // The result is sent back so the notch's .catch() gets the real reason
    // instead of a silent no-op.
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

/* ---------- desktop clock ---------- */

// The Desktop Clock is its own transparent desktop window, like the aura. The
// page owns its layout, materials and geometry (it reads the same prefs store
// as Settings); Rust only builds the window, keeps it click-through when it is
// not being edited, and answers the two questions a widget cannot answer from
// inside a webview: is a fullscreen app in front, and is the editor still open.
static CLOCK_EDITING: AtomicBool = AtomicBool::new(false);

fn build_clock_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let window = WebviewWindowBuilder::new(app, "clock", WebviewUrl::App("clock.html".into()))
        .additional_browser_args(BROWSER_ARGS)
        .title("Piko Desktop Clock")
        // Medium preset until the page restores the saved size on boot.
        .inner_size(500.0, 176.0)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(true)
        .minimizable(false)
        .maximizable(false)
        .focused(false)
        .visible(false)
        .build()?;
    // Click-through until the page has read its interaction preference: a
    // half-built widget must never eat a click on the desktop.
    let _ = window.set_ignore_cursor_events(true);
    place_clock_default(&window);
    Ok(window)
}

/// Parks a brand-new clock at the center of the active monitor's work area so
/// the first frame appears centered. The page applies the saved alignment
/// immediately afterwards.
fn place_clock_default(window: &WebviewWindow) {
    let Ok(hwnd) = window.hwnd() else { return };
    let raw = HWND(hwnd.0 as *mut std::ffi::c_void);
    let monitor = unsafe { MonitorFromWindow(raw, MONITOR_DEFAULTTONEAREST) };
    if monitor.0.is_null() {
        return;
    }
    let mut info = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    if !unsafe { GetMonitorInfoW(monitor, &mut info) }.as_bool() {
        return;
    }
    let Ok(scale) = window.scale_factor() else { return };
    let scale = if scale > 0.0 { scale } else { 1.0 };
    let Ok(size) = window.outer_size() else { return };
    let area = info.rcWork;
    let work_w = (area.right - area.left) as f64;
    let work_h = (area.bottom - area.top) as f64;
    let x = area.left as f64 + (work_w - size.width as f64) / 2.0;
    let y = area.top as f64 + (work_h - size.height as f64) / 2.0;
    let _ = window.set_position(tauri::LogicalPosition::new(x / scale, y / scale));
}

fn ensure_clock_window(app: &AppHandle) -> Option<WebviewWindow> {
    if let Some(window) = app.get_webview_window("clock") {
        return Some(window);
    }
    match build_clock_window(app) {
        Ok(window) => Some(window),
        Err(error) => {
            eprintln!("piko: desktop clock window unavailable: {error}");
            None
        }
    }
}

/// Brings the widget up. `edit` unlocks the pointer and shows Piko's handles;
/// otherwise the page restores click-through from the user's preference.
#[tauri::command]
fn desktop_clock_open(app: AppHandle, edit: Option<bool>) -> Result<(), String> {
    let editing = edit.unwrap_or(false);
    CLOCK_EDITING.store(editing, Ordering::Relaxed);
    let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let result = (|| -> Result<(), String> {
            let window = ensure_clock_window(&handle).ok_or("desktop clock window unavailable")?;
            window.show().map_err(|error| error.to_string())?;
            window
                .set_ignore_cursor_events(!editing)
                .map_err(|error| error.to_string())?;
            // Editing has to reach a page that may still be loading, so it is
            // also readable through `desktop_clock_editing`.
            let _ = window.emit("piko://clock-edit", editing);
            if editing {
                let _ = window.set_focus();
            }
            Ok(())
        })();
        if let Err(error) = &result {
            eprintln!("piko: desktop clock open failed: {error}");
        }
        let _ = tx.send(result);
    })
    .map_err(|error| error.to_string())?;
    rx.recv().map_err(|error| error.to_string())?
}

#[tauri::command]
fn desktop_clock_edit(app: AppHandle) -> Result<(), String> {
    desktop_clock_open(app, Some(true))
}

#[tauri::command]
fn desktop_clock_close(app: AppHandle) -> Result<(), String> {
    CLOCK_EDITING.store(false, Ordering::Relaxed);
    let (tx, rx) = std::sync::mpsc::channel::<()>();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        if let Some(window) = handle.get_webview_window("clock") {
            // Hidden, never destroyed: the webview stays attached, so turning
            // the widget back on never has to build one from an IPC call. The
            // page parks its glass capture the moment the pref flips.
            let _ = window.hide();
        }
        let _ = tx.send(());
    })
    .map_err(|error| error.to_string())?;
    let _ = rx.recv();
    Ok(())
}

#[tauri::command]
fn desktop_clock_editing() -> bool {
    CLOCK_EDITING.load(Ordering::Relaxed)
}

#[tauri::command]
fn desktop_clock_set_editing(editing: bool) -> bool {
    CLOCK_EDITING.store(editing, Ordering::Relaxed);
    editing
}

/// True while one of Piko's own windows is in front. Used only when the user
/// turns off "show in background": the clock then behaves like a preview of
/// the app instead of a permanent desktop fixture.
#[tauri::command]
fn clock_app_active() -> bool {
    unsafe {
        let foreground = GetForegroundWindow();
        if foreground.0.is_null() {
            return false;
        }
        let mut pid = 0u32;
        let _ = GetWindowThreadProcessId(foreground, Some(&mut pid));
        pid != 0 && pid == GetCurrentProcessId()
    }
}

/// True while the pointer is inside the widget's own rectangle.
///
/// A click-through window receives no pointer events at all, so a webview cannot
/// tell that the cursor is resting on it. The page polls this instead and drops
/// click-through for as long as the pointer stays on the plate, which is what
/// lets a hover reveal the handles while the desktop underneath keeps its
/// clicks everywhere else.
#[tauri::command]
fn clock_cursor_over(window: WebviewWindow) -> bool {
    let Ok(hwnd) = window.hwnd() else { return false };
    let mut cursor = POINT::default();
    if unsafe { GetCursorPos(&mut cursor) }.is_err() {
        return false;
    }
    let mut rect = RECT::default();
    if unsafe { GetWindowRect(HWND(hwnd.0 as *mut std::ffi::c_void), &mut rect) }.is_err() {
        return false;
    }
    cursor.x >= rect.left && cursor.x < rect.right && cursor.y >= rect.top && cursor.y < rect.bottom
}

/// True when the foreground window is a fullscreen app on the clock's own
/// monitor and belongs to another process. The clock hides itself for the
/// duration, which is what keeps it out of a video or a game without turning
/// the widget off. A fullscreen game on another display never hides it — the
/// widget lives on the desktop the user put it on.
#[tauri::command]
fn clock_fullscreen_active(window: WebviewWindow) -> bool {
    let Ok(hwnd) = window.hwnd() else { return false };
    let clock = HWND(hwnd.0 as *mut std::ffi::c_void);
    unsafe {
        let foreground = GetForegroundWindow();
        if foreground.0.is_null() {
            return false;
        }
        if !same_monitor(foreground, clock) {
            return false;
        }
        if foreground == GetDesktopWindow() || foreground == GetShellWindow() {
            return false;
        }
        if !IsWindowVisible(foreground).as_bool() {
            return false;
        }
        let mut pid = 0u32;
        let _ = GetWindowThreadProcessId(foreground, Some(&mut pid));
        if pid == 0 || pid == GetCurrentProcessId() {
            return false;
        }
        let mut rect = RECT::default();
        if GetWindowRect(foreground, &mut rect).is_err() {
            return false;
        }
        let Some(monitor) = monitor_rect(foreground) else {
            return false;
        };
        // Borderless fullscreen covers the monitor exactly; a maximised window
        // still leaves the taskbar out, so it never matches.
        rect.left <= monitor.left
            && rect.top <= monitor.top
            && rect.right >= monitor.right
            && rect.bottom >= monitor.bottom
    }
}

// Text handed from the ask box to the Translate window. It is parked here so
// a window that is still loading its page cannot miss the hand-off.
static TRANSLATE_SEED: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());

#[tauri::command]
fn translate_seed() -> String {
    TRANSLATE_SEED
        .lock()
        .map(|text| text.clone())
        .unwrap_or_default()
}

#[tauri::command]
fn open_translate_window(app: AppHandle, text: Option<String>) -> Result<(), String> {
    show_translate_window(&app, text.unwrap_or_default()).map_err(|error| error.to_string())
}

/* ---------- Ctrl+Alt+T: offline OCR ---------- */

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct OcrFrame {
    data: String,
    width: u32,
    height: u32,
}

static OCR_FRAME: std::sync::Mutex<Option<OcrFrame>> = std::sync::Mutex::new(None);

/// One capture at a time: a Ctrl+Alt+T that lands while the previous press is
/// still freezing the screen would run two sessions over the same windows.
static OCR_BEGIN: AtomicBool = AtomicBool::new(false);

/// Bumped when a session starts and again when it ends, so a watchdog armed
/// for an old session can tell it is no longer the one it is holding.
static OCR_SESSION: AtomicU64 = AtomicU64::new(0);

/// One recorded accelerator: the modifiers that must be held and the virtual
/// key that has to be down with them. Both global shortcuts go through this, so
/// Settings can store any combination instead of a fixed list of presets.
#[derive(Clone, Copy)]
struct Accel {
    ctrl: bool,
    alt: bool,
    shift: bool,
    win: bool,
    vk: i32,
}

impl Accel {
    /// Nothing is watched until the notch pushes its preferences.
    const NONE: Accel = Accel {
        ctrl: false,
        alt: false,
        shift: false,
        win: false,
        vk: 0,
    };

    /// `ctrl+alt+a`, the format `src/hotkeys.ts` writes. Also accepts the old
    /// dash-joined presets, so an upgraded build keeps the shortcut it had.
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

    /// True while every modifier matches exactly (an extra one means the user
    /// pressed something else) and the key itself is held down.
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

/// What the poller watches for "Ask Piko" and for the desktop agent. The notch
/// pushes both on boot and on every preference change, so a new combination
/// takes effect without a restart.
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

/// The one exit every OCR path shares: drop the overlay, bring the notch back.
/// Extracted so no error branch can forget half of it and leave the shell
/// hidden behind a frozen screen — which is what made the tool look like it
/// froze and then never worked a second time.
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
        // A failed capture still has to give the aura back: it was hidden for
        // the snapshot and no agent event may arrive to bring it up again.
        if let Some(aura) = handle.get_webview_window("aura") {
            if let Some(state) = aura_payload() {
                if state
                    .get("active")
                    .and_then(serde_json::Value::as_bool)
                    .unwrap_or(false)
                {
                    let _ = aura.show();
                    // Showing resets the raw style bits, exactly as it does in
                    // apply_agent_aura, so put the no-focus and click-through
                    // bits back before the glow is visible again.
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

/// Lift a window to the top of the always-on-top band without handing it the
/// keyboard focus. The OCR overlay has to keep focus for Esc and the drag, but
/// the notch still has to draw above it — `HWND_TOPMOST` with `SWP_NOACTIVATE`
/// does both in one call, with no flicker and no focus change.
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

/// Freeze the screen and put the selection overlay on top of it. Called by the
/// Ctrl+Alt+T hotkey and by the command of the same name.
async fn begin_ocr(app: &AppHandle) -> Result<(), String> {
    // A second press while the first is still freezing would run two sessions
    // over the same windows. The press that loses simply returns; the one
    // already in flight brings the overlay up on its own.
    if OCR_BEGIN.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    let outcome = begin_ocr_inner(app).await;
    OCR_BEGIN.store(false, Ordering::SeqCst);
    outcome
}

async fn begin_ocr_inner(app: &AppHandle) -> Result<(), String> {
    // 1. Hide the overlay and the notch just long enough for the capture, so
    //    the frozen frame never contains a ghost of Piko. Both come back in
    //    step 5 — the notch stays on screen for the whole session.
    let handle_hide = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(ocr_win) = handle_hide.get_webview_window("ocr") {
            let _ = ocr_win.hide();
        }
        if let Some(main_win) = handle_hide.get_webview_window("main") {
            let _ = main_win.hide();
        }
        // A screen-wide glow would be frozen into the OCR snapshot.
        if let Some(aura) = handle_hide.get_webview_window("aura") {
            let _ = aura.hide();
        }
    });

    // 2. Discard previous frozen frame from memory
    ocr::forget();
    if let Ok(mut slot) = OCR_FRAME.lock() {
        *slot = None;
    }

    // 3. Give Windows DWM compositor 80ms to clear the notch from the screen
    tokio::time::sleep(std::time::Duration::from_millis(80)).await;

    // 4. Capture a fresh snapshot of the clean screen off the UI thread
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
        // The notch only stays hidden for the capture itself. The frame is now
        // in memory, so it comes straight back and — from here until the
        // session ends — sits on top of the frozen screen. Hiding it for the
        // whole read is what made Piko disappear during OCR.
        if let Some(main_window) = handle.get_webview_window("main") {
            let _ = main_window.show();
            let _ = main_window.set_always_on_top(true);
        }
        // Bring the aura back after the frame is safely in memory.
        if let Some(aura) = handle.get_webview_window("aura") {
            if let Some(state) = aura_payload() {
                if state
                    .get("active")
                    .and_then(serde_json::Value::as_bool)
                    .unwrap_or(false)
                {
                    let _ = aura.show();
                    // Showing resets the raw style bits, exactly as it does in
                    // apply_agent_aura, so put the no-focus and click-through
                    // bits back before the glow is visible again.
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
                    // No overlay to read in: hand the keyboard back to the
                    // notch so the app is not left without focus.
                    if let Some(main_window) = handle.get_webview_window("main") {
                        let _ = main_window.set_focus();
                    }
                }
            }
        }
        // Showing and focusing the overlay raises it into the always-on-top
        // band, which would put it over the notch. Lift the notch back above —
        // silently, so the overlay keeps the keyboard.
        if let Some(main_window) = handle.get_webview_window("main") {
            raise_without_focus(&main_window);
        }
    });

    // Session watchdog. Every normal ending — a read, a cancel — bumps the
    // session id, so this only ever fires when nothing ended it: a dead
    // overlay webview would otherwise leave the frozen screen with no key left
    // to press. Three minutes is far past any real selection, so it can only
    // ever catch an abandoned or broken session.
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

    // Keep the notch on top for as long as the session lasts. A click on the
    // overlay activates it, and Windows raises the active window above the
    // other always-on-top windows — which would slide the frozen screen over
    // the notch mid-drag. Re-lifting the notch every tick is silent (no focus,
    // no move, no size), so the overlay keeps the keyboard while the notch
    // stays visible for the whole read.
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

/// A press on the overlay activates that window, and Windows lifts the active
/// window above every other always-on-top one — which slides the frozen screen
/// over the notch for one tick of the keeper loop, exactly when a drag starts.
/// The overlay asks for the bar back on the press, so the instruction is never
/// hidden by the selection it belongs to.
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

/// The read itself, without touching any window: crop, recognise, copy. Kept
/// apart so `ocr_run` stays the single place that ends the session.
async fn run_ocr_selection(
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    factor: f64,
) -> Result<String, String> {
    let crop = ocr::crop(x, y, width, height, factor)?;
    // The OCR engine blocks and needs its own COM apartment, so it runs off
    // the UI thread. read_text carries its own deadline, so this await always
    // comes back — a promise that never settled here is what used to leave the
    // overlay on "Reading text…" with the shell still hidden behind it.
    let text = tauri::async_runtime::spawn_blocking(move || ocr::read_text(crop))
        .await
        .map_err(|error| error.to_string())??;
    if text.trim().is_empty() {
        return Err("No text could be read in that area.".into());
    }
    // Copy first, then let the overlay confirm: the clipboard watcher also
    // drops the text into Piko's history on its next poll.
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
    // A failed read is left to the overlay: it shows why, then calls
    // ocr_cancel itself — which ends the session. A successful one ends it
    // right here, watchdog included, so nothing can reopen the shell later.
    if let Ok(text) = &outcome {
        // The overlay fades itself out before it asks to be hidden (see
        // `closeOverlay` in ocr.ts): a short copy confirmation, then a ~200ms
        // dissolve. Hiding the window any sooner would cut that animation and
        // the close would snap, so the shell waits it out before returning.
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
    // Cancelling ends the session exactly like a successful read does.
    OCR_SESSION.fetch_add(1, Ordering::SeqCst);
    restore_shell(&app);
    let _ = app.emit("piko://ocr-cancelled", ());
}

#[tauri::command]
async fn screen_agent_snapshot(
    app: AppHandle,
    hide_notch: Option<bool>,
) -> Result<screen_agent::ScreenSnapshot, String> {
    let should_hide = hide_notch.unwrap_or(false);

    // Keep the notch out of the agent's screenshot without hiding the window.
    // Hiding it moved focus to another app and made "close on blur" collapse
    // the AI panel, which removed the progress and permission card mid-run.
    // WDA_EXCLUDEFROMCAPTURE leaves the window visible and focused while the
    // capture API sees straight through it, exactly as the aura window works.
    if should_hide {
        if let Some(main) = app.get_webview_window("main") {
            set_capture_excluded(&main, true);
        }
        tokio::time::sleep(std::time::Duration::from_millis(80)).await;
    }

    let factor = match app.primary_monitor().ok().flatten() {
        Some(m) => m.scale_factor(),
        None => 1.0,
    };

    let result = tauri::async_runtime::spawn_blocking(move || {
        screen_agent::capture_screen_snapshot(factor)
    })
    .await;

    if should_hide {
        if let Some(main) = app.get_webview_window("main") {
            // Back to excluded, not to capturable: the notch has no capture
            // switch any more, and leaving it at 0x0 here was what let the
            // window quietly reappear in screenshots.
            set_capture_excluded(&main, true);
        }
    }

    match result {
        Ok(res) => res,
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
fn glass_layer_set_visible(window: WebviewWindow, visible: bool) -> Result<(), String> {
    if let Ok(hwnd) = window.hwnd() {
        glass::set_visible(hwnd.0 as isize, visible);
    }
    Ok(())
}

#[tauri::command]
fn glass_layer_set_capturable(window: WebviewWindow, capturable: bool) -> Result<(), String> {
    if let Ok(hwnd) = window.hwnd() {
        glass::set_capturable(hwnd.0 as isize, capturable);
    }
    Ok(())
}

#[tauri::command]
fn glass_layer_set_below_only(window: WebviewWindow, below_only: bool) -> Result<(), String> {
    if let Ok(hwnd) = window.hwnd() {
        glass::set_below_only(hwnd.0 as isize, below_only);
    }
    Ok(())
}

/// Newest desktop frame behind the notch, as `[seq:u32][w:u32][h:u32][rgba…]`.
///
/// Returns immediately with whatever the capture thread has, or empty if
/// `last_seq` already matches. Never blocks.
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
                    // Keep the shared buffer alive for the lifetime of the app so the
                    // capture thread can write into its mapped pages lock-free.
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
async fn screen_agent_click(
    x: i32,
    y: i32,
    button: Option<String>,
    double_click: Option<bool>,
) -> Result<(), String> {
    screen_agent::reset_cancel();
    tauri::async_runtime::spawn_blocking(move || {
        screen_agent::mouse_click(
            x,
            y,
            &button.unwrap_or_else(|| "left".into()),
            double_click.unwrap_or(false),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn screen_agent_type(text: String) -> Result<(), String> {
    screen_agent::reset_cancel();
    tauri::async_runtime::spawn_blocking(move || {
        screen_agent::type_text(&text)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn screen_agent_key(key: String) -> Result<(), String> {
    screen_agent::reset_cancel();
    tauri::async_runtime::spawn_blocking(move || {
        screen_agent::press_key(&key)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn screen_agent_scroll(delta: i32) -> Result<(), String> {
    screen_agent::reset_cancel();
    tauri::async_runtime::spawn_blocking(move || {
        screen_agent::mouse_scroll(delta)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn screen_agent_cancel() {
    screen_agent::request_cancel();
}

/* The accessibility path. agent-desktop is an optional dependency: the agent
   asks whether it is installed, reads the focused window's tree instead of a
   screenshot, and acts on refs. When it is missing the screenshot loop runs as
   before, so nothing here is required for the desktop agent to work. */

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

/// The primary monitor's rectangle and scale, so the renderer can normalise
/// element bounds (physical pixels) into the 0..1 coordinates the aura cursor
/// and the notch mini-map use.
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

/// Where an addressed element sits on the primary monitor, in the normalised
/// form the aura cursor expects. Used only to present the action; a failure is
/// ignored by the caller.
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

/// Ctrl+Alt+T is registered on its own thread with a message loop: without a
/// loop the hotkey has nowhere to be delivered.
#[allow(dead_code)]
fn start_ocr_hotkey(app: AppHandle) {
    thread::spawn(move || unsafe {
        use windows::Win32::UI::Input::KeyboardAndMouse::{
            RegisterHotKey, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT,
        };
        use windows::Win32::UI::WindowsAndMessaging::{GetMessageW, MSG, WM_HOTKEY};
        const OCR_HOTKEY_ID: i32 = 0x0C0A;
        if RegisterHotKey(
            None,
            OCR_HOTKEY_ID,
            MOD_CONTROL | MOD_ALT | MOD_NOREPEAT,
            'T' as u32,
        )
        .is_err()
        {
            eprintln!("piko: Ctrl+Alt+T is already taken by another app");
            return;
        }
        let mut message = MSG::default();
        while GetMessageW(&mut message, None, 0, 0).as_bool() {
            if message.message == WM_HOTKEY && message.wParam.0 as i32 == OCR_HOTKEY_ID {
                let handle = app.clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(error) = begin_ocr(&handle).await {
                        eprintln!("piko: ocr: {error}");
                    }
                });
            }
        }
    });
}

/// The translate panel: two panes, own window, next to the notch. Built on
/// first use and then reused, like Settings.
fn build_translate_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    WebviewWindowBuilder::new(app, "translate", WebviewUrl::App("translate.html".into()))
        .additional_browser_args(BROWSER_ARGS)
        .title("Piko Translate")
        .inner_size(760.0, 340.0)
        .min_inner_size(620.0, 300.0)
        .resizable(true)
        .minimizable(false)
        .maximizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .center()
        .visible(false)
        .build()
}

fn show_translate_window(app: &AppHandle, text: String) -> tauri::Result<()> {
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let window = match handle.get_webview_window("translate") {
            Some(window) => window,
            None => match build_translate_window(&handle) {
                Ok(w) => w,
                Err(e) => {
                    eprintln!("piko: build translate window failed: {e}");
                    return;
                }
            },
        };
        if let Ok(mut seed) = TRANSLATE_SEED.lock() {
            *seed = text.clone();
        }
        let _ = window.show();
        center_settings_window(&window);
        let _ = window.unminimize();
        let _ = window.set_focus();
        let _ = window.emit("translate://seed", text);
    })
}

fn setup_drag_drop(
    app: AppHandle,
    window: &tauri::WebviewWindow,
    shelf: Arc<ShelfStore>,
    ui: Arc<UiState>,
) {
    // The glow follows the cursor, so the position events are throttled. 48ms
    // is ~20 updates a second: plenty for a 260ms CSS fade, and far less IPC
    // than the old one-event-per-pixel stream that competed with the drag.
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

/// The window class is a far better browser fingerprint than the exe name:
/// every Chromium shell (Chrome, Edge, Brave, Opera, Vivaldi, Arc, Chromium
/// itself, and Electron apps) uses `Chrome_WidgetWin_*`, and Firefox uses
/// `MozillaWindowClass`. Canary, Beta and portable builds keep the same class
/// even when their exe name is not in any whitelist.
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

/// The monitor a window currently lives on, in virtual-screen coordinates.
/// `GetWindowRect` is relative to that virtual screen, so every comparison
/// below has to be made against the monitor's own rect — not against 0,0.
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

/// Piko only reacts to apps on the monitor it sits on: a game on a second
/// screen must not shrink the notch on the primary.
fn same_monitor(a: HWND, b: HWND) -> bool {
    let ma = unsafe { MonitorFromWindow(a, MONITOR_DEFAULTTONEAREST) };
    let mb = unsafe { MonitorFromWindow(b, MONITOR_DEFAULTTONEAREST) };
    !ma.0.is_null() && ma.0 == mb.0
}

/// UI Automation state reused across polls. Creating the automation object and
/// the property condition per call is pure overhead, and the tab strip of a
/// given window changes far more slowly than the 150 ms poll.
struct UiaCache {
    automation: Option<IUIAutomation>,
    item_condition: Option<IUIAutomationCondition>,
    /// The window the cached tab strip belongs to.
    hwnd: isize,
    /// `None` is a real answer: this window exposes no tab strip.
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

/// Screen rectangles of the browser's real tab buttons, read through UI
/// Automation. Chrome, Edge, Brave, Opera, Vivaldi, Arc and Firefox all expose
/// their tab strip as a Tab control with one TabItem child per tab.
///
/// `None` means "no tab information" — a fullscreen window (no strip), a
/// browser that keeps accessibility off, or UIA refusing to answer. Callers
/// must treat that as "do not shrink on a guess".
///
/// A full descendant scan costs 40–90 ms, which is far too much for a 150 ms
/// poll, so the Tab control itself is cached per window: after the first hit
/// every later call only reads its children (a few hundred microseconds).
fn browser_tab_rects(hwnd: HWND) -> Option<Vec<RECT>> {
    UIA_CACHE.with(|cell| unsafe {
        let mut cache = cell.borrow_mut();

        if cache.automation.is_none() {
            cache.automation =
                CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok();
        }
        // COM interfaces clone by refcount, so this copies a pointer instead of
        // holding the cache borrow while the walk below runs.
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
                // Still the same tab strip: only its children moved.
                Some(tab) => {
                    if let Some(rects) = tab_item_rects(&tab, &item_condition) {
                        if strip_offset(&rects, &window).is_some() {
                            return Some(rects);
                        }
                    }
                }
                // Remembered as "no tab strip": skip the expensive rescan.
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

        // A window exposes several Tab controls: the real tab strip, plus the
        // ones a page draws for itself (a site's own tablist, a sidebar, an
        // editor pane). Reading the first one that answered returned whichever
        // happened to be first in the tree — that is what made the tab list
        // alternate between 12 and 2 entries on the same window, and with it
        // the notch's auto-minimize flickered on and off. Only the strip that
        // hugs the window's top edge is a browser tab strip, so every candidate
        // is measured and the one closest to that edge wins.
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

/// How far a Tab control's items sit below the window's top edge, if they form
/// a real tab strip. Anything lower than a browser's own strip is a page's
/// tablist or a sidebar and is not the notch's business.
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

/// One tab button against the notch, including the "is this really a browser
/// tab" filters. Split out from `browser_tab_hits` so the geometry can be
/// tested without a live browser window.
fn tab_hit(tab: &RECT, window: &RECT, notch: &RECT) -> bool {
    // Every Electron app — VS Code, Slack, Discord, Kiro — is also a
    // `Chrome_WidgetWin_1` window full of TabItems, but its tabs are editor
    // tabs that start below a title bar. A real browser tab strip hugs the top
    // edge of the window, so anything lower is not a browser tab.
    if tab.top - window.top > 24 || tab.bottom - tab.top > 56 {
        return false;
    }
    // Tabs sit 1–2px apart and a 4px edge graze is not a real overlap, so both
    // axes need a few pixels of contact before the notch shrinks.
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

/// The window that is actually drawn underneath the notch.
///
/// The foreground window is not that window: Piko floats on top, and the user
/// often leaves a maximized browser behind it while another app — an editor, a
/// terminal — holds the focus. Probing only the foreground window is why a
/// notch sitting squarely on a browser's tab strip refused to shrink: the
/// browser was never the window being asked about.
///
/// `EnumWindows` walks top-level windows in z-order, so the first visible
/// window whose rectangle covers the notch's centre is the one on screen there.
struct UnderNotchProbe {
    centre: POINT,
    skip: HWND,
    pid: u32,
    found: Option<HWND>,
}

unsafe extern "system" fn under_notch_probe(hwnd: HWND, lparam: LPARAM) -> BOOL {
    let probe = &mut *(lparam.0 as *mut UnderNotchProbe);
    // Our own windows are topmost and cover the point; they are never the
    // answer to "what is behind the notch".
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

/// A window on another virtual desktop keeps its geometry but is not drawn;
/// without this test the notch would shrink for a browser the user is not
/// even looking at.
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

    // 1. Productivity apps never shrink the notch, even when their window is
    // fullscreen. This must come before the browser branch: VS Code, Slack and
    // Discord are Electron apps built on `Chrome_WidgetWin_1`, so the browser
    // class test below would otherwise hand them to the tab-strip reader and
    // let an editor tab sitting under the notch collapse it.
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

    // 2. Browsers shrink the notch only when it really covers a tab. A
    // maximized browser keeps its tab strip along the top edge, but the notch
    // sits in the empty tail of that strip on a wide screen, so the old
    // "window touches the top and overlaps horizontally" test fired all the
    // time. The real tab rectangles come from UI Automation; when they are not
    // available (fullscreen, accessibility off) the notch stays put.
    //
    // The window asked about is the one drawn underneath the notch, not the
    // focused one: Piko floats above a browser the user is no longer typing
    // in, and that browser is the surface the notch visually covers.
    //
    // The exe list is only a first pass: the window class catches every other
    // Chromium build (Canary, Beta, Chromium, Electron) and Firefox forks, so a
    // browser that is not named here still cannot collapse the notch on a guess.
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

    // 3. Games: the window must cover the whole monitor it is on, and it must
    // not be an ordinary maximized window. `IsZoomed` is the honest separator:
    // a maximized browser/editor keeps the MAXIMIZE style, while a borderless
    // or exclusive fullscreen game does not.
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
        // UI Automation needs COM on this thread: the browser tab overlap test
        // runs here, on the same thread that polls the cursor.
        let _ = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        let mut was_inside = false;
        let mut was_auto_min = false;
        let mut was_lbutton = false;
        let mut drag_from_below = false;
        // Footprint the notch had when auto-minimize latched; keeps the overlap
        // test from chasing the smaller minimal pill. See the check below.
        let mut min_anchor: Option<(f64, f64)> = None;
        let mut hotkey_pressed = false;
        let mut agent_hotkey_pressed = false;
        let mut last_event = Instant::now() - Duration::from_secs(10);
        let mut last_auto_check = Instant::now() - Duration::from_secs(10);
        // Cached window geometry: the tick only reads these, and they are
        // refreshed off the webview on a slower beat.
        let mut geom: Option<(i32, i32, u32, u32, f64)> = None;
        let mut geometry_at = Instant::now() - Duration::from_secs(10);
        loop {
            thread::sleep(Duration::from_millis(30));

            // Global hotkey check for Piko AI. Only the combo picked in
            // Settings is watched, and only while Piko is *not* focused: when
            // the notch owns the keyboard its own keydown handler toggles the
            // panel, so firing here as well closed and immediately reopened it
            // — the panel looked like it opened by itself.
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

            // The agent has its own combination because arming it is a
            // different action from asking a question. Unlike the AI panel
            // shortcut this one also fires while Piko is focused: at idle the
            // webview has no text field to catch it, and after a run the panel
            // may already be open. No JS handler mirrors it, so there is no
            // double toggle.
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

            // The window only moves or resizes when the user does something, so
            // asking the webview for its geometry on every 30ms tick was pure
            // wakeup cost. A 150ms refresh is far faster than any real move.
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

            // Auto-minimize: a browser whose tab strip really sits under the
            // notch, or a true fullscreen game on the same monitor.
            //
            // The test must not read the footprint the shrink itself changed:
            // minimizing takes the notch from 228x40 to 96x18, which can pull
            // it off the tab, expand it again, and start a flicker loop. So the
            // footprint from the moment it latched is reused until it lets go.
            // The check walks the other window's UI tree, so it runs on a
            // slower beat than the cursor: a tab strip does not appear in the
            // 400ms it takes to notice.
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
                    // Latch the footprint from before the shrink, and keep it:
                    // widening the probe later (an opened AI card) would make
                    // the notch stay minimal for a tab the idle pill never
                    // covered.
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

            // GetKeyState returns a i16; high-bit set means the key is down.
            let lbutton_down =
                unsafe { GetKeyState(VK_LBUTTON.0 as i32) } & (u16::MAX as i16 + 1) != 0;
            if lbutton_down && !was_lbutton {
                drag_from_below = (point.y as f64) > top + size_h as f64;
            } else if !lbutton_down {
                drag_from_below = false;
            }
            was_lbutton = lbutton_down;

            // Only expand the hit zone to the full window width when a drag
            // started below the notch window (e.g. dragging a file from Explorer),
            // never when dragging another app's titlebar underneath.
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
                // Only emit hover events for real hover (not drag-expand).
                if !lbutton_down {
                    let _ = app.emit("piko://hover", inside);
                }
                last_event = Instant::now();
            } else if inside && !lbutton_down && last_event.elapsed() > Duration::from_secs(2) {
                // Re-announce hover occasionally so a webview that started
                // after the cursor arrived still opens.
                let _ = app.emit("piko://hover", true);
                last_event = Instant::now();
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::{
        bing_hit_url, detect_reply_language, normalize_hit_url, parse_bing_results,
        parse_search_results, tab_hit, user_message_only,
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

    // A maximized 1920x1080 window and the idle notch (228x40) centred on it.
    fn maximized() -> RECT {
        rect(-8, -8, 1928, 1040)
    }

    fn notch() -> RECT {
        rect(846, 0, 1074, 40)
    }

    #[test]
    fn shrinks_when_a_real_tab_sits_under_the_notch() {
        // Chrome tab strip measured on this machine: tabs start at x=28, are
        // 182px wide, and hug the top edge of the window.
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
        // Two tabs only: the strip ends at x=392 and the notch starts at 846.
        let tabs = [rect(28, 0, 210, 41), rect(210, 0, 392, 41)];
        let hit = tabs.iter().any(|tab| tab_hit(tab, &maximized(), &notch()));
        assert!(!hit, "empty tab-strip space must not shrink the notch");
    }

    #[test]
    fn ignores_editor_tabs_from_electron_apps() {
        // Kiro / Antigravity IDE expose editor tabs at y=35..65 on a maximized
        // window whose top is -8, i.e. 43px below the edge — not a browser tab.
        let editor_tabs = [rect(266, 35, 386, 65), rect(386, 35, 506, 65)];
        let hit = editor_tabs
            .iter()
            .any(|tab| tab_hit(tab, &maximized(), &notch()));
        assert!(!hit, "editor tabs must not be mistaken for browser tabs");
    }

    #[test]
    fn ignores_sidebar_rows_that_are_tall_and_left_aligned() {
        // VS Code's activity bar items: 42px wide, 42px tall, starting at x=0.
        let rows = [rect(0, 35, 42, 77), rect(0, 77, 42, 119)];
        let hit = rows.iter().any(|tab| tab_hit(tab, &maximized(), &notch()));
        assert!(!hit);
    }

    #[test]
    fn needs_six_pixels_of_contact_on_both_axes() {
        let window = maximized();
        let notch = notch();
        // 4px horizontal graze: below the deadband.
        assert!(!tab_hit(&rect(1076, 0, 1200, 41), &window, &notch));
        // Plenty of width, but the tab ends 4px into the notch vertically.
        assert!(!tab_hit(&rect(1066, -20, 1200, 4), &window, &notch));
        // 10px of contact on both axes: a real hit.
        assert!(tab_hit(&rect(1066, 0, 1200, 50), &window, &notch));
    }

    #[test]
    fn the_language_comes_from_the_typed_text_only() {
        // An Indonesian skill block used to sit after an English question and
        // outvote it, so an English message was answered in Indonesian.
        let prompt = "User: hello there, can you explain how this works\n\
[ACTIVE SKILLS & MCP EXTENSIONS]\n\
[Skill: Context7]: Prioritaskan penghematan token maksimal dan sajikan dokumentasi yang langsung tepat sasaran.";
        assert_eq!(user_message_only(prompt), "hello there, can you explain how this works");

        // The verdict must be the same with and without the skill block; a
        // short English question is allowed to be "unclear" (the prompt then
        // falls back to English), but never Indonesian.
        let with_skill = detect_reply_language(user_message_only(prompt));
        let bare = detect_reply_language(user_message_only(
            "User: hello there, can you explain how this works",
        ));
        assert_eq!(with_skill, bare);
        assert_ne!(with_skill, Some("Indonesian"));

        // A real Indonesian question must never be read as English: a short
        // message may stay "unclear" (the prompt then follows the user), but
        // English would be an outright wrong instruction.
        let indonesian = detect_reply_language(user_message_only(
            "User: halo, tolong jelaskan cara kerja fitur ini dong, saya belum paham sama sekali",
        ));
        assert_ne!(indonesian, Some("English"));

        // Short chat Indonesian is mostly pronouns, so it has to be answered
        // from markers alone — whatlang read this one as Icelandic.
        assert_eq!(detect_reply_language("nama gw siapa"), Some("Indonesian"));
        assert_eq!(detect_reply_language("lu siapa ya"), Some("Indonesian"));

        // A mixed message follows the language that dominates, not the one it
        // starts with: five Indonesian markers against four English ones.
        let mixed = detect_reply_language("why u using this, kenapa gitu dah gajelas banget");
        assert_eq!(mixed, Some("Indonesian"));

        // Desktop agent prompts wrap the user's TASK in an English wrapper;
        // language detection must read only the TASK text.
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
        // Taken from a live maximized browser: the strip itself sits at y=0,
        // while a page's own tablist reported y=227 and a sidebar's items
        // reported negative tops. Reading whichever Tab control answered first
        // is what made the list alternate between 12 and 2 entries.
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
        // A window pushed down the screen: its strip is 40px below its own top.
        let window = rect(111, 128, 1407, 936);
        let notch = rect(846, 100, 1074, 140);
        let tab = rect(805, 183, 987, 211);
        assert!(!tab_hit(&tab, &window, &notch));
    }

    #[test]
    fn decodes_the_duckduckgo_redirect_into_the_real_url() {
        let href = "//duckduckgo.com/l/?uddg=https%3A%2F%2Ftauri.app%2Fstart%2F&rut=abc";
        assert_eq!(normalize_hit_url(href), "https://tauri.app/start/");
        // A bare hit with no wrapper is already usable.
        assert_eq!(normalize_hit_url("https://example.com/a"), "https://example.com/a");
        // A protocol-relative link needs a scheme.
        assert_eq!(normalize_hit_url("//example.com/b"), "https://example.com/b");
        // Anything that is not a web page is dropped rather than rendered.
        assert_eq!(normalize_hit_url("/settings"), "");
    }

    #[test]
    fn reads_search_rows_out_of_the_lite_page() {
        // Trimmed copy of lite.duckduckgo.com/lite/?q=... — the two markers the
        // parser keys on are `class='result-link'>` and `class='result-snippet'>`.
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
        // Six distinct hits, capped at four; the repeated URL collapses to one.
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
        // The shape Bing serves when DuckDuckGo is unreachable: the real URL is
        // base64 inside `u=a1…`.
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
