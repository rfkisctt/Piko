# Piko agent integrations

Piko shows a coding agent's current step in the notch: what it is reading, editing or running, how far into a file it is, and when it is waiting for you. For agents that expose a decision hook, the notch can also answer the permission prompt with **Decline**, **Always allow** or **Allow**.

Everything is local. The Piko app binds `127.0.0.1:47823`. Display hooks POST and exit; decision hooks hold one connection open for up to 30 seconds. If Piko is closed or you never answer, the hook returns "no opinion" and the agent shows its own prompt, so Piko can never leave an agent stuck. Piko installs these hooks by itself when it finds an agent on this PC; the commands below are for a manual install or repair.

## Manual install or repair

Piko normally installs these hooks by itself when it finds an agent on this PC. To install them by hand, run:

```powershell
piko.exe --install all
```

Targets can be installed one at a time:

```powershell
piko.exe --install claude
piko.exe --install codex
piko.exe --install antigravity
piko.exe --install cursor
piko.exe --install copilot
piko.exe --install opencode
```

Every JSON file that Piko edits is backed up once as `<name>.piko-backup.json` next to the original. Existing hooks from other tools are kept.

| Agent | Config | Event names Piko receives | Approval relay |
| --- | --- | --- | --- |
| Claude Code | `~/.claude/settings.json` | `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `Notification`, `PermissionRequest`, `Stop`, `SubagentStart`, `SubagentStop`, `SessionEnd` | `PermissionRequest` decides |
| Codex | `~/.codex/hooks.json` | `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PermissionRequest`, `Stop`, `SessionEnd` | `PermissionRequest` decides |
| Antigravity | `~/.gemini/config/hooks.json` | `SessionStart`, `PreInvocation`, `PostInvocation`, `PreToolUse`, `PostToolUse`, `Stop` | `PreToolUse` decides |
| Cursor | `~/.cursor/hooks.json` | `sessionStart`, `beforeSubmitPrompt`, `beforeShellExecution`, `afterShellExecution`, `afterFileEdit`, `stop`, `sessionEnd` | `beforeShellExecution` decides |
| GitHub Copilot (CLI and VS Code) | `~/.copilot/hooks/piko.json` | `sessionStart`, `userPromptSubmitted`, `preToolUse`, `postToolUse`, `postToolUseFailure`, `agentStop`, `sessionEnd` | `preToolUse` decides |
| OpenCode | `~/.config/opencode/plugins/piko.js` | `SessionStart`, `PreToolUse`, `PostToolUse`, `Stop`, `StopFailure`, `SessionEnd`, `PermissionRequest` | `permission.asked` decides |

After installing:

- Restart a running agent so it reloads its hooks.
- In Codex, run `/hooks` and trust the new Piko entries. Codex deliberately will not run untrusted hooks.
- Cursor loads `~/.cursor/hooks.json` when a workspace is accepted; reopen the workspace if the new hook does not fire.
- Copilot CLI and VS Code Copilot both read the user hooks under `~/.copilot/hooks/`; restart the CLI or the extension host after installing.

## Approvals

Agents with a decision hook send the same payload to `POST /approve` and wait for one word back:

```json
{ "decision": "allow" }
```

Piko shows the ask card while the connection is held. The three buttons map to:

| Button | `decision` | What happens |
| --- | --- | --- |
| Decline | `deny` | The agent is told no and shows its own refusal. |
| Always allow | `always` | This call is allowed and the tool + input signature is remembered in `agent-approvals.json` under Piko's app-data folder, so the same action never asks again. |
| Allow | `allow` | This call only. |

Settings › Desktop agent › Access sets the policy behind the card (the same policy the desktop agent uses):

- **Smart** — a `PermissionRequest` for a routine call is approved; a hook that fires on every tool call is left to the agent. Sensitive calls (secrets, payments, deletes, publishing, and similar) still ask.
- **Ask** — every permission prompt comes to the notch.
- **Full** — every prompt is approved without a card.

The hook's own timeout is 600 seconds; Piko answers "no opinion" at 590 so the agent always has time to fall back to its own prompt. Closing Piko, a missed answer, or an unknown agent all resolve the same way: the agent keeps its normal permission UI.

`POST /approve/cancel` withdraws a card when the agent answers the prompt in its own UI. OpenCode's plugin calls it from `permission.replied`; the waiting hook then receives "no opinion" instead of a stale decision.

## Event format

Display events go to `POST http://127.0.0.1:47823/event` with a JSON object; decision events go to `/approve`. Unknown fields are ignored.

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
| `agent` | `claude-code`, `codex`, `antigravity`, `opencode`, `cursor`, `gemini`, `copilot` |
| `event` | Lifecycle event. `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `Notification`, `PermissionRequest`, `Stop`, `SessionStart`, `SessionEnd` are understood. Claude aliases such as `BeforeTool`/`AfterTool` and OpenCode's `session.idle`/`permission.asked` are mapped too |
| `session_id` | Stable per conversation. Falls back to `transcript_path`, then the project folder |
| `cwd` | Project directory. Piko shows the last folder name as the project |
| `tool_name` | Tool as the agent names it. Read/Edit/Bash/Grep/Glob/List/Web/Task are recognised |
| `tool_input` | Raw tool arguments. `file_path`, `StartLine`/`EndLine`, `offset`/`limit`, `command`, `pattern` and similar fields become the second line of the notch card |
| `message` | Notification text or approval reason. A message containing `permission`, `approval`, `waiting for`, `confirm`, `needs you` becomes a "Waiting for you" card |
| `piko_request_id` | The agent's own permission id, when it has one (OpenCode). `/approve/cancel` matches on it to withdraw a stale card |

Events map to three notch states:

- `working` — a reading/editing/running card appears for a few seconds and the agent row updates.
- `waiting` — the notch opens on the Agents tab and stays until dismissed or the agent continues.
- `done` / `error` — the finished card appears once, then the row clears.

## Relay CLI

Hook commands can pipe their payload through Piko instead of writing JSON themselves:

```powershell
piko.exe --hook <agent> [event]
```

It reads stdin, adds `piko_agent` and `piko_event`, and forwards the request. This is what the display hooks do. For a quick test:

```powershell
'{"tool_name":"Read","tool_input":{"file_path":"src/main.ts","StartLine":41,"EndLine":96},"cwd":"C:\\Users\\me\\project","session_id":"demo"}' |
  .\piko.exe --hook claude PreToolUse
