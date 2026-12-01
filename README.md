# Piko

A tiny notch at the top of Windows. It shows the clock and battery when idle, opens into now playing with synced lyrics, a file shelf, and live coding-agent activity.

- **Music, system-wide.** Spotify, YouTube Music, YouTube, TikTok, or anything else that publishes a Windows media session: title, artist, artwork, seek, play/pause, previous/next.
- **Synced lyrics.** Fetched from [LRCLIB](https://lrclib.net) by title, artist, album, and duration. The active line takes its colour from the artwork. When LRCLIB is down or rate-limits the request, Piko falls back to a flat lyrics source and keeps the music controls usable.
- **Charging and Bluetooth.** Plugging in shows a charging card; connecting Bluetooth headphones or earbuds shows their name and battery level. Both appear as a short peek and get out of the way.
- **Coding agents.** Claude Code, Codex, Antigravity, and OpenCode report what they are doing (file, line range, command, edit) and when they need you. OpenCode talks to Piko through a plugin; Claude Code and Codex through lifecycle hooks; Antigravity through its hooks file. Freebuff and any other tool can post the same events.
- **Shelf.** Drop files or folders on the notch. Piko stores references, not copies. Click a card to select it (Ctrl/Shift for more), then drag it out to move it; the bin removes the selection, or the whole tray when nothing is selected.
- **Native and quiet.** Rust/Tauri with a single WebView2 UI. No shadows, glows, or outlines on controls; black surface, white/grey content, and the same soft collapsed-dot tab bar as the reference. Hover near the dots and they turn into small tab icons.

## Run

Requirements: Windows 10/11, WebView2 (included with Windows 11 and current Edge), Node 20+, Rust stable, and the Visual Studio C++ build tools.

```powershell
npm install
npm run tauri dev
```

The app starts in the system tray. Hover the top-centre bar to open it; move away to let it close. Right-click the tray icon for **Show Piko** / **Quit Piko**.

### Tabs

- Hover or click the collapsed bar to open.
- Scroll the mouse wheel anywhere over the notch, or swipe horizontally on a touchpad, to move between **Now**, **Shelf**, **Timer**, **Calendar**, **Reminders**, **Money**, and **Translate**. `←`/`→` do the same; `Esc` closes.
- The dots under the panel stay quiet until the pointer comes close, then become tab icons. They grow and move with the page.

### Money and Translate

- **Money** is a ledger, not a budget app: a balance card (all-time balance, this month's income and expenses) beside a history list. `+` opens one row — Income/Expense, amount (`1500000`, `1.500.000`, `250k` and `1,5jt` all parse), optional note — and the list filters by All/In/Out. Entries are stored locally under `piko:money`; the ✕ on a row deletes it.
- **Translate** is its own tab: source and target language pills, swap, and a live translation as you type. `Tab` from the AI bar, the OCR hand-off, and `/translate` all land here.

## Build an installer

```powershell
npm run tauri build
```

Artifacts:

- `src-tauri/target/release/piko.exe` — portable app
- `src-tauri/target/release/bundle/nsis/Piko_0.1.0_x64-setup.exe` — installer
- `src-tauri/target/release/bundle/msi/Piko_0.1.0_x64_en-US.msi` — MSI

## Coding-agent setup

Open the **Agents** tab and press **Set up agents**, or run:

```powershell
piko.exe --install all
```

That writes Piko's handlers into the agents' own config files (with a `*.piko-backup.json` copy of each file it changes):

| Agent | File | Notes |
| --- | --- | --- |
| Claude Code | `~/.claude/settings.json` | `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `Notification`, `Stop`, `SubagentStart`, `SubagentStop`, `SessionEnd` |
| Codex | `~/.codex/hooks.json` | Run `/hooks` once in Codex and trust the Piko hooks; Codex does not run untrusted hooks |
| Antigravity | `~/.gemini/config/hooks.json` | Adds a top-level `piko` group. Hooks only observe; they never answer an approval |
| OpenCode | `~/.config/opencode/plugins/piko.js` | Restart OpenCode so it loads the plugin |

Restart an agent that is already running after installing the hooks. The hooks fire-and-forget; a closed Piko never blocks the agent.

### Any other agent, including Freebuff

Piko listens on `http://127.0.0.1:47823/event`. POST one JSON object per activity:

```powershell
$body = @{
  agent      = "freebuff"
  event      = "PreToolUse"
  session_id = "my-session"
  cwd        = "C:\Users\me\project"
  tool_name  = "Read"
  tool_input = @{ file_path = "src/main.ts"; offset = 40; limit = 55 }
} | ConvertTo-Json -Depth 6

Invoke-RestMethod -Method Post -Uri http://127.0.0.1:47823/event -ContentType 'application/json' -Body $body
```

The relay CLI is the shortest path from a hook command:

```powershell
some-agent-hook.exe ... | piko.exe --hook freebuff PreToolUse
```

See [integrations/README.md](integrations/README.md) for the event mapping, payload fields, and a wrapper recipe.

## What it reads

- Windows `GlobalSystemMediaTransportControlsSessionManager` for media and transport controls.
- `GetSystemPowerStatus` and `InternetGetConnectedState` for the battery ring and Wi-Fi bars.
- Windows Configuration Manager properties for connected Bluetooth audio (`BTHENUM` / `BTHLE`) and the battery value the device reports.
- `%APPDATA%\com.piko.notch\shelf.json` for the shelf (references only).
- `127.0.0.1:47823`, bound only to loopback, for agent events. No network listener is exposed externally.
- `lrclib.net` for lyrics. Music metadata and artwork never leave the machine except for the lyrics lookup.

## Shortcuts

- `Ctrl+Shift+Space` — open Ask Piko.
- `Tab` in the ask field — hand the text to Translate; the source language is detected locally and the target is the other of Indonesian/English.
- `Ctrl+Alt+T` — drag a box over anything on screen and its text lands on the clipboard, and so in Piko's clipboard history. The screen is frozen with GDI and read by the Windows OCR engine, so it works offline.

Math and currency answer inside Ask Piko without a model: `1250*48=` or `100usd to idr`. Exchange rates are fetched once a day and cached; offline conversions use the saved table.

## Attachments, files, pictures

- The paperclip in the ask bar (or `Attach` in the panel footer) takes up to four files per question: images go to the model as pictures, `.xlsx`/`.xls` are converted to CSV text in the page, and text/code files are fenced into the prompt.
- The download icon under any answer writes it to `Downloads\Piko\<your first words>.md`, numbered rather than overwritten when the name is taken.
- `/image <what you want>` switches to the provider's picture model for that one request — `gemini-2.5-flash-image` on Google, `gpt-image-1` on OpenAI, `grok-2-image` on xAI, `google/gemini-2.5-flash-image-preview` on OpenRouter — then returns to your chat model. The thinking line names the model it picked, so the switch is visible. The PNG is saved next to the answers and shown inline.
- Ask for a real deliverable (“buatkan website React”, “buatkan CSV penjualan”) and the answer comes back as text **plus a file card**. The model writes each file inside a `<<<FILE path>>> … <<<END>>>` block, the block is stripped out of the bubble, and the files are written to `Downloads\Piko\`: one file stays itself (`.html`, `.csv`, `.txt`, …), several are bundled into one `.zip` that keeps its folders. Clicking the card opens Explorer with the file selected. Model-supplied paths are made relative and `..` is dropped, so an answer cannot write outside that folder.

## Limits

- Windows only. The media API, battery, Bluetooth properties, and hooks are all native Windows integrations.
- Bluetooth battery is read only if the headset or earbuds expose it to Windows; otherwise Piko still shows the connected device name.
- One horizontal monitor is assumed; the notch is centred on the primary monitor's top edge.
- A media session has to be published by the app or browser tab. Anything that does not publish one cannot be controlled from the notch.
- LRCLIB only has lyrics for songs in its database; video soundtracks and mashups often have none.
- The agent view is observational. Piko never approves a permission prompt or types into an agent session; approve things in the agent itself.
- Freebuff has no public lifecycle-hook format, so its integration is the HTTP endpoint above rather than a config Piko can write for you.
- OCR uses the Windows OCR engine and therefore needs at least one OCR language pack installed (Settings › Time & language › Language). It reads the primary monitor only.
- Translate runs on the model picked in Settings › Piko AI; it needs an API key like any other answer.

## Layout

```
index.html            notch window markup (every page)
settings.html         settings window
aura.html             full-screen agent glow
translate.html        translate window
ocr.html              screen OCR overlay

src/
  lib/                shared, framework-free modules: prefs, hotkeys, icons,
                      colours, holidays, AI providers, local tools, switches
  notch/              the notch shell itself: main.ts, styles.css, bot.ts
  settings/           settings window: settings.ts, settings.css, marketplace
  aura/               agent glow: aura.ts, aura.css
  translate/          translate window: translate.ts, translate.css
  ocr/                OCR overlay: ocr.ts, ocr.css

src-tauri/src/
  lib.rs              window, topmost/click-through hover loop, tray, drag/drop, commands
  agent/              local event server, desktop driver, screen reader
  hardware/           audio, battery, brightness, Bluetooth audio, notifications, system report
  media/              Windows media sessions (player.rs), lyrics, spectrum
  tools/              integrations for other agents and the network tools
  panels/             shelf and OCR overlay windows

`lib.rs` re-exports the modules inside those folders, so the command layer still
reads `media::…`, `agents::…` or `shelf::…` exactly as before.
```
