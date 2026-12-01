// Piko Settings — a macOS-shaped panel driven by one flat preference store.
//
// Every pane is a small schema: switches, segmented controls, steppers,
// pickers and a few hand-drawn previews (the style cards, the month grid).
// The renderer turns that schema into markup, and one delegated
// listener writes changes back to localStorage, where the notch picks them up.

import "./settings.css";
import "./skills-marketplace.css";
import "./clock-pane.css";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { icon, type GlyphName } from "../lib/icons";
import { COLORS, SHAPES, mountBot, type BotShape, type BotView } from "../notch/bot";
import {
  PREFS_KEY,
  readPrefs,
  writePrefs,
  type Prefs,
  type PrefKey,
  type SkillItem,
} from "../lib/prefs";
import {
  CLOCK_COLORS,
  CLOCK_FONTS,
  CLOCK_NUMERALS,
  CLOCK_OPACITY_MAX,
  CLOCK_OPACITY_MIN,
  CLOCK_SCALE_MAX,
  CLOCK_SCALE_MIN,
  CLOCK_STRETCH_MAX,
  CLOCK_STRETCH_MIN,
  clampClockOpacity,
  clampClockScale,
  clampClockStretch,
  clearClockMetricsCache,
  clockFont,
  clockFontSupportsStretch,
  formatClockDate,
  formatClockTime,
  measureClockInkMetrics,
  resolveClockStretch,
  toClockDigits,
  type ClockFontId,
  type ClockNumeralId,
} from "../lib/clock";
import { canonicalHotkey, hotkeyChips, keyFromEvent, parseHotkey } from "../lib/hotkeys";
import { mountSwitches } from "../lib/switch";
import {
  AI_FALLBACK_MODELS,
  AI_PROVIDERS_META,
  isFreeModel,
  isLocalProvider,
  normalizeProviderId,
  providerLabel,
  providerMeta,
  type AiModel,
} from "../lib/ai-providers";
import { HOLIDAY_COUNTRIES } from "../lib/holidays";
import { mountMarketplace, unmountMarketplace } from "./skills-marketplace";

const isTauri = "__TAURI_INTERNALS__" in window;

type BoolKey = {
  [K in keyof Prefs]: Prefs[K] extends boolean ? K : never;
}[keyof Prefs];

type NumKey = {
  [K in keyof Prefs]: Prefs[K] extends number ? K : never;
}[keyof Prefs];

/* The four shortcuts the app really listens for, and the only rows that get a
   recorder instead of a switch. */
type HotkeyKey = "aiShortcut" | "agentShortcut" | "ocrShortcut" | "translateShortcut";

const HOTKEY_DEFAULTS: Record<HotkeyKey, string> = {
  aiShortcut: "ctrl+shift+space",
  agentShortcut: "ctrl+alt+a",
  ocrShortcut: "ctrl+alt+t",
  translateShortcut: "tab",
};

type Row =
  | { kind: "switch"; key: BoolKey; name: string; desc?: string }
  | {
      kind: "seg";
      key: PrefKey;
      name: string;
      desc?: string;
      options: { value: string; label: string }[];
      wide?: boolean;
    }
  | {
      kind: "step";
      key: NumKey;
      name: string;
      desc?: string;
      min: number;
      max: number;
      step: number;
      suffix?: string;
    }
  | {
      kind: "range";
      key: NumKey;
      name: string;
      desc?: string;
      min: number;
      max: number;
      step: number;
      suffix?: string;
    }
  | {
      kind: "menu";
      key: PrefKey;
      name: string;
      desc?: string;
      options: (string | { value: string; label: string; free?: boolean })[];
    }
  | {
      kind: "input";
      key: PrefKey;
      name: string;
      desc?: string;
      placeholder?: string;
      type?: "text" | "password";
    }
  | { kind: "color"; key: PrefKey; name: string; desc?: string }
  | { kind: "hotkey"; key: HotkeyKey; name: string; desc?: string };

type Group = {
  label?: string;
  rows?: Row[];
  /* raw markup dropped inside the card (previews, grids, the month sheet) */
  html?: string;
  /* raw markup dropped straight into the pane, with no card behind it */
  bare?: string;
  note?: string;
};

type Pane = {
  id: string;
  title: string;
  glyph: GlyphName;
  tint: string;
  build: () => Group[];
};

/* ── schema helpers ───────────────────────────────────────────────── */

/* Sidebar tiles use Apple's HIG dark system colours as flat fills, the way
   System Settings draws them: no gradients, no gloss. */

let prefs: Prefs = readPrefs();
let active = "general";

/* Pane history behind the ‹ › capsule. Picking a new pane after stepping back
   drops the forward branch, the way a browser does; the buttons read their
   enabled state from where the caret sits. */
const paneHistory: string[] = ["general"];
let paneHistoryAt = 0;

/* ── AI catalogue ──────────────────────────────────────────────────── */
//
// models.dev publishes the same provider/model list OpenCode reads, and it
// allows cross-origin reads, so the settings window fetches it directly and
// caches the chat models for a day. The hand-written fallback keeps the
// dropdown usable on a first run without internet.

type CatalogCache = { at: number; models: Record<string, AiModel[]> };

const CATALOG_KEY = "piko:ai-catalog";
const CATALOG_TTL = 24 * 60 * 60 * 1000;
const MODEL_EXCLUDE =
  /(^|[/_-])(embed|embedding|tts|whisper|rerank|moderation|transcribe|audio|video|image|lyria|sora|dall-e|stable-diffusion)([/_-]|$)/i;

let catalog: Record<string, AiModel[]> = { ...AI_FALLBACK_MODELS };
let catalogAt = 0;
let catalogStatus: "idle" | "loading" | "ready" | "error" = "idle";
readCatalogCache();

type CatalogModel = {
  id?: string;
  name?: string;
  status?: string;
  release_date?: string;
  cost?: { input?: number; output?: number };
  modalities?: { input?: string[]; output?: string[] };
};

function isChatModel(model: CatalogModel): boolean {
  const input = model.modalities?.input ?? [];
  const output = model.modalities?.output ?? [];
  if (!input.includes("text") || !output.includes("text")) return false;
  if (output.some((kind) => kind !== "text" && kind !== "pdf")) return false;
  return !MODEL_EXCLUDE.test(String(model.id ?? ""));
}

