use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, Runtime};

pub const EVENT_PORT: u16 = 47823;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentSession {
    pub id: String,
    pub agent: String,
    pub agent_name: String,
    pub project: String,
    pub cwd: String,
    pub status: String,
    pub verb: String,
    pub action: String,
    pub subject: String,
    pub detail: String,
    pub context: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    pub started_at: u64,
    pub updated_at: u64,
}

static SESSIONS: Mutex<Vec<AgentSession>> = Mutex::new(Vec::new());

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentApproval {
    pub id: String,
    pub agent: String,
    pub agent_name: String,
    pub session_id: String,
    pub project: String,
    pub cwd: String,
    pub tool: String,
    pub title: String,
    pub detail: String,
    pub code: String,
    pub risk: String,
    pub signature: String,
    pub created_at: u64,
    pub expires_at: u64,
}

struct Waiting {
    approval: AgentApproval,
    request_id: String,
    tx: Sender<String>,
}

static WAITING: Mutex<Vec<Waiting>> = Mutex::new(Vec::new());
static ALLOWED: Mutex<Option<HashSet<String>>> = Mutex::new(None);
static ACCESS_MODE: Mutex<Option<String>> = Mutex::new(None);
static APPROVAL_SEQ: AtomicU64 = AtomicU64::new(1);

const APPROVAL_WAIT: Duration = Duration::from_secs(30);

fn wait_for_decision(rx: Receiver<String>, wait: Duration) -> String {
    rx.recv_timeout(wait).unwrap_or_else(|_| "none".into())
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn lock_sessions() -> std::sync::MutexGuard<'static, Vec<AgentSession>> {
    SESSIONS.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn lock_waiting() -> std::sync::MutexGuard<'static, Vec<Waiting>> {
    WAITING.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn session_id(agent: &str, payload: &Value) -> String {
    let raw = text_of(
        payload,
        &[
            "session_id",
            "sessionId",
            "conversation_id",
            "conversationId",
            "thread_id",
            "id",
        ],
    );
    if raw.is_empty() {
        format!("{agent}:default")
    } else {
        format!("{agent}:{raw}")
    }
}

/* approvals */

fn approval_path<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join("agent-approvals.json"))
}

#[derive(Serialize, Deserialize, Default)]
struct AllowFile {
    #[serde(default)]
    signatures: Vec<String>,
}

fn load_allowed<R: Runtime>(app: &AppHandle<R>) {
    let signatures = approval_path(app)
        .and_then(|path| std::fs::read_to_string(path).ok())
        .and_then(|text| serde_json::from_str::<AllowFile>(&text).ok())
        .map(|file| file.signatures.into_iter().collect::<HashSet<_>>())
        .unwrap_or_default();
    *ALLOWED.lock().unwrap_or_else(|p| p.into_inner()) = Some(signatures);
}

fn save_allowed<R: Runtime>(app: &AppHandle<R>, allowed: &HashSet<String>) {
    let Some(path) = approval_path(app) else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let file = AllowFile {
        signatures: allowed.iter().cloned().collect(),
    };
    if let Ok(text) = serde_json::to_string_pretty(&file) {
        let _ = std::fs::write(path, format!("{text}\n"));
    }
}

fn allowed_contains<R: Runtime>(app: &AppHandle<R>, signature: &str) -> bool {
    let mut guard = ALLOWED.lock().unwrap_or_else(|p| p.into_inner());
    if guard.is_none() {
        drop(guard);
        load_allowed(app);
        guard = ALLOWED.lock().unwrap_or_else(|p| p.into_inner());
    }
    guard
        .as_ref()
        .map(|set| set.contains(signature))
        .unwrap_or(false)
}

fn remember_allowed<R: Runtime>(app: &AppHandle<R>, signature: &str) {
    let mut guard = ALLOWED.lock().unwrap_or_else(|p| p.into_inner());
    if guard.is_none() {
        drop(guard);
        load_allowed(app);
        guard = ALLOWED.lock().unwrap_or_else(|p| p.into_inner());
    }
    let set = guard.get_or_insert_with(HashSet::new);
    if set.insert(signature.to_string()) {
        save_allowed(app, set);
    }
}

fn access_mode() -> String {
    ACCESS_MODE
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .clone()
        .unwrap_or_else(|| "smart".into())
}

pub fn set_access_mode(mode: &str) {
    let mode = match mode {
        "ask" | "full" => mode,
        _ => "smart",
    };
    *ACCESS_MODE.lock().unwrap_or_else(|p| p.into_inner()) = Some(mode.into());
}

fn canonical(value: &Value) -> String {
    match value {
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            let parts: Vec<String> = keys
                .into_iter()
                .map(|key| {
                    format!(
                        "{}:{}",
                        serde_json::to_string(key).unwrap_or_default(),
                        canonical(&map[key])
                    )
                })
                .collect();
            format!("{{{}}}", parts.join(","))
        }
        Value::Array(items) => format!(
            "[{}]",
            items.iter().map(canonical).collect::<Vec<_>>().join(",")
        ),
        other => serde_json::to_string(other).unwrap_or_default(),
    }
}

