# Piko agent integrations

Piko shows a coding agent's current step in the notch: what it is reading, editing or running, how far into a file it is, and when it is waiting for you.

Everything is local. The Piko app binds `127.0.0.1:47823`; hooks POST to it and exit. If Piko is closed the POST fails silently, so an agent is never slowed down or blocked by the notch.

## Install

Press **Set up agents** in the Agents tab, or run Piko with:

```powershell
piko.exe --install all
```

Targets can be installed one at a time:

```powershell
piko.exe --install claude
piko.exe --install codex
piko.exe --install antigravity
piko.exe --install opencode
```

Every JSON file that Piko edits is backed up once as `<name>.piko-backup.json` next to the original. Existing hooks from other tools are kept.

| Agent | Config | Event names Piko receives |
| --- | --- | --- |
| Claude Code | `~/.claude/settings.json` | `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `Notification`, `Stop`, `SubagentStart`, `SubagentStop`, `SessionEnd` |
| Codex | `~/.codex/hooks.json` | `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `Stop`, `SessionEnd` |
| Antigravity | `~/.gemini/config/hooks.json` | `SessionStart`, `PreInvocation`, `PostInvocation`, `PreToolUse`, `PostToolUse`, `Stop` |
| OpenCode | `~/.config/opencode/plugins/piko.js` | `SessionStart`, `PreToolUse`, `PostToolUse`, `Stop`, `StopFailure`, `SessionEnd`, `PermissionRequest` |

After installing:

- Restart a running agent so it reloads its hooks.
- In Codex, run `/hooks` and trust the new Piko entries. Codex deliberately will not run untrusted hooks.
- Antigravity hooks are display-only. Piko never answers its permission prompts.

## Event format

`POST http://127.0.0.1:47823/event` with a JSON object. Unknown fields are ignored.

```json
{
  "agent": "claude-code",
  "event": "PreToolUse",
  "session_id": "0e7d…",
  "cwd": "C:\\Users\\me\\project",
  "tool_name": "Read",
  "tool_input": {
    "file_path": "src/main.ts",
    "offset": 40,
    "limit": 55
  }
}
```

Fields:

| Field | Meaning |
| --- | --- |
| `agent` | `claude-code`, `codex`, `antigravity`, `opencode`, `freebuff`, `cursor`, `gemini`, `copilot` |
| `event` | Lifecycle event. `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `Notification`, `PermissionRequest`, `Stop`, `SessionStart`, `SessionEnd` are understood. Claude aliases such as `BeforeTool`/`AfterTool` and OpenCode's `session.idle`/`permission.asked` are mapped too |
| `session_id` | Stable per conversation. Falls back to `transcript_path`, then the project folder |
| `cwd` | Project directory. Piko shows the last folder name as the project |
| `tool_name` | Tool as the agent names it. Read/Edit/Bash/Grep/Glob/List/Web/Task are recognised |
| `tool_input` | Raw tool arguments. `file_path`, `StartLine`/`EndLine`, `offset`/`limit`, `command`, `pattern` and similar fields become the second line of the notch card |
| `message` | Notification text or approval reason. A message containing `permission`, `approval`, `waiting for`, `confirm`, `needs you` becomes a "Waiting for you" card |

Events map to three notch states:

- `working` — a reading/editing/running card appears for a few seconds and the agent row updates.
- `waiting` — the notch opens on the Agents tab and stays until dismissed or the agent continues.
- `done` / `error` — the finished card appears once, then the row clears.

## Relay CLI

Hook commands can pipe their payload through Piko instead of writing JSON themselves:

```powershell
piko.exe --hook <agent> [event]
```

It reads stdin, adds `piko_agent` and `piko_event`, and forwards the request. This is exactly what the installed Claude/Codex/Antigravity hooks do. For a quick test:

```powershell
'{"tool_name":"Read","tool_input":{"file_path":"src/main.ts","StartLine":41,"EndLine":96},"cwd":"C:\\Users\\me\\project","session_id":"demo"}' |
  .\piko.exe --hook claude PreToolUse
```

`GET /health` returns `{"ok":true,"app":"piko","port":47823,"version":"0.1.0"}`.
`GET /sessions` returns the current session JSON, useful for debugging a hook.

## Freebuff

Freebuff does not publish a lifecycle-hook file that Piko can install into, so it uses the HTTP endpoint directly. Any wrapper around Freebuff can emit events. A minimal PowerShell wrapper:

```powershell
param([string]$Project = (Get-Location).Path)

function Send-Piko([string]$Event, [string]$Tool = "", [hashtable]$Input = @{}) {
  $body = @{
    agent      = "freebuff"
    event      = $Event
    session_id = "freebuff-$PID"
    cwd        = $Project
    tool_name  = $Tool
    tool_input = $Input
  } | ConvertTo-Json -Depth 6
  try {
    Invoke-RestMethod -Method Post -Uri http://127.0.0.1:47823/event `
      -ContentType 'application/json' -Body $body -TimeoutSec 1 | Out-Null
  } catch { }
}

Send-Piko "SessionStart"
# … around a tool call …
Send-Piko "PreToolUse" "Read" @{ file_path = "src/app.tsx"; offset = 40; limit = 55 }
Send-Piko "Stop"
```

The same shape works for any other CLI or IDE extension: post once at start, once before each tool call, once when waiting for input, and once when the turn ends.

## Claude Code payload notes

Claude Code sends `hook_event_name`, `session_id`, `transcript_path`, `cwd`, `tool_name`, and `tool_input` on stdin. The installed command is:

```text
"C:\…\piko.exe" --hook claude
```

`--hook` adds `piko_agent: "claude-code"` and passes the original object through, so no parsing wrapper is needed. Piko reads `StartLine`/`EndLine`, `offset`/`limit`, and `file_path` to render "Read main.ts · from line 41 · 55 lines".

## Codex payload notes

Codex uses the same matcher-group shape in `~/.codex/hooks.json`, but hooks stay disabled until trusted. Open `/hooks` in Codex once after installing, review the Piko commands, and trust them. Piko only reads; it returns no approval decision.

## Antigravity payload notes

Antigravity's `hooks.json` is a map of named groups. Piko writes one `piko` group with lifecycle handlers and matcher groups for tool events (`"*"` matches every tool). Antigravity waits for a hook's stdout, but Piko prints nothing for these events, so Antigravity's own permission rules stay in charge.

## OpenCode plugin notes

The plugin is plain JavaScript and is written to `~/.config/opencode/plugins/piko.js`:

- `session.created` → `SessionStart`
- `session.idle` → `Stop`
- `session.error` → `StopFailure`
- `session.deleted` → `SessionEnd`
- `permission.asked` → `PermissionRequest`
- `tool.execute.before` / `tool.execute.after` → `PreToolUse` / `PostToolUse`

It uses `fetch` with no `await` on the caller's path, so OpenCode never waits for Piko. Restart OpenCode after installing it.

## Privacy and safety

- The event server binds loopback only and has no authentication. A local process can post events; nothing is exposed to the LAN.
- Payloads are limited to 1.5 MB and parsed as JSON.
- Piko does not read files or agent transcripts. It only displays what the hook payload contains.
- Piko never approves a permission request, answers a question, or writes to an agent's session.
- The installer only adds/updates its own named hook entries and preserves unrelated hooks and settings. It writes a one-time backup next to each edited file.