function readCatalogCache(): void {
  try {
    const raw = window.localStorage.getItem(CATALOG_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as CatalogCache;
    if (saved && typeof saved === "object" && saved.models) {
      catalog = { ...AI_FALLBACK_MODELS, ...saved.models };
      catalogAt = Number(saved.at) || 0;
      catalogStatus = "ready";
    }
  } catch {
    /* a corrupt cache just means the fallback list stays in place */
  }
}

async function loadCatalog(force = false): Promise<void> {
  if (catalogStatus === "loading") return;
  if (!force && catalogAt && Date.now() - catalogAt < CATALOG_TTL) return;
  catalogStatus = "loading";
  try {
    const response = await fetch("https://models.dev/api.json", { cache: "force-cache" });
    if (!response.ok) throw new Error(String(response.status));
    const data = (await response.json()) as Record<string, { models?: Record<string, CatalogModel> }>;
    const next: Record<string, AiModel[]> = { ...AI_FALLBACK_MODELS };
    for (const provider of AI_PROVIDERS_META) {
      const entry = data[provider.id];
      if (!entry?.models) continue;
      const rows = Object.values(entry.models)
        .filter(isChatModel)
        .sort((a, b) => {
          const stale = Number(a.status === "deprecated") - Number(b.status === "deprecated");
          if (stale !== 0) return stale;
          return String(b.release_date ?? "").localeCompare(String(a.release_date ?? "")) ||
            String(a.name ?? "").localeCompare(String(b.name ?? ""));
        })
        .map((model) => {
          const id = String(model.id ?? "");
          const zeroCost = model.cost
            ? Number(model.cost.input ?? 0) === 0 && Number(model.cost.output ?? 0) === 0
            : false;
          return {
            value: id,
            label: String(model.name ?? model.id ?? ""),
            // models.dev prices pay-as-you-go only; the free plan is added here
            // so a Gemini Flash model reads Free, not Paid.
            free: isFreeModel(provider.id, id, zeroCost),
          };
        })
        .filter((model) => model.value);
      if (rows.length) next[provider.id] = rows;
    }
    catalog = next;
    catalogAt = Date.now();
    catalogStatus = "ready";
    try {
      window.localStorage.setItem(CATALOG_KEY, JSON.stringify({ at: catalogAt, models: next }));
    } catch {
      /* a full store only costs a refetch next launch */
    }
    if (active === "ai") refreshAiPane();
  } catch {
    catalogStatus = "error";
  }
}

function modelOptions(provider: string): AiModel[] {
  const id = normalizeProviderId(provider);
  const list = catalog[id] ?? AI_FALLBACK_MODELS[id] ?? [];
  // Local servers cost nothing. The badge is recomputed instead of trusted:
  // a catalogue cached before the free-plan table existed still carries stale
  // "Paid" flags for models that the provider serves for free.
  const local = isLocalProvider(id);
  return list.map((model) => ({
    ...model,
    free: local || isFreeModel(id, model.value, model.free === true),
  }));
}

const PANES: Pane[] = [
  {
    id: "general",
    title: "General",
    glyph: "gear",
    tint: "#8e8e93",
    build: () => [
      {
        label: "Notch",
        rows: [
          {
            kind: "seg",
            key: "openOn",
            name: "Open on",
            options: [
              { value: "hover", label: "Hover" },
              { value: "click", label: "Click" },
            ],
          },
          { kind: "switch", key: "minimalNotch", name: "Minimal notch" },
        ],
      },
      {
        label: "Clock",
        rows: [
          {
            kind: "seg",
            key: "clock24",
            name: "Format",
            options: [
              { value: "false", label: "12-hour" },
              { value: "true", label: "24-hour" },
            ],
          },
          { kind: "switch", key: "clockSeconds", name: "Seconds" },
          { kind: "switch", key: "showDate", name: "Date" },
        ],
      },
    ],
  },
  {
    id: "shortcuts",
    title: "Shortcuts",
    glyph: "keyboard",
    tint: "#30d158",
    build: () => [
      {
        label: "Global",
        rows: [
          { kind: "hotkey", key: "aiShortcut", name: "Ask Piko" },
          { kind: "hotkey", key: "agentShortcut", name: "Desktop agent" },
          { kind: "hotkey", key: "translateShortcut", name: "Translate" },
          { kind: "hotkey", key: "ocrShortcut", name: "Screen OCR" },
        ],
        note: "Click a key to change it. Esc cancels, Delete resets.",
      },
    ],
  },
  {
    id: "appearance",
    title: "Appearance",
    glyph: "appearance",
    tint: "#8e8e93",
    build: () => {
      return [
        {
          bare: `
          <section class="group">
            <h2 class="group-label">Style</h2>
            <div class="styles">
              ${styleCard("classic", "Classic")}
              ${styleCard("floating", "Floating")}
            </div>
          </section>`,
        },
        {
          bare: `
          <section class="group">
            <h2 class="group-label">Piko AI</h2>
            <div class="card bot-card">
              <div class="bot-block">
                <div class="bot-block-head">
                  <span class="row-name">Shape</span>
                </div>
                <div class="bot-shapes" role="group" aria-label="Piko AI shape">${botShapeTiles()}</div>
              </div>
              <div class="bot-block">
                <div class="bot-block-head"><span class="row-name">Colour</span></div>
                <div class="bot-colors" role="group" aria-label="Piko AI colour">${botColorSwatches()}</div>
              </div>
            </div>
          </section>`,
        },
        {
          label: "Motion",
          rows: [
            {
              kind: "seg",
              key: "animationSpeed",
              name: "Speed",
              options: [
                { value: "normal", label: "Normal" },
                { value: "fast", label: "Fast" },
              ],
            },
            { kind: "switch", key: "reduceMotion", name: "Reduce motion" },
          ],
        },
        {
          label: "Gradient",
          rows: [
            {
              kind: "seg",
              key: "aiGlow",
              name: "Shelf & AI",
              options: [
                { value: "blue", label: "Blue" },
                { value: "violet", label: "Violet" },
                { value: "mint", label: "Mint" },
                { value: "rose", label: "Rose" },
                { value: "graphite", label: "Graphite" },
                { value: "custom", label: "Custom" },
              ],
              wide: true,
            },
            { kind: "color", key: "customGlowA", name: "Base" },
            { kind: "color", key: "customGlowB", name: "Left" },
            { kind: "color", key: "customGlowC", name: "Right" },
            {
              kind: "menu",
              key: "songGradient",
              name: "Song",
              options: [
                { value: "album", label: "Album artwork" },
                { value: "blue", label: "Blue" },
                { value: "violet", label: "Violet" },
                { value: "mint", label: "Mint" },
                { value: "rose", label: "Rose" },
                { value: "graphite", label: "Graphite" },
                { value: "custom", label: "Custom" },
              ],
            },
            { kind: "switch", key: "syncGradient", name: "Follow Shelf & AI" },
            { kind: "switch", key: "liquidGlass", name: "Liquid glass" },
          ],
        },
      ];
    },
  },
  {
    id: "clock",
    title: "Desktop Clock",
    glyph: "clock",
    tint: "#ff9f0a",
    build: () => [
      { bare: clockPreviewHTML() },
      {
        label: "Clock",
        rows: [
          { kind: "switch", key: "desktopClock", name: "Desktop Clock" },
          {
            kind: "seg",
            key: "clockAlign",
            name: "Position",
            options: [
              { value: "top-center", label: "Top" },
              { value: "center", label: "Center" },
            ],
          },
          {
            kind: "seg",
            key: "clockLayer",
            name: "Layer",
            options: [
              { value: "top", label: "Above windows" },
              { value: "desktop", label: "On desktop" },
            ],
          },
          { kind: "switch", key: "clockClickThrough", name: "Click-through" },
          {
            kind: "switch",
            key: "clockLocked",
            name: "Lock clock",
            desc: "Hide hover controls and ignore cursor",
          },
        ],
      },
      {
        bare: clockGroup(
          "Font & Style",
          clockFontTilesHTML() +
            rowHTML({
              kind: "range",
              key: "clockFontScale",
              name: "Scale",
              min: CLOCK_SCALE_MIN,
              max: CLOCK_SCALE_MAX,
              step: 1,
              suffix: "%",
            }) +
            (clockFontSupportsStretch(prefs.clockFont, prefs.clockNumerals)
              ? rowHTML({
                  kind: "range",
                  key: "clockStretch",
                  name: "Stretch",
                  min: CLOCK_STRETCH_MIN,
                  max: CLOCK_STRETCH_MAX,
                  step: 1,
                  suffix: "%",
                })
              : ""),
        ),
      },
      { bare: clockGroup("Numbers", clockNumeralTilesHTML()) },
      { bare: clockGroup("Color", clockColorHTML()) },
      {
        bare: clockGroup(
          "Date & Time",
          [
            rowHTML({ kind: "switch", key: "clockFormat24", name: "24-hour time" }),
            rowHTML({ kind: "switch", key: "clockDateShow", name: "Show date" }),
          ].join(""),
        ),
      },
    ],
  },
  {
    id: "display",
    title: "Display",
    glyph: "display",
    tint: "#0a84ff",
    build: () => [
      {
        label: "Idle bar",
        rows: [
          { kind: "switch", key: "showBattery", name: "Battery" },
          {
            kind: "seg",
            key: "batteryPriority",
            name: "Battery shows",
            options: [
              { value: "auto", label: "Auto" },
              { value: "battery", label: "Always" },
              { value: "music", label: "Art" },
            ],
          },
          { kind: "switch", key: "showBars", name: "Playing bars" },
          { kind: "switch", key: "ring", name: "Status ring" },
        ],
      },
    ],
  },
  {
    id: "music",
    title: "Music",
    glyph: "music",
    tint: "#ff375f",
    build: () => [
      {
        label: "Now playing",
        rows: [
          { kind: "switch", key: "showArt", name: "Album art" },
          { kind: "switch", key: "showProgress", name: "Progress" },
        ],
      },
      {
        label: "Lyrics",
        rows: [
          { kind: "switch", key: "lyrics", name: "Lyrics panel" },
          { kind: "switch", key: "compactLyrics", name: "Line in the bar" },
        ],
      },
    ],
  },
  {
    id: "widgets",
    title: "Widgets",
    glyph: "calendar",
    tint: "#ff453a",
    build: () => [
      {
        label: "Calendar",
        rows: [
          {
            kind: "seg",
            key: "weekStart",
            name: "Week starts",
            options: [
              { value: "mon", label: "Monday" },
              { value: "sun", label: "Sunday" },
            ],
          },
          { kind: "switch", key: "calendarEvents", name: "Event dots" },
          {
            kind: "menu",
            key: "holidayCountry",
            name: "Holidays",
            options: HOLIDAY_COUNTRIES.map((entry) => ({
              value: entry.code,
              label: entry.name,
            })),
          },
        ],
      },
      {
        label: "Timer",
        rows: [{ kind: "switch", key: "timerChime", name: "Chime at zero" }],
      },
      {
        label: "Notifications",
        rows: [{ kind: "switch", key: "notesQuiet", name: "Quiet notes" }],
      },
    ],
  },
  {
    id: "hud",
    title: "HUD & popups",
    glyph: "hud",
    tint: "#64d2ff",
    build: () => [
      {
        label: "Popups",
        rows: [
          { kind: "switch", key: "hudVolume", name: "Volume & mute" },
          { kind: "switch", key: "hudBrightness", name: "Brightness" },
          { kind: "switch", key: "hudCharging", name: "Charging & battery" },
          { kind: "switch", key: "hudDevice", name: "Devices" },
          { kind: "switch", key: "hudAgent", name: "Agent steps" },
        ],
      },
      {
        label: "Timing",
        rows: [
          {
            kind: "step",
            key: "hudDuration",
            name: "Duration",
            min: 1,
            max: 12,
            step: 1,
            suffix: "s",
          },
        ],
      },
    ],
  },
  {
    id: "about",
    title: "About",
    glyph: "info",
    tint: "#8e8e93",
    build: () => [
      { bare: aboutHero() },
      {
        html: `
          <div class="info-row"><span class="info-label">Version</span><span class="info-value">0.1.0</span></div>
          <div class="info-row"><span class="info-label">Developer</span><span class="info-value">rfkisctt</span></div>
          <div class="info-row"><span class="info-label">Lyrics</span><span class="info-value">LRCLIB</span></div>`,
      },
      {
        label: "Release notes",
        html: `
          <button class="row wn-open-row" type="button" data-whats-new>
            <span class="row-text">
              <span class="row-name">What's New</span>
            </span>
            <span class="wn-chevron" aria-hidden="true"></span>
          </button>`,
      },
    ],
  },
  {
    id: "ai",
    title: "Piko AI",
    glyph: "ai",
    tint: "#bf5af2",
    build: () => {
      const provider = normalizeProviderId(prefs.aiProvider);
      const list = modelOptions(provider);
      const endpoint = providerMeta(provider)?.endpoint ?? prefs.aiEndpoint;
      return [
        {
          label: "Assistant",
          rows: [
            { kind: "switch", key: "aiEnabled", name: "Piko AI" },
            { kind: "switch", key: "aiCloseOnBlur", name: "Close on blur" },
            {
              kind: "menu",
              key: "aiProvider",
              name: "Provider",
              options: AI_PROVIDERS_META.map((entry) => ({
                value: entry.id,
                label: entry.name,
              })),
            },
          ],
        },
        {
          label: "Agent aura",
          rows: [{ kind: "switch", key: "agentAura", name: "Full-screen aura" }],
        },
        {
          label: "Desktop agent",
          rows: [
            {
              kind: "seg",
              key: "agentAccess",
              name: "Access",
              options: [
                { value: "smart", label: "Smart" },
                { value: "ask", label: "Ask" },
                { value: "full", label: "Full access" },
              ],
              wide: true,
            },
            { kind: "switch", key: "agentAutoRoute", name: "Handle desktop commands" },
            { kind: "switch", key: "agentLiveView", name: "Live desktop view" },
            { kind: "switch", key: "agentNativeCursor", name: "Native agent cursor" },
          ],
        },
        {
          label: "Model",
          rows: [
            { kind: "menu", key: "aiModel", name: "Model", options: list },
            {
              kind: "input",
              key: "aiEndpoint",
              name: "Endpoint",
              placeholder: endpoint,
            },
          ],
          // The model count and the row the list opens on, on its own line:
          // squeezed beside the picker it wrapped to three.
          note: modelSummary(provider),
        },
        {
          label: "Connection",
          html: `<div class="row">
            <span class="row-text">
              <span class="row-name">Test model</span>
              <span class="row-desc ai-test-status" data-ai-test-status>Send one small prompt.</span>
            </span>
            <button class="ai-test-btn" type="button" data-ai-test>Test</button>
          </div>`,
        },
        {
          label: "API key",
          rows: [
            {
              kind: "input",
              key: "aiApiKey",
              name: "Key",
              placeholder: apiKeyPlaceholder(provider),
              type: "password",
            },
          ],
          note: `${apiKeyHelp(provider)} Stored on this device only.`,
        },
      ];
    },
  },
  {
    id: "skills-mcp",
    title: "Skills & MCP",
    glyph: "agents",
    tint: "#5e5ce6",
    build: () => buildSkillsMcpGroups(),
  },
];

function apiKeyHelp(provider: string): string {
  const env = providerMeta(provider)?.env;
  if (!env) return "A local server needs no key.";
  if (provider === "google") return "Get a key at aistudio.google.com.";
  return `Paste your ${providerLabel(provider)} key (${env}).`;
}

function apiKeyPlaceholder(provider: string): string {
  if (!providerMeta(provider)?.env) return "optional";
  return provider === "google" ? "AIzaSy..." : "sk-...";
}
/* ── Skills & MCP Marketplace ─────────────────────────────────────── */

function buildSkillsMcpGroups(): Group[] {
  // renderPane() mounts the component right after the pane markup lands, so
  // the pane only has to provide its slot. Mounting it here as well used to
  // fire a second request and briefly replaced the freshly rendered list.
  return [
    {
      bare: `<div id="mk-marketplace-root"></div>`,
    },
  ];
}

/* The order a new user should meet the notch in: the shell first, then the
   keys, the look, what sits in the bar, the extras, the assistant, and About
   last. Every pane here exists; nothing is listed ahead of its feature. */
const PANE_ORDER = [
  "general",
  "shortcuts",
  "appearance",
  "clock",
  "display",
  "music",
  "widgets",
  "hud",
  "ai",
  "skills-mcp",
  "about",
];

PANES.sort((a, b) => PANE_ORDER.indexOf(a.id) - PANE_ORDER.indexOf(b.id));

/* The About pane is a hero plus an info card. */

/* ── markup builders ──────────────────────────────────────────────── */

/* A slot for the macOS / iOS Switch component, mounted by React. */
function switchHTML(key: BoolKey, label: string): string {
  return `<span class="lg-slot" data-switch="${key}" data-switch-label="${label}"></span>`;
}

function segHTML(row: Extract<Row, { kind: "seg" }>): string {
  const value = String((prefs as Record<string, unknown>)[row.key]);
  const buttons = row.options
    .map(
      (option) => `<button class="seg-btn${option.value === value ? " is-on" : ""}"
        type="button" data-seg-value="${option.value}">${option.label}</button>`,
    )
    .join("");
  if (row.wide) {
    return `<div class="seg-row">
      <div class="row">
        <span class="row-text">
          <span class="row-name">${row.name}</span>
          ${row.desc ? `<span class="row-desc">${row.desc}</span>` : ""}
        </span>
      </div>
      <div class="seg" data-seg="${row.key}"><span class="seg-thumb"></span>${buttons}</div>
    </div>`;
  }
  return `<div class="row">
    <span class="row-text">
      <span class="row-name">${row.name}</span>
      ${row.desc ? `<span class="row-desc">${row.desc}</span>` : ""}
    </span>
    <div class="seg" data-seg="${row.key}"><span class="seg-thumb"></span>${buttons}</div>
  </div>`;
}

function stepHTML(row: Extract<Row, { kind: "step" }>): string {
  const value = prefs[row.key];
  return `<div class="row">
    <span class="row-text">
      <span class="row-name">${row.name}</span>
      ${row.desc ? `<span class="row-desc">${row.desc}</span>` : ""}
    </span>
    <div class="step" data-step="${row.key}" data-min="${row.min}" data-max="${row.max}"
      data-by="${row.step}" data-suffix="${row.suffix ?? ""}">
      <button class="step-btn" type="button" data-step-dir="-1" aria-label="Decrease ${row.name}">−</button>
      <span class="step-value">${value}${row.suffix ?? ""}</span>
      <button class="step-btn" type="button" data-step-dir="1" aria-label="Increase ${row.name}">+</button>
    </div>
  </div>`;
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/* Badges: a dollar for a billed model, a gift box for one you can call without
   paying, and a word for the Piko pick. Price is a glyph because the label is
   what truncates; "Best" stays a word because a lone star does not say what it
   means. The gift replaced a struck-through dollar — at 12px the diagonal
   through the S read as a git branch, not as "no cost". */
const BADGE_DOLLAR = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.2v17.6M16.2 7.4c-.8-.9-2.3-1.5-4.2-1.5-2.5 0-4.3 1.2-4.3 3.1 0 1.9 1.6 2.7 4.3 3.2 2.7.5 4.3 1.3 4.3 3.2 0 1.9-1.9 3.2-4.3 3.2-2 0-3.6-.7-4.4-1.7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>`;
const BADGE_FREE = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.6 4.4h8v5.2h-8zM13.4 4.4h8v5.2h-8zM4.6 9.6h6v10.2h-6zM13.4 9.6h6v10.2h-6z" fill="currentColor"/></svg>`;
const BADGE_STAR = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3.4l2.7 5.5 6 .9-4.3 4.2 1 6-5.4-2.8-5.4 2.8 1-6-4.3-4.2 6-.9z" fill="currentColor"/></svg>`;

function priceBadgeHTML(free: boolean): string {
  const title = free ? "Free to use" : "Paid";
  return `<span class="menu-badge${free ? " is-free" : ""}" aria-label="${title}">${free ? BADGE_FREE : BADGE_DOLLAR}</span>`;
}

function menuItemHTML(
  option: string | { value: string; label: string; free?: boolean },
  recommended = false,
): string {
  const value = typeof option === "string" ? option : option.value;
  const label = typeof option === "string" ? option : option.label;
  const free = typeof option === "string" ? undefined : option.free;
  const search = `${value} ${label}`.toLowerCase();
  const price = free === undefined ? "" : priceBadgeHTML(free);
  const best = recommended
    ? `<span class="menu-badge is-best" aria-label="Piko's pick">${BADGE_STAR}<span class="menu-badge-word">Best</span></span>`
    : "";
  /* A fixed slot keeps the badges on one right edge whether a row carries one,
     two, or none — otherwise every row staggered by the width of its icons. */
  return `<button class="menu-item" type="button" role="option" aria-selected="false"
    data-value="${escapeAttr(value)}" data-search="${escapeAttr(search)}">
    <span class="menu-item-label">${escapeAttr(label)}</span>
    <span class="menu-item-badges">${best}${price}</span>
    <span class="menu-item-check" aria-hidden="true">
      <svg viewBox="0 0 12 12"><path d="M2.4 6.3 4.9 8.8 9.6 3.5"/></svg>
    </span>
  </button>`;
}

/* The dropdown used by Piko AI. It is drawn, not native: a borderless trigger
   and a floating list that matches the settings material. */
function menuBadgeHTML(free: boolean | undefined): string {
  if (free === undefined) return "";
  return priceBadgeHTML(free);
}

function setTriggerBadge(wrap: HTMLElement, free: boolean | undefined): void {
  const button = wrap.querySelector<HTMLElement>(".menu-btn");
  if (!button) return;
  let badge = button.querySelector<HTMLElement>(".menu-badge");
  if (free === undefined) {
    badge?.remove();
    return;
  }
  if (!badge) {
    badge = document.createElement("span");
    const chevron = button.querySelector(".menu-chevron");
    button.insertBefore(badge, chevron);
  }
  const title = free ? "Free to use" : "Paid";
  badge.className = `menu-badge${free ? " is-free" : ""}`;
  badge.innerHTML = free ? BADGE_FREE : BADGE_DOLLAR;
  badge.setAttribute("aria-label", title);
}

function menuHTML(row: Extract<Row, { kind: "menu" }>): string {
  const value = String(prefs[row.key]);
  const options = row.options.map((option) => ({
    value: typeof option === "string" ? option : option.value,
    label: typeof option === "string" ? option : option.label,
    free: typeof option === "string" ? undefined : option.free,
  }));
  const current = options.find((option) => option.value === value) ?? options[0];
  const markBest = row.key === "aiModel";
  return `<div class="row">
    <span class="row-text">
      <span class="row-name">${row.name}</span>
      ${row.desc ? `<span class="row-desc" data-desc="${row.key}">${row.desc}</span>` : ""}
    </span>
    <div class="menu" data-menu="${row.key}" data-value="${escapeAttr(current?.value ?? "")}">
      <button class="menu-btn" type="button" aria-haspopup="listbox" aria-expanded="false" aria-label="${row.name}">
        <span class="menu-label">${escapeAttr(current?.label ?? "")}</span>
        ${menuBadgeHTML(current?.free)}
        <span class="menu-chevron" aria-hidden="true"></span>
      </button>
      <template class="menu-template">${options.map((option, index) => menuItemHTML(option, markBest && index === 0)).join("")}</template>
    </div>
  </div>`;
}

function inputHTML(row: {
  kind: "input";
  key: PrefKey;
  name: string;
  desc?: string;
  placeholder?: string;
  type?: "text" | "password";
}): string {
  const current = String(prefs[row.key] ?? "");
  const type = row.type ?? "text";
  return `<div class="row">
    <span class="row-text">
      <span class="row-name">${row.name}</span>
      ${row.desc ? `<span class="row-desc" data-desc="${row.key}">${row.desc}</span>` : ""}
    </span>
    <span class="input-wrap">
      <input class="row-input" type="${type}" data-input="${row.key}" value="${current}" placeholder="${row.placeholder ?? ""}" spellcheck="false" autocomplete="off" />
    </span>
  </div>`;
}

function colorHTML(row: { kind: "color"; key: PrefKey; name: string; desc?: string }): string {
  const current = String(prefs[row.key] ?? "#000000");
  return `<div class="row">
    <span class="row-text">
      <span class="row-name">${row.name}</span>
      ${row.desc ? `<span class="row-desc">${row.desc}</span>` : ""}
    </span>
    <label class="color-well" style="--well:${escapeAttr(current)}">
      <input type="color" data-color="${row.key}" value="${escapeAttr(current)}" aria-label="${row.name}" />
    </label>
  </div>`;
}

/* A shortcut row: every chip is its own control, so changing one modifier
   never means re-recording the whole combination. */
const HOTKEY_MODIFIERS = ["ctrl", "alt", "shift", "win"] as const;
type HotkeyModifier = (typeof HOTKEY_MODIFIERS)[number];
const HOTKEY_MODIFIER_LABELS: Record<HotkeyModifier, string> = {
  ctrl: "Ctrl",
  alt: "Alt",
  shift: "Shift",
  win: "Win",
};

/* A key with no modifier would eat normal typing, so those are refused. Named
   keys that type nothing (`tab`, `space`, the arrows, F-keys) stay allowed. */
const TYPING_KEYS = new Set([
  "minus", "equal", "bracketleft", "bracketright", "backslash", "semicolon",
  "quote", "comma", "period", "slash", "backquote",
]);

function chipButton(part: string, label: string): string {
  return `<button type="button" class="key-chip" data-hotkey-part="${part}" aria-label="Change ${escapeAttr(
    label,
  )}">${escapeAttr(label)}</button>`;
}

function hotkeyChipHTML(key: HotkeyKey): string {
  const value = String(prefs[key] ?? "");
  const hotkey = parseHotkey(value);
  const chips: string[] = [];
  let modifiers = 0;
  if (hotkey) {
    for (const modifier of HOTKEY_MODIFIERS) {
      if (!hotkey[modifier]) continue;
      modifiers += 1;
      chips.push(chipButton(modifier, HOTKEY_MODIFIER_LABELS[modifier]));
    }
  }
  const keyLabel = hotkey ? hotkeyChips(value).slice(-1)[0] ?? hotkey.key.toUpperCase() : "—";
  chips.push(chipButton("key", keyLabel));
  // Nothing left to add once all four modifiers are in the combination.
  if (modifiers < HOTKEY_MODIFIERS.length) {
    chips.push(
      `<button type="button" class="key-chip key-add" data-hotkey-add="1" aria-label="Add a modifier">+</button>`,
    );
  }
  return chips.join("");
}

function hotkeyHTML(row: Extract<Row, { kind: "hotkey" }>): string {
  return `<div class="row">
    <span class="row-text">
      <span class="row-name">${row.name}</span>
      ${row.desc ? `<span class="row-desc">${row.desc}</span>` : ""}
    </span>
    <div class="keys" data-hotkey="${row.key}" role="group" aria-label="${row.name} shortcut">${hotkeyChipHTML(
      row.key,
    )}</div>
  </div>`;
}

function rowHTML(row: Row): string {
  switch (row.kind) {
    case "switch":
      return `<div class="row">
        <span class="row-text">
          <span class="row-name">${row.name}</span>
          ${row.desc ? `<span class="row-desc">${row.desc}</span>` : ""}
        </span>
        ${switchHTML(row.key, row.name)}
      </div>`;
    case "seg":
      return segHTML(row);
    case "step":
      return stepHTML(row);
    case "range":
      return rangeHTML(row);
    case "menu":
      return menuHTML(row);
    case "input":
      return inputHTML(row);
    case "color":
      return colorHTML(row);
    case "hotkey":
      return hotkeyHTML(row);
  }
}

/* ── Desktop Clock pane ─────────────────────────────────────────────
   The pane keeps its prose to a minimum: switches, tiles, icons and two
   dropdowns say what they do, and the preview is the explanation. Nothing here
   duplicates the material: Liquid glass or Solid layer is read from
   Appearance, never chosen a second time. */

function clockGroup(label: string, body: string): string {
  return `<section class="group"><h2 class="group-label">${label}</h2><div class="card">${body}</div></section>`;
}

/* The preview is the widget at Settings scale, on the same wallpaper crop the
   rest of this panel uses, so the material reads as the notch's material. */
function clockPreviewHTML(): string {
  return `<section class="group dc-preview-group">
    <div class="card dc-preview-card">
      <div class="dc-preview-wall">
        <div class="dc-preview-plate" id="dc-preview-plate" data-material="solid">
          <span class="dc-preview-date" id="dc-preview-date"></span>
          <span class="dc-preview-time">
            <span id="dc-preview-digits">12:34</span>
            <em id="dc-preview-meridiem">PM</em>
          </span>
        </div>
      </div>
      <div class="dc-preview-foot">
        <span class="dc-material"><i class="dc-material-dot" aria-hidden="true"></i><span data-clock-material>Solid Layer</span></span>
        <span class="dc-preview-actions">
          <button class="dc-edit-btn dc-edit-btn--ghost" type="button" data-clock-top>Top</button>
          <button class="dc-edit-btn dc-edit-btn--ghost" type="button" data-clock-center>Center</button>
          <button class="dc-edit-btn" type="button" data-clock-edit>Edit on desktop</button>
        </span>
      </div>
    </div>
  </section>`;
}

function clockFontTilesHTML(): string {
  const current = prefs.clockFont;
  return `<div class="dc-fonts" role="group" aria-label="Typeface">${CLOCK_FONTS.map(
    (font) => `<button class="dc-font${font.id === current ? " is-on" : ""}" type="button"
      data-clock-font="${font.id}" aria-pressed="${font.id === current}" aria-label="${escapeAttr(font.label)}" title="${escapeAttr(font.label)}">
      <span class="dc-font-sample" style="font-family:${escapeAttr(font.family)}, system-ui, ${font.generic};font-weight:${font.weight};font-stretch:${font.stretch};letter-spacing:${font.tracking / 100}em;font-synthesis:none">12</span>
    </button>`,
  ).join("")}</div>`;
}

function clockNumeralTilesHTML(): string {
  const current = prefs.clockNumerals;
  return `<div class="dc-numerals" role="group" aria-label="Numeral system">${CLOCK_NUMERALS.map(
    (set) => `<button class="dc-numeral${set.id === current ? " is-on" : ""}" type="button"
      data-clock-numerals="${set.id}" aria-pressed="${set.id === current}">
      <span class="dc-numeral-sample" style="font-family:${escapeAttr(set.fallback)}, system-ui, sans-serif">${set.sample}</span>
      <span class="dc-numeral-name">${set.label}</span>
    </button>`,
  ).join("")}</div>`;
}

function clockColorHTML(): string {
  const opacity = clampClockOpacity(prefs.clockColorOpacity);
  const isClear = opacity === 0;
  const color = String(prefs.clockColor).toLowerCase();
  const isPreset = !isClear && CLOCK_COLORS.some((entry) => entry.value.toLowerCase() === color);
  const clearBtn = `<button class="dc-swatch dc-swatch--clear${isClear ? " is-on" : ""}" type="button" data-clock-clear
    aria-pressed="${isClear}" aria-label="Clear transparent glass" title="Clear glass (0% tint)"></button>`;
  const swatches = CLOCK_COLORS.map((entry) => {
    const on = !isClear && entry.value.toLowerCase() === color;
    return `<button class="dc-swatch${on ? " is-on" : ""}" type="button" data-clock-swatch="${entry.value}"
      style="--swatch:${escapeAttr(entry.value)}" aria-pressed="${on}" aria-label="${escapeAttr(entry.label)}" title="${escapeAttr(entry.label)}"></button>`;
  }).join("");
  const custom = `<label class="dc-swatch-picker${!isClear && !isPreset ? " is-on" : ""}" title="Custom color">
    <input type="color" data-clock-color-picker value="${escapeAttr(color)}" aria-label="Custom clock color" />
  </label>`;
  const opacitySlider = rowHTML({
    kind: "range",
    key: "clockColorOpacity",
    name: "Opacity",
    min: CLOCK_OPACITY_MIN,
    max: CLOCK_OPACITY_MAX,
    step: 1,
    suffix: "%",
  });
  return `<div class="dc-swatches" role="group" aria-label="Clock color">${clearBtn}${swatches}${custom}</div>${opacitySlider}`;
}

function rangeValueText(key: NumKey, value: number, suffix?: string): string {
  switch (key) {
    case "clockStretch":
      return `${clampClockStretch(value)}%`;
    case "clockFontScale":
      return `${clampClockScale(value)}%`;
    case "clockColorOpacity":
      return `${clampClockOpacity(value)}%`;
    default:
      return `${value}${suffix ?? ""}`;
  }
}

function rangeHTML(row: Extract<Row, { kind: "range" }>): string {
  const value =
    row.key === "clockStretch"
      ? clampClockStretch(Number(prefs[row.key]))
      : row.key === "clockFontScale"
        ? clampClockScale(Number(prefs[row.key]))
        : row.key === "clockColorOpacity"
          ? clampClockOpacity(Number(prefs[row.key]))
          : Number(prefs[row.key]);
  return `<div class="row dc-range-row">
    <span class="row-text">
      <span class="row-name">${row.name}</span>
      ${row.desc ? `<span class="row-desc">${row.desc}</span>` : ""}
    </span>
    <span class="dc-range">
      <input class="dc-range-input" type="range" data-range="${row.key}" data-suffix="${row.suffix ?? ""}"
        min="${row.min}" max="${row.max}" step="${row.step}" value="${value}" aria-label="${row.name}" />
      <span class="dc-range-value" data-range-value="${row.key}">${rangeValueText(row.key, value, row.suffix)}</span>
    </span>
  </div>`;
}

function paintClockColor(value: string): void {
  const opacity = clampClockOpacity(prefs.clockColorOpacity);
  const isClear = opacity === 0;
  const hex = value.toLowerCase();
  const isPreset = !isClear && CLOCK_COLORS.some((entry) => entry.value.toLowerCase() === hex);
  const clearBtn = content.querySelector<HTMLElement>("[data-clock-clear]");
  if (clearBtn) {
    clearBtn.classList.toggle("is-on", isClear);
    clearBtn.setAttribute("aria-pressed", String(isClear));
  }
  content.querySelectorAll<HTMLElement>("[data-clock-swatch]").forEach((btn) => {
    const on = !isClear && btn.dataset.clockSwatch?.toLowerCase() === hex;
    btn.classList.toggle("is-on", on);
    btn.setAttribute("aria-pressed", String(on));
  });
  const picker = content.querySelector<HTMLInputElement>("[data-clock-color-picker]");
  if (picker) {
    picker.value = hex;
    picker.closest<HTMLElement>(".dc-swatch-picker")?.classList.toggle("is-on", !isClear && !isPreset);
  }
  const opInput = content.querySelector<HTMLInputElement>('[data-range="clockColorOpacity"]');
  const opOut = content.querySelector<HTMLElement>('[data-range-value="clockColorOpacity"]');
  if (opInput) opInput.value = String(opacity);
  if (opOut) opOut.textContent = `${opacity}%`;
}

/* The preview uses the exact same ink-height normalization as the desktop
   window so switching fonts or numerals never jumps big or small here either. */
function refreshClockPreview(): void {
  if (active !== "clock") return;
  const plate = document.getElementById("dc-preview-plate");
  const digits = document.getElementById("dc-preview-digits");
  const meridiemEl = document.getElementById("dc-preview-meridiem");
  const dateEl = document.getElementById("dc-preview-date");
  const material = document.querySelector<HTMLElement>("[data-clock-material]");
  const topBtn = content.querySelector<HTMLButtonElement>("[data-clock-top]");
  const centerBtn = content.querySelector<HTMLButtonElement>("[data-clock-center]");
  if (!plate || !digits || !meridiemEl || !dateEl) return;

  const now = new Date();
  const time = formatClockTime(now, prefs.clockFormat24);
  const digitsText = toClockDigits(time.time, prefs.clockNumerals);
  const meridiem = !prefs.clockFormat24 ? time.meridiem : "";
  meridiemEl.textContent = meridiem;
  meridiemEl.hidden = meridiem.length === 0;

  dateEl.hidden = !prefs.clockDateShow;
  dateEl.textContent = prefs.clockDateShow
    ? toClockDigits(formatClockDate(now, "dddd, d MMMM"), prefs.clockNumerals)
    : "";

  const stretchPct = clampClockStretch(prefs.clockStretch);
  const scaleFactor = clampClockScale(prefs.clockFontScale) / 100;
  const stretchPlan = resolveClockStretch(prefs.clockFont, prefs.clockNumerals, stretchPct);
  const font = clockFont(prefs.clockFont);
  const family = stretchPlan.effectiveFamily;
  const metrics = measureClockInkMetrics(
    family,
    stretchPlan.effectiveWeight,
    font.stretch,
    prefs.clockNumerals,
    stretchPlan.effectiveTracking / 100,
  );

  plate.dataset.material = prefs.liquidGlass ? "glass" : "solid";
  plate.style.setProperty("--p-font", family);
  plate.style.setProperty("--p-weight", String(stretchPlan.effectiveWeight));
  plate.style.setProperty("--p-font-stretch", font.stretch);
  plate.style.setProperty("--p-tracking", `${stretchPlan.effectiveTracking / 100}em`);
  plate.style.setProperty("--p-color", prefs.clockColor);
  plate.style.setProperty("--p-tint-pct", `${clampClockOpacity(prefs.clockColorOpacity)}%`);

  const targetDigitH = 36 * scaleFactor;
  const plateW = plate.clientWidth || 220;
  const plateH = plate.clientHeight || 126;
  const dateH = dateEl.hidden ? 0 : dateEl.offsetHeight || 13;
  const availW = Math.max(40, plateW - 20 - (meridiem ? 18 : 0));
  const availH = Math.max(24, plateH - dateH - 12);

  digits.textContent = digitsText;
  const baseSize = (targetDigitH * stretchPlan.sizeFactor) / Math.max(metrics.inkHeightPerPx, 0.35);
  const maxByWidth = availW / Math.max(1, metrics.sampleWidthPerPx * stretchPlan.scaleX);
  const maxByHeight = availH / Math.max(0.35, metrics.inkHeightPerPx * stretchPlan.scaleY);
  const size = Math.max(12, Math.min(baseSize, maxByWidth, maxByHeight));
  const wrapH = Math.ceil(size * metrics.inkHeightPerPx * stretchPlan.scaleY + 6);
  plate.style.setProperty("--p-stretch-x", String(stretchPlan.scaleX));
  plate.style.setProperty("--p-stretch-y", String(stretchPlan.scaleY));
  plate.style.setProperty("--p-size", `${size}px`);
  plate.style.setProperty("--p-wrap-h", `${wrapH}px`);

  const materialName = prefs.liquidGlass ? "Liquid Glass" : "Solid Layer";
  if (material) material.textContent = materialName;
  if (topBtn) topBtn.hidden = prefs.clockAlign === "top-center" || prefs.clockAlign === "top";
  if (centerBtn) centerBtn.hidden = prefs.clockAlign === "center";
  plate.title = `${materialName} · ${font.label}`;
}

/* ── shortcut editor ──────────────────────────────────────────────── */

const keysOf = (chip: HTMLElement) => chip.closest<HTMLElement>("[data-hotkey]");

function paintHotkey(container: HTMLElement, key: HotkeyKey): void {
  container.innerHTML = hotkeyChipHTML(key);
}

function flashKeys(container: HTMLElement): void {
  container.classList.add("is-taken");
  window.setTimeout(() => container.classList.remove("is-taken"), 1400);
}

/* Null when the combination can be stored; otherwise why it cannot. */
function hotkeyProblem(key: HotkeyKey, value: string): "bare" | "taken" | null {
  const hotkey = parseHotkey(value);
  if (!hotkey) return "bare";
  if (!hotkey.ctrl && !hotkey.alt && !hotkey.shift && !hotkey.win) {
    if (hotkey.key.length === 1 || TYPING_KEYS.has(hotkey.key)) return "bare";
    if (!/^f\d{1,2}$/.test(hotkey.key)) return "bare";
  }
  const canonical = canonicalHotkey(value);
  const taken = (Object.keys(HOTKEY_DEFAULTS) as HotkeyKey[]).some(
    (other) => other !== key && canonicalHotkey(String(prefs[other])) === canonical,
  );
  return taken ? "taken" : null;
}

function hotkeyValue(hotkey: {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  win: boolean;
  key: string;
}): string {
  return canonicalHotkey(
    [
      hotkey.ctrl && "ctrl",
      hotkey.alt && "alt",
      hotkey.shift && "shift",
      hotkey.win && "win",
      hotkey.key,
    ]
      .filter(Boolean)
      .join("+"),
  );
}

let recording: { key: HotkeyKey; chip: HTMLButtonElement } | null = null;

function stopRecording(restore: boolean): void {
  if (!recording) return;
  const { key, chip } = recording;
  recording = null;
  chip.classList.remove("is-recording");
  const container = keysOf(chip);
  if (container) {
    container.classList.remove("is-armed");
    if (restore) paintHotkey(container, key);
  }
}

function startKeyRecording(chip: HTMLButtonElement, key: HotkeyKey): void {
  stopRecording(true);
  recording = { key, chip };
  chip.classList.add("is-recording");
  chip.textContent = "…";
  keysOf(chip)?.classList.add("is-armed");
}

/* Runs on the capture phase so a recorded key never also reaches the window
   handlers (Escape closing the panel, the nav shortcuts). */
function onRecordKeydown(event: KeyboardEvent): void {
  if (!recording) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.key === "Escape") {
    stopRecording(true);
    return;
  }
  if (event.key === "Delete" || event.key === "Backspace") {
    const { key } = recording;
    stopRecording(false);
    const container = document.querySelector<HTMLElement>(`[data-hotkey="${key}"]`);
    setPref(key, HOTKEY_DEFAULTS[key]);
    if (container) paintHotkey(container, key);
    return;
  }
  // Modifiers are edited on their own chips, so a held modifier is not a key.
  if (["Control", "Alt", "Shift", "Meta", "OS"].includes(event.key)) return;
  const pressed = keyFromEvent(event);
  if (!pressed) return;
  const { key, chip } = recording;
  const container = keysOf(chip);
  const current = parseHotkey(String(prefs[key] ?? ""));
  const value = hotkeyValue({
    ctrl: Boolean(current?.ctrl),
    alt: Boolean(current?.alt),
    shift: Boolean(current?.shift),
    win: Boolean(current?.win),
    key: pressed,
  });
  stopRecording(false);
  if (!container) return;
  if (hotkeyProblem(key, value)) {
    paintHotkey(container, key);
    flashKeys(container);
    return;
  }
  setPref(key, value);
  paintHotkey(container, key);
}

/* ── per-chip modifier menu ───────────────────────────────────────── */

let chipMenu: { el: HTMLElement; key: HotkeyKey; part: HotkeyModifier | null } | null = null;

function closeChipMenu(): void {
  if (!chipMenu) return;
  chipMenu.el.remove();
  chipMenu = null;
}

function openChipMenu(key: HotkeyKey, anchor: HTMLElement, part: HotkeyModifier | null): void {
  closeChipMenu();
  stopRecording(true);
  const hotkey = parseHotkey(String(prefs[key] ?? ""));
  const options = part
    ? [...HOTKEY_MODIFIERS]
    : HOTKEY_MODIFIERS.filter((modifier) => !hotkey?.[modifier]);
  if (!options.length) return;
  const items = options
    .map((modifier) => {
      const on = part === modifier;
      return `<button class="chip-item${on ? " is-on" : ""}" type="button" data-chip-mod="${modifier}">
        <span class="chip-item-label">${HOTKEY_MODIFIER_LABELS[modifier]}</span>
        <span class="chip-item-check" aria-hidden="true">
          <svg viewBox="0 0 12 12"><path d="M2.5 6.4 5 8.8 9.6 3.5"/></svg>
        </span>
      </button>`;
    })
    .join("");
  const remove = part
    ? `<button class="chip-item is-remove" type="button" data-chip-mod="">
        <span class="chip-item-label">Remove</span>
      </button>`
    : "";
  const el = document.createElement("div");
  el.className = "chip-pop";
  el.innerHTML = items + remove;
  win.appendChild(el);
  const rect = anchor.getBoundingClientRect();
  const box = el.getBoundingClientRect();
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - box.width - 8));
  let top = rect.bottom + 5;
  if (top + box.height > window.innerHeight - 8) top = rect.top - box.height - 5;
  el.style.left = `${left}px`;
  el.style.top = `${Math.max(8, top)}px`;
  chipMenu = { el, key, part };
}