fn signature_for(agent: &str, tool: &str, input: &Value) -> String {
    let compact = canonical(input);
    let capped: String = compact.chars().take(2000).collect();
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in format!("{agent}|{tool}|{capped}").as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

fn sensitive_reason(tool: &str, input: &Value) -> Option<&'static str> {
    let target_text = if let Some(obj) = input.as_object() {
        let mut parts = Vec::new();
        for key in [
            "command",
            "cmd",
            "script",
            "CommandLine",
            "file_path",
            "filePath",
            "path",
            "TargetFile",
            "AbsolutePath",
            "url",
            "query",
            "Query",
        ] {
            if let Some(Value::String(s)) = obj.get(key) {
                parts.push(s.as_str());
            }
        }
        parts.join(" ")
    } else {
        String::new()
    };
    let text = format!("{} {}", tool, target_text).to_lowercase();
    let hit = |words: &[&str]| words.iter().any(|word| text.contains(word));
    if hit(&[
        "password",
        "passcode",
        "otp",
        "2fa",
        "seed phrase",
        "recovery phrase",
        "api key",
        "api_key",
        "access token",
        "secret",
        "credential",
    ]) {
        return Some("secret");
    }
    if hit(&[
        "payment",
        "checkout",
        "transfer",
        "top up",
        "topup",
        "purchase",
        "subscribe",
        "donate",
        "wallet",
        "qris",
        "credit card",
        "paypal",
        "stripe",
        "bayar",
        "beli",
        "saldo",
    ]) {
        return Some("money");
    }
    if hit(&[
        "regedit",
        "diskpart",
        "format c",
        "gpedit",
        "services.msc",
        "taskmgr",
        "sudo",
        "runas",
        "system settings",
        "registry",
    ]) {
        return Some("system");
    }
    if hit(&[
        "rm -rf",
        "rm -fr",
        "del /f",
        "del /s",
        "rmdir /s",
        "remove-item -recurse",
        "format ",
        "wipe",
        "factory reset",
        "truncate",
        "drop table",
        "delete",
        "uninstall",
        "overwrite",
        "hapus",
    ]) {
        return Some("destructive");
    }
    if hit(&[
        "git push",
        "npm publish",
        "cargo publish",
        "upload",
        "publish",
        "deploy",
        "send email",
        "send message",
        "post tweet",
        "kirim",
        "unggah",
    ]) {
        return Some("send");
    }
    None
}

fn risk_text(reason: &str) -> &'static str {
    match reason {
        "secret" => "This touches a password, token or secret.",
        "money" => "This touches a payment or money transfer.",
        "system" => "This opens a system tool with broad access.",
        "destructive" => "This deletes or overwrites something permanently.",
        "send" => "This sends, publishes or uploads data.",
        _ => "This action needs your approval.",
    }
}

pub fn approvals() -> Vec<AgentApproval> {
    lock_waiting()
        .iter()
        .map(|waiting| waiting.approval.clone())
        .collect()
}

fn emit_approvals<R: Runtime>(app: &AppHandle<R>) {
    let _ = app.emit("piko://agent-approvals", approvals());
}

pub fn answer<R: Runtime>(app: &AppHandle<R>, id: &str, decision: &str) -> bool {
    let decision = match decision {
        "allow" | "deny" | "always" => decision,
        _ => return false,
    };
    let removed = {
        let mut list = lock_waiting();
        list.iter()
            .position(|waiting| waiting.approval.id == id)
            .map(|at| list.remove(at))
    };
    let Some(waiting) = removed else {
        return false;
    };
    if decision == "always" {
        remember_allowed(app, &waiting.approval.signature);
    }
    let _ = waiting.tx.send(decision.to_string());
    emit_approvals(app);
    true
}

fn take_request(agent: &str, request_id: &str) -> Vec<Waiting> {
    if request_id.is_empty() {
        return Vec::new();
    }
    let mut list = lock_waiting();
    let mut removed = Vec::new();
    let mut at = 0;
    while at < list.len() {
        let matches_agent = agent.is_empty() || list[at].approval.agent == agent;
        if matches_agent && list[at].request_id == request_id {
            removed.push(list.remove(at));
        } else {
            at += 1;
        }
    }
    removed
}

pub fn cancel<R: Runtime>(app: &AppHandle<R>, payload: &Value) -> usize {
    let raw_agent = text_of(payload, &["agent", "piko_agent", "agent_name"]);
    let agent = if raw_agent.is_empty() {
        String::new()
    } else {
        normalize_agent(&raw_agent)
    };
    let request_id = text_of(
        payload,
        &["request_id", "requestID", "permission_id", "permissionID"],
    );
    let removed = take_request(&agent, &request_id);
    for waiting in &removed {
        let _ = waiting.tx.send("none".to_string());
    }
    if !removed.is_empty() {
        emit_approvals(app);
    }
    removed.len()
}

