# Piko

A tiny notch at the top of Windows. It shows the clock and battery when idle, opens into now playing with synced lyrics, a file shelf, and live coding-agent activity.

- **Music, system-wide.** Spotify, YouTube Music, YouTube, TikTok, or anything else that publishes a Windows media session: title, artist, artwork, seek, play/pause, previous/next.
- **Synced lyrics.** Fetched from [LRCLIB](https://lrclib.net) by title, artist, album, and duration. The active line takes its colour from the artwork. When LRCLIB is down or rate-limits the request, Piko falls back to a flat lyrics source and keeps the music controls usable.
- **Charging and Bluetooth.** Plugging in shows a charging card; connecting Bluetooth headphones or earbuds shows their name and battery level. Both appear as a short peek and get out of the way.
- **Coding agents.** Claude Code, Codex, Antigravity, Cursor, GitHub Copilot (CLI and VS Code), and OpenCode report what they are doing (file, line range, command, edit) and when they need you. For agents with a decision hook, the notch can answer **Deny / Allow / Always**; everything else stays display-only. Any other tool can post the same display events.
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
- Scroll the mouse wheel anywhere over the notch, or swipe horizontally on a touchpad, to move between **Now**, **Shelf**, **Timer**, **Calendar**, **Reminders**, **Money**, **Weather**, **GitHub**, **Social**, **System Monitor**, and **Translate**. `←`/`→` do the same; `Esc` closes.
- The dots under the panel stay quiet until the pointer comes close, then become tab icons. They grow and move with the page.

### Money and Translate

- **Money** is a ledger, not a budget app: a balance card (all-time balance, this month's income and expenses) beside a history list. `+` opens one row — Income/Expense, amount (`1500000`, `1.500.000`, `250k` and `1,5jt` all parse), optional note — and the list filters by All/In/Out. Entries are stored locally under `piko:money`; the ✕ on a row deletes it.
- **Translate** is its own tab: source and target language pills, swap, and a live translation as you type. `Tab` from the AI bar, the OCR hand-off, and `/translate` all land here.
- **Weather** is a current card (condition, temperature, sunrise/sunset, rain, humidity, wind) over a seven-day strip, for a city you pick by clicking the place name. [Open-Meteo](https://open-meteo.com) serves the forecast with no key; the first city comes from an IP lookup, the last answer is cached for offline moments, and the tab re-reads every five minutes while it is on screen.
- **GitHub** accepts either a username (public profile and contribution calendar, no token needed) or a personal access token with `read:user` for your own account. Either way it shows the profile, the full calendar, and current/longest streaks, and it refreshes when the tab opens and every five minutes while visible. The token and the cached calendar stay in local storage on this machine.
- **Social** holds one card per account side by side: **TikTok** and **Instagram** ship by default, and **X**, **Threads** or **Bluesky** is added from Settings → Social (or the gear in the tab header). A username is the whole setup. Every tab uses the same panel size, and Social is no exception: three cards fit side by side in it and any card past that slides in sideways, so the bottom edge is the same length as every other tab. The cards wear the same soft surface as the Note card in Reminders — one milky fill, no rim of their own. All five networks publish follower/following/post counts through their own public pages: the profile page rendered for link-preview crawlers is what Threads reads, TikTok's embed is what TikTok reads, fxtwitter answers for X and the public AppView does for Bluesky. Instagram reads the same link-preview tags and, when that page withholds them, the embed page's crawler payload, so the card still fills in its profile. Removing a card plays a blur-out and adding one blurs in.

## Build an installer

```powershell
npm run tauri build
```

Artifacts:

- `src-tauri/target/release/piko.exe` — portable app
- `src-tauri/target/release/bundle/nsis/Piko_0.1.0_x64-setup.exe` — installer
- `src-tauri/target/release/bundle/msi/Piko_0.1.0_x64_en-US.msi` — MSI

## Coding-agent setup

Run:

```powershell
piko.exe --install all
```

That writes Piko's handlers into the agents' own config files (with a `*.piko-backup.json` copy of each file it changes):

| Agent | File | Notes |
| --- | --- | --- |
| Claude Code | `~/.claude/settings.json` | Lifecycle hooks plus `PermissionRequest`; the notch can answer that prompt |
| Codex | `~/.codex/hooks.json` | Run `/hooks` once in Codex and trust the Piko hooks; Codex does not run untrusted hooks. `PermissionRequest` can be answered from the notch |
| Antigravity | `~/.gemini/config/hooks.json` | Adds a top-level `piko` group; its `PreToolUse` hook can approve, deny or fall back to Antigravity's own prompt |
| Cursor | `~/.cursor/hooks.json` | `beforeShellExecution` can be answered from the notch; reopen an accepted workspace to reload hooks |
| GitHub Copilot (CLI and VS Code) | `~/.copilot/hooks/piko.json` | `preToolUse` can be answered from the notch; restart the CLI or extension host |
| OpenCode | `~/.config/opencode/plugins/piko.js` | Restart OpenCode so it loads the plugin; `permission.asked` can be answered from the notch |

Piko installs these hooks by itself when it finds an agent on this PC. Restart an agent that is already running after installing the hooks. Display hooks fire-and-forget. Decision hooks wait up to 30 seconds; if you do not answer, Piko says "no opinion" and the agent's own prompt takes over. A closed Piko fails immediately, so Piko never leaves an agent stuck.

### Any other agent

Piko listens on `http://127.0.0.1:47823/event`. POST one JSON object per activity:

```powershell
$body = @{
  agent      = "my-agent"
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
some-agent-hook.exe ... | piko.exe --hook my-agent PreToolUse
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
- Piko answers a permission prompt only for agents that expose a decision hook (Claude Code, Codex, Antigravity, Cursor, GitHub Copilot, OpenCode) and only when you click the card. It never types into an agent session, and a missed answer falls back to the agent's own prompt.
- An agent with no documented lifecycle hook cannot be installed by Piko; post its events to the local endpoint above instead.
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
