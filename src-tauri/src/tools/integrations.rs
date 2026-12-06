const EVENT_PORT: u16 = 47823;
use serde::Serialize;
use serde_json::{json, Map, Value};
use std::fs;
use std::io::{Read, Write};
use std::net::{Shutdown, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::time::Duration;

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallResult {
    pub installed: Vec<String>,
    pub notes: Vec<String>,
    pub errors: Vec<String>,
}

pub fn auto_install() {
    let Some(home) = home_dir() else {
        return;
    };
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let agents = [
        ("claude", home.join(".claude").is_dir() || on_path("claude")),
        ("codex", home.join(".codex").is_dir() || on_path("codex")),
        (
            "antigravity",
            home.join(".gemini").is_dir() || on_path("antigravity") || on_path("agy"),
        ),
        ("cursor", home.join(".cursor").is_dir() || on_path("cursor")),
        (
            "copilot",
            home.join(".copilot").is_dir()
                || has_copilot_extension(&home)
                || on_path("copilot"),
        ),
        (
            "opencode",
            home.join(".config").join("opencode").is_dir() || on_path("opencode"),
        ),
    ];
    auto_install_from(&home, &exe, &agents);
}

fn auto_install_from(home: &Path, exe: &Path, agents: &[(&str, bool)]) {
    for (agent, present) in agents {
        let agent = *agent;
        if !present {
            continue;
        }
        if let Err(error) = install_direct(agent, home, exe) {
            eprintln!("piko: {agent} hooks: {error}");
        }
    }
}

fn install_direct(agent: &str, home: &Path, exe: &Path) -> Result<(), String> {
    match agent {
        "claude" => install_claude(home, exe),
        "codex" => install_codex(home, exe),
        "antigravity" => install_antigravity(home, exe),
        "cursor" => install_cursor(home, exe),
        "copilot" => install_copilot(home, exe),
        "opencode" => install_opencode(home),
        other => Err(format!("Unknown agent “{other}”.")),
    }
}

fn on_path(name: &str) -> bool {
    let Some(path) = std::env::var_os("PATH") else {
        return false;
    };
    std::env::split_paths(&path).any(|dir| {
        ["", ".exe", ".cmd", ".bat"]
            .iter()
            .any(|ext| dir.join(format!("{name}{ext}")).is_file())
    })
}

fn has_copilot_extension(home: &Path) -> bool {
    let Ok(entries) = fs::read_dir(home.join(".vscode").join("extensions")) else {
        return false;
    };
    entries.flatten().any(|entry| {
        entry
            .file_name()
            .to_string_lossy()
            .to_ascii_lowercase()
            .starts_with("github.copilot")
    })
}

pub fn handle_cli(args: &[String]) -> Option<i32> {
    match args.get(1).map(String::as_str)? {
        "--hook" | "--send" => {
            let agent = args
                .get(2)
                .map(String::as_str)
                .unwrap_or("claude-code")
                .to_string();
            let mut event = String::new();
            let mut inline_json: Option<String> = None;
            let mut decide = false;
            for arg in args.iter().skip(3) {
                let trimmed = arg.trim();
                if trimmed == "--decide" {
                    decide = true;
                    continue;
                }
                if trimmed.starts_with("--") {
                    continue;
                }
                if trimmed.starts_with('{') {
                    inline_json = Some(arg.clone());
                } else if event.is_empty() {
                    event = arg.clone();
                }
            }

            let mut stdin_json = String::new();
            if inline_json.is_none() {
                let _ = std::io::stdin().read_to_string(&mut stdin_json);
            }
            let source = inline_json
                .as_deref()
                .filter(|value| !value.trim().is_empty())
                .unwrap_or(&stdin_json);

            let mut payload = serde_json::from_str::<Value>(source.trim())
                .ok()
                .filter(Value::is_object)
                .unwrap_or_else(|| json!({}));
            if let Some(object) = payload.as_object_mut() {
                object.insert("piko_agent".into(), Value::String(agent.clone()));
                if !event.is_empty() {
                    object.insert("piko_event".into(), Value::String(event.clone()));
                }
            }
            if decide {
                let decision = forward_decision(&payload);
                if let Some(output) = decision_output(&agent, &event, &decision) {
                    println!("{output}");
                }
            } else {
                forward(&payload);
                print!("{{}}");
            }
            Some(0)
        }
        "--install" => {
            let target = args.get(2).map(String::as_str).unwrap_or("all");
            let result = install(target);
            for name in &result.installed {
                println!("✓ {name}");
            }
            for note in &result.notes {
                println!("• {note}");
            }
            for error in &result.errors {
                eprintln!("✗ {error}");
            }
            if result.installed.is_empty() && !result.errors.is_empty() {
                Some(1)
            } else {
                Some(0)
            }
        }
        "--help" | "-h" => {
            println!(
                "Piko — a tiny notch for music, lyrics and coding agents\n\n\
                 Usage:\n  piko                         open the notch\n\
                   piko --install all          add hooks for Claude Code, Codex, Antigravity, Cursor, Copilot and OpenCode\n\
                   piko --hook <agent> [event] forward one hook payload from stdin\n\
                   piko --hook <agent> <event> --decide  ask the notch and print the agent's decision\n\
                   piko --send <agent> [event] send a custom event from stdin\n\n\
                 Agent events: http://127.0.0.1:{EVENT_PORT}/event\n\
                 Approvals:    http://127.0.0.1:{EVENT_PORT}/approve"
            );
            Some(0)
        }
        _ => None,
    }
}

fn forward(payload: &Value) {
    let Ok(body) = serde_json::to_vec(payload) else {
        return;
    };
    let address = SocketAddr::from(([127, 0, 0, 1], EVENT_PORT));
    let Ok(mut stream) = TcpStream::connect_timeout(&address, Duration::from_millis(250)) else {
        return;
    };
    let _ = stream.set_write_timeout(Some(Duration::from_millis(300)));
    let head = format!(
        "POST /event HTTP/1.1\r\nHost: 127.0.0.1:{EVENT_PORT}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    if stream.write_all(head.as_bytes()).is_err() {
        return;
    }
    if stream.write_all(&body).is_err() {
        return;
    }
    let _ = stream.flush();
    let _ = stream.shutdown(Shutdown::Write);
    let _ = stream.set_read_timeout(Some(Duration::from_millis(180)));
    let mut buf = [0u8; 64];
    let _ = stream.read(&mut buf);
}

fn forward_decision(payload: &Value) -> String {
    let Ok(body) = serde_json::to_vec(payload) else {
        return "none".into();
    };
    let address = SocketAddr::from(([127, 0, 0, 1], EVENT_PORT));
    let Ok(mut stream) = TcpStream::connect_timeout(&address, Duration::from_millis(750)) else {
        return "none".into();
    };
    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
    let head = format!(
        "POST /approve HTTP/1.1\r\nHost: 127.0.0.1:{EVENT_PORT}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    if stream.write_all(head.as_bytes()).is_err() {
        return "none".into();
    }
    if stream.write_all(&body).is_err() {
        return "none".into();
    }
    let _ = stream.flush();
    let _ = stream.shutdown(Shutdown::Write);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(35)));
    let mut response = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(count) => {
                response.extend_from_slice(&chunk[..count]);
                if response.len() > 1024 * 1024 {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    let text = String::from_utf8_lossy(&response);
    let body = text
        .split_once("\r\n\r\n")
        .map(|(_, body)| body)
        .unwrap_or("")
        .trim();
    serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|value| {
            value
                .get("choice")
                .or_else(|| value.get("decision"))
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .unwrap_or_else(|| "none".into())
}

fn decision_output(agent: &str, event: &str, decision: &str) -> Option<String> {
    let agent = agent.trim().to_lowercase().replace(['_', ' '], "-");
    let event = event.to_lowercase().replace(['_', ' '], "");
    let output = match (agent.as_str(), event.as_str()) {
        ("claude" | "claude-code", "permissionrequest")
        | ("codex", "permissionrequest") => {
            let behavior = match decision {
                "allow" => "allow",
                "deny" => "deny",
                _ => return None,
            };
            if behavior == "deny" {
                json!({
                    "hookSpecificOutput": {
                        "hookEventName": "PermissionRequest",
                        "decision": { "behavior": "deny", "message": "Declined in Piko." }
                    }
                })
            } else {
                json!({
                    "hookSpecificOutput": {
                        "hookEventName": "PermissionRequest",
                        "decision": { "behavior": "allow" }
                    }
                })
            }
        }
        ("claude" | "claude-code", "pretooluse") => {
            let permission = match decision {
                "allow" => "allow",
                "deny" => "deny",
                _ => return None,
            };
            json!({
                "hookSpecificOutput": {
                    "hookEventName": "PreToolUse",
                    "permissionDecision": permission
                }
            })
        }
        ("antigravity" | "agy", "pretooluse") => {
            let value = match decision {
                "allow" => "allow",
                "deny" => "deny",
                _ => "ask",
            };
            json!({ "decision": value })
        }
        ("cursor", "beforeshellexecution") => match decision {
            "allow" => json!({ "permission": "allow" }),
            "deny" => json!({
                "permission": "deny",
                "user_message": "Declined in Piko."
            }),
            _ => json!({ "permission": "ask" }),
        },
        ("copilot" | "github-copilot" | "gh-copilot", "pretooluse") => match decision {
            "allow" => json!({ "permissionDecision": "allow" }),
            "deny" => json!({
                "permissionDecision": "deny",
                "permissionDecisionReason": "Declined in Piko."
            }),
            _ => return None,
        },
        _ => return None,
    };
    Some(output.to_string())
}

pub fn install(target: &str) -> InstallResult {
    let mut result = InstallResult::default();
    let target = target.trim().to_lowercase();
    let exe = match std::env::current_exe() {
        Ok(path) => path,
        Err(error) => {
            result
                .errors
                .push(format!("Could not locate Piko: {error}"));
            return result;
        }
    };
    let Some(home) = home_dir() else {
        result
            .errors
            .push("Could not resolve your home folder.".into());
        return result;
    };

    let all = target.is_empty() || target == "all" || target == "everything";
    let wanted = |name: &str| all || target == name;

    if wanted("claude") || wanted("claude-code") {
        match install_claude(&home, &exe) {
            Ok(()) => result.installed.push("Claude Code".into()),
            Err(error) => result.errors.push(format!("Claude Code: {error}")),
        }
    }
    if wanted("codex") {
        match install_codex(&home, &exe) {
            Ok(()) => {
                result.installed.push("Codex".into());
                result
                    .notes
                    .push("Codex: run /hooks once and trust the Piko lifecycle hooks.".into());
            }
            Err(error) => result.errors.push(format!("Codex: {error}")),
        }
    }
    if wanted("antigravity") || wanted("agy") {
        match install_antigravity(&home, &exe) {
            Ok(()) => {
                result.installed.push("Antigravity".into());
                result
                    .notes
                    .push("Antigravity: restart it so the PreToolUse approval hook loads.".into());
            }
            Err(error) => result.errors.push(format!("Antigravity: {error}")),
        }
    }
    if wanted("cursor") {
        match install_cursor(&home, &exe) {
            Ok(()) => {
                result.installed.push("Cursor".into());
                result.notes.push(
                    "Cursor: hooks are in ~/.cursor/hooks.json; accepted workspaces reload them."
                        .into(),
                );
            }
            Err(error) => result.errors.push(format!("Cursor: {error}")),
        }
    }
    if wanted("copilot") || wanted("vscode-copilot") || wanted("copilot-cli") {
        match install_copilot(&home, &exe) {
            Ok(()) => {
                result.installed.push("GitHub Copilot".into());
                result.notes.push(
                    "Copilot: personal hooks are in ~/.copilot/hooks — VS Code Copilot and Copilot CLI both read them."
                        .into(),
                );
            }
            Err(error) => result.errors.push(format!("Copilot: {error}")),
        }
    }
    if wanted("opencode") || wanted("open-code") {
        match install_opencode(&home) {
            Ok(()) => {
                result.installed.push("OpenCode".into());
                result
                    .notes
                    .push("OpenCode: restart OpenCode to load the plugin.".into());
            }
            Err(error) => result.errors.push(format!("OpenCode: {error}")),
        }
    }

    if result.installed.is_empty() && result.errors.is_empty() {
        result.errors.push(format!("Unknown agent “{target}”."));
    }
    if !result.installed.is_empty() {
        result
            .notes
            .push("Restart any agent that is already running so it reloads hooks.".into());
    }
    result
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .or_else(|| {
            let drive = std::env::var_os("HOMEDRIVE")?;
            let path = std::env::var_os("HOMEPATH")?;
            Some(PathBuf::from(format!(
                "{}{}",
                drive.to_string_lossy(),
                path.to_string_lossy()
            )))
        })
}

fn command_for(exe: &Path, agent: &str, event: Option<&str>) -> String {
    match event {
        Some(event) => format!("\"{}\" --hook {} {}", exe.display(), agent, event),
        None => format!("\"{}\" --hook {}", exe.display(), agent),
    }
}

fn install_claude(home: &Path, exe: &Path) -> Result<(), String> {
    let path = home.join(".claude").join("settings.json");
    let mut root = read_json(&path)?;
    let command = command_for(exe, "claude-code", None);
    let events = [
        "SessionStart",
        "UserPromptSubmit",
        "PreToolUse",
        "PostToolUse",
        "PostToolUseFailure",
        "Notification",
        "Stop",
        "SubagentStart",
        "SubagentStop",
        "SessionEnd",
    ];
    ensure_grouped_hooks(&mut root, "hooks", &events, &command, "claude-code")?;
    let decide = format!(
        "{} --decide",
        command_for(exe, "claude-code", Some("PermissionRequest"))
    );
    ensure_hook(
        &mut root,
        "hooks",
        "PermissionRequest",
        &decide,
        "claude-code",
        45,
    )?;
    write_json(&path, &root)
}

fn install_codex(home: &Path, exe: &Path) -> Result<(), String> {
    let path = home.join(".codex").join("hooks.json");
    let mut root = read_json(&path)?;
    if root.is_null() {
        root = json!({});
    }
    if !root.is_object() {
        return Err(format!("{} is not a JSON object", path.display()));
    }
    let command = command_for(exe, "codex", None);
    let events = [
        "SessionStart",
        "UserPromptSubmit",
        "PreToolUse",
        "PostToolUse",
        "Stop",
        "SessionEnd",
    ];
    ensure_grouped_hooks(&mut root, "hooks", &events, &command, "codex")?;
    let decide = format!(
        "{} --decide",
        command_for(exe, "codex", Some("PermissionRequest"))
    );
    ensure_hook(&mut root, "hooks", "PermissionRequest", &decide, "codex", 45)?;
    write_json(&path, &root)
}

fn ensure_grouped_hooks(
    root: &mut Value,
    section: &str,
    events: &[&str],
    command: &str,
    agent: &str,
) -> Result<(), String> {
    for event in events {
        ensure_hook(root, section, event, command, agent, 5)?;
    }
    Ok(())
}

fn ensure_hook(
    root: &mut Value,
    section: &str,
    event: &str,
    command: &str,
    agent: &str,
    timeout: u64,
) -> Result<(), String> {
    let object = root
        .as_object_mut()
        .ok_or_else(|| "hook file is not a JSON object".to_string())?;
    let hooks_value = object
        .entry(section)
        .or_insert_with(|| Value::Object(Map::new()));
    if hooks_value.is_null() {
        *hooks_value = Value::Object(Map::new());
    }
    let hooks = hooks_value
        .as_object_mut()
        .ok_or_else(|| "hooks is not a JSON object".to_string())?;

    let list_value = hooks
        .entry(event.to_string())
        .or_insert_with(|| Value::Array(Vec::new()));
    if !list_value.is_array() {
        *list_value = Value::Array(Vec::new());
    }
    let list = list_value
        .as_array_mut()
        .ok_or_else(|| "hook event is not an array".to_string())?;
    strip_our_handlers(list, agent);
    list.push(json!({
        "matcher": "",
        "hooks": [{
            "type": "command",
            "command": command,
            "timeout": timeout
        }]
    }));
    Ok(())
}

fn strip_our_handlers(list: &mut Vec<Value>, agent: &str) {
    for group in list.iter_mut() {
        if let Some(hooks) = group.get_mut("hooks").and_then(Value::as_array_mut) {
            hooks.retain(|hook| {
                let command = hook
                    .get("command")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_lowercase();
                !(command.contains("piko")
                    && (command.contains(&format!("--hook {agent}")) || command.contains("--hook")))
            });
        }
    }
    list.retain(|group| {
        group
            .get("hooks")
            .and_then(Value::as_array)
            .map(|hooks| !hooks.is_empty())
            .unwrap_or(true)
    });
}

fn install_antigravity(home: &Path, exe: &Path) -> Result<(), String> {
    let path = home.join(".gemini").join("config").join("hooks.json");
    let mut root = read_json(&path)?;
    if root.is_null() {
        root = json!({});
    }
    let object = root
        .as_object_mut()
        .ok_or_else(|| "hook file is not a JSON object".to_string())?;

    let command = |event: &str| command_for(exe, "antigravity", Some(event));
    let handler = |event: &str, timeout: u64| {
        json!({
            "type": "command",
            "command": command(event),
            "timeout": timeout
        })
    };
    let decide = format!(
        "{} --decide",
        command_for(exe, "antigravity", Some("PreToolUse"))
    );
    object.insert(
        "piko".into(),
        json!({
            "enabled": true,
            "SessionStart": [handler("SessionStart", 5)],
            "PreInvocation": [handler("PreInvocation", 5)],
            "PostInvocation": [handler("PostInvocation", 5)],
            "PreToolUse": [{
                "matcher": "*",
                "hooks": [{
                    "type": "command",
                    "command": decide,
                    "timeout": 45
                }]
            }],
            "PostToolUse": [{
                "matcher": "*",
                "hooks": [handler("PostToolUse", 5)]
            }],
            "Stop": [handler("Stop", 5)]
        }),
    );
    write_json(&path, &root)
}

fn install_cursor(home: &Path, exe: &Path) -> Result<(), String> {
    let path = home.join(".cursor").join("hooks.json");
    let mut root = read_json(&path)?;
    if root.is_null() {
        root = json!({});
    }
    if !root.is_object() {
        return Err(format!("{} is not a JSON object", path.display()));
    }
    for event in [
        "sessionStart",
        "sessionEnd",
        "afterShellExecution",
        "afterFileEdit",
        "beforeSubmitPrompt",
        "stop",
    ] {
        ensure_cursor_hook(
            &mut root,
            event,
            &command_for(exe, "cursor", Some(event)),
            5,
        )?;
    }
    let decide = format!(
        "{} --decide",
        command_for(exe, "cursor", Some("beforeShellExecution"))
    );
    ensure_cursor_hook(&mut root, "beforeShellExecution", &decide, 45)?;
    write_json(&path, &root)
}

fn ensure_cursor_hook(
    root: &mut Value,
    event: &str,
    command: &str,
    timeout: u64,
) -> Result<(), String> {
    let object = root
        .as_object_mut()
        .ok_or_else(|| "hook file is not a JSON object".to_string())?;
    object.insert("version".into(), json!(1));
    let hooks_value = object
        .entry("hooks")
        .or_insert_with(|| Value::Object(Map::new()));
    if !hooks_value.is_object() {
        *hooks_value = Value::Object(Map::new());
    }
    let hooks = hooks_value
        .as_object_mut()
        .ok_or_else(|| "hooks is not a JSON object".to_string())?;
    let list_value = hooks
        .entry(event.to_string())
        .or_insert_with(|| Value::Array(Vec::new()));
    if !list_value.is_array() {
        *list_value = Value::Array(Vec::new());
    }
    let list = list_value
        .as_array_mut()
        .ok_or_else(|| "hook event is not an array".to_string())?;
    list.retain(|entry| {
        let command = entry
            .get("command")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_lowercase();
        !(command.contains("piko") && command.contains("--hook"))
    });
    list.push(json!({ "command": command, "timeout": timeout }));
    Ok(())
}

fn install_copilot(home: &Path, exe: &Path) -> Result<(), String> {
    let path = home.join(".copilot").join("hooks").join("piko.json");
    let mut root = read_json(&path)?;
    if root.is_null() {
        root = json!({});
    }
    if !root.is_object() {
        return Err(format!("{} is not a JSON object", path.display()));
    }
    for event in [
        "sessionStart",
        "userPromptSubmitted",
        "postToolUse",
        "postToolUseFailure",
        "agentStop",
        "sessionEnd",
    ] {
        ensure_copilot_hook(
            &mut root,
            event,
            &command_for(exe, "copilot", Some(event)),
            5,
        )?;
    }
    let decide = format!(
        "{} --decide",
        command_for(exe, "copilot", Some("preToolUse"))
    );
    ensure_copilot_hook(&mut root, "preToolUse", &decide, 45)?;
    write_json(&path, &root)
}

fn ensure_copilot_hook(
    root: &mut Value,
    event: &str,
    command: &str,
    timeout: u64,
) -> Result<(), String> {
    let object = root
        .as_object_mut()
        .ok_or_else(|| "hook file is not a JSON object".to_string())?;
    object.insert("version".into(), json!(1));
    let hooks_value = object
        .entry("hooks")
        .or_insert_with(|| Value::Object(Map::new()));
    if !hooks_value.is_object() {
        *hooks_value = Value::Object(Map::new());
    }
    let hooks = hooks_value
        .as_object_mut()
        .ok_or_else(|| "hooks is not a JSON object".to_string())?;
    let list_value = hooks
        .entry(event.to_string())
        .or_insert_with(|| Value::Array(Vec::new()));
    if !list_value.is_array() {
        *list_value = Value::Array(Vec::new());
    }
    let list = list_value
        .as_array_mut()
        .ok_or_else(|| "hook event is not an array".to_string())?;
    list.retain(|entry| {
        let command = entry
            .get("command")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_lowercase();
        !(command.contains("piko") && command.contains("--hook"))
    });
    list.push(json!({
        "type": "command",
        "command": command,
        "timeoutSec": timeout
    }));
    Ok(())
}

fn install_opencode(home: &Path) -> Result<(), String> {
    let path = home
        .join(".config")
        .join("opencode")
        .join("plugins")
        .join("piko.js");
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    let plugin = r#"// Piko — shows OpenCode activity in the notch and relays approval requests.
const ENDPOINT = "http://127.0.0.1:47823";

function send(payload) {
  fetch(`${ENDPOINT}/event`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agent: "opencode", ...payload }),
  }).catch(() => {});
}

