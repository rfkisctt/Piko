//! Thin, validated wrapper around the `agent-desktop` CLI.
//!
//! The CLI (vercel-labs/agent-desktop) reads a desktop window's accessibility
//! tree and acts on `@snapshot:ref` handles, so the desktop agent can observe
//! and operate apps without sending screenshots to a model. That is the whole
//! reason it exists here: cheaper steps, and any text model can drive it.
//!
//! The renderer never gets to spawn arbitrary processes. It can ask for a
//! snapshot of the focused window, or for one of five actions on a validated
//! ref. Every argument is checked before it reaches `Command`.

use std::io::Read;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

/// A full read of a real window finishes in under a second; the CLI's own
/// deadline only matters for a window that never answers. 3s leaves room for
/// a busy Chromium/Electron app without making a hung window cost more.
const SNAPSHOT_TIMEOUT_MS: &str = "3000";

/// Set by the Stop button. `run` polls it and kills the child process, so a
/// stop takes effect inside a long CLI call instead of waiting for it to end.
static CANCELED: AtomicBool = AtomicBool::new(false);

/// Where the npm package puts the native binary. `npm install -g` links a
/// launcher on PATH but keeps the real executable here, so calling it by path
/// avoids the 125ms Node launcher hop and the `.cmd` shim.
fn candidates() -> Vec<PathBuf> {
    let mut out = Vec::new();
    let exe = std::env::consts::EXE_SUFFIX; // ".exe" on Windows, "" elsewhere
    let platform = match std::env::consts::OS {
        "windows" => "win32",
        "macos" => "darwin",
        other => other,
    };
    let arch = match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        other => other,
    };
    let binary = format!("agent-desktop-{platform}-{arch}{exe}");

    let roots = [
        std::env::var_os("APPDATA").map(|p| PathBuf::from(p).join("npm").join("node_modules")),
        std::env::var_os("ProgramFiles").map(|p| PathBuf::from(p).join("nodejs").join("node_modules")),
        std::env::var_os("HOME").map(|p| {
            PathBuf::from(p)
                .join(".npm-global")
                .join("lib")
                .join("node_modules")
        }),
        Some(PathBuf::from("/usr/local/lib/node_modules")),
        Some(PathBuf::from("/usr/lib/node_modules")),
    ];
    for root in roots.into_iter().flatten() {
        let bin = root.join("agent-desktop").join("bin");
        out.push(bin.join(&binary));
    }

    // A non-standard npm prefix puts only its launcher on PATH, but the native
    // binary still lives under that prefix. Resolve it from PATH instead of
    // executing the `.cmd` shim through a shell.
    if let Some(path) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path) {
            out.push(
                dir.join("node_modules")
                    .join("agent-desktop")
                    .join("bin")
                    .join(&binary),
            );
        }
    }
    out
}

/// The native binary, if the CLI is installed.
pub fn binary() -> Option<PathBuf> {
    for path in candidates() {
        if path.is_file() {
            return Some(path);
        }
    }
    None
}

pub fn available() -> bool {
    binary().is_some() || command().is_some()
}

/// `agent-desktop skills get desktop`: the guide the CLI expects an agent to
/// load before it drives a window.
///
/// Piko's prompt already carries its own rules, so this is only the part that
/// belongs to the tool — ref lifetimes, error codes and when a repeat is safe.
/// It never changes while the installed CLI stays the same, so one read is
/// cached for the life of the process.
static GUIDE: Mutex<Option<String>> = Mutex::new(None);

pub fn guide() -> String {
    if let Ok(cache) = GUIDE.lock() {
        if let Some(text) = cache.as_ref() {
            return text.clone();
        }
    }
    let text = run(&["skills".into(), "get".into(), "desktop".into()])
        .ok()
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
        .and_then(|envelope| {
            envelope
                .get("data")
                .and_then(|data| data.get("content"))
                .and_then(|value| value.as_str())
                .filter(|value| !value.is_empty())
                .map(str::to_string)
        })
        .unwrap_or_default();
    if !text.is_empty() {
        if let Ok(mut cache) = GUIDE.lock() {
            *cache = Some(text.clone());
        }
    }
    text
}