```

Add `--decide` to block on the notch and print the agent's own decision shape:

```powershell
'{"tool_name":"Bash","tool_input":{"command":"npm test"},"cwd":"C:\\Users\\me\\project","session_id":"demo"}' |
  .\piko.exe --hook claude PermissionRequest --decide
```

## Testing the approval flow without the window

The round-trip is covered by a windowless test: it feeds an agent payload
through the same parser and approval store the server uses, blocks in `decide`
like the hook does, then answers the card the way the notch does. It takes a
couple of seconds and never opens the app:

```powershell
cd src-tauri
cargo test --test approval
```

`cargo test --lib` still runs the unit tests; only the approval test needs the
`tauri` mock runtime.

`GET /health` returns `{"ok":true,"app":"piko","port":47823,"version":"0.1.0"}`.
`GET /sessions` returns the current session JSON, useful for debugging a hook.

## Claude Code payload notes

Claude Code sends `hook_event_name`, `session_id`, `transcript_path`, `cwd`, `tool_name`, and `tool_input` on stdin. The installed command is:

```text
"C:\…\piko.exe" --hook claude
```

`--hook` adds `piko_agent: "claude-code"` and passes the original object through, so no parsing wrapper is needed. Piko reads `StartLine`/`EndLine`, `offset`/`limit`, and `file_path` to render "Read main.ts · from line 41 · 55 lines".

The installed `PermissionRequest` command adds `--decide`. Piko answers it with `hookSpecificOutput.decision.behavior` (`allow` or `deny`); a "no opinion" prints nothing, so Claude's own prompt stays in charge. `PreToolUse` remains display-only.

## Codex payload notes

Codex uses the same matcher-group shape in `~/.codex/hooks.json`, but hooks stay disabled until trusted. Open `/hooks` in Codex once after installing, review the Piko commands, and trust them. The `PermissionRequest` hook uses `--decide` and receives the same `hookSpecificOutput.decision.behavior` shape as Claude; a timeout or a closed Piko leaves Codex's own prompt in place.

## Antigravity payload notes

Antigravity's `hooks.json` is a map of named groups. Piko writes one `piko` group with lifecycle handlers and matcher groups for tool events (`"*"` matches every tool). Its `PreToolUse` handler uses `--decide` and prints `{"decision":"allow"}`, `{"decision":"deny"}` or `{"decision":"ask"}`; `ask` is the "no opinion" fallback, so Antigravity's own prompt and its Always Allow cache still decide when Piko is not there. Piko reads Antigravity's `toolCall.name` / `toolCall.args` and `conversationId` fields, so the card shows the real command or file and "Always allow" keeps matching the same call.

## OpenCode plugin notes

The plugin is plain JavaScript and is written to `~/.config/opencode/plugins/piko.js`:

- `session.created` → `SessionStart`
- `session.idle` → `Stop`
- `session.error` → `StopFailure`
- `session.deleted` → `SessionEnd`
- `permission.asked` → `PermissionRequest`, answered through `/approve`
- `permission.replied` → `/approve/cancel`, so a prompt answered in OpenCode's own UI takes the notch card down
- `tool.execute.before` / `tool.execute.after` → `PreToolUse` / `PostToolUse`

The permission handler sends OpenCode's request id as `piko_request_id` and replies with `once` (Allow), `always` (Always allow) or `reject` (Decline); "no opinion" sends nothing, so OpenCode keeps its own prompt. Display events use `fetch` without awaiting the caller, so OpenCode never waits for Piko. Restart OpenCode after installing it.

## Privacy and safety

- The event server binds loopback only and has no authentication. A local process can post events; nothing is exposed to the LAN.
- Payloads are limited to 1.5 MB and parsed as JSON.
- Piko does not read files or agent transcripts. It only displays what the hook payload contains.
- Piko answers a permission request only when the agent's own decision hook asks and the user clicks the card. It never types into an agent session, and a missing answer always falls back to the agent's prompt.
- "Always allow" stores only a hash of the agent, tool and input in `agent-approvals.json` under Piko's app-data folder. Delete that file to forget every remembered action.
- The installer only adds/updates its own named hook entries and preserves unrelated hooks and settings. It writes a one-time backup next to each edited file.