async function ask(payload) {
  try {
    const res = await fetch(`${ENDPOINT}/approve`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agent: "opencode", ...payload }),
      signal: AbortSignal.timeout(35_000),
    });
    if (!res.ok) return "none";
    const data = await res.json();
    return data?.choice ?? data?.decision ?? "none";
  } catch {
    return "none";
  }
}

// If the prompt is answered in OpenCode's own UI, withdraw the notch card.
function cancel(requestID) {
  if (!requestID) return;
  fetch(`${ENDPOINT}/approve/cancel`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agent: "opencode", request_id: requestID }),
  }).catch(() => {});
}

// Reply through the live listener with raw fetch. On v1.14.51+ the SDK client
// answers a different in-process permission map and the prompt never resolves.
async function replyPermission(serverUrl, id, session, answer) {
  if (!serverUrl) return;
  const base = String(serverUrl).replace(/\/$/, "");
  const attempts = [
    { url: `${base}/permission/${encodeURIComponent(id)}/reply`, body: { reply: answer } },
    {
      url: `${base}/session/${encodeURIComponent(session)}/permissions/${encodeURIComponent(id)}`,
      body: { response: answer },
    },
  ];
  for (const attempt of attempts) {
    try {
      const res = await fetch(attempt.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(attempt.body),
      });
      if (res.ok) return;
    } catch {
      /* try the next route */
    }
  }
}