function applyChipChoice(choice: HotkeyModifier | null): void {
  if (!chipMenu) return;
  const { key, part } = chipMenu;
  const hotkey = parseHotkey(String(prefs[key] ?? ""));
  const container = document.querySelector<HTMLElement>(`[data-hotkey="${key}"]`);
  closeChipMenu();
  if (!hotkey || !container) return;
  const next = { ...hotkey };
  if (!choice) {
    // "Remove": only the clicked modifier goes away.
    if (part) next[part] = false;
  } else if (!part) {
    next[choice] = true;
  } else if (choice === part) {
    next[part] = false;
  } else {
    // Swap this modifier for the picked one, leaving the others alone.
    next[part] = false;
    next[choice] = true;
  }
  const value = hotkeyValue(next);
  if (hotkeyProblem(key, value)) {
    flashKeys(container);
    return;
  }
  setPref(key, value);
  paintHotkey(container, key);
}

function groupHTML(group: Group): string {
  const label = group.label ? `<h2 class="group-label">${group.label}</h2>` : "";
  if (group.bare) return group.bare;
  const body = group.html
    ? `<div class="card">${group.html}</div>`
    : `<div class="card">${(group.rows ?? []).map(rowHTML).join("")}</div>`;
  const note = group.note ? `<p class="row-foot">${group.note}</p>` : "";
  return `<section class="group">${label}${body}${note}</section>`;
}