/// The native binary only. An npm `.cmd` shim cannot run without a shell, and
/// piping model-provided text through `cmd.exe` would let it be parsed as
/// shell syntax (`&`, `|`, `^`), so Windows reports "not installed" instead of
/// falling back to a shell. `candidates` already covers install prefixes.
#[cfg(windows)]
fn command() -> Option<Command> {
    binary().map(Command::new)
}

#[cfg(not(windows))]
fn command() -> Option<Command> {
    // Unix execs a PATH launcher directly through its shebang; no shell is
    // involved, so the launcher is safe to use when the binary is elsewhere.
    Some(match binary() {
        Some(path) => Command::new(path),
        None => Command::new("agent-desktop"),
    })
}

pub fn run(args: &[String]) -> Result<String, String> {
    let mut cmd = command().ok_or_else(|| {
        "agent-desktop is not installed. Run: npm install -g agent-desktop".to_string()
    })?;
    cmd.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("could not run agent-desktop: {e}"))?;

    // Drain both pipes on their own threads: a snapshot can exceed the OS pipe
    // buffer, and a child blocked on a full pipe would never exit.
    let mut out_pipe = child.stdout.take();
    let mut err_pipe = child.stderr.take();
    let out_reader = std::thread::spawn(move || {
        let mut buffer = Vec::new();
        if let Some(pipe) = out_pipe.as_mut() {
            let _ = pipe.read_to_end(&mut buffer);
        }
        buffer
    });
    let err_reader = std::thread::spawn(move || {
        let mut buffer = Vec::new();
        if let Some(pipe) = err_pipe.as_mut() {
            let _ = pipe.read_to_end(&mut buffer);
        }
        buffer
    });

    let status = loop {
        if CANCELED.load(Ordering::SeqCst) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("The desktop action was stopped.".into());
        }
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => std::thread::sleep(Duration::from_millis(20)),
            Err(error) => {
                let _ = child.kill();
                return Err(format!("could not run agent-desktop: {error}"));
            }
        }
    };

    let stdout = out_reader.join().unwrap_or_default();
    let stderr = err_reader.join().unwrap_or_default();
    let stdout = String::from_utf8_lossy(&stdout).trim().to_string();
    if !stdout.is_empty() {
        // The CLI prints one JSON envelope even for failures; the caller reads
        // `ok` and `error` rather than relying on the exit status.
        return Ok(stdout);
    }
    let stderr = String::from_utf8_lossy(&stderr).trim().to_string();
    Err(if stderr.is_empty() {
        format!("agent-desktop exited with {status}")
    } else {
        stderr
    })
}

/// Stop whatever `run` is doing right now. The next task resets the flag.
pub fn cancel() {
    CANCELED.store(true, Ordering::SeqCst);
}

pub fn reset_cancel() {
    CANCELED.store(false, Ordering::SeqCst);
}

