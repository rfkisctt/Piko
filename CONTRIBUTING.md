# Contributing to Piko

Thank you for considering contributing to **Piko**! Contributions of all kinds — bug reports, feature ideas, UI polish, documentation, and pull requests — are welcome.

## Prerequisites

- **OS:** Windows 10 or Windows 11
- **Node.js:** 20+
- **Rust:** Stable toolchain (`rustup`)
- **Build Tools:** Visual Studio Build Tools with *Desktop development with C++*
- **WebView2:** Pre-installed on Windows 11 and modern Windows 10 with Microsoft Edge

## Getting Started

1. Fork the repository and clone your fork:
   ```powershell
   git clone https://github.com/<your-username>/Piko.git
   cd Piko
   ```
2. Install dependencies:
   ```powershell
   npm install
   ```
3. Start the development app:
   ```powershell
   npm run tauri dev
   ```

## Checks Before Submitting a PR

Please make sure both the frontend and Rust backend build cleanly before opening a pull request:

```powershell
npm run build
cargo check --manifest-path src-tauri/Cargo.toml
```

If you modify Rust logic with unit/integration tests, run:

```powershell
cargo test --manifest-path src-tauri/Cargo.toml
```

## Project Layout

- `src/notch/` — Main notch UI, widgets (Media, Shelf, Timer, Calendar, Reminders, Money, Weather, GitHub, Social, Prayer, System Monitor, Translate), and WebGL/bot views
- `src/settings/` — Settings window UI and preferences
- `src/aura/`, `src/ocr/`, `src/preloader/` — Edge aura overlay, screen OCR overlay, and startup preloader
- `src/lib/` — Shared utilities, Liquid Glass lens (`desktopLens.ts`, `notchGlass.tsx`), preferences, and icons
- `src-tauri/src/` — Tauri v2 backend, Windows native integrations (SMTC media, notifications, audio/brightness/battery/Bluetooth HUDs, GDI/PrintWindow glass capture, agent hook server)
- `system_prompts/` — Prompt templates bundled into the app at build time

## Pull Request Guidelines

- Keep changes focused and well-scoped; avoid unrelated edits.
- Match the existing TypeScript and Rust code style.
- Describe *what* changed and *why* in your PR description, and include screenshots or short recordings for visual/UI changes.
- By contributing, you agree that your contributions will be licensed under the repository's **GNU GPL v3.0** license.