function placeThumb(seg: HTMLElement, immediate = false): void {
  const thumb = seg.querySelector<HTMLElement>(".seg-thumb");
  const on = seg.querySelector<HTMLElement>(".seg-btn.is-on");
  if (!thumb || !on) return;
  if (immediate) thumb.style.transition = "none";
  thumb.style.width = `${on.offsetWidth}px`;
  thumb.style.transform = `translateX(${on.offsetLeft - 2}px)`;
  if (immediate) {
    void thumb.offsetWidth;
    thumb.style.transition = "";
  }
}

function placeThumbs(immediate = false): void {
  content.querySelectorAll<HTMLElement>(".seg").forEach((seg) => placeThumb(seg, immediate));
}

function syncCustomGlowRows(): void {
  const show = prefs.aiGlow === "custom";
  content.querySelectorAll<HTMLElement>('[data-color^="customGlow"]').forEach((input) => {
    const row = input.closest<HTMLElement>(".row");
    if (row) row.hidden = !show;
  });
}

/* ── drawn dropdown ───────────────────────────────────────────────── */

type ActiveMenu = { wrap: HTMLElement; pop: HTMLElement; key: PrefKey };
let activeMenu: ActiveMenu | null = null;

function closeMenu(): void {
  if (!activeMenu) return;
  const { wrap, pop } = activeMenu;
  pop.remove();
  wrap.classList.remove("is-open");
  wrap.querySelector(".menu-btn")?.setAttribute("aria-expanded", "false");
  activeMenu = null;
}