/// The window the agent should act on.
///
/// Piko is focused whenever the user starts the agent, so "the focused window"
/// would be Piko itself. `list-windows` returns windows in z-order with
/// `is_focused`, so the first visible, non-minimised window that is neither Piko
/// nor the caller's own process is the app the user was just using.
fn target_window() -> Option<String> {
    let raw = run(&["list-windows".into(), "--timeout-ms".into(), "4000".into()]).ok()?;
    let envelope: serde_json::Value = serde_json::from_str(&raw).ok()?;
    let windows = envelope.get("data")?.as_array()?;
    let own_pid = std::process::id();
    // If the only usable window is the one that already has focus (the agent's
    // own earlier target), it is still a valid answer. Leaving it out fell back
    // to `--surface focused`, which fails once the desktop moves on.
    let mut focused_other: Option<String> = None;
    for window in windows {
        let app = window
            .get("app_name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let visible = window.get("visible").and_then(|v| v.as_bool()).unwrap_or(false);
        let minimized = window
            .get("minimized")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let focused = window
            .get("is_focused")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let pid = window.get("pid").and_then(|v| v.as_u64()).unwrap_or(0);
        if !visible || minimized || pid == own_pid as u64 {
            continue;
        }
        if app == "piko.exe" || app.contains("piko") {
            continue;
        }
        let Some(id) = window.get("id").and_then(|v| v.as_str()).map(str::to_string) else {
            continue;
        };
        if focused {
            focused_other.get_or_insert(id);
            continue;
        }
        return Some(id);
    }
    focused_other
}

/// The window the current session acts on, remembered between steps.
///
/// `list-windows` costs about 2.5s on this machine, and the old code paid it on
/// every single snapshot. The target does not change during a run — the agent
/// should stay on the app it started with, not follow whatever takes focus.
static TARGET: Mutex<Option<(String, String)>> = Mutex::new(None);

fn cached_target(key: &str) -> Option<String> {
    TARGET
        .lock()
        .ok()
        .and_then(|guard| guard.as_ref().filter(|(cached, _)| cached == key).map(|(_, id)| id.clone()))
}

fn remember_target(key: &str, id: &str) {
    if let Ok(mut guard) = TARGET.lock() {
        *guard = Some((key.to_string(), id.to_string()));
    }
}

fn forget_target() {
    if let Ok(mut guard) = TARGET.lock() {
        *guard = None;
    }
}

/// Drop the remembered window so the next snapshot resolves a fresh target.
/// Called after launching an app or opening a URL, when the interesting window
/// has just changed.
pub fn reset_target() {
    forget_target();
}

/// A session id is `run-<digits>-<digits>-<digits>` today, but only the shape
/// matters: letters, digits, dash and underscore, bounded length.
pub fn valid_session(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn valid_hex(value: &str) -> bool {
    let rest = value.strip_prefix('#').unwrap_or(value);
    rest.len() == 6 && rest.chars().all(|c| c.is_ascii_hexdigit())
}

/// Start the agent's own session.
///
/// Piko paints its own cursor in the aura window, so the CLI's presentation
/// overlay is off by default. `native_cursor` turns it on for anyone who
/// prefers the native pointer instead of Piko's.
pub fn start_session(accent: Option<&str>, native_cursor: bool) -> Result<String, String> {
    reset_cancel();
    let raw = run(&[
        "session".into(),
        "start".into(),
        "--name".into(),
        "Piko agent".into(),
    ])?;
    let envelope: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("session start returned no JSON: {e}"))?;
    let id = envelope
        .get("data")
        .and_then(|data| data.get("session_id"))
        .and_then(|value| value.as_str())
        .ok_or_else(|| format!("session start failed: {raw}"))?
        .to_string();
    if !valid_session(&id) {
        return Err("agent-desktop returned an unusable session id".into());
    }

    if native_cursor {
        let color = accent
            .filter(|value| valid_hex(value))
            .unwrap_or("#458FFF")
            .to_string();
        // Enabling it is its own 2s CLI call and nothing waits for it — the
        // first observation can start immediately, and the pointer has to be
        // ready only by the time the first action lands.
        let overlay_session = id.clone();
        std::thread::spawn(move || {
            let _ = run(&[
                "cursor-overlay".into(),
                "enable".into(),
                "--session".into(),
                overlay_session,
                "--label".into(),
                "Piko".into(),
                "--accent".into(),
                color,
                "--size".into(),
                "1.1".into(),
            ]);
        });
    }
    Ok(id)
}

pub fn end_session(id: &str) -> Result<(), String> {
    if !valid_session(id) {
        return Err("That is not a valid agent session id.".into());
    }
    // The next run has to resolve its own target rather than inherit this one.
    forget_target();
    run(&[
        "session".into(),
        "end".into(),
        "--session".into(),
        id.into(),
    ])?;
    Ok(())
}

/// True when the CLI's envelope reports success. A failed read is retried once
/// against a freshly resolved window, because the target app may have closed.
fn is_ok_envelope(raw: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(raw)
        .ok()
        .and_then(|value| value.get("ok").and_then(|ok| ok.as_bool()))
        .unwrap_or(false)
}

pub fn snapshot(session: Option<&str>) -> Result<String, String> {
    let key = session.filter(|value| valid_session(value)).unwrap_or("");
    let mut last = String::new();
    for _attempt in 0..2 {
        let window = cached_target(key).or_else(|| {
            let resolved = target_window()?;
            remember_target(key, &resolved);
            Some(resolved)
        });
        let mut args = vec![
            "snapshot".to_string(),
            "-i".to_string(),
            "--compact".to_string(),
            // Bounds ride along with the read: the presentation cursor and the
            // live mini-map need them, and a separate `get bounds` call used to
            // add about two seconds in front of every action.
            "--include-bounds".to_string(),
            "--timeout-ms".to_string(),
            SNAPSHOT_TIMEOUT_MS.to_string(),
        ];
        if let Some(id) = session.filter(|value| valid_session(value)) {
            args.push("--session".into());
            args.push(id.to_string());
        }
        match window {
            Some(id) => {
                args.push("--window-id".into());
                args.push(id);
            }
            // No other window is open: read the focused surface, which is at
            // least the truth about what is on screen.
            None => {
                args.push("--surface".into());
                args.push("focused".into());
            }
        }
        match run(&args) {
            Ok(raw) if is_ok_envelope(&raw) => return Ok(raw),
            Ok(raw) => last = raw,
            Err(error) => last = error,
        }
        // The remembered window is gone (or the read timed out): drop it and
        // resolve the current target once before giving the caller the error.
        forget_target();
    }
    Err(if last.is_empty() {
        "agent-desktop returned no answer for the window.".into()
    } else {
        last
    })
}

#[derive(serde::Serialize)]
pub struct ElementBounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// The on-screen rectangle of an addressed element, in physical pixels.
///
/// Snapshots deliberately omit bounds, so the presentation cursor asks for the
/// one rectangle it needs right before an action. This is decoration only: a
/// failure here never stops the action.
pub fn bounds(action_ref: &str, session: Option<&str>) -> Result<ElementBounds, String> {
    if !valid_ref(action_ref) {
        return Err("The model addressed an element without a valid ref.".into());
    }
    let mut args = vec![
        "get".to_string(),
        action_ref.to_string(),
        "--property".to_string(),
        "bounds".to_string(),
    ];
    if let Some(id) = session.filter(|value| valid_session(value)) {
        args.push("--session".into());
        args.push(id.to_string());
    }
    let raw = run(&args)?;
    let envelope: serde_json::Value =
        serde_json::from_str(&raw).map_err(|e| format!("bounds returned no JSON: {e}"))?;
    if envelope.get("ok").and_then(|value| value.as_bool()) == Some(false) {
        return Err(envelope
            .get("error")
            .and_then(|error| error.get("message"))
            .and_then(|message| message.as_str())
            .unwrap_or("agent-desktop could not read the element bounds.")
            .to_string());
    }
    let value = envelope
        .get("data")
        .and_then(|data| data.get("value"))
        .ok_or_else(|| "agent-desktop returned no bounds for that ref.".to_string())?;
    let number = |key: &str| {
        value
            .get(key)
            .and_then(|entry| entry.as_f64())
            .ok_or_else(|| format!("agent-desktop omitted the {key} of the bounds."))
    };
    Ok(ElementBounds {
        x: number("x")?,
        y: number("y")?,
        width: number("width")?,
        height: number("height")?,
    })
}

/// A ref is `@<snapshot id>:e<number>`. Anything else is refused here rather
/// than handed to the CLI, which would only reject it later.
pub fn valid_ref(value: &str) -> bool {
    let Some(rest) = value.strip_prefix('@') else {
        return false;
    };
    let Some((snapshot, element)) = rest.split_once(':') else {
        return false;
    };
    !snapshot.is_empty()
        && snapshot.len() <= 64
        && snapshot
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        && element.len() > 1
        && element.starts_with('e')
        && element[1..].chars().all(|c| c.is_ascii_digit())
}

fn direction(value: Option<&str>) -> &'static str {
    match value.unwrap_or("down") {
        "up" => "up",
        "left" => "left",
        "right" => "right",
        _ => "down",
    }
}