fn decision_json(value: &str) -> Value {
    serde_json::json!({ "decision": value })
}

pub fn decide<R: Runtime>(app: &AppHandle<R>, payload: &Value) -> Value {
    let agent = normalize_agent(
        text_at(payload, &["piko_agent", "agent", "agent_name", "source"]).unwrap_or("agent"),
    );
    let event = event_name(payload);
    let id = session_id(&agent, payload);
    let cwd = text_of(
        payload,
        &[
            "cwd",
            "working_directory",
            "workingDirectory",
            "workspace",
            "project_dir",
        ],
    );
    let project = {
        let given = text_of(payload, &["project", "project_name"]);
        if given.is_empty() {
            base_name(&cwd)
        } else {
            given
        }
    };
    let mut tool = tool_name(payload);
    if tool.is_empty() && event == "beforeshellexecution" {
        tool = "Bash".into();
    }
    let input = input_object(payload);
    let signature = signature_for(&agent, &tool, &signature_value(payload));
    let request_id = text_of(payload, &["piko_request_id", "request_id"]);
    let mode = access_mode();
    let kind = text_of(payload, &["piko_decision"]);
    let explicit_permission = kind == "permission";
    let permission_kind = explicit_permission || event == "permissionrequest";

    if mode == "full" || allowed_contains(app, &signature) {
        return decision_json("allow");
    }

    let risk = sensitive_reason(&tool, input);
    if !permission_kind && risk.is_none() && (mode == "smart" || agent == "antigravity") {
        return decision_json("none");
    }

    let step = describe(payload, &tool, &event);
    let code = step
        .code
        .clone()
        .or_else(|| {
            let value = text_of(
                input,
                &[
                    "command",
                    "cmd",
                    "script",
                    "CommandLine",
                    "file_path",
                    "path",
                    "TargetFile",
                    "AbsolutePath",
                    "url",
                    "query",
                    "Query",
                ],
            );
            if value.is_empty() {
                None
            } else {
                Some(value)
            }
        })
        .unwrap_or_default();
    let note = text_of(payload, &["message", "notification"]);
    let title = if explicit_permission && !note.is_empty() && code.is_empty() {
        note
    } else if step.subject.is_empty() {
        if step.action.is_empty() {
            "Needs your approval".to_string()
        } else {
            step.action.clone()
        }
    } else {
        format!("{} {}", step.action, step.subject)
    };
    let detail = if step.detail.trim().is_empty() {
        step.context
    } else {
        step.detail
    };
    let now = now_ms();
    let approval = AgentApproval {
        id: format!("ap-{now}-{}", APPROVAL_SEQ.fetch_add(1, Ordering::Relaxed)),
        agent: agent.clone(),
        agent_name: agent_name(&agent),
        session_id: id.clone(),
        project,
        cwd,
        tool: tool.clone(),
        title,
        detail,
        code,
        risk: risk
            .map(risk_text)
            .unwrap_or("This action needs your approval.")
            .to_string(),
        signature,
        created_at: now,
        expires_at: now + APPROVAL_WAIT.as_millis() as u64,
    };

    let mut shown = payload.as_object().cloned().unwrap_or_default();
    shown.insert("piko_event".into(), Value::String("PermissionRequest".into()));
    shown.insert("piko_waiting".into(), Value::Bool(true));
    shown.insert("message".into(), Value::String(approval.risk.clone()));
    let _ = apply(app, &Value::Object(shown.clone()));

    let (tx, rx) = channel::<String>();
    let approval_id = approval.id.clone();
    lock_waiting().push(Waiting {
        approval,
        request_id,
        tx,
    });
    emit_approvals(app);

    let answer = wait_for_decision(rx, APPROVAL_WAIT);
    lock_waiting().retain(|waiting| waiting.approval.id != approval_id);
    emit_approvals(app);

    shown.insert("piko_event".into(), Value::String("PreToolUse".into()));
    shown.insert("piko_waiting".into(), Value::Bool(false));
    shown.insert("message".into(), Value::String(String::new()));
    let _ = apply(app, &Value::Object(shown));

    decision_json(match answer.as_str() {
        "allow" | "always" => "allow",
        "deny" => "deny",
        _ => "none",
    })
}

fn base_name(path: &str) -> String {
    Path::new(path)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("")
        .to_string()
}

fn text_at<'a>(value: &'a Value, keys: &[&str]) -> Option<&'a str> {
    let object = value.as_object()?;
    for key in keys {
        if let Some(Value::String(text)) = object.get(*key) {
            if !text.trim().is_empty() {
                return Some(text);
            }
        }
    }
    None
}

