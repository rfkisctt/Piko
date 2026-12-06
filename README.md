<div align="center">

# Piko

**A sleek Dynamic Island notch for Windows — built with Rust, Tauri, and Liquid Glass.**

Live media & synced lyrics, Windows notifications with app badges, AI assistant & coding-agent monitor, system stats, prayer times, and everyday widgets tucked into the top edge of your screen.

<p>
  <img alt="Platform" src="https://img.shields.io/badge/platform-Windows%2010%2F11-0078D4?style=flat-square&logo=windows" />
  <img alt="Tauri" src="https://img.shields.io/badge/Tauri-v2-FFC131?style=flat-square&logo=tauri&logoColor=black" />
  <img alt="Rust" src="https://img.shields.io/badge/Rust-stable-000000?style=flat-square&logo=rust" />
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-5.9-3178C6?style=flat-square&logo=typescript&logoColor=white" />
  <img alt="License" src="https://img.shields.io/badge/license-GPL--3.0-blue?style=flat-square" />
</p>

</div>

---

## Highlights

- **Liquid Glass & Solid Modes** — Switch between **Classic** (attached notch with concave ears) and **Floating** (detached pill), with real-time **Liquid Glass** refraction that stays visible in screenshots and screen recordings.
- **Media & Synced Lyrics** — System-wide playback controls (Spotify, YouTube, Media Player, VLC, browsers, and any Windows SMTC source) with live spectrum bars, album art, and synced lyrics via [LRCLIB](https://lrclib.net).
- **Smart Notifications & Hardware HUDs** — Real-time Windows toast notifications with brand/app badges (WhatsApp, Discord, Telegram, Screenshot, etc.), plus native-style HUD peeks for **Volume**, **Mute**, **Brightness**, **Charging**, and **Bluetooth** battery.
- **Ask Piko & Coding Agents** — Built-in AI bar (`Ctrl+Shift+Space`) with file/image/Excel attachments, instant math/currency conversion, screen OCR (`Ctrl+Alt+T`), and live activity + **Deny / Allow / Always** permission cards for **Claude Code**, **Codex**, **Antigravity**, **Cursor**, **GitHub Copilot**, and **OpenCode**.
- **All-in-One Productivity Tabs** — Scroll or swipe between **Now Playing**, **Shelf**, **Timer**, **Calendar**, **Reminders**, **Money**, **Weather**, **GitHub**, **Social**, **System Monitor**, **Prayer**, and **Translate**.

---

## Features

### Media, Lyrics & Visualizer
- Works with any app or browser tab publishing a Windows media session (`GlobalSystemMediaTransportControlsSessionManager`).
- Displays track title, artist, artwork (with automatic app-logo fallback for local players like Media Player and VLC), seek bar, and transport controls.
- Fetches time-synced lyrics from LRCLIB and tints the active line from the cover palette.

### Productivity & Utility Widgets
- **Shelf** — Drag and drop files or folders onto the notch (stored as references, not copies), select multiple items, and drag them back out.
- **Timer** — Quick Pomodoro/countdown timer with live pill progress when collapsed.
- **Calendar & Reminders** — Upcoming schedule, quick notes, and local to-do list.
- **Money** — Lightweight local income/expense ledger (`1500000`, `1.500.000`, `250k`, `1,5jt` all parse) stored locally.
- **Weather** — Current conditions and 7-day forecast powered by [Open-Meteo](https://open-meteo.com) (no API key required).
- **GitHub** — Public profile stats, streaks, and full contribution graph (or private stats with a `read:user` token).
- **Social** — Side-by-side follower/post cards for **TikTok**, **Instagram**, **X**, **Threads**, and **Bluesky**.
- **Prayer** — Daily prayer times with countdown, 10-minute pre-reminder, chime, and optional media auto-pause.
- **System Monitor** — Live CPU, RAM, disk, and network telemetry.
- **Translate** — Instant local-handoff translation tab (`Tab` from Ask Piko or OCR).

---

## Shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+Shift+Space` | Open **Ask Piko** |
| `Tab` *(in Ask Piko)* | Send text directly to **Translate** |
| `Ctrl+Alt+T` | Screen **OCR** capture (offline via Windows OCR) |
| `←` / `→` or Scroll | Switch between notch tabs |
| `Esc` | Collapse the notch |

> Math and currency expressions like `1250*48=` or `100usd to idr` resolve locally inside Ask Piko without calling an AI model.

---

## Quick Start

### Prerequisites
- **Windows 10 / 11** with **WebView2**
- **Node.js 20+**
- **Rust** (`stable` toolchain) & **Visual Studio Build Tools** (*Desktop development with C++*)

### Run from Source
```powershell
git clone https://github.com/rfkisctt/Piko.git
cd Piko
npm install
npm run tauri dev
```

Piko starts in the system tray. Hover the top-center bar to open it; move away to collapse. Right-click the tray icon for **Show Piko** / **Quit Piko**.

### Build an Installer
```powershell
npm run tauri build
```

Build outputs:
- `src-tauri/target/release/piko.exe` — portable executable
- `src-tauri/target/release/bundle/nsis/Piko_0.1.0_x64-setup.exe` — NSIS installer
- `src-tauri/target/release/bundle/msi/Piko_0.1.0_x64_en-US.msi` — MSI installer

---

## Coding-Agent Setup

Install Piko's lifecycle hooks automatically for supported coding agents (creates `*.piko-backup.json` backups before modifying existing configs):

```powershell
piko.exe --install all
```

| Agent | Hook Config | Capabilities |
| --- | --- | --- |
| **Claude Code** | `~/.claude/settings.json` | Activity feed + `PermissionRequest` from notch |
| **Codex** | `~/.codex/hooks.json` | Activity feed + `PermissionRequest` from notch |
| **Antigravity** | `~/.gemini/config/hooks.json` | Activity feed + sensitive action prompts |
| **Cursor** | `~/.cursor/hooks.json` | Activity feed + `beforeShellExecution` prompts |
| **GitHub Copilot** | `~/.copilot/hooks/piko.json` | Activity feed + `preToolUse` prompts |
| **OpenCode** | `~/.config/opencode/plugins/piko.js` | Activity feed + `permission.asked` prompts |

Any custom tool can also post JSON events to `http://127.0.0.1:47823/event` or pipe into `piko.exe --hook <agent> <event>`. See [integrations/README.md](integrations/README.md) for payload details.

---

## Privacy & Local-First Design

- **Loopback-only listener:** Agent events listen strictly on `127.0.0.1:47823`; no external server is exposed.
- **Local storage:** Preferences, shelf references, clipboard history, reminders, ledger entries, and API keys stay on your device.
- **Offline OCR & capture:** Screen OCR uses the native Windows OCR engine; Liquid Glass backdrop capture runs locally via Windows APIs.

---

## Contributing & Community

- [Contributing Guide](CONTRIBUTING.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)
- [Security Policy](SECURITY.md)

## License

Licensed under the **GNU General Public License v3.0 (GPL-3.0)** — see the `LICENSE` file for details.