function sid(input) {
  return input?.sessionID ?? input?.session_id ?? "opencode";
}

export const PikoPlugin = async ({ directory, serverUrl }) => ({
  event: async ({ event }) => {
    const props = event?.properties ?? {};
    const info = props.info ?? props;
    const session = info?.id ?? props.sessionID ?? "opencode";
    switch (event?.type) {
      case "session.created":
        send({ event: "SessionStart", session_id: session, cwd: directory });
        break;
      case "session.idle":
        send({ event: "Stop", session_id: session, cwd: directory });
        break;
      case "session.error":
        send({
          event: "StopFailure",
          session_id: session,
          cwd: directory,
          message: String(props.error ?? "OpenCode hit an error"),
        });
        break;
      case "session.deleted":
        send({ event: "SessionEnd", session_id: session, cwd: directory });
        break;
      case "permission.asked": {
        const id = props.id;
        if (!id) break;
        const permission = props.permission ?? "tool";
        const patterns = Array.isArray(props.patterns)
          ? props.patterns.filter((pattern) => typeof pattern === "string" && pattern)
          : [];
        const target = patterns.join(" ");
        const isShell = ["bash", "shell", "exec"].includes(permission);
        const isEdit = ["edit", "write", "patch"].includes(permission);
        const choice = await ask({
          event: "PermissionRequest",
          piko_decision: "permission",
          piko_request_id: id,
          session_id: props.sessionID ?? session,
          cwd: directory,
          message: `OpenCode wants to ${permission}`,
          tool_name: permission,
          tool_input: {
            // The well in the ask card reads `command` for shell permissions
            // and `file_path` for edits; everything else keeps the raw patterns.
            command: isShell ? target : undefined,
            file_path: isEdit ? target : undefined,
            patterns,
            always: props.always,
            metadata: props.metadata,
          },
        });
        // No answer means leave OpenCode's own Allow once / always / Reject prompt.
        if (!choice || choice === "none") break;
        const answer =
          choice === "always" ? "always" : choice === "deny" ? "reject" : "once";
        await replyPermission(serverUrl, id, props.sessionID ?? session, answer);
        break;
      }
      case "permission.replied": {
        // `requestID` on current SDKs, `permissionID` on older ones.
        cancel(props.requestID ?? props.permissionID ?? props.id);
        break;
      }
    }
  },
  "tool.execute.before": async (input, output) => {
    send({
      event: "PreToolUse",
      session_id: sid(input),
      cwd: directory,
      tool_name: input?.tool,
      tool_input: output?.args,
    });
  },
  "tool.execute.after": async (input) => {
    send({
      event: "PostToolUse",
      session_id: sid(input),
      cwd: directory,
      tool_name: input?.tool,
    });
  },
});
"#;
    write_with_backup(&path, plugin.as_bytes())
}