fn text_of(value: &Value, keys: &[&str]) -> String {
    text_at(value, keys).unwrap_or("").trim().to_string()
}

fn number_of(value: &Value, keys: &[&str]) -> Option<f64> {
    let object = value.as_object()?;
    for key in keys {
        match object.get(*key) {
            Some(Value::Number(number)) => return number.as_f64(),
            Some(Value::String(text)) => {
                if let Ok(parsed) = text.trim().parse::<f64>() {
                    return Some(parsed);
                }
            }
            _ => {}
        }
    }
    None
}

fn input_object(payload: &Value) -> &Value {
    if let Some(call) = payload.get("toolCall") {
        for key in ["args", "input", "arguments"] {
            if let Some(value) = call.get(key) {
                if value.is_object() {
                    return value;
                }
            }
        }
    }
    for key in [
        "tool_input",
        "toolInput",
        "toolArgs",
        "tool_args",
        "input",
        "arguments",
        "args",
    ] {
        if let Some(value) = payload.get(key) {
            if value.is_object() {
                return value;
            }
        }
    }
    payload
}

fn signature_value(payload: &Value) -> Value {
    let input = input_object(payload);
    if !std::ptr::eq(input, payload) {
        return input.clone();
    }
    let mut out = serde_json::Map::new();
    for key in [
        "command",
        "cmd",
        "script",
        "CommandLine",
        "file_path",
        "path",
        "TargetFile",
        "AbsolutePath",
        "url",
        "query",
        "Query",
        "pattern",
        "cwd",
        "tool_name",
        "toolName",
    ] {
        if let Some(value) = payload.get(key) {
            out.insert(key.to_string(), value.clone());
        }
    }
    Value::Object(out)
}

fn normalize_agent(raw: &str) -> String {
    match raw.trim().to_lowercase().replace('_', "-").as_str() {
        "" => "agent".into(),
        "claude" | "claude code" | "claudecode" => "claude-code".into(),
        "codex-cli" | "codex cli" => "codex".into(),
        "github copilot" | "gh copilot" => "copilot".into(),
        "open code" => "opencode".into(),
        "google antigravity" => "antigravity".into(),
        other => other.to_string(),
    }
}

fn agent_name(agent: &str) -> String {
    match agent {
        "claude-code" => "Claude Code".into(),
        "codex" => "Codex".into(),
        "copilot" => "GitHub Copilot".into(),
        "antigravity" => "Antigravity".into(),
        "opencode" => "OpenCode".into(),
        "gemini" => "Gemini".into(),
        "cursor" => "Cursor".into(),
        "agent" => "Agent".into(),
        other => other
            .split(['-', ' '])
            .filter(|part| !part.is_empty())
            .map(|part| {
                let mut chars = part.chars();
                match chars.next() {
                    Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
                    None => String::new(),
                }
            })
            .collect::<Vec<_>>()
            .join(" "),
    }
}

fn event_name(payload: &Value) -> String {
    text_of(
        payload,
        &["piko_event", "event", "hook_event_name", "hookEventName", "type"],
    )
    .to_lowercase()
    .replace(['_', ' '], "")
}

fn tool_name(payload: &Value) -> String {
    let direct = text_of(payload, &["tool_name", "toolName", "tool"]);
    if !direct.is_empty() {
        return direct;
    }
    payload
        .get("toolCall")
        .map(|call| text_of(call, &["name", "toolName", "tool"]))
        .unwrap_or_default()
}

struct Step {
    verb: String,
    action: String,
    subject: String,
    detail: String,
    context: String,
    file: Option<String>,
    code: Option<String>,
}

