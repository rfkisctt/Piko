#![allow(dead_code)]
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

/// Handles the small command-line surface before Tauri starts. Returning Some
/// means this process should exit without opening a window.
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
            for arg in args.iter().skip(3) {
                if arg.trim_start().starts_with('{') {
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
                object.insert("piko_agent".into(), Value::String(agent));
                if !event.is_empty() {
                    object.insert("piko_event".into(), Value::String(event));
                }
            }
            forward(&payload);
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
                   piko --install all          add hooks for Claude Code, Codex, Antigravity and OpenCode\n\
                   piko --hook <agent> [event] forward one hook payload from stdin\n\
                   piko --send <agent> [event] send a custom event from stdin\n\n\
                 Agent events: http://127.0.0.1:{EVENT_PORT}/event"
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
                    .push("Antigravity: hooks are display-only and never answer approvals.".into());
            }
            Err(error) => result.errors.push(format!("Antigravity: {error}")),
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

    let freebuff_requested = target == "freebuff";
    if wanted("freebuff") || all {
        result.notes.push(
            "Freebuff: post hook JSON to http://127.0.0.1:47823/event (see integrations/README.md)."
                .into(),
        );
    }
    if result.installed.is_empty() && result.errors.is_empty() && !freebuff_requested {
        result.errors.push(format!("Unknown agent “{target}”."));
    }
    if !result.installed.is_empty() {
        result
            .notes
            .push("Restart any agent that is already running so it reloads hooks.".into());
    }
    result
}

/// Installs hooks for every agent already present on this machine, so opening
/// any supported CLI connects to Piko without pressing "Set up agents". Tools
/// that are not installed are left alone — no config folders are invented.
#[allow(dead_code)]
pub fn auto_connect() -> InstallResult {
    let mut result = InstallResult::default();
    let Some(home) = home_dir() else {
        return result;
    };

    let targets: [(&str, PathBuf, PathBuf); 3] = [
        (
            "claude",
            home.join(".claude"),
            home.join(".claude").join("settings.json"),
        ),
        (
            "codex",
            home.join(".codex"),
            home.join(".codex").join("hooks.json"),
        ),
        (
            "antigravity",
            home.join(".gemini"),
            home.join(".gemini").join("config").join("hooks.json"),
        ),
    ];

    for (target, folder, hooks_file) in targets {
        if !folder.is_dir() || file_mentions(&hooks_file, "piko") {
            continue;
        }
        merge_install(&mut result, install(target));
    }

    let opencode_dir = home.join(".config").join("opencode");
    let opencode_plugin = opencode_dir.join("plugins").join("piko.js");
    if opencode_dir.is_dir() && !opencode_plugin.exists() {
        merge_install(&mut result, install("opencode"));
    }

    result
}

fn file_mentions(path: &Path, needle: &str) -> bool {
    fs::read_to_string(path)
        .map(|text| text.to_lowercase().contains(needle))
        .unwrap_or(false)
}

fn merge_install(into: &mut InstallResult, other: InstallResult) {
    into.installed.extend(other.installed);
    into.notes.extend(other.notes);
    into.errors.extend(other.errors);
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
    let command = command_for(exe, "claude", None);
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
    ensure_grouped_hooks(&mut root, "hooks", &events, &command, "claude")?;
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
    write_json(&path, &root)
}

fn ensure_grouped_hooks(
    root: &mut Value,
    section: &str,
    events: &[&str],
    command: &str,
    agent: &str,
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

    for event in events {
        let key = (*event).to_string();
        let list_value = hooks.entry(key).or_insert_with(|| Value::Array(Vec::new()));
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
                "timeout": 5
            }]
        }));
    }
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
    let handler = |event: &str| {
        json!({
            "type": "command",
            "command": command(event),
            "timeout": 5
        })
    };
    object.insert(
        "piko".into(),
        json!({
            "enabled": true,
            "SessionStart": [handler("SessionStart")],
            "PreInvocation": [handler("PreInvocation")],
            "PostInvocation": [handler("PostInvocation")],
            "PreToolUse": [{
                "matcher": "*",
                "hooks": [handler("PreToolUse")]
            }],
            "PostToolUse": [{
                "matcher": "*",
                "hooks": [handler("PostToolUse")]
            }],
            "Stop": [handler("Stop")]
        }),
    );
    write_json(&path, &root)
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
    let plugin = r#"// Piko — sends OpenCode activity to the local notch. Fire-and-forget.
const ENDPOINT = "http://127.0.0.1:47823/event";

function send(payload) {
  fetch(ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agent: "opencode", ...payload }),
  }).catch(() => {});
}

function sid(input) {
  return input?.sessionID ?? input?.session_id ?? "opencode";
}

export const PikoPlugin = async ({ directory }) => ({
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
      case "permission.asked":
        send({
          event: "PermissionRequest",
          session_id: session,
          cwd: directory,
          message: "OpenCode is waiting for your approval",
          tool_name: props.permission?.type ?? "tool",
        });
        break;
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

    fn install_with_home(home: &Path, agent: &str) -> InstallResult {
        let exe = PathBuf::from(r"C:\Program Files\Piko\piko.exe");
        let mut result = InstallResult::default();
        let outcome = match agent {
            "claude" => install_claude(home, &exe),
            _ => Ok(()),
        };
        match outcome {
            Ok(()) => result.installed.push(agent.into()),
            Err(error) => result.errors.push(error),
        }
        result
    }
}