fn read_json(path: &Path) -> Result<Value, String> {
    if !path.exists() {
        return Ok(Value::Object(Map::new()));
    }
    let bytes = fs::read(path).map_err(|error| error.to_string())?;
    let bytes = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
    let text = String::from_utf8_lossy(bytes);
    if text.trim().is_empty() {
        return Ok(Value::Object(Map::new()));
    }
    serde_json::from_str(&text)
        .map_err(|error| format!("{} is not valid JSON: {error}", path.display()))
}

fn write_json(path: &Path, value: &Value) -> Result<(), String> {
    let mut text = serde_json::to_string_pretty(value).map_err(|error| error.to_string())?;
    text.push('\n');
    write_with_backup(path, text.as_bytes())
}

fn write_with_backup(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    }
    if path.exists() {
        let backup = path.with_extension("piko-backup.json");
        if !backup.exists() {
            let _ = fs::copy(path, backup);
        }
    }
    fs::write(path, bytes).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installs_claude_hooks_idempotently() {
        let root_dir = std::env::temp_dir().join(format!("piko-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root_dir);
        fs::create_dir_all(root_dir.join(".claude")).unwrap();
        fs::write(
            root_dir.join(".claude").join("settings.json"),
            r#"{"theme":"dark","hooks":{"Stop":[{"hooks":[{"type":"command","command":"other"}]}]}}"#,
        )
        .unwrap();
        let result = install_with_home(&root_dir, "claude");
        assert!(result.errors.is_empty(), "{:?}", result.errors);
        let json = read_json(&root_dir.join(".claude").join("settings.json")).unwrap();
        let hooks = json["hooks"]["Stop"].as_array().unwrap();
        assert!(hooks.len() >= 2);
        assert_eq!(json["theme"], "dark");
        let _ = fs::remove_dir_all(root_dir);
    }

    fn temp_root(label: &str) -> PathBuf {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "piko-{label}-{}-{stamp}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn auto_install_installs_detected_agents() {
        let home = temp_root("auto");
        let exe = PathBuf::from(r"C:\Program Files\Piko\piko.exe");
        auto_install_from(&home, &exe, &[("claude", true)]);
        let settings = home.join(".claude").join("settings.json");
        assert!(fs::read_to_string(&settings).unwrap().contains("--hook"));
        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn speaks_each_agents_decision_shape() {
        let claude_allow = decision_output("Claude Code", "PermissionRequest", "allow").unwrap();
        let claude: Value = serde_json::from_str(&claude_allow).unwrap();
        assert_eq!(
            claude["hookSpecificOutput"]["decision"]["behavior"],
            json!("allow")
        );
        let claude_deny = decision_output("claude", "PermissionRequest", "deny").unwrap();
        assert!(claude_deny.contains("Declined in Piko."));

        let pre: Value =
            serde_json::from_str(&decision_output("claude", "PreToolUse", "allow").unwrap()).unwrap();
        assert_eq!(
            pre["hookSpecificOutput"]["permissionDecision"],
            json!("allow")
        );

        let antigravity: Value =
            serde_json::from_str(&decision_output("antigravity", "PreToolUse", "allow").unwrap())
                .unwrap();
        assert_eq!(antigravity["decision"], json!("allow"));
        let antigravity_none: Value =
            serde_json::from_str(&decision_output("agy", "PreToolUse", "none").unwrap()).unwrap();
        assert_eq!(antigravity_none["decision"], json!("ask"));

        let cursor: Value = serde_json::from_str(
            &decision_output("cursor", "beforeShellExecution", "deny").unwrap(),
        )
        .unwrap();
        assert_eq!(cursor["permission"], json!("deny"));
        assert!(cursor["user_message"].is_string());
        let cursor_none: Value = serde_json::from_str(
            &decision_output("cursor", "beforeShellExecution", "none").unwrap(),
        )
        .unwrap();
        assert_eq!(cursor_none["permission"], json!("ask"));

        let copilot: Value = serde_json::from_str(
            &decision_output("github-copilot", "preToolUse", "deny").unwrap(),
        )
        .unwrap();
        assert_eq!(copilot["permissionDecision"], json!("deny"));
        assert!(copilot["permissionDecisionReason"].is_string());
        assert!(decision_output("github-copilot", "preToolUse", "none").is_none());

        assert!(decision_output("unknown", "PermissionRequest", "allow").is_none());
        assert!(decision_output("claude", "PermissionRequest", "none").is_none());
    }

    fn install_with_home(home: &Path, agent: &str) -> InstallResult {
        let exe = PathBuf::from(r"C:\Program Files\Piko\piko.exe");
        let mut result = InstallResult::default();
        let outcome = install_direct(agent, home, &exe);
        match outcome {
            Ok(()) => result.installed.push(agent.into()),
            Err(error) => result.errors.push(error),
        }
        result
    }
}