fn describe(payload: &Value, tool: &str, event: &str) -> Step {
    let input = input_object(payload);
    let file_path = text_of(
        input,
        &[
            "file_path",
            "filePath",
            "path",
            "Path",
            "notebook_path",
            "TargetFile",
            "AbsolutePath",
            "SearchPath",
            "DirectoryPath",
            "Directory",
        ],
    );
    let file_name = base_name(&file_path);
    let tool_key = tool.to_lowercase().replace(['_', ' '], "");
    let mut step = Step {
        verb: if tool.is_empty() {
            "Work".into()
        } else {
            tool.to_string()
        },
        action: "Working".into(),
        subject: String::new(),
        detail: String::new(),
        context: String::new(),
        file: None,
        code: None,
    };

    if !file_path.is_empty() {
        step.file = Some(file_path.clone());
    }

    match tool_key.as_str() {
        "read" | "readfile" | "view" | "viewfile" | "viewfileoutline" | "viewcodeitem" => {
            step.verb = "Read".into();
            step.action = "Reading file".into();
            step.subject = file_name.clone();
            step.context = format!("Read {file_name}");
            let start = number_of(input, &["offset", "start_line", "StartLine", "startLine"]);
            let count = number_of(input, &["limit", "line_count", "lineCount"]);
            step.detail = match (start, count) {
                (Some(start), Some(count)) => {
                    format!("from line {:.0} · {:.0} lines", start, count)
                }
                (Some(start), None) => format!("from line {:.0}", start),
                (None, Some(count)) => format!("{:.0} lines", count),
                (None, None) => String::new(),
            };
        }
        "edit"
        | "editfile"
        | "multiedit"
        | "write"
        | "writefile"
        | "writetofile"
        | "replacefilecontent"
        | "multireplacefilecontent"
        | "applypatch"
        | "strreplace"
        | "notebookedit" => {
            let is_write = matches!(tool_key.as_str(), "write" | "writefile" | "writetofile");
            step.verb = if is_write { "Write".into() } else { "Edit".into() };
            step.action = if is_write {
                "Writing file".into()
            } else {
                "Editing file".into()
            };
            step.subject = file_name.clone();
            step.context = format!("{} {file_name}", step.verb);
            step.code = text_of(
                input,
                &[
                    "command",
                    "patch",
                    "new_string",
                    "newString",
                    "Content",
                    "Replacement",
                    "ReplacementContent",
                    "CodeContent",
                ],
            )
            .lines()
            .take(3)
            .collect::<Vec<_>>()
            .join("\n")
            .into();
            if step.code.as_deref().unwrap_or("").is_empty() {
                step.code = None;
            }
        }
        "bash" | "shell" | "terminal" | "exec" | "run" | "runcommand" | "sendcommandinput" | "commandstatus" => {
            step.verb = "Bash".into();
            step.action = "Running command".into();
            let command = text_of(input, &["command", "cmd", "script", "CommandLine"]);
            let short: String = command.chars().take(96).collect();
            step.subject = short.clone();
            step.context = if short.is_empty() {
                "Command".into()
            } else {
                format!("$ {short}")
            };
            step.detail = text_of(input, &["description", "toolSummary", "cwd", "Cwd"]);
        }
        "grep" | "grepsearch" | "search" | "glob" | "find" | "findbyname" | "list" | "listdir"
        | "listdirectory" | "ls" => {
            step.verb = "Search".into();
            step.action = "Searching".into();
            let pattern = text_of(input, &["pattern", "query", "Query", "glob", "Pattern"]);
            step.subject = pattern.chars().take(60).collect();
            step.context = if pattern.is_empty() {
                "Search".into()
            } else {
                format!("Grep \"{pattern}\"")
            };
            step.detail = file_path;
        }
        "webfetch" | "websearch" | "fetch" | "browser" | "searchweb" | "readurlcontent" => {
            step.verb = "Web".into();
            step.action = "Reading the web".into();
            let target = text_of(input, &["url", "Url", "query", "Query"]);
            step.subject = target.chars().take(64).collect();
            step.context = format!("Web {target}");
        }
        "task" | "agent" | "subagent" => {
            step.verb = "Task".into();
            step.action = "Delegating".into();
            step.subject = text_of(input, &["description", "prompt"]).chars().take(60).collect();
            step.context = format!("Task {}", step.subject);
        }
        "todowrite" | "todoread" | "todo" | "updatesteps" => {
            step.verb = "Plan".into();
            step.action = "Planning".into();
            step.context = "Plan".into();
        }
        _ => {
            if !file_name.is_empty() {
                step.subject = file_name.clone();
                step.context = format!("{} {file_name}", step.verb);
            } else if !tool.is_empty() {
                step.context = tool.to_string();
            }
        }
    }

    if step.context.is_empty() {
        step.context = match event {
            "userpromptsubmit" | "preinvocation" => "Thinking".into(),
            "sessionstart" => "Session started".into(),
            "stop" | "subagentstop" => "Finished".into(),
            "notification" => "Needs you".into(),
            _ => String::new(),
        };
    }
    if step.subject.is_empty() {
        let prompt = text_of(payload, &["prompt", "message", "notification"]);
        if !prompt.is_empty() {
            step.subject = prompt.chars().take(64).collect();
        }
    }
    step
}

fn status_for(event: &str, payload: &Value) -> Option<&'static str> {
    if payload
        .get("piko_waiting")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        return Some("waiting");
    }
    let tool = tool_name(payload).to_lowercase();
    let text = text_of(payload, &["message", "notification", "reason"]).to_lowercase();
    match event {
        "sessionstart" => Some("idle"),
        "sessionend" => None,
        "userpromptsubmit" => Some("working"),
        "pretooluse" => {
            if tool.contains("permission") {
                Some("waiting")
            } else {
                Some("working")
            }
        }
        "posttooluse" => Some("working"),
        "posttoolusefailure" => Some("error"),
        "notification" | "permissionrequest" | "permission" => {
            if text.is_empty()
                || text.contains("permission")
                || text.contains("approve")
                || text.contains("allow")
                || text.contains("confirm")
                || text.contains("input")
                || text.contains("waiting")
                || text.contains("question")
            {
                Some("waiting")
            } else {
                Some("working")
            }
        }
        "stop" | "subagentstop" => Some("done"),
        "subagentstart" => Some("working"),
        _ => Some("working"),
    }
}