function placeMenu(wrap: HTMLElement, pop: HTMLElement): void {
  const rect = wrap.getBoundingClientRect();
  const frame = win.getBoundingClientRect();
  const pad = 8;
  /* A row with badges spends 70px on them plus 12px on the check mark. At the
     old 196px floor that left ~110px for the name, so every long model name
     ended in an ellipsis. */
  const minWidth = pop.querySelector(".menu-item-badges .menu-badge") ? 256 : 196;
  const width = Math.max(rect.width, minWidth);
  const height = pop.offsetHeight || 12;
  const left = Math.min(Math.max(pad, rect.right - width), frame.width - width - pad);
  let top = rect.bottom + 6;
  if (top + height > frame.height - pad) top = Math.max(pad, rect.top - height - 6);
  pop.style.left = `${left + frame.left}px`;
  pop.style.top = `${top + frame.top}px`;
  pop.style.width = `${width}px`;
}

function modelMenuItems(provider: string): string {
  return modelOptions(provider)
    .map((option, index) => menuItemHTML(option, index === 0))
    .join("");
}

function syncApiCopy(provider: string): void {
  const desc = content.querySelector<HTMLElement>('[data-desc="aiApiKey"]');
  const input = content.querySelector<HTMLInputElement>('[data-input="aiApiKey"]');
  if (desc) desc.textContent = apiKeyHelp(provider);
  if (input) input.placeholder = apiKeyPlaceholder(provider);
}

function updateModelCopy(provider: string): void {
  const desc = content.querySelector<HTMLElement>('[data-desc="aiModel"]');
  if (desc) desc.textContent = modelSummary(provider);
}

function modelSummary(provider: string): string {
  const list = modelOptions(provider);
  if (!list.length) return "No models for this provider yet.";
  const best = list[0];
  // One short line: how many models there are, and the one the list opens on.
  // Free rows already carry a badge, so repeating one here only added noise.
  return `${list.length} models · ${best.label}`;
}

function resetAiTestStatus(): void {
  const status = content.querySelector<HTMLElement>("[data-ai-test-status]");
  if (!status) return;
  status.className = "row-desc ai-test-status";
  status.textContent = "Send one small prompt to confirm this model really answers.";
}

async function testAiModel(button: HTMLElement): Promise<void> {
  const status = content.querySelector<HTMLElement>("[data-ai-test-status]");
  const provider = normalizeProviderId(prefs.aiProvider);
  const model = prefs.aiModel;
  const apiKey = prefs.aiApiKey;
  const label = providerLabel(provider);
  const setStatus = (text: string, cls = ""): void => {
    if (!status) return;
    status.textContent = text;
    status.className = `row-desc ai-test-status ${cls}`.trim();
  };

  if (!apiKey && !isLocalProvider(provider)) {
    setStatus("Fill in the API key below, then test again.", "is-bad");
    return;
  }

  const ask = (useModel: string): Promise<unknown> =>
    isTauri
      ? invoke("ask_ai", {
          provider,
          apiKey,
          model: useModel,
          prompt: "Reply with exactly one word: OK",
          endpoint: prefs.aiEndpoint,
        })
      : new Promise((resolve) => setTimeout(resolve, 650));

  const transientOf = (error: unknown): boolean =>
    /(503|429|UNAVAILABLE|overloaded|high demand|timed? ?out|econnreset)/i.test(String(error || ""));

  button.setAttribute("disabled", "true");
  button.classList.add("is-busy");
  setStatus(`Menguji ${label} · ${model}…`, "is-busy");
  const started = performance.now();
  try {
    // A 503 from Gemini is a spike, not a broken key, so the test rides it out
    // instead of reporting a failure the user cannot act on.
    for (let attempt = 0; ; attempt++) {
      try {
        await ask(model);
        break;
      } catch (error) {
        if (!transientOf(error) || attempt >= 2) throw error;
        setStatus(`Model is busy, retrying (${attempt + 1}/2)…`, "is-busy");
        await new Promise((resolve) => setTimeout(resolve, 700 * (attempt + 1)));
        setStatus(`Menguji ${label} · ${model}…`, "is-busy");
      }
    }
    const ms = Math.round(performance.now() - started);
    setStatus(`✓ ${model} answered (${ms} ms). This model is ready to use.`, "is-ok");
  } catch (error) {
    const raw = String(error || "");
    // The Rust side already lifts the provider's own sentence out of its JSON
    // envelope; this only guards against a proxy or an older build leaking it.
    const clean = raw
      .replace(/^.*?API error \([^)]*\):\s*/, "")
      .replace(/\s+/g, " ")
      .trim();
    const short = clean.length > 160 ? `${clean.slice(0, 160)}…` : clean;
    if (!transientOf(raw)) {
      if (/(api key|unauthorized|401|403|invalid.*key|permission)/i.test(raw)) {
        setStatus(`✗ ${label} rejected the API key. Make sure the key belongs to a ${label} account.`, "is-bad");
      } else {
        setStatus(`✗ ${short || "The model did not answer."}`, "is-bad");
      }
      return;
    }

    /* The model is saturated, but a sibling free model often is not. Walking
       them here turns "is everything busy?" into an answer: this names the one that
       still works, so the user can just pick it. */
    const alternates = (AI_FALLBACK_MODELS[provider] ?? [])
      .filter((entry) => entry.value !== model && isFreeModel(provider, entry.value))
      .slice(0, 3);
    for (const alt of alternates) {
      setStatus(`Model is full, trying ${alt.label}…`, "is-busy");
      try {
        await ask(alt.value);
        const ms = Math.round(performance.now() - started);
        setStatus(
          `✓ ${model} is full (503), but ${alt.label} answered (${ms} ms). Switch to ${alt.label} above.`,
          "is-ok",
        );
        return;
      } catch {
        /* try the next one */
      }
    }
    setStatus(
      `✗ ${label} is refusing requests (503 — model full), including ${alternates.length} other free models. That comes from the provider, not from your API key. Try again later.`,
      "is-bad",
    );
  } finally {
    button.removeAttribute("disabled");
    button.classList.remove("is-busy");
  }
}

/* Redraw only the pieces the catalogue changes. The pane itself stays put, so
   the scroll position, the switch states, and the open menu never blink. */
function refreshAiPane(): void {
  if (active !== "ai") return;
  const provider = normalizeProviderId(prefs.aiProvider);
  const list = modelOptions(provider);
  const wrap = content.querySelector<HTMLElement>('.menu[data-menu="aiModel"]');
  if (wrap && list.length) {
    let current = list.find((option) => option.value === prefs.aiModel);
    if (!current) {
      current = list[0];
      setPref("aiModel", current.value);
    }
    wrap.dataset.value = current.value;
    const label = wrap.querySelector<HTMLElement>(".menu-label");
    if (label) label.textContent = current.label;
    setTriggerBadge(wrap, current.free);
    const template = wrap.querySelector<HTMLTemplateElement>(".menu-template");
    if (template) template.innerHTML = modelMenuItems(provider);
  }
  const providerWrap = content.querySelector<HTMLElement>('.menu[data-menu="aiProvider"]');
  if (providerWrap) {
    providerWrap.dataset.value = provider;
    const label = providerWrap.querySelector<HTMLElement>(".menu-label");
    if (label) label.textContent = providerLabel(provider);
  }
  const endpoint = content.querySelector<HTMLInputElement>('[data-input="aiEndpoint"]');
  if (endpoint) endpoint.value = prefs.aiEndpoint;
  updateModelCopy(provider);
  syncApiCopy(provider);
}