fn valid_app(value: &str) -> bool {
    let trimmed = value.trim();
    !trimmed.is_empty()
        && trimmed.len() <= 120
        && trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || " ._-:\\/".contains(c))
}

/// Map one validated action to CLI arguments. Split out from `run` so the
/// mapping is unit-testable without installing the CLI.
///
/// `headed` asks the CLI for physical delivery. Windows refuses `type` and
/// `press` into a non-frontmost app without it, so the caller opts in only for
/// those fallbacks.
pub fn action_args(
    kind: &str,
    action_ref: Option<&str>,
    text: Option<&str>,
    key: Option<&str>,
    direction_value: Option<&str>,
    amount: Option<i32>,
    app: Option<&str>,
    headed: bool,
) -> Result<Vec<String>, String> {
    let require_ref = || -> Result<&str, String> {
        let value = action_ref.unwrap_or("").trim();
        if valid_ref(value) {
            Ok(value)
        } else {
            Err("The model addressed an element without a valid ref.".into())
        }
    };

    match kind {
        "click" => Ok(vec!["click".into(), require_ref()?.into()]),
        "type" => {
            let target = require_ref()?;
            let body = text.unwrap_or("");
            if body.is_empty() {
                return Err("The model asked to type an empty string.".into());
            }
            if body.len() > 4000 {
                return Err("That text is too long to type in one step.".into());
            }
            // `--` keeps a text starting with a dash from being read as a flag.
            let mut args = vec!["type".into(), target.into(), "--".into(), body.into()];
            if headed {
                args.push("--headed".into());
            }
            Ok(args)
        }
        "press" => {
            let combo = key.unwrap_or("enter").trim();
            if combo.is_empty() || combo.len() > 40 {
                return Err("The model sent an unusable key combo.".into());
            }
            if !combo
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "+-_.,".contains(c) || c == ' ')
            {
                return Err("That key combo is not supported.".into());
            }
            let mut args = vec!["press".into(), combo.into()];
            // A key combo goes to the foreground window unless it is told
            // otherwise, and the foreground is Piko. Name the target app.
            if let Some(name) = app.map(str::trim).filter(|name| !name.is_empty()) {
                if name.len() <= 80
                    && name
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || " ._-".contains(c))
                {
                    args.push("--app".into());
                    args.push(name.to_string());
                }
            }
            if headed {
                args.push("--headed".into());
            }
            Ok(args)
        }
        "scroll" => Ok(vec![
            "scroll".into(),
            require_ref()?.into(),
            "--direction".into(),
            direction(direction_value).into(),
            "--amount".into(),
            amount.unwrap_or(3).clamp(1, 20).to_string(),
        ]),
        "set-value" | "set_value" => {
            let target = require_ref()?;
            let value = text.unwrap_or("");
            if value.len() > 4000 {
                return Err("That value is too long to set in one step.".into());
            }
            Ok(vec![
                "set-value".into(),
                target.into(),
                "--".into(),
                value.into(),
            ])
        }
        "clear" => Ok(vec!["clear".into(), require_ref()?.into()]),
        "focus" => Ok(vec!["focus".into(), require_ref()?.into()]),
        "launch" => {
            let name = app.unwrap_or("").trim();
            if !valid_app(name) {
                return Err("The model named an app that cannot be launched.".into());
            }
            Ok(vec![
                "launch".into(),
                name.to_string(),
                "--activate".into(),
                "--timeout".into(),
                "3000".into(),
            ])
        }
        other => Err(format!("Unknown accessibility action: {other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refs_must_be_qualified() {
        assert!(valid_ref("@s2dijzpuqlbdsm:e6"));
        assert!(!valid_ref("e6"));
        assert!(!valid_ref("@e6"));
        assert!(!valid_ref("@:e6"));
        assert!(!valid_ref("@snap:x6"));
        assert!(!valid_ref("@snap:e"));
    }

    #[test]
    fn click_requires_a_ref_and_maps_to_click() {
        let args = action_args("click", Some("@s1:e7"), None, None, None, None, None, false).unwrap();
        assert_eq!(args, vec!["click", "@s1:e7"]);
        assert!(action_args("click", Some("nope"), None, None, None, None, None, false).is_err());
    }

    #[test]
    fn typing_is_separated_from_flags() {
        let args = action_args(
            "type",
            Some("@s1:e2"),
            Some("-hello"),
            None,
            None,
            None,
            None,
            false,
        )
        .unwrap();
        assert_eq!(args, vec!["type", "@s1:e2", "--", "-hello"]);
        assert!(action_args("type", Some("@s1:e2"), Some(""), None, None, None, None, false).is_err());
    }

    #[test]
    fn headed_typing_asks_for_physical_delivery() {
        let args = action_args(
            "type",
            Some("@s1:e2"),
            Some("hello"),
            None,
            None,
            None,
            None,
            true,
        )
        .unwrap();
        assert_eq!(args, vec!["type", "@s1:e2", "--", "hello", "--headed"]);
    }

    #[test]
    fn set_value_stays_headless() {
        let args = action_args(
            "set-value",
            Some("@s1:e2"),
            Some("hello"),
            None,
            None,
            None,
            None,
            false,
        )
        .unwrap();
        assert_eq!(args, vec!["set-value", "@s1:e2", "--", "hello"]);
    }

    #[test]
    fn scrolling_is_clamped_and_normalised() {
        let args = action_args(
            "scroll",
            Some("@s1:e3"),
            None,
            None,
            Some("sideways"),
            Some(99),
            None,
            false,
        )
        .unwrap();
        assert_eq!(
            args,
            vec!["scroll", "@s1:e3", "--direction", "down", "--amount", "20"]
        );
    }

    #[test]
    fn press_names_the_target_app() {
        let args = action_args(
            "press",
            None,
            None,
            Some("ctrl+s"),
            None,
            None,
            Some("Freebuff.exe"),
            false,
        )
        .unwrap();
        assert_eq!(args, vec!["press", "ctrl+s", "--app", "Freebuff.exe"]);
    }

    #[test]
    fn launching_validates_the_app_name() {
        let args = action_args("launch", None, None, None, None, None, Some("Notepad"), false)
            .unwrap();
        assert_eq!(
            args,
            vec!["launch", "Notepad", "--activate", "--timeout", "3000"]
        );
        assert!(action_args("launch", None, None, None, None, None, Some(""), false).is_err());
        assert!(
            action_args("launch", None, None, None, None, None, Some("cmd & del"), false).is_err()
        );
    }

    /// Live check against the installed CLI and the real desktop. Ignored by
    /// default because it needs `agent-desktop` and a window other than Piko.
    /// Run with: cargo test agent_desktop -- --ignored
    #[test]
    #[ignore]
    fn live_snapshot_targets_another_window() {
        assert!(available(), "agent-desktop is not installed");
        let raw = snapshot(None).expect("snapshot should succeed");
        let envelope: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(envelope["ok"], serde_json::Value::Bool(true), "{raw}");
        let tree = &envelope["data"]["tree"];
        assert!(tree.is_object(), "no tree in {raw}");
        let app = envelope["data"]["app"].as_str().unwrap_or("").to_ascii_lowercase();
        assert!(!app.contains("piko"), "snapshot read Piko itself: {app}");
    }

    /// Live check that the installed CLI still answers the guide command the
    /// prompt depends on. Run with: cargo test live_guide -- --ignored
    #[test]
    #[ignore]
    fn live_guide_is_readable() {
        let text = guide();
        let head: String = text.chars().take(120).collect();
        assert!(text.contains("## Refs"), "guide missing: {head}");
        // The second read must come from the cache, not another process.
        assert_eq!(guide(), text);
    }

    #[test]
    fn session_id_validation_is_strict() {
        assert!(valid_session("run-1795566805269-12952-0"));
        assert!(!valid_session(""));
        assert!(!valid_session("run 1"));
        assert!(!valid_session(&"a".repeat(80)));
    }

    #[test]
    fn unknown_actions_are_refused() {
        assert!(action_args("rm-rf", None, None, None, None, None, None, false).is_err());
    }

    #[test]
    fn bounds_refuse_a_bare_ref() {
        assert!(bounds("e1", None).is_err());
    }

    #[test]
    fn the_target_window_is_cached_per_session() {
        remember_target("run-1", "w-1");
        assert_eq!(cached_target("run-1").as_deref(), Some("w-1"));
        // Another session must not inherit the window.
        assert_eq!(cached_target("run-2"), None);
        forget_target();
        assert_eq!(cached_target("run-1"), None);
    }
}