fn kind_for(status: &str) -> &'static str {
    match status {
        "waiting" => "waiting",
        "done" => "done",
        "error" => "error",
        "idle" => "start",
        _ => "working",
    }
}

fn prune(list: &mut Vec<AgentSession>) {
    let now = now_ms();
    list.retain(|session| {
        let age = now.saturating_sub(session.updated_at);
        let finished = session.status == "done" || session.status == "error" || session.status == "idle";
        !(finished && age > 120_000 || age > 6 * 60 * 60 * 1000)
    });
}

fn emit_list<R: Runtime>(app: &AppHandle<R>) {
    let mut list = lock_sessions();
    prune(&mut list);
    let _ = app.emit("piko://agents", list.clone());
}

fn drop_session<R: Runtime>(app: &AppHandle<R>, id: &str) {
    let removed = {
        let mut list = lock_sessions();
        let before = list.len();
        list.retain(|session| session.id != id);
        list.len() != before
    };
    if removed {
        emit_list(app);
    }
}

pub fn sessions() -> Vec<AgentSession> {
    let mut list = lock_sessions();
    prune(&mut list);
    list.clone()
}

pub fn dismiss(id: &str) {
    let mut list = lock_sessions();
    list.retain(|session| session.id != id);
}

pub fn apply<R: Runtime>(app: &AppHandle<R>, payload: &Value) -> Option<AgentSession> {
    let event = event_name(payload);
    let agent = normalize_agent(
        text_at(payload, &["piko_agent", "agent", "agent_name", "source"]).unwrap_or("agent"),
    );
    let id = session_id(&agent, payload);

    if event == "sessionend" {
        drop_session(app, &id);
        return None;
    }
    if event == "postinvocation" {
        return None;
    }

    let Some(status) = status_for(&event, payload) else {
        drop_session(app, &id);
        return None;
    };

    let cwd = text_of(
        payload,
        &["cwd", "working_directory", "workingDirectory", "workspace", "project_dir"],
    );
    let project = {
        let given = text_of(payload, &["project", "project_name"]);
        if given.is_empty() {
            base_name(&cwd)
        } else {
            given
        }
    };
    let tool = tool_name(payload);
    let step = describe(payload, &tool, &event);
    let message = if status == "waiting" {
        text_of(payload, &["message", "notification", "reason"])
    } else if status == "error" {
        text_of(payload, &["error", "message", "reason"])
    } else {
        text_of(payload, &["message", "notification"])
    };
    let action = if status == "waiting" {
        "Waiting for you".to_string()
    } else if status == "done" {
        "Finished".to_string()
    } else if status == "error" {
        "Stopped on an error".to_string()
    } else if step.verb == "Work"
        && step.action == "Working"
        && (event == "userpromptsubmit" || event == "preinvocation")
    {
        "Thinking".to_string()
    } else {
        step.action.clone()
    };

    let now = now_ms();
    let mut list = lock_sessions();
    let index = list.iter().position(|session| session.id == id);
    let started_at = index.map(|at| list[at].started_at).unwrap_or(now);
    let session = AgentSession {
        id,
        agent: agent.clone(),
        agent_name: agent_name(&agent),
        project,
        cwd,
        status: status.to_string(),
        verb: step.verb,
        action,
        subject: step.subject,
        detail: step.detail,
        context: step.context,
        message,
        file: step.file,
        code: step.code,
        started_at,
        updated_at: now,
    };

    if let Some(at) = index {
        list[at] = session.clone();
    } else if status != "idle" {
        list.push(session.clone());
    }
    prune(&mut list);
    let snapshot = list.clone();
    drop(list);

    let _ = app.emit("piko://agents", snapshot);
    if status != "idle" && event != "posttooluse" {
        let _ = app.emit(
            "piko://agent-activity",
            serde_json::json!({ "session": session, "kind": kind_for(status) }),
        );
    }
    Some(session)
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|window| window == needle)
}

struct Request {
    path: String,
    payload: Option<Value>,
}