/* Changing the provider must not redraw the pane: only the model menu, the
   endpoint, the API-key copy and the placeholder follow along. */
function syncProvider(provider: string): void {
  const id = normalizeProviderId(provider);
  const list = modelOptions(id);
  const first = list[0];
  if (first) {
    setPref("aiModel", first.value);
    const wrap = content.querySelector<HTMLElement>('.menu[data-menu="aiModel"]');
    if (wrap) {
      wrap.dataset.value = first.value;
      const label = wrap.querySelector<HTMLElement>(".menu-label");
      if (label) label.textContent = first.label;
      setTriggerBadge(wrap, first.free);
      const template = wrap.querySelector<HTMLTemplateElement>(".menu-template");
      if (template) template.innerHTML = modelMenuItems(id);
    }
  }
  const endpoint = providerMeta(id)?.endpoint ?? "";
  if (endpoint) {
    setPref("aiEndpoint", endpoint);
    const input = content.querySelector<HTMLInputElement>('[data-input="aiEndpoint"]');
    if (input) input.value = endpoint;
  }
  updateModelCopy(id);
  syncApiCopy(id);
  resetAiTestStatus();
}

function chooseMenuItem(item: HTMLElement): void {
  if (!activeMenu) return;
  const { wrap, pop, key } = activeMenu;
  const value = item.dataset.value ?? "";
  if (!value) return;
  setPref(key, value as Prefs[PrefKey]);
  wrap.dataset.value = value;
  const label = wrap.querySelector<HTMLElement>(".menu-label");
  const picked = item.querySelector(".menu-item-label")?.textContent ?? "";
  if (label) label.textContent = picked;
  if (key === "aiModel") {
    const free = modelOptions(normalizeProviderId(prefs.aiProvider)).find((model) => model.value === value)?.free;
    setTriggerBadge(wrap, free);
    resetAiTestStatus();
  }
  pop.querySelectorAll<HTMLElement>(".menu-item").forEach((node) => {
    const on = node === item;
    node.classList.toggle("is-on", on);
    node.setAttribute("aria-selected", String(on));
  });
  if (key === "aiProvider") syncProvider(value);
  closeMenu();
}

function openMenu(wrap: HTMLElement): void {
  closeMenu();
  const key = wrap.dataset.menu as PrefKey | undefined;
  const template = wrap.querySelector<HTMLTemplateElement>(".menu-template");
  if (!key || !template) return;
  const pop = document.createElement("div");
  pop.className = "menu-pop";
  pop.setAttribute("role", "listbox");
  pop.innerHTML = template.innerHTML;

  /* The list is its own scroll container. When the search field lived inside
     the scrolling card, the scrollbar track ran alongside it — straight over
     the input — which read as a glitch. */
  const list = document.createElement("div");
  list.className = "menu-list";
  Array.from(pop.children).forEach((node) => list.appendChild(node));
  pop.appendChild(list);

  const value = wrap.dataset.value;
  const items = Array.from(pop.querySelectorAll<HTMLElement>(".menu-item"));
  items.forEach((node) => {
    const on = node.dataset.value === value;
    node.classList.toggle("is-on", on);
    node.setAttribute("aria-selected", String(on));
  });

  /* Long catalogues (OpenRouter, Vercel, DeepInfra) need a way in. The field
     is part of the popup, not the page, so it never moves the form around. */
  if (items.length > 12) {
    pop.classList.add("has-search");
    const search = document.createElement("input");
    search.className = "menu-search";
    search.type = "search";
    search.placeholder = `Search ${items.length} items…`;
    search.spellcheck = false;
    search.autocomplete = "off";
    search.setAttribute("aria-label", "Search list");
    pop.prepend(search);
    const filter = (): void => {
      const term = search.value.trim().toLowerCase();
      items.forEach((node) => {
        node.hidden = Boolean(term) && !(node.dataset.search ?? "").includes(term);
      });
    };
    search.addEventListener("input", filter);
    search.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      const first = items.find((node) => !node.hidden);
      if (first) {
        event.preventDefault();
        chooseMenuItem(first);
      }
    });
  }

  pop.addEventListener("click", (event) => {
    const item = (event.target as Element | null)?.closest<HTMLElement>(".menu-item");
    if (item) chooseMenuItem(item);
  });
  win.appendChild(pop);
  wrap.classList.add("is-open");
  wrap.querySelector(".menu-btn")?.setAttribute("aria-expanded", "true");
  activeMenu = { wrap, pop, key };
  placeMenu(wrap, pop);
  pop.querySelector<HTMLElement>(".menu-item.is-on")?.scrollIntoView({ block: "nearest" });
  pop.querySelector<HTMLInputElement>(".menu-search")?.focus({ preventScroll: true });
}

/* ── previews ─────────────────────────────────────────────────────── */

/* The character is drawn by the same code the notch uses, so a tile cannot
   disagree with the real thing. Each tile mounts a still bot on its canvas in
   `paintBotTiles`, which runs once the pane is in the document. */
let botTileViews: BotView[] = [];

function botShapeTiles(): string {
  return Object.entries(SHAPES)
    .map(([shape, { label }]) => {
      const on = prefs.botShape === shape;
      return `<button class="bot-tile${on ? " is-on" : ""}" type="button"
        data-bot-shape="${shape}" aria-pressed="${on}" data-bot-name="${label}">
        <canvas class="bot-tile-canvas" width="34" height="34" aria-hidden="true"></canvas>
        <span class="bot-tile-name">${label}</span>
      </button>`;
    })
    .join("");
}

function botColorSwatches(): string {
  return Object.entries(COLORS)
    .map(([color, { label, body }]) => {
      const on = prefs.botColor === color;
      return `<button class="bot-swatch${on ? " is-on" : ""}" type="button"
        data-bot-color="${color}" aria-pressed="${on}" data-bot-name="${label}">
        <span class="bot-swatch-dot" style="background:${body}" aria-hidden="true"></span>
        <span class="bot-swatch-name">${label}</span>
      </button>`;
    })
    .join("");
}

function paintBotTiles(): void {
  for (const view of botTileViews) view.destroy();
  botTileViews = [];
  for (const canvas of content.querySelectorAll<HTMLCanvasElement>(".bot-tile-canvas")) {
    const shape = canvas.closest<HTMLElement>("[data-bot-shape]")?.dataset.botShape;
    if (!shape) continue;
    botTileViews.push(
      mountBot(canvas, {
        size: 34,
        shape: shape as BotShape,
        color: prefs.botColor,
        form: "listening",
      }),
    );
  }
}

function styleCard(value: "classic" | "floating", label: string): string {
  const on = prefs.notchStyle === value;
  return `<button class="style-card${on ? " is-on" : ""}" type="button"
    data-style="${value}" aria-pressed="${on}" data-style-name="${label}">
    <span class="style-preview" aria-hidden="true"><span class="style-notch"></span></span>
    <span class="style-name">${label}</span>
    <span class="style-check" aria-hidden="true">
      <svg viewBox="0 0 12 12"><path d="M2.5 6.4 5 8.8 9.6 3.5"/></svg>
    </span>
  </button>`;
}

function aboutHero(): string {
  return `<section class="about">
    <img class="about-icon" src="/piko-logo.png" alt="" width="82" height="82" />
    <h2 class="about-name">Piko</h2>
    <p class="about-version">Version 0.1.0</p>
    <p class="about-tagline">Music, lyrics, and everyday tools in one place.</p>
  </section>`;
}

/* A small release-notes sheet. It floats above the pane so the About card
   stays put, and it can be dismissed or reopened any time from the button. */
let whatsNewOverlay: HTMLElement | null = null;
let whatsNewTimer = 0;

function closeWhatsNew(): void {
  if (!whatsNewOverlay) return;
  const overlay = whatsNewOverlay;
  whatsNewOverlay = null;
  overlay.classList.remove("is-open");
  overlay.classList.add("is-closing");
  window.clearTimeout(whatsNewTimer);
  whatsNewTimer = window.setTimeout(() => overlay.remove(), 190);
}

function openWhatsNew(): void {
  if (whatsNewOverlay) return;
  window.clearTimeout(whatsNewTimer);
  document.querySelectorAll(".wn-overlay.is-closing").forEach((node) => node.remove());
  const overlay = document.createElement("div");
  overlay.className = "wn-overlay";
  overlay.innerHTML = `
    <div class="wn-sheet" role="dialog" aria-modal="true" aria-labelledby="wn-title">
      <div class="wn-head">
        <div>
          <h2 id="wn-title">What's New</h2>
          <p class="wn-version">Piko 0.1.0</p>
        </div>
        <button class="wn-close" type="button" data-wn-close aria-label="Close">${icon("close")}</button>
      </div>
      <div class="wn-body">
        <section class="wn-section">
          <h3>Added</h3>
          <ul class="wn-list">
            <li>Ask Piko — an assistant with slash commands, screen read and a saved chat history.</li>
            <li>A Skills &amp; MCP hub that installs skills and servers from live registries.</li>
            <li>Notch pages for music, shelf, timer, calendar, to-dos and wallet.</li>
          </ul>
        </section>
        <section class="wn-section">
          <h3>Improved</h3>
          <ul class="wn-list">
            <li>Synced lyrics from LRCLIB with follow-along highlighting.</li>
            <li>Settings previews update as you change them, without reloading the pane.</li>
          </ul>
        </section>
        <section class="wn-section">
          <h3>Fixed</h3>
          <ul class="wn-list">
            <li>Loading rows no longer jump in a narrow window or reappear over cached data.</li>
          </ul>
        </section>
      </div>
      <div class="wn-foot">Thanks for using Piko.</div>
    </div>`;
  overlay.addEventListener("click", (event) => {
    const target = event.target as Element | null;
    if (!target) return;
    if (target === overlay || target.closest("[data-wn-close]")) closeWhatsNew();
  });
  // Scoped to the main column so the sidebar stays usable and the sheet never
  // dims or covers the left panel.
  (content.parentElement ?? document.body).appendChild(overlay);
  whatsNewOverlay = overlay;
  requestAnimationFrame(() => overlay.classList.add("is-open"));
}

/* ── shell ────────────────────────────────────────────────────────── */

const win = document.getElementById("win") as HTMLElement;
const nav = document.getElementById("nav") as HTMLElement;
const content = document.getElementById("content") as HTMLElement;
const title = document.getElementById("title") as HTMLElement;
const close = document.getElementById("win-close") as HTMLButtonElement;
const minimize = document.getElementById("win-min") as HTMLButtonElement;
const historyBack = document.getElementById("hist-back") as HTMLButtonElement;
const historyForward = document.getElementById("hist-forward") as HTMLButtonElement;

function renderNav(): void {
  // The sliding highlight is rebuilt with the rows: writing innerHTML over the
  // nav used to delete it, so the blue sheet never appeared at all.
  nav.innerHTML = `<span class="nav-thumb" aria-hidden="true"></span>`;
  nav.innerHTML += PANES.map((pane) => {
      const row = `<button class="nav-row" type="button"
        data-pane="${pane.id}">
        <span class="nav-icon" style="--tint:${pane.tint}">${icon(pane.glyph)}</span>
        <span class="nav-label">${pane.title}</span>
      </button>`;
      // About is its own group at the foot of the sidebar, the way System
      // Settings keeps it apart from the feature panes.
      return pane.id === "about" ? `<span class="nav-sep" aria-hidden="true"></span>${row}` : row;
    }).join("");
}

/* The blue selection is one element that slides between rows, so switching
   panes reads as a single move instead of two rows blinking. It is measured
   from the row itself, which keeps it right after a search filter or a scroll. */
