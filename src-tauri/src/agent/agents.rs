// The agent side of Piko: a loopback-only event server, a small session store,
// and the two events the notch already listens for.
//
// Hooks POST one JSON object to 127.0.0.1:47823/event and exit. Piko answers
// with `{}` and never blocks the agent: an unread request times out in under a
// second, and a closed Piko simply refuses the connection. Nothing here reads
// the agent's files or transcript — only the fields the hook already sent.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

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

/* One process, one list. The server thread and the two Tauri commands (list,
   dismiss) all go through this lock, and every change is emitted while it is
   still held so two quick events can never reach the notch out of order. */
static SESSIONS: Mutex<Vec<AgentSession>> = Mutex::new(Vec::new());

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn lock_sessions() -> std::sync::MutexGuard<'static, Vec<AgentSession>> {
    SESSIONS.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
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
    for key in ["tool_input", "toolInput", "input", "arguments", "args"] {
        if let Some(value) = payload.get(key) {
            if value.is_object() {
                return value;
            }
        }
    }
    payload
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
        "freebuff" => "Freebuff".into(),
        "gemini" => "Gemini".into(),
        "cursor" => "Cursor".into(),
        "trae" => "Trae".into(),
        "kiro" => "Kiro".into(),
        "qoder" => "Qoder".into(),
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
    text_of(payload, &["tool_name", "toolName", "tool"])
}

/* The step line the notch shows: "Read main.ts", "Running npm test". Built
   from the tool the hook named, so the same session can change verb between
   two events without the card rebuilding. */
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
    let file_path = text_of(input, &["file_path", "filePath", "path", "notebook_path"]);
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
        "read" | "readfile" | "view" => {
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
        "edit" | "multiedit" | "write" | "applypatch" | "strreplace" | "notebookedit" => {
            step.verb = if tool_key == "write" { "Write".into() } else { "Edit".into() };
            step.action = if tool_key == "write" {
                "Writing file".into()
            } else {
                "Editing file".into()
            };
            step.subject = file_name.clone();
            step.context = format!("{} {file_name}", step.verb);
            step.code = text_of(input, &["command", "patch", "new_string", "newString"])
                .lines()
                .take(3)
                .collect::<Vec<_>>()
                .join("\n")
                .into();
            if step.code.as_deref().unwrap_or("").is_empty() {
                step.code = None;
            }
        }
        "bash" | "shell" | "terminal" | "exec" | "run" | "runcommand" => {
            step.verb = "Bash".into();
            step.action = "Running command".into();
            let command = text_of(input, &["command", "cmd", "script"]);
            let short: String = command.chars().take(96).collect();
            step.subject = short.clone();
            step.context = format!("$ {short}");
            step.detail = text_of(input, &["description", "cwd"]);
        }
        "grep" | "search" | "glob" | "find" | "list" | "ls" => {
            step.verb = "Search".into();
            step.action = "Searching".into();
            let pattern = text_of(input, &["pattern", "query", "glob"]);
            step.subject = pattern.chars().take(60).collect();
            step.context = if pattern.is_empty() {
                "Search".into()
            } else {
                format!("Grep \"{pattern}\"")
            };
            step.detail = file_path;
        }
        "webfetch" | "websearch" | "fetch" | "browser" => {
            step.verb = "Web".into();
            step.action = "Reading the web".into();
            let target = text_of(input, &["url", "query"]);
            step.subject = target.chars().take(64).collect();
            step.context = format!("Web {target}");
        }
        "task" | "agent" | "subagent" => {
            step.verb = "Task".into();
            step.action = "Delegating".into();
            step.subject = text_of(input, &["description", "prompt"]).chars().take(60).collect();
            step.context = format!("Task {}", step.subject);
        }
        "todowrite" | "todoread" | "todo" => {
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

    /* A hook with no tool (SessionStart, Notification, Stop) still needs a
       sentence for the peek card. */
    if step.context.is_empty() {
        step.context = match event {
            "userpromptsubmit" => "Thinking".into(),
            "sessionstart" => "Session started".into(),
            "stop" | "subagentstop" => "Finished".into(),
            "notification" => "Needs you".into(),
            _ => "Working".into(),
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

fn emit_list(app: &AppHandle) {
    let mut list = lock_sessions();
    prune(&mut list);
    let _ = app.emit("piko://agents", list.clone());
}

/// Stop the whole session. Hooks call this with SessionEnd; dismissing from
/// the notch lands in `dismiss` below.
fn drop_session(app: &AppHandle, id: &str) {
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

/// Apply one hook payload. Returns the session it touched, if it produced one;
/// the caller only needs that for tests.
pub fn apply(app: &AppHandle, payload: &Value) -> Option<AgentSession> {
    let event = event_name(payload);
    let agent = normalize_agent(
        text_at(payload, &["piko_agent", "agent", "agent_name", "source"]).unwrap_or("agent"),
    );
    let id = {
        let raw = text_of(
            payload,
            &["session_id", "sessionId", "conversation_id", "thread_id", "id"],
        );
        if raw.is_empty() {
            format!("{agent}:default")
        } else {
            format!("{agent}:{raw}")
        }
    };

    if event == "sessionend" {
        drop_session(app, &id);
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
    } else if step.verb == "Work" && step.action == "Working" && event == "userpromptsubmit" {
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
    if status != "idle" {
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

fn read_request(stream: &mut TcpStream) -> Option<Value> {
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
    let head_text = String::from_utf8_lossy(&buffer[..head]).to_lowercase();
    let length = head_text
        .lines()
        .find_map(|line| line.strip_prefix("content-length:"))
        .and_then(|value| value.trim().parse::<usize>().ok())
        .unwrap_or(0);
    let end = (head + length).min(buffer.len());
    if end <= head {
        return None;
    }
    serde_json::from_slice(&buffer[head..end]).ok()
}

fn answer(stream: &mut TcpStream) {
    let body = b"{}";
    let head = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\
         Access-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: *\r\n\
         Access-Control-Allow-Methods: POST, OPTIONS\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body);
    let _ = stream.flush();
}

/// Bind 127.0.0.1 only. The port is fixed because the hook files Piko writes
/// contain the URL; if another build of Piko already holds it, this one stays
/// quiet and every few seconds tries again instead of failing the whole app.
pub fn start(app: AppHandle) {
    thread::spawn(move || loop {
        match TcpListener::bind(("127.0.0.1", EVENT_PORT)) {
            Ok(listener) => {
                for stream in listener.incoming() {
                    let Ok(mut stream) = stream else { continue };
                    let payload = read_request(&mut stream).unwrap_or(Value::Null);
                    answer(&mut stream);
                    if let Some(object) = payload.as_object() {
                        let _ = apply(&app, &Value::Object(object.clone()));
                    }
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
}