fn read_request(stream: &mut TcpStream) -> Option<Request> {
    let _ = stream.set_read_timeout(Some(Duration::from_millis(450)));
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 8192];
    let mut head_end: Option<usize> = None;
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(count) => {
                buffer.extend_from_slice(&chunk[..count]);
                if head_end.is_none() {
                    head_end = find(&buffer, b"\r\n\r\n").map(|at| at + 4);
                }
                if let Some(head) = head_end {
                    let head_text = String::from_utf8_lossy(&buffer[..head]).to_lowercase();
                    let length = head_text
                        .lines()
                        .find_map(|line| line.strip_prefix("content-length:"))
                        .and_then(|value| value.trim().parse::<usize>().ok())
                        .unwrap_or(0);
                    if buffer.len() >= head + length {
                        break;
                    }
                }
                if buffer.len() > 2 * 1024 * 1024 {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    let head = head_end?;
    let request_line = String::from_utf8_lossy(&buffer[..head]);
    let path = request_line
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .unwrap_or("/")
        .to_string();
    let head_text = request_line.to_lowercase();
    let length = head_text
        .lines()
        .find_map(|line| line.strip_prefix("content-length:"))
        .and_then(|value| value.trim().parse::<usize>().ok())
        .unwrap_or(0);
    let end = (head + length).min(buffer.len());
    let payload = if end > head {
        serde_json::from_slice(&buffer[head..end]).ok()
    } else {
        None
    };
    Some(Request { path, payload })
}

fn respond(stream: &mut TcpStream, body: &str) {
    let head = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\
         Access-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: *\r\n\
         Access-Control-Allow-Methods: POST, OPTIONS\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body.as_bytes());
    let _ = stream.flush();
}