function syncNav(): void {
  let target: HTMLElement | null = null;
  nav.querySelectorAll<HTMLElement>(".nav-row").forEach((row) => {
    const on = row.dataset.pane === active;
    row.classList.toggle("is-on", on);
    row.setAttribute("aria-current", on ? "page" : "false");
    if (on && !row.hidden) target = row;
  });
  const thumb = nav.querySelector<HTMLElement>(".nav-thumb");
  if (!thumb) return;
  if (!target) {
    thumb.style.opacity = "0";
    return;
  }
  const row = target as HTMLElement;
  thumb.style.opacity = "1";
  thumb.style.height = `${row.offsetHeight}px`;
  thumb.style.transform = `translateY(${row.offsetTop}px)`;
}

let unmountSwitches: (() => void) | null = null;
let marketplaceRoot: HTMLElement | null = null;

function renderPane(animate = true): void {
  closeMenu();
  closeWhatsNew();
  // Unmount marketplace if leaving skills-mcp pane
  if (marketplaceRoot) {
    unmountMarketplace();
    marketplaceRoot = null;
  }

  const pane = PANES.find((entry) => entry.id === active) ?? PANES[0];
  title.textContent = pane.title;
  document.title = `${pane.title} — Piko Settings`;
  unmountSwitches?.();
  unmountSwitches = null;

  const prevScroll = content.scrollTop;
  content.querySelectorAll<HTMLElement>(".pane.is-leaving").forEach((el) => el.remove());
  const prevPane = animate ? content.querySelector<HTMLElement>(".pane") : null;
  if (prevPane) {
    prevPane.classList.remove("is-static");
    prevPane.classList.add("is-leaving");
    if (prevScroll > 0) prevPane.style.transform = `translateY(${-prevScroll}px)`;
    const drop = (): void => prevPane.remove();
    prevPane.addEventListener("animationend", drop, { once: true });
    window.setTimeout(drop, 220);
  } else {
    content.innerHTML = "";
  }

  const nextPane = document.createElement("div");
  nextPane.className = animate ? "pane" : "pane is-static";
  nextPane.innerHTML = pane.build().map(groupHTML).join("");
  content.appendChild(nextPane);

  unmountSwitches = mountSwitches(content, {
    get: (key) => Boolean(prefs[key as BoolKey]),
    set: (key, value) => setPref(key as BoolKey, value),
  });
  content.scrollTop = 0;
  syncCustomGlowRows();
  placeThumbs(true);
  paintBotTiles();
  requestAnimationFrame(() => placeThumbs(true));
  // The catalogue is stale-cached, so opening the pane is what refreshes it.
  if (active === "ai") void loadCatalog();

  if (active === "clock") {
    refreshClockPreview();
  }

  // Mount marketplace if entering skills-mcp pane
  if (active === "skills-mcp") {
    marketplaceRoot = content.querySelector<HTMLElement>("#mk-marketplace-root");
    if (marketplaceRoot) {
      mountMarketplace(marketplaceRoot);
    }
  }
}

function setPane(id: string, record = true): void {
  if (id === active) {
    syncNav();
    return;
  }
  if (record) {
    paneHistory.splice(paneHistoryAt + 1);
    paneHistory.push(id);
    paneHistoryAt = paneHistory.length - 1;
  }
  active = id;
  syncNav();
  renderPane();
  // Thumbnails measure real geometry, so they are re-placed once the new
  // pane's layout has settled.
  requestAnimationFrame(() => placeThumbs(true));
  syncHistoryButtons();
}

function syncHistoryButtons(): void {
  historyBack.disabled = paneHistoryAt <= 0;
  historyForward.disabled = paneHistoryAt >= paneHistory.length - 1;
}

function stepHistory(delta: number): void {
  const next = paneHistoryAt + delta;
  if (next < 0 || next >= paneHistory.length) return;
  paneHistoryAt = next;
  setPane(paneHistory[next], false);
}

/* ── preferences ──────────────────────────────────────────────────── */

function setPref(key: PrefKey, value: Prefs[PrefKey]): void {
  // The clock writes its own geometry into the same store while it is being
  // dragged. Re-reading first means flipping a switch here can never undo a
  // move on the desktop.
  const next: Prefs = { ...readPrefs(), [key]: value } as Prefs;
  prefs = next;
  writePrefs(prefs);
  if (key === "desktopClock") syncDesktopClockWindow(Boolean(value));
  if (key === "clockColor") paintClockColor(String(value));
  if (active === "clock") refreshClockPreview();
}

/// The window itself is native: only Rust can build a transparent desktop
/// window. Settings owns the switch, so it asks for the window here; the clock
/// page owns everything inside it.
function syncDesktopClockWindow(enabled: boolean): void {
  if (!isTauri) return;
  const command = enabled ? "desktop_clock_open" : "desktop_clock_close";
  void invoke(command, enabled ? { edit: false } : undefined).catch((error) => {
    console.error("Piko: desktop clock window failed", error);
    if (!enabled) return;
    // A switch that cannot build the window must not stay on: reading "on"
    // while nothing sits on the desktop is the one state nobody can debug.
    prefs = { ...readPrefs(), desktopClock: false };
    writePrefs(prefs);
    if (active === "clock") reRenderKeepingScroll();
  });
}

function changeStep(element: HTMLElement, direction: number): void {
  const key = element.dataset.step as NumKey | undefined;
  if (!key) return;
  const value = element.querySelector<HTMLElement>(".step-value");
  const min = Number(element.dataset.min ?? 0);
  const max = Number(element.dataset.max ?? 100);
  const by = Number(element.dataset.by ?? 1);
  const suffix = element.dataset.suffix ?? "";
  const current = Number(prefs[key]);
  const next = Math.max(min, Math.min(max, current + direction * by));
  if (next === current) return;
  setPref(key, next);
  if (value) value.textContent = `${next}${suffix}`;
  placeThumbs();
}


function reRenderKeepingScroll(): void {
  const top = content.scrollTop;
  renderPane(false);
  content.scrollTop = top;
}

function bindContent(): void {
  document.addEventListener("keydown", onRecordKeydown, true);
  win.addEventListener("click", (event) => {
    const item = (event.target as Element | null)?.closest<HTMLElement>("[data-chip-mod]");
    if (!item) return;
    const choice = item.dataset.chipMod as HotkeyModifier | undefined;
    applyChipChoice(choice ?? null);
  });
  // A fixed-position menu would drift away from its chip.
  content.addEventListener("scroll", closeChipMenu, { passive: true });
  window.addEventListener("resize", closeChipMenu);
  // Losing focus mid-recording would otherwise leave the row stuck on
  // "Press keys…" with nothing listening.
  window.addEventListener("blur", () => stopRecording(true));

  content.addEventListener("click", (event) => {
    const target = event.target as Element | null;
    if (!target) return;

    if (chipMenu && !chipMenu.el.contains(target)) closeChipMenu();

    const modifierChip = target.closest<HTMLButtonElement>("[data-hotkey-part]");
    if (modifierChip) {
      const container = keysOf(modifierChip);
      const key = container?.dataset.hotkey as HotkeyKey | undefined;
      if (!key) return;
      const part = modifierChip.dataset.hotkeyPart as "key" | HotkeyModifier;
      if (part === "key") {
        startKeyRecording(modifierChip, key);
        return;
      }
      openChipMenu(key, modifierChip, part);
      return;
    }

    const addChip = target.closest<HTMLElement>("[data-hotkey-add]");
    if (addChip) {
      const key = keysOf(addChip)?.dataset.hotkey as HotkeyKey | undefined;
      if (key) openChipMenu(key, addChip, null);
      return;
    }

    // A click anywhere else ends a recording that was never finished.
    stopRecording(true);

    const testButton = target.closest<HTMLElement>("[data-ai-test]");
    if (testButton) {
      void testAiModel(testButton);
      return;
    }

    const menuButton = target.closest<HTMLElement>(".menu-btn");
    if (menuButton) {
      const wrap = menuButton.closest<HTMLElement>(".menu");
      if (wrap) {
        if (activeMenu?.wrap === wrap) closeMenu();
        else openMenu(wrap);
      }
      return;
    }

    const segButton = target.closest<HTMLElement>(".seg-btn");
    if (segButton) {
      const seg = segButton.closest<HTMLElement>(".seg");
      const key = seg?.dataset.seg as PrefKey | undefined;
      if (!seg || !key) return;
      const value = segButton.dataset.segValue ?? "";
      seg.querySelectorAll<HTMLElement>(".seg-btn").forEach((button) => {
        const on = button === segButton;
        button.classList.toggle("is-on", on);
        button.setAttribute("aria-selected", String(on));
      });
      const cast = value === "true" ? true : value === "false" ? false : value;
      setPref(key, cast as Prefs[PrefKey]);
      placeThumb(seg);
      if (key === "aiGlow") {
        syncCustomGlowRows();
        return;
      }
      if (key === "clockAlign") {
        prefs = { ...prefs, clockOffsetX: 0, clockOffsetY: 0 };
        writePrefs(prefs);
        refreshClockPreview();
        return;
      }
      // This seg owns rows that only exist for one value: the week starts on
      // a different day.
      if (key === "weekStart") {
        reRenderKeepingScroll();
        return;
      }
      return;
    }

    const clockFontTile = target.closest<HTMLElement>("[data-clock-font]");
    if (clockFontTile) {
      const id = clockFontTile.dataset.clockFont as ClockFontId;
      const stretchVisibilityChanged =
        clockFontSupportsStretch(prefs.clockFont, prefs.clockNumerals) !==
        clockFontSupportsStretch(id, prefs.clockNumerals);
      setPref("clockFont", id);
      if (stretchVisibilityChanged) {
        reRenderKeepingScroll();
        return;
      }
      content.querySelectorAll<HTMLElement>("[data-clock-font]").forEach((tile) => {
        const on = tile.dataset.clockFont === id;
        tile.classList.toggle("is-on", on);
        tile.setAttribute("aria-pressed", String(on));
      });
      refreshClockPreview();
      return;
    }

    const clockNumeralTile = target.closest<HTMLElement>("[data-clock-numerals]");
    if (clockNumeralTile) {
      const id = clockNumeralTile.dataset.clockNumerals as ClockNumeralId;
      const stretchVisibilityChanged =
        clockFontSupportsStretch(prefs.clockFont, prefs.clockNumerals) !==
        clockFontSupportsStretch(prefs.clockFont, id);
      setPref("clockNumerals", id);
      if (stretchVisibilityChanged) {
        reRenderKeepingScroll();
        return;
      }
      content.querySelectorAll<HTMLElement>("[data-clock-numerals]").forEach((tile) => {
        const on = tile.dataset.clockNumerals === id;
        tile.classList.toggle("is-on", on);
        tile.setAttribute("aria-pressed", String(on));
      });
      refreshClockPreview();
      return;
    }

    const clockClear = target.closest<HTMLElement>("[data-clock-clear]");
    if (clockClear) {
      setPref("clockColorOpacity", 0);
      paintClockColor(prefs.clockColor);
      refreshClockPreview();
      return;
    }

    const clockSwatch = target.closest<HTMLElement>("[data-clock-swatch]");
    if (clockSwatch?.dataset.clockSwatch) {
      const hex = clockSwatch.dataset.clockSwatch;
      setPref("clockColor", hex);
      if (clampClockOpacity(prefs.clockColorOpacity) === 0) {
        setPref("clockColorOpacity", 38);
      }
      paintClockColor(hex);
      refreshClockPreview();
      return;
    }

    const clockTop = target.closest<HTMLElement>("[data-clock-top]");
    if (clockTop) {
      prefs = {
        ...readPrefs(),
        clockAlign: "top-center",
        clockOffsetX: 0,
        clockOffsetY: 0,
      };
      writePrefs(prefs);
      reRenderKeepingScroll();
      return;
    }

    const clockCenter = target.closest<HTMLElement>("[data-clock-center]");
    if (clockCenter) {
      prefs = {
        ...readPrefs(),
        clockAlign: "center",
        clockOffsetX: 0,
        clockOffsetY: 0,
      };
      writePrefs(prefs);
      reRenderKeepingScroll();
      return;
    }

    const clockEdit = target.closest<HTMLElement>("[data-clock-edit]");
    if (clockEdit) {
      if (!prefs.desktopClock) setPref("desktopClock", true);
      if (prefs.clockLocked) {
        setPref("clockLocked", false);
        const scrollTop = content.scrollTop;
        renderPane(false);
        content.scrollTop = scrollTop;
      }
      if (isTauri) {
        void invoke("desktop_clock_edit").catch((error) => {
          console.error("Piko: desktop clock edit failed", error);
        });
      }
      return;
    }

    const paneJump = target.closest<HTMLElement>("[data-pane-jump]");
    if (paneJump?.dataset.paneJump) {
      setPane(paneJump.dataset.paneJump);
      return;
    }

    const stepButton = target.closest<HTMLElement>(".step-btn");
    if (stepButton) {
      const step = stepButton.closest<HTMLElement>(".step");
      if (step) changeStep(step, Number(stepButton.dataset.stepDir ?? 1));
      return;
    }

    const botShape = target.closest<HTMLElement>("[data-bot-shape]");
    if (botShape) {
      const value = botShape.dataset.botShape as Prefs["botShape"];
      setPref("botShape", value);
      content.querySelectorAll<HTMLElement>("[data-bot-shape]").forEach((tile) => {
        const on = tile.dataset.botShape === value;
        tile.classList.toggle("is-on", on);
        tile.setAttribute("aria-pressed", String(on));
      });
      return;
    }

    const botColor = target.closest<HTMLElement>("[data-bot-color]");
    if (botColor) {
      const value = botColor.dataset.botColor as Prefs["botColor"];
      if (value === prefs.botColor) return;
      setPref("botColor", value);
      content.querySelectorAll<HTMLElement>("[data-bot-color]").forEach((dot) => {
        const on = dot.dataset.botColor === value;
        dot.classList.toggle("is-on", on);
        dot.setAttribute("aria-pressed", String(on));
      });
      // The shape tiles wear the colour too, so every preview moves together.
      paintBotTiles();
      return;
    }

    const style = target.closest<HTMLElement>("[data-style]");
    if (style) {
      const value = style.dataset.style as "classic" | "floating";
      setPref("notchStyle", value);
      content.querySelectorAll<HTMLElement>("[data-style]").forEach((card) => {
        const on = card.dataset.style === value;
        card.classList.toggle("is-on", on);
        card.setAttribute("aria-pressed", String(on));
      });
      return;
    }

    const whatsNew = target.closest<HTMLElement>("[data-whats-new]");
    if (whatsNew) {
      openWhatsNew();
      return;
    }
  });

  content.addEventListener("change", (event) => {
    const targetEl = event.target as Element | null;
    if (!targetEl) return;

    const skillToggle = targetEl.closest<HTMLInputElement>("[data-skill-toggle]");
    if (skillToggle) {
      const id = skillToggle.dataset.skillToggle;
      const checked = skillToggle.checked;
      const next = (prefs.skills || []).map((s) => (s.id === id ? { ...s, enabled: checked } : s));
      setPref("skills", next);
      return;
    }

    const mcpToggle = targetEl.closest<HTMLInputElement>("[data-mcp-toggle]");
    if (mcpToggle) {
      const id = mcpToggle.dataset.mcpToggle;
      const checked = mcpToggle.checked;
      const next = (prefs.mcpServers || []).map((m) => (m.id === id ? { ...m, enabled: checked } : m));
      setPref("mcpServers", next);
      return;
    }

    const fileInput = event.target as HTMLInputElement | null;
    if (fileInput && fileInput.id === "settings-sk-file-input") {
      const file = fileInput.files?.[0];
      if (file) {
        void file.text().then((text) => {
          let name = file.name.replace(/\.[^/.]+$/, "");
          let desc = "User-uploaded skill";
          let body = text;
          let author = "User";
          let category = "Custom";
          try {
            if (file.name.endsWith(".json")) {
              const parsed = JSON.parse(text) as Record<string, unknown>;
              if (parsed.name) name = String(parsed.name);
              if (parsed.description) desc = String(parsed.description);
              if (parsed.content || parsed.prompt || parsed.instructions) {
                body = String(parsed.content || parsed.prompt || parsed.instructions);
              }
              if (parsed.author) author = String(parsed.author);
              if (parsed.category) category = String(parsed.category);
            }
          } catch {
            // Keep default body
          }
          const newSkill: SkillItem = {
            id: `user-skill-${Date.now()}`,
            name,
            description: desc,
            content: body,
            enabled: true,
            author,
            category,
            isBuiltin: false,
          };
          setPref("skills", [...(prefs.skills || []), newSkill]);
          reRenderKeepingScroll();
        });
      }
      return;
    }
    const select = (event.target as Element | null)?.closest<HTMLSelectElement>("[data-pick]");
    const key = select?.dataset.pick as PrefKey | undefined;
    if (!select || !key) return;
    setPref(key, select.value as Prefs[PrefKey]);
  });

  content.addEventListener("input", (event) => {
    const range = (event.target as Element | null)?.closest<HTMLInputElement>("[data-range]");
    if (range) {
      const key = range.dataset.range as NumKey | undefined;
      if (!key) return;
      const value = Number(range.value);
      setPref(key, value);
      const out = content.querySelector<HTMLElement>(`[data-range-value="${key}"]`);
      if (out) out.textContent = rangeValueText(key, value, range.dataset.suffix);
      if (key === "clockColorOpacity") paintClockColor(prefs.clockColor);
      return;
    }

    const clockPicker = (event.target as Element | null)?.closest<HTMLInputElement>(
      "[data-clock-color-picker]",
    );
    if (clockPicker) {
      setPref("clockColor", clockPicker.value);
      if (clampClockOpacity(prefs.clockColorOpacity) === 0) {
        setPref("clockColorOpacity", 38);
      }
      paintClockColor(clockPicker.value);
      return;
    }

    const picker = (event.target as Element | null)?.closest<HTMLInputElement>("[data-color]");
    const pickKey = picker?.dataset.color as PrefKey | undefined;
    if (picker && pickKey) {
      setPref(pickKey, picker.value as Prefs[PrefKey]);
      // The well reads its fill from --well, so it follows the picker while the
      // user drags instead of waiting for the next repaint.
      const well = picker.closest<HTMLElement>(".color-well");
      if (well) well.style.setProperty("--well", picker.value);
      return;
    }
    const input = (event.target as Element | null)?.closest<HTMLInputElement>("[data-input]");
    const key = input?.dataset.input as PrefKey | undefined;
    if (!input || !key) return;
    setPref(key, input.value as Prefs[PrefKey]);
  });

  // A scrolling list would leave the floating menu behind; close it instead.
  content.addEventListener("scroll", () => closeMenu(), { passive: true });

  document.addEventListener(
    "pointerdown",
    (event) => {
      if (!activeMenu) return;
      const target = event.target as Element | null;
      if (!target) return;
      if (activeMenu.pop.contains(target) || activeMenu.wrap.contains(target)) return;
      closeMenu();
    },
    true,
  );

  // Esc closes the dropdown first; only a second Esc closes the window.
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Escape" || !activeMenu) return;
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
    },
    true,
  );
}