pub fn start(app: AppHandle) {
    thread::spawn(move || loop {
        match TcpListener::bind(("127.0.0.1", EVENT_PORT)) {
            Ok(listener) => {
                for stream in listener.incoming() {
                    let Ok(mut stream) = stream else { continue };
                    let app = app.clone();
                    thread::spawn(move || {
                        let Some(request) = read_request(&mut stream) else {
                            respond(&mut stream, "{}");
                            return;
                        };
                        let payload = request.payload.unwrap_or(Value::Null);
                        if request.path.starts_with("/approve/cancel") {
                            // The agent resolved the prompt in its own UI, so
                            // the card it left behind has to come down.
                            let count = cancel(&app, &payload);
                            respond(&mut stream, &serde_json::json!({ "canceled": count }).to_string());
                            return;
                        }
                        if request.path.starts_with("/approve") {
                            let decision = decide(&app, &payload);
                            respond(&mut stream, &decision.to_string());
                            return;
                        }
                        respond(&mut stream, "{}");
                        if let Some(object) = payload.as_object() {
                            let _ = apply(&app, &Value::Object(object.clone()));
                        }
                    });
                }
                return;
            }
            Err(_) => thread::sleep(Duration::from_secs(2)),
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_agents_and_tools() {
        assert_eq!(normalize_agent("Claude Code"), "claude-code");
        assert_eq!(agent_name("claude-code"), "Claude Code");
        assert_eq!(agent_name("codex"), "Codex");

        let payload = serde_json::json!({
            "tool_name": "Read",
            "tool_input": { "file_path": "C:\\project\\src\\main.ts", "offset": 40, "limit": 55 }
        });
        let step = describe(&payload, "Read", "pretooluse");
        assert_eq!(step.action, "Reading file");
        assert_eq!(step.subject, "main.ts");
        assert_eq!(step.detail, "from line 40 · 55 lines");
        assert_eq!(step.context, "Read main.ts");
    }

    #[test]
    fn maps_statuses() {
        let payload = serde_json::json!({ "message": "Claude needs your permission to edit" });
        assert_eq!(status_for("notification", &payload), Some("waiting"));
        assert_eq!(status_for("stop", &payload), Some("done"));
        assert_eq!(status_for("posttoolusefailure", &payload), Some("error"));
        assert_eq!(status_for("sessionend", &payload), None);
    }

    #[test]
    fn reads_bash_context() {
        let payload = serde_json::json!({
            "tool_name": "Bash",
            "tool_input": { "command": "npm run build", "description": "Build the app" }
        });
        let step = describe(&payload, "Bash", "pretooluse");
        assert_eq!(step.action, "Running command");
        assert_eq!(step.context, "$ npm run build");
        assert_eq!(step.detail, "Build the app");
    }

    #[test]
    fn reads_antigravity_tool_calls() {
        let payload = serde_json::json!({
            "conversationId": "conv-1",
            "hookEventName": "PreToolUse",
            "cwd": "C:\\project",
            "toolCall": {
                "id": "toolu_01",
                "name": "run_command",
                "args": { "CommandLine": "npm test" }
            }
        });
        assert_eq!(session_id("antigravity", &payload), "antigravity:conv-1");
        assert_eq!(tool_name(&payload), "run_command");
        assert_eq!(
            input_object(&payload)["CommandLine"],
            serde_json::json!("npm test")
        );
        let step = describe(&payload, &tool_name(&payload), "pretooluse");
        assert_eq!(step.action, "Running command");
        assert_eq!(step.context, "$ npm test");
        assert_eq!(step.subject, "npm test");

        let edit = serde_json::json!({
            "conversationId": "conv-1",
            "toolCall": {
                "name": "edit_file",
                "args": {
                    "Path": "C:\\project\\src\\main.ts",
                    "Target": "old",
                    "Replacement": "new"
                }
            }
        });
        let edit_step = describe(&edit, &tool_name(&edit), "pretooluse");
        assert_eq!(edit_step.action, "Editing file");
        assert_eq!(edit_step.subject, "main.ts");
        assert_eq!(edit_step.code.as_deref(), Some("new"));

        assert!(is_read_only_tool("view_file"));
        assert!(is_read_only_tool("read_file"));
        assert!(is_read_only_tool("list_directory"));
        assert!(is_read_only_tool("grep_search"));
        assert!(is_read_only_tool("update_steps"));
        assert!(!is_read_only_tool("run_command"));
        assert!(!is_read_only_tool("edit_file"));
    }

    #[test]
    fn signature_ignores_key_order_and_agent_spelling() {
        let one = serde_json::json!({ "path": "src/main.ts", "offset": 10, "limit": 20 });
        let two = serde_json::json!({ "limit": 20, "offset": 10, "path": "src/main.ts" });
        assert_eq!(
            signature_for("claude-code", "Read", &one),
            signature_for("claude-code", "Read", &two)
        );
        assert_ne!(
            signature_for("claude-code", "Read", &one),
            signature_for("codex", "Read", &one)
        );
        assert_ne!(
            signature_for("claude-code", "Read", &one),
            signature_for("claude-code", "Edit", &one)
        );
    }

    #[test]
    fn signature_ignores_session_noise() {
        let one = serde_json::json!({
            "hook_event_name": "beforeShellExecution",
            "command": "npm test",
            "cwd": "C:/project",
            "session_id": "session-a",
            "timestamp": 1
        });
        let two = serde_json::json!({
            "hook_event_name": "beforeShellExecution",
            "command": "npm test",
            "cwd": "C:/project",
            "session_id": "session-b",
            "timestamp": 2
        });
        assert_eq!(
            signature_for("cursor", "Bash", &signature_value(&one)),
            signature_for("cursor", "Bash", &signature_value(&two))
        );
        let other = serde_json::json!({
            "hook_event_name": "beforeShellExecution",
            "command": "npm run build",
            "cwd": "C:/project"
        });
        assert_ne!(
            signature_for("cursor", "Bash", &signature_value(&one)),
            signature_for("cursor", "Bash", &signature_value(&other))
        );
    }

    #[test]
    fn signature_survives_multibyte_truncation() {
        let input = serde_json::json!({ "text": "🦀".repeat(3000) });
        let first = signature_for("opencode", "write", &input);
        let second = signature_for("opencode", "write", &input);
        assert_eq!(first, second);
        assert_eq!(first.len(), 16);
        assert_ne!(first, signature_for("opencode", "write", &serde_json::json!({})));
    }

    #[test]
    fn cancel_matches_one_request_and_leaves_the_rest() {
        let agent = "test-agent";
        let keep = format!("keep-{}-{}", std::process::id(), now_ms());
        let drop = format!("drop-{}-{}", std::process::id(), now_ms());
        let (keep_tx, keep_rx) = channel::<String>();
        let (drop_tx, drop_rx) = channel::<String>();
        lock_waiting().push(Waiting {
            approval: test_approval(agent, "keep"),
            request_id: keep.clone(),
            tx: keep_tx,
        });
        lock_waiting().push(Waiting {
            approval: test_approval(agent, "drop"),
            request_id: drop.clone(),
            tx: drop_tx,
        });

        let removed = take_request(agent, &drop);
        assert_eq!(removed.len(), 1);
        assert_eq!(removed[0].approval.id, "drop");
        assert!(removed[0].tx.send("none".to_string()).is_ok());
        assert_eq!(drop_rx.try_recv(), Ok("none".to_string()));
        assert!(keep_rx.try_recv().is_err());

        assert!(take_request("other-agent", &keep).is_empty());
        assert!(take_request(agent, "").is_empty());
        assert_eq!(take_request(agent, &keep).len(), 1);
        assert!(keep_rx.try_recv().is_err());
    }

    #[test]
    fn a_missed_approval_falls_back_to_none() {
        let (_tx, rx) = channel::<String>();
        assert_eq!(
            wait_for_decision(rx, Duration::from_millis(20)),
            "none"
        );
        assert_eq!(APPROVAL_WAIT, Duration::from_secs(30));
    }

    fn test_approval(agent: &str, id: &str) -> AgentApproval {
        AgentApproval {
            id: id.into(),
            agent: agent.into(),
            agent_name: agent.into(),
            session_id: format!("{agent}:test"),
            project: "Piko".into(),
            cwd: String::new(),
            tool: "Bash".into(),
            title: "Run a command".into(),
            detail: String::new(),
            code: String::new(),
            risk: "This action needs your approval.".into(),
            signature: "0".repeat(16),
            created_at: 0,
            expires_at: 0,
        }
    }
}