/* ── window ───────────────────────────────────────────────────────── */

let isClosing = false;
async function hideWindow(): Promise<void> {
  if (isClosing) return;
  if (!isTauri) return;
  isClosing = true;
  win.classList.remove("is-visible");
  win.classList.add("is-closing");
  setTimeout(async () => {
    try {
      await getCurrentWindow().hide();
    } catch {
      // ignore
    } finally {
      win.classList.remove("is-closing");
      isClosing = false;
    }
  }, 170);
}

function bindWindow(): void {
  close.addEventListener("click", () => {
    void hideWindow();
  });

  /* macOS hides the panel to the Dock; Piko has no Dock tile, so minimize
     sends the window to the taskbar where the tray menu can bring it back. */
  minimize.addEventListener("click", () => {
    if (isTauri) void getCurrentWindow().minimize();
  });

  window.addEventListener("keydown", (event) => {
    if (recording) return;
    if (event.key === "Escape") {
      if (chipMenu) {
        closeChipMenu();
        return;
      }
      // The notes sheet owns Esc while it is open; the window closes only
      // after the sheet is gone.
      if (whatsNewOverlay) {
        closeWhatsNew();
        return;
      }
      void hideWindow();
    }
  });

  window.addEventListener("resize", () => placeThumbs(true));

  // The clock writes its geometry into the same store. Following the storage
  // event keeps the preview's alignment line honest while both windows are
  // open; the controls themselves are only rebuilt on a pane switch.
  window.addEventListener("storage", (event) => {
    if (event.key && event.key !== PREFS_KEY) return;
    const prevLocked = prefs.clockLocked;
    prefs = readPrefs();
    if (active === "clock") {
      if (prevLocked !== prefs.clockLocked) {
        const scrollTop = content.scrollTop;
        renderPane(false);
        content.scrollTop = scrollTop;
        return;
      }
      const stretchInput = content.querySelector<HTMLInputElement>('[data-range="clockStretch"]');
      const stretchVal = content.querySelector<HTMLElement>('[data-range-value="clockStretch"]');
      const clampedStretch = clampClockStretch(prefs.clockStretch);
      if (stretchInput) stretchInput.value = String(clampedStretch);
      if (stretchVal) stretchVal.textContent = `${clampedStretch}%`;

      const scaleInput = content.querySelector<HTMLInputElement>('[data-range="clockFontScale"]');
      const scaleVal = content.querySelector<HTMLElement>('[data-range-value="clockFontScale"]');
      const clampedScale = clampClockScale(prefs.clockFontScale);
      if (scaleInput) scaleInput.value = String(clampedScale);
      if (scaleVal) scaleVal.textContent = `${clampedScale}%`;
      paintClockColor(prefs.clockColor);
      refreshClockPreview();
    }
  });

  if (isTauri) {
    void listen("settings://shown", () => {
      prefs = readPrefs();
      syncNav();
      renderPane();
      consumePaneHint();
      requestAnimationFrame(() => {
        win.classList.add("is-visible");
        placeThumbs();
      });
    });
    // The tray's "About Piko" opens this window straight on the About pane.
    void listen<string>("settings://goto", (event) => {
      if (typeof event.payload === "string" && event.payload) setPane(event.payload);
    });
  }
}

/* ── boot ─────────────────────────────────────────────────────────── */

/* The clock's gear button parks a pane id here before asking the window to
   show. A webview that is still loading can miss an event, but localStorage
   survives that race. */
function consumePaneHint(): void {
  try {
    const wanted = window.localStorage.getItem("piko:settings-goto");
    if (!wanted) return;
    window.localStorage.removeItem("piko:settings-goto");
    if (PANES.some((pane) => pane.id === wanted)) setPane(wanted);
  } catch {
    /* a closed store only loses the hint */
  }
}

function boot(): void {
  renderNav();
  syncNav();
  renderPane();
  syncHistoryButtons();
  consumePaneHint();
  // The preview's hands move while the pane is open; one cheap repaint a
  // second is enough for a clock face.
  window.setInterval(() => {
    if (active === "clock") refreshClockPreview();
  }, 1000);
  if (document.fonts) {
    const refreshFonts = (): void => {
      clearClockMetricsCache();
      if (active === "clock") refreshClockPreview();
    };
    void document.fonts.load('400 64px "Clock Tall"').catch(() => {});
    void document.fonts.ready.then(refreshFonts);
    document.fonts.addEventListener("loadingdone", refreshFonts);
  }
  historyBack.addEventListener("click", () => stepHistory(-1));
  historyForward.addEventListener("click", () => stepHistory(1));

  // The search field only filters the list it sits above; the pane on screen
  // keeps its place, so typing never yanks the user somewhere else.
  const navSearch = document.getElementById("nav-search") as HTMLInputElement;
  navSearch.addEventListener("input", () => {
    const q = navSearch.value.trim().toLowerCase();
    nav.querySelectorAll<HTMLElement>(".nav-row").forEach((row) => {
      const label = row.querySelector(".nav-label")?.textContent?.toLowerCase() ?? "";
      row.hidden = q.length > 0 && !label.includes(q);
    });
    const sep = nav.querySelector<HTMLElement>(".nav-sep");
    if (sep) sep.hidden = q.length > 0;
    syncNav();
  });
  nav.addEventListener("scroll", syncNav, { passive: true });
  requestAnimationFrame(() => {
    win.classList.add("is-visible");
    placeThumbs();
    syncNav();
  });
  bindContent();
  bindWindow();

  nav.addEventListener("click", (event) => {
    const row = (event.target as Element | null)?.closest<HTMLElement>(".nav-row");
    if (row?.dataset.pane) setPane(row.dataset.pane);
  });
}

boot();
