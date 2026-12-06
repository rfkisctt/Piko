// Piko Settings — a macOS-shaped panel driven by one flat preference store.
//
// Every pane is a small schema: switches, segmented controls, steppers,
// pickers and a few hand-drawn previews (the style cards, the month grid).
// The renderer turns that schema into markup, and one delegated
// listener writes changes back to localStorage, where the notch picks them up.

import "./settings.css";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { icon, type GlyphName } from "../lib/icons";
import {
  COLORS,
  SHAPES,
  mountBot,
  type BotColor,
  type BotShape,
  type BotView,
} from "../notch/bot";
import {
  NOTCH_PAGES,
  PREFS_KEY,
  readPrefs,
  writePrefs,
  type NotchPageId,
  type Prefs,
  type PrefKey,
} from "../lib/prefs";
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
import {
  AI_RETRY_BUDGET_MS,
  aiBackoffDelay,
  isExhaustedAiError,
  isTransientAiError,
} from "../lib/ai-retry";
import { HOLIDAY_COUNTRIES } from "../lib/holidays";
import { mountSocialPane, syncSocialPane, unmountSocialPane } from "./social-pane";
import "./social-pane.css";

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

type SwitchKey = BoolKey | "startWithWindows";

type Row =
  | { kind: "switch"; key: SwitchKey; name: string; desc?: string }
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
      kind: "menu";
      key: PrefKey;
      name: string;
      desc?: string;
      options: (string | { value: string; label: string; free?: boolean; glyph?: GlyphName })[];
    }
  | {
      kind: "input";
      key: PrefKey;
      name: string;
      desc?: string;
      placeholder?: string;
      type?: "text" | "password";
    }
  | { kind: "city"; key: "prayerCity"; name: string }
  | { kind: "color"; key: PrefKey; name: string; desc?: string }
  | { kind: "hotkey"; key: HotkeyKey; name: string; desc?: string };

type Group = {
  label?: string;
  className?: string;
  headingAction?: string;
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
let startWithWindows = false;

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
        ],
      },
      {
        label: "Startup & Window",
        rows: [
          { kind: "switch", key: "startWithWindows", name: "Start with Windows" },
          { kind: "switch", key: "settingsPreloader", name: "Preloader animation" },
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
      },
    ],
  },
  {
    id: "notch",
    title: "In Your Notch",
    glyph: "widgets",
    tint: "#30d158",
    build: () => [
      {
        label: "Resting size",
        html: notchScaleHTML(),
      },
      {
        label: "Pages",
        headingAction: `<button class="group-action" type="button" data-reset-notch-pages
          aria-label="Restore default page order" title="Restore default page order">
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 7a5 5 0 1 1 1.5 5.2"/><path d="M3 3.5V7h3.5"/></svg>
          <span>Reset</span>
        </button>`,
        html: notchPagesHTML(),
      },
    ],
  },
  {
    id: "prayer",
    title: "Prayer",
    glyph: "prayer",
    tint: "#ffd60a",
    build: () => [
      {
        label: "Location",
        className: "prayer-location-group",
        rows: [
          {
            kind: "seg",
            key: "prayerLocation",
            name: "Location",
            options: [
              { value: "city", label: "Manual" },
              { value: "my-location", label: "My location" },
            ],
          },
          {
            kind: "city",
            key: "prayerCity",
            name: "City",
          },
          {
            kind: "menu",
            key: "prayerReligion",
            name: "Religion",
            options: [
              { value: "islam", label: "Islam", glyph: "mosque" },
              { value: "christianity", label: "Christianity", glyph: "cross" },
              { value: "judaism", label: "Judaism", glyph: "starDavid" },
              { value: "hinduism", label: "Hinduism", glyph: "om" },
              { value: "buddhism", label: "Buddhism", glyph: "dharmachakra" },
              { value: "sikhism", label: "Sikhism", glyph: "khanda" },
              { value: "confucianism", label: "Confucianism", glyph: "yinYang" },
            ],
          },
          {
            kind: "menu",
            key: "prayerMethod",
            name: "Method",
            options: [
              { value: "20", label: "Kemenag RI" },
              { value: "1", label: "Karachi" },
              { value: "2", label: "ISNA" },
              { value: "3", label: "Muslim World League" },
              { value: "4", label: "Umm al-Qura" },
              { value: "5", label: "Egyptian General Authority" },
              { value: "13", label: "Türkiye" },
            ],
          },
        ],
      },
      {
        label: "Reminders",
        rows: [
          { kind: "switch", key: "prayerReminder", name: "At prayer time" },
          { kind: "switch", key: "prayerPreReminder", name: "10 minutes before" },
          { kind: "switch", key: "prayerSound", name: "Sound" },
          { kind: "switch", key: "prayerPauseMedia", name: "Pause media at prayer time" },
        ],
      },
      {
        label: "Fine-tune prayer",
        className: "prayer-islam-only",
        rows: [
          {
            kind: "menu",
            key: "prayerFineTune",
            name: "Prayer",
            options: [
              { value: "all", label: "All prayers" },
              { value: "fajr", label: "Fajr" },
              { value: "dhuhr", label: "Dhuhr" },
              { value: "asr", label: "Asr" },
              { value: "maghrib", label: "Maghrib" },
              { value: "isha", label: "Isha" },
            ],
          },
          {
            kind: "step",
            key: "prayerShift",
            name: "Shift",
            min: -60,
            max: 60,
            step: 1,
            suffix: " min",
          },
        ],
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
            <div class="glass-switch-row">
              <span class="row-text">
                <span class="row-name">Liquid Glass</span>
              </span>
              ${switchHTML("liquidGlass", "Liquid Glass")}
            </div>
          </section>`,
        },
        {
          bare: `
          <section class="group">
            <h2 class="group-label">Piko AI</h2>
            <div class="card bot-card">
              <div class="bot-block">
                <div class="bot-picker-row">
                  <span class="row-name">Shape</span>
                  ${botShapePicker()}
                </div>
              </div>
              <div class="bot-block">
                <div class="bot-picker-row">
                  <span class="row-name">Colour</span>
                  ${botColorPicker()}
                </div>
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
              name: "Accent & Glow",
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
            { kind: "switch", key: "syncGradient", name: "Follow Accent & Glow" },
          ],
        },
      ];
    },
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
        ],
      },
    ],
  },
  {
    id: "social",
    title: "Social",
    glyph: "social",
    tint: "#0a84ff",
    // The account list is dynamic (it is the tab's card order), so the pane
    // hands the renderer one empty slot and fills it after the pane lands.
    build: () => [{ bare: `<div id="social-pane-root"></div>` }],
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
          <button class="info-row wn-open-row" type="button" data-whats-new>
            <span class="info-label">What's New</span>
            <span class="wn-chevron" aria-hidden="true"></span>
          </button>
          <div class="info-row"><span class="info-label">Version</span><span class="info-value">0.1.0</span></div>
          <div class="info-row"><span class="info-label">Author</span><span class="info-value">rfkisctt</span></div>
          <button class="info-row about-contributing" type="button" data-contributing>
            <span class="info-label">Contributing</span>
            ${contributorPreview()}
            <span class="wn-chevron" aria-hidden="true"></span>
          </button>`,
      },
    ],
  },
  {
    id: "ai",
    title: "Piko AI",
    glyph: "ai",
    tint: "#8e8e93",
    build: () => {
      const provider = normalizeProviderId(prefs.aiProvider);
      const list = modelOptions(provider);
      const endpoint = providerMeta(provider)?.endpoint ?? prefs.aiEndpoint;
      return [
        {
          label: "Assistant",
          rows: [
            { kind: "switch", key: "aiEnabled", name: "Piko AI" },
          ],
        },
        {
          label: "Model & Provider",
          rows: [
            {
              kind: "menu",
              key: "aiProvider",
              name: "Provider",
              options: AI_PROVIDERS_META.map((entry) => ({
                value: entry.id,
                label: entry.name,
              })),
            },
            { kind: "menu", key: "aiModel", name: "Model", options: list },
            {
              kind: "input",
              key: "aiEndpoint",
              name: "Endpoint",
              placeholder: endpoint,
            },
            {
              kind: "input",
              key: "aiApiKey",
              name: "API key",
              desc: `${apiKeyHelp(provider)} Stored on this device only.`,
              placeholder: apiKeyPlaceholder(provider),
              type: "password",
            },
          ],
          html: `<div class="row">
            <span class="row-text"><span class="row-name">Test model</span></span>
            <button class="ai-test-btn" type="button" data-ai-test data-state="idle" aria-label="Test model">
              <span class="ai-test-face ai-test-label">Test</span>
              <span class="ai-test-face ai-test-spinner" aria-hidden="true"></span>
              <span class="ai-test-face ai-test-check" aria-hidden="true">${icon("check")}</span>
              <span class="ai-test-face ai-test-error" aria-hidden="true">${icon("close")}</span>
            </button>
          </div>`,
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
      ];
    },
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
/* The order a new user should meet the notch in: the shell, keys, prayer,
   appearance, what sits in the bar, the extras, the assistant, and About. */
const PANE_ORDER = [
  "general",
  "shortcuts",
  "notch",
  "prayer",
  "appearance",
  "display",
  "social",
  "music",
  "widgets",
  "hud",
  "ai",
  "about",
];

PANES.sort((a, b) => PANE_ORDER.indexOf(a.id) - PANE_ORDER.indexOf(b.id));

/* The About pane is a hero plus an info card. */

/* ── markup builders ──────────────────────────────────────────────── */

/* A slot for the macOS / iOS Switch component, mounted by React. */
function switchHTML(key: string, label: string): string {
  return `<span class="lg-slot" data-switch="${escapeAttr(key)}" data-switch-label="${escapeAttr(label)}"></span>`;
}

function notchScaleHTML(): string {
  return `<div class="row notch-scale-row">
    <span class="row-text">
      <span class="row-name">Closed notch</span>
    </span>
    <span class="notch-scale-control">
      <span class="step notch-scale-stepper" data-notch-scale-stepper>
        <button class="step-btn" type="button" data-notch-scale-action="decrease" aria-label="Decrease closed notch size"${prefs.notchScale <= 50 ? " disabled" : ""}>−</button>
        <output class="step-value notch-scale-value" data-notch-scale-value>${prefs.notchScale}%</output>
        <button class="step-btn" type="button" data-notch-scale-action="increase" aria-label="Increase closed notch size"${prefs.notchScale >= 150 ? " disabled" : ""}>+</button>
      </span>
      <button class="notch-scale-auto" type="button" data-notch-scale-action="auto"
        aria-pressed="${prefs.notchScaleAuto}" aria-label="Reset closed notch size to Auto (85%)" title="Reset to Auto (85%)">
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 7a5 5 0 1 1 1.5 5.2"/><path d="M3 3.5V7h3.5"/></svg>
      </button>
    </span>
  </div>`;
}

function notchPagesHTML(): string {
  const rows = prefs.notchPages
    .map((setting, index) => {
      const page = NOTCH_PAGES.find((candidate) => candidate.id === setting.id);
      if (!page) return "";
      const label = escapeAttr(page.label);
      return `<div class="row notch-page-row" data-notch-page-id="${page.id}">
        <button class="notch-page-drag" type="button" data-notch-page-drag
          aria-label="Drag to reorder ${label}" title="Drag to reorder">
          <svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="5" cy="4" r="1"/><circle cx="11" cy="4" r="1"/><circle cx="5" cy="8" r="1"/><circle cx="11" cy="8" r="1"/><circle cx="5" cy="12" r="1"/><circle cx="11" cy="12" r="1"/></svg>
        </button>
        <span class="row-name notch-page-name">${label}</span>
        <span class="notch-page-controls">
          ${switchHTML(`notch-page:${page.id}`, `Show ${page.label}`)}
          <button class="notch-page-move" type="button" data-notch-page-move="up"
            data-notch-page-id="${page.id}" aria-label="Move ${label} up"${index === 0 ? " disabled" : ""}>
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 10 4-4 4 4"/></svg>
          </button>
          <button class="notch-page-move" type="button" data-notch-page-move="down"
            data-notch-page-id="${page.id}" aria-label="Move ${label} down"${index === prefs.notchPages.length - 1 ? " disabled" : ""}>
            <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>
          </button>
        </span>
      </div>`;
    })
    .join("");
  return `<div class="notch-page-list" data-notch-page-list>
    ${rows}
    <span class="notch-page-status" role="status" aria-live="polite" data-notch-page-status></span>
  </div>`;
}

function notchPageIdFromSwitch(key: string): NotchPageId | null {
  const prefix = "notch-page:";
  if (!key.startsWith(prefix)) return null;
  return NOTCH_PAGES.find((page) => page.id === key.slice(prefix.length))?.id ?? null;
}

function syncNotchPageSwitchDisabled(): void {
  const enabledPages = prefs.notchPages.filter((page) => page.enabled);
  content.querySelectorAll<HTMLElement>('[data-switch^="notch-page:"]').forEach((slot) => {
    const pageId = notchPageIdFromSwitch(slot.dataset.switch ?? "");
    const control = slot.querySelector<HTMLButtonElement>(".lg-switch");
    if (control) {
      control.disabled =
        pageId !== null && enabledPages.length === 1 && enabledPages[0].id === pageId;
    }
  });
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
  option: string | { value: string; label: string; free?: boolean; glyph?: GlyphName },
  recommended = false,
): string {
  const value = typeof option === "string" ? option : option.value;
  const label = typeof option === "string" ? option : option.label;
  const free = typeof option === "string" ? undefined : option.free;
  const glyph = typeof option === "string" ? undefined : option.glyph;
  const search = `${value} ${label}`.toLowerCase();
  const price = free === undefined ? "" : priceBadgeHTML(free);
  const iconMarkup = glyph ? `<span class="menu-item-glyph">${icon(glyph)}</span>` : "";
  const best = recommended
    ? `<span class="menu-badge is-best" aria-label="Piko's pick">${BADGE_STAR}<span class="menu-badge-word">Best</span></span>`
    : "";
  /* A fixed slot keeps the badges on one right edge whether a row carries one,
     two, or none — otherwise every row staggered by the width of its icons. */
  return `<button class="menu-item" type="button" role="option" aria-selected="false"
    data-value="${escapeAttr(value)}" data-search="${escapeAttr(search)}">
    ${iconMarkup}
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
    glyph: typeof option === "string" ? undefined : option.glyph,
  }));
  const current = options.find((option) => option.value === value) ?? options[0];
  const markBest = row.key === "aiModel";
  return `<div class="row${row.key === "prayerMethod" ? " prayer-islam-only" : ""}">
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
      <input class="row-input" type="${type}" data-input="${row.key}" value="${escapeAttr(current)}" placeholder="${escapeAttr(row.placeholder ?? "")}" spellcheck="false" autocomplete="off" />
    </span>
  </div>`;
}

function cityHTML(row: Extract<Row, { kind: "city" }>): string {
  const current = String(prefs[row.key] ?? "");
  const country = prefs.prayerCountry;
  const coordinates =
    prefs.prayerLatitude !== null && prefs.prayerLongitude !== null
      ? `data-latitude="${prefs.prayerLatitude}" data-longitude="${prefs.prayerLongitude}"`
      : "";
  const options = `<button class="menu-item prayer-city-menu-item" type="button" role="option"
      aria-selected="false" data-value="${escapeAttr(current)}" data-country="${escapeAttr(country)}"
      ${coordinates}
      data-search="${escapeAttr(`${current} ${country}`.toLowerCase())}">
      <span class="menu-item-label">${escapeAttr(current)}</span>
      <span class="prayer-city-menu-region">${escapeAttr(country)}</span>
      <span class="menu-item-check" aria-hidden="true">
        <svg viewBox="0 0 12 12"><path d="M2.4 6.3 4.9 8.8 9.6 3.5"/></svg>
      </span>
    </button>`;
  return `<div class="row prayer-city-row">
    <span class="row-text"><span class="row-name">${row.name}</span></span>
    <div class="menu prayer-city-menu" data-menu="${row.key}" data-value="${escapeAttr(current)}">
      <button class="menu-btn" type="button" aria-haspopup="listbox" aria-expanded="false" aria-label="City: ${escapeAttr(current)}, ${escapeAttr(country)}">
        <span class="menu-label">${escapeAttr(`${current} · ${country}`)}</span>
        <span class="menu-chevron" aria-hidden="true"></span>
      </button>
      <template class="menu-template">${options}</template>
    </div>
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
    case "menu":
      return menuHTML(row);
    case "input":
      return inputHTML(row);
    case "city":
      return cityHTML(row);
    case "color":
      return colorHTML(row);
    case "hotkey":
      return hotkeyHTML(row);
  }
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
  const label = group.label
    ? group.headingAction
      ? `<div class="group-heading"><h2 class="group-label">${group.label}</h2>${group.headingAction}</div>`
      : `<h2 class="group-label">${group.label}</h2>`
    : "";
  if (group.bare) return group.bare;
  const rowsHtml = (group.rows ?? []).map(rowHTML).join("");
  const body = `<div class="card">${rowsHtml}${group.html ?? ""}</div>`;
  const note = group.note ? `<p class="row-foot">${group.note}</p>` : "";
  return `<section class="group${group.className ? ` ${group.className}` : ""}">${label}${body}${note}</section>`;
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
  const { wrap, pop, key } = activeMenu;
  pop.remove();
  wrap.classList.remove("is-open");
  wrap.querySelector(".menu-btn")?.setAttribute("aria-expanded", "false");
  activeMenu = null;
  if (key === "prayerCity") {
    window.clearTimeout(prayerCitySearchTimer);
    prayerCitySearchController?.abort();
    prayerCitySearchController = null;
    prayerCitySearchId += 1;
  }
  paintBotPreviews();
}

function placeMenu(wrap: HTMLElement, pop: HTMLElement): void {
  const rect = wrap.getBoundingClientRect();
  const frame = win.getBoundingClientRect();
  const pad = 8;
  const visualPicker = wrap.hasAttribute("data-visual-picker");
  if (visualPicker) pop.classList.add("is-visual-picker");
  if (wrap.dataset.menu === "prayerCity") pop.classList.add("is-prayer-city");
  /* A row with badges spends 70px on them plus 12px on the check mark. At the
     old 196px floor that left ~110px for the name, so every long model name
     ended in an ellipsis. */
  const minWidth = visualPicker
    ? 148
    : wrap.dataset.menu === "prayerCity"
      ? 260
      : pop.querySelector(".menu-item-badges .menu-badge")
      ? 256
      : 196;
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
  if (desc) desc.textContent = `${apiKeyHelp(provider)} Stored on this device only.`;
  if (input) input.placeholder = apiKeyPlaceholder(provider);
}

let aiTestResetTimer = 0;

function resetAiTestStatus(): void {
  window.clearTimeout(aiTestResetTimer);
  const button = content.querySelector<HTMLButtonElement>("[data-ai-test]");
  if (!button) return;
  button.dataset.state = "idle";
  button.disabled = false;
  button.removeAttribute("title");
  button.setAttribute("aria-label", "Test model");
}

async function testAiModel(button: HTMLElement): Promise<void> {
  const control = button as HTMLButtonElement;
  const provider = normalizeProviderId(prefs.aiProvider);
  const model = prefs.aiModel;
  const apiKey = prefs.aiApiKey;
  const label = providerLabel(provider);
  const setState = (state: "idle" | "busy" | "ok" | "error", message = ""): void => {
    control.dataset.state = state;
    control.disabled = state === "busy";
    control.title = message;
    control.setAttribute(
      "aria-label",
      message ||
        (state === "ok" ? "Model tested" : state === "error" ? "Test failed" : "Test model"),
    );
  };
  const settleOk = (): void => {
    setState("ok");
    window.clearTimeout(aiTestResetTimer);
    // A check is a receipt, not a permanent state: after a beat the button
    // returns to "Test" so the same model can be tested again.
    aiTestResetTimer = window.setTimeout(() => {
      if (control.dataset.state === "ok") setState("idle");
    }, 1600);
  };

  window.clearTimeout(aiTestResetTimer);
  if (!apiKey && !isLocalProvider(provider)) {
    setState("error", "Fill in the API key below, then test again.");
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

  // Same policy as chat and the agent: a provider spike is retried with
  // exponential backoff. A manual test gets half the budget so the button is
  // not held for a minute and a half; a sibling model gets a third of that.
  const retryUntil = async (useModel: string, budgetMs: number): Promise<void> => {
    const deadline = Date.now() + budgetMs;
    for (let round = 0; ; round++) {
      try {
        await ask(useModel);
        return;
      } catch (error) {
        if (!isTransientAiError(error) || isExhaustedAiError(error)) throw error;
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw error;
        await new Promise((resolve) =>
          setTimeout(resolve, Math.min(aiBackoffDelay(round), remaining)),
        );
      }
    }
  };

  setState("busy");
  try {
    // A 503 from Gemini is a spike, not a broken key, so the test rides it out
    // instead of reporting a failure the user cannot act on.
    await retryUntil(model, Math.round(AI_RETRY_BUDGET_MS / 2));
    settleOk();
  } catch (error) {
    const raw = String(error || "");
    // The Rust side already lifts the provider's own sentence out of its JSON
    // envelope; this only guards against a proxy or an older build leaking it.
    const clean = raw
      .replace(/^.*?API error \([^)]*\):\s*/, "")
      .replace(/\s+/g, " ")
      .trim();
    const short = clean.length > 160 ? `${clean.slice(0, 160)}…` : clean;
    if (!isTransientAiError(raw)) {
      if (/(api key|unauthorized|401|403|invalid.*key|permission)/i.test(raw)) {
        setState(
          "error",
          `${label} rejected the API key. Make sure the key belongs to a ${label} account.`,
        );
      } else {
        setState("error", short || "The model did not answer.");
      }
      return;
    }

    /* The model is saturated, but a sibling free model often is not. Walking
       them here turns "is everything busy?" into an answer: if one replies, the
       button lands on a checkmark instead of a failure. */
    const alternates = (AI_FALLBACK_MODELS[provider] ?? [])
      .filter((entry) => entry.value !== model && isFreeModel(provider, entry.value))
      .slice(0, 3);
    for (const alt of alternates) {
      try {
        await retryUntil(alt.value, Math.round(AI_RETRY_BUDGET_MS / 6));
        settleOk();
        return;
      } catch {
        /* try the next one */
      }
    }
    setState(
      "error",
      `${label} is refusing requests (503 — model full), including ${alternates.length} other free models. That comes from the provider, not from your API key. Try again later.`,
    );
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
  syncApiCopy(id);
  resetAiTestStatus();
}

function chooseMenuItem(item: HTMLElement): void {
  if (!activeMenu) return;
  const { wrap, pop, key } = activeMenu;
  const value = item.dataset.value ?? "";
  if (!value) return;
  const cityCountry = key === "prayerCity" ? item.dataset.country?.trim() : undefined;
  if (key === "prayerCity") {
    if (!cityCountry) {
      showPrayerCityStatus(pop, "Country information is missing. Search again.");
      return;
    }
    const latitude = Number(item.dataset.latitude);
    const longitude = Number(item.dataset.longitude);
    const hasCoordinates =
      Number.isFinite(latitude) &&
      Math.abs(latitude) <= 90 &&
      Number.isFinite(longitude) &&
      Math.abs(longitude) <= 180;
    setPrefs({
      prayerCity: value,
      prayerCountry: cityCountry,
      prayerLocation: "city",
      prayerLatitude: hasCoordinates ? latitude : null,
      prayerLongitude: hasCoordinates ? longitude : null,
    });
    syncPrayerLocationRows();
  } else {
    setPref(key, value as Prefs[PrefKey]);
    if (key === "prayerReligion") syncPrayerLocationRows();
  }
  wrap.dataset.value = value;
  const label = wrap.querySelector<HTMLElement>(".menu-label");
  const picked = item.dataset.label ?? item.querySelector(".menu-item-label")?.textContent ?? "";
  if (wrap.dataset.visualPicker === "botShape") {
    if (label) label.innerHTML = botShapePreview(value, 26);
    wrap.querySelector(".menu-btn")?.setAttribute("aria-label", `Mascot shape: ${picked}`);
  } else if (label) {
    label.textContent = cityCountry ? `${picked} · ${cityCountry}` : picked;
  }
  if (cityCountry) {
    wrap.querySelector(".menu-btn")?.setAttribute("aria-label", `City: ${picked}, ${cityCountry}`);
  }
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
  if (key === "prayerCity") {
    pop.setAttribute("role", "group");
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", "City search results");
  }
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
  const prayerCity = key === "prayerCity";
  if (items.length > 12 || prayerCity) {
    pop.classList.add("has-search");
    const search = document.createElement("input");
    search.className = "menu-search";
    search.type = "search";
    search.placeholder = prayerCity ? "Search city…" : `Search ${items.length} items…`;
    search.spellcheck = false;
    search.autocomplete = "off";
    search.setAttribute("aria-label", prayerCity ? "Search city" : "Search list");
    pop.prepend(search);
    if (prayerCity) {
      const status = document.createElement("div");
      status.className = "prayer-city-status";
      status.dataset.prayerCityStatus = "";
      status.setAttribute("role", "status");
      status.hidden = false;
      pop.insertBefore(status, list);
      showPrayerCityStatus(pop, "");
      renderPrayerCityResults(pop, [{
        name: prefs.prayerCity,
        region: "",
        country: prefs.prayerCountry,
        latitude: prefs.prayerLatitude,
        longitude: prefs.prayerLongitude,
      }]);
      search.addEventListener("input", () => {
        window.clearTimeout(prayerCitySearchTimer);
        prayerCitySearchTimer = window.setTimeout(
          () => void searchPrayerCities(pop, search.value),
          220,
        );
      });
    } else {
      const filter = (): void => {
        const term = search.value.trim().toLowerCase();
        items.forEach((node) => {
          node.hidden = Boolean(term) && !(node.dataset.search ?? "").includes(term);
        });
      };
      search.addEventListener("input", filter);
    }
    search.addEventListener("keydown", (event) => {
      if (event.key !== "Enter") return;
      const first = Array.from(pop.querySelectorAll<HTMLElement>(".menu-item")).find((node) => !node.hidden);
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
  paintBotPreviews();
  pop.querySelector<HTMLElement>(".menu-item.is-on")?.scrollIntoView({ block: "nearest" });
  pop.querySelector<HTMLInputElement>(".menu-search")?.focus({ preventScroll: true });
}

/* ── previews ─────────────────────────────────────────────────────── */

/* The dropdown previews use the same canvas renderer as the live mascot. */
let botPreviewViews: BotView[] = [];

function botShapePreview(shape: string, size: number): string {
  return `<canvas class="bot-preview-canvas" data-bot-preview="${escapeAttr(shape)}" data-size="${size}"
    width="${size}" height="${size}" aria-hidden="true"></canvas>`;
}

function botColorValue(): BotColor {
  const color = prefs.botColor;
  if (Object.prototype.hasOwnProperty.call(COLORS, color)) return color;
  return /^#[0-9a-f]{6}$/i.test(color) ? color : "cloud";
}

function botVisualMenuItem(value: string, label: string, preview: string): string {
  return `<button class="menu-item bot-visual-menu-item" type="button" role="option"
    aria-label="${escapeAttr(label)}" aria-selected="false"
    data-value="${escapeAttr(value)}" data-label="${escapeAttr(label)}" data-search="${escapeAttr(
      `${value} ${label}`.toLowerCase(),
    )}">
    <span class="menu-item-label" aria-hidden="true">${preview}</span>
    <span class="menu-item-badges"></span>
    <span class="menu-item-check" aria-hidden="true">
      <svg viewBox="0 0 12 12"><path d="M2.4 6.3 4.9 8.8 9.6 3.5"/></svg>
    </span>
  </button>`;
}

function botVisualMenu(
  key: "botShape",
  name: string,
  value: string,
  label: string,
  preview: string,
  options: string,
): string {
  return `<div class="menu bot-visual-menu" data-menu="${key}" data-visual-picker="${key}" data-value="${escapeAttr(value)}">
    <button class="menu-btn bot-visual-picker-btn" type="button" aria-haspopup="listbox"
      aria-expanded="false" aria-label="${escapeAttr(`${name}: ${label}`)}">
      <span class="menu-label">${preview}</span>
      <span class="menu-chevron" aria-hidden="true"></span>
    </button>
    <template class="menu-template">${options}</template>
  </div>`;
}

function botShapePicker(): string {
  const shape = SHAPES[prefs.botShape] ? prefs.botShape : "circle";
  const current = SHAPES[shape];
  const options = Object.entries(SHAPES)
    .map(([shape, item]) => botVisualMenuItem(shape, item.label, botShapePreview(shape, 24)))
    .join("");
  return botVisualMenu(
    "botShape",
    "Mascot shape",
    shape,
    current.label,
    botShapePreview(shape, 26),
    options,
  );
}

function botColorPicker(): string {
  const color = botColorValue();
  const swatch = COLORS[color as keyof typeof COLORS]?.body ?? color;
  return `<label class="color-well bot-color-well" style="--well:${escapeAttr(swatch)}">
    <input type="color" data-color="botColor" value="${escapeAttr(swatch)}"
      aria-label="Piko AI colour" title="Choose Piko AI colour" />
  </label>`;
}

function paintBotPreviews(): void {
  for (const view of botPreviewViews) view.destroy();
  botPreviewViews = [];
  for (const canvas of win.querySelectorAll<HTMLCanvasElement>(".bot-preview-canvas")) {
    const shape = canvas.dataset.botPreview;
    if (!shape) continue;
    const size = Number(canvas.dataset.size) || 24;
    const color = botColorValue();
    botPreviewViews.push(
      mountBot(canvas, {
        size,
        shape: shape as BotShape,
        color,
        form: "listening",
      }),
    );
  }
}

function styleCard(value: "classic" | "floating", label: string): string {
  const on = prefs.notchStyle === value;
  return `<button class="style-card${on ? " is-on" : ""}" type="button"
    data-style="${value}" aria-pressed="${on}" data-style-name="${label}">
    <span class="style-preview" aria-hidden="true">
      <span class="style-notch"></span>
    </span>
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

const WHATS_NEW_ENTRY = "whats-new";
const CONTRIBUTORS_ENTRY = "contributors";
let whatsNewOpen = false;
let contributorsOpen = false;

type RepoContributor = {
  login: string;
  avatar_url: string;
  html_url: string;
  commits: number;
};

const CONTRIBUTORS_REPO_URL = "https://github.com/milind-soni/OpenMausBot";
const CONTRIBUTORS_REPO_PATH = new URL(CONTRIBUTORS_REPO_URL).pathname.slice(1);
const CONTRIBUTORS_CACHE_KEY = `piko:contributors:${CONTRIBUTORS_REPO_PATH}`;
let contributorRequest: Promise<RepoContributor[]> | null = null;

function contributorPreview(): string {
  return `<span class="contributor-preview" data-contributor-preview aria-hidden="true"></span>`;
}

function readContributorCache(): RepoContributor[] {
  try {
    const raw = window.localStorage.getItem(CONTRIBUTORS_CACHE_KEY);
    if (!raw) return [];
    const saved = JSON.parse(raw) as { contributors?: Partial<RepoContributor>[] };
    return (saved.contributors ?? [])
      .filter(
        (item): item is RepoContributor =>
          typeof item.login === "string" &&
          typeof item.avatar_url === "string" &&
          typeof item.html_url === "string",
      )
      .map((item) => ({ ...item, commits: Number(item.commits) || 0 }))
      .sort((a, b) => b.commits - a.commits || a.login.localeCompare(b.login));
  } catch (error) {
    console.warn("Could not read cached GitHub contributors:", error);
    return [];
  }
}

async function requestRepoContributors(): Promise<RepoContributor[]> {
  if (isTauri) {
    return invoke<RepoContributor[]>("fetch_repo_contributors", {
      repoUrl: CONTRIBUTORS_REPO_URL,
    });
  }

  const response = await fetch(
    `/__github/${CONTRIBUTORS_REPO_PATH}/graphs/contributors-data`,
  );
  if (response.status === 202) {
    throw new Error("GitHub is preparing this repository's contributor data. Try again shortly.");
  }
  if (!response.ok) throw new Error(`GitHub returned ${response.status}`);

  const rows = (await response.json()) as {
    author: { login: string; avatar: string };
    total: number;
  }[];
  return rows.map(({ author, total }) => ({
    login: author.login,
    avatar_url: author.avatar,
    html_url: `https://github.com/${author.login}`,
    commits: Number(total) || 0,
  }));
}

function loadRepoContributors(): Promise<RepoContributor[]> {
  if (contributorRequest) return contributorRequest;
  contributorRequest = requestRepoContributors()
    .then((contributors) => {
      contributors.sort(
        (a, b) => b.commits - a.commits || a.login.localeCompare(b.login),
      );
      try {
        window.localStorage.setItem(
          CONTRIBUTORS_CACHE_KEY,
          JSON.stringify({ contributors }),
        );
      } catch (error) {
        console.warn("Could not cache GitHub contributors:", error);
      }
      return contributors;
    })
    .finally(() => {
      contributorRequest = null;
    });
  return contributorRequest;
}

function paintContributorPreview(contributors: RepoContributor[]): void {
  const preview = content.querySelector<HTMLElement>("[data-contributor-preview]");
  if (!preview) return;
  const visible = contributors.slice(0, 4);
  preview.innerHTML = `${visible
    .map(
      ({ avatar_url }) =>
        `<img class="contributor-preview-avatar" src="${escapeAttr(avatar_url)}" alt="" width="24" height="24" />`,
    )
    .join("")}${
    contributors.length > visible.length
      ? `<span class="contributor-overflow">+${contributors.length - visible.length}</span>`
      : ""
  }`;
}

async function syncContributorPreview(): Promise<void> {
  const cached = readContributorCache();
  if (cached.length) paintContributorPreview(cached);
  try {
    paintContributorPreview(await loadRepoContributors());
  } catch (error) {
    console.warn("Could not refresh contributor preview:", error);
  }
}

function closeWhatsNew(): void {
  if (!whatsNewOpen) return;
  setPane("about");
  content.querySelector<HTMLElement>("[data-whats-new]")?.focus();
}

function closeContributors(): void {
  if (!contributorsOpen) return;
  setPane("about");
  content.querySelector<HTMLElement>("[data-contributing]")?.focus();
}

function openWhatsNew(): void {
  if (whatsNewOpen) return;
  setPane(WHATS_NEW_ENTRY);
}

function openContributors(): void {
  if (contributorsOpen) return;
  setPane(CONTRIBUTORS_ENTRY);
}

function animateCurrentPaneOut(): boolean {
  content.querySelectorAll<HTMLElement>(".pane.is-leaving").forEach((el) => el.remove());
  const prevPane = content.querySelector<HTMLElement>(".pane");
  if (!prevPane) return false;
  const prevScroll = content.scrollTop;
  prevPane.classList.remove("is-static");
  prevPane.classList.add("is-leaving");
  if (prevScroll > 0) prevPane.style.transform = `translateY(${-prevScroll}px)`;
  const drop = (): void => prevPane.remove();
  prevPane.addEventListener("animationend", drop, { once: true });
  window.setTimeout(drop, 220);
  return true;
}

function renderWhatsNew(): void {
  closeMenu();
  unmountPaneComponents();
  whatsNewOpen = true;
  contributorsOpen = false;
  title.textContent = "What's New";
  document.title = "What's new — Piko Settings";
  if (!animateCurrentPaneOut()) content.innerHTML = "";
  const page = document.createElement("div");
  page.className = "pane wn-page";
  page.innerHTML = `
      <p class="wn-version">Piko 0.1.0</p>
      <section class="wn-group" aria-labelledby="wn-added">
        <h2 class="wn-group-title" id="wn-added" tabindex="-1">Added</h2>
        <div class="wn-items">
          <article class="wn-item">
            <img class="wn-preview" src="/release-notes/ask-piko.png" alt="Ask Piko chat with an assistant response" width="1280" height="720" loading="lazy" />
            <div class="wn-copy">
              <h4>Ask Piko</h4>
              <p>An assistant with slash commands, screen read and saved chat history.</p>
            </div>
          </article>
          <article class="wn-item">
            <img class="wn-preview" src="/release-notes/notch-pages.png" alt="Piko's Shelf page in the notch" width="1280" height="720" loading="lazy" />
            <div class="wn-copy">
              <h4>More notch pages</h4>
              <p>Music, shelf, timer, calendar, to-dos and wallet.</p>
            </div>
          </article>
        </div>
      </section>
      <section class="wn-group" aria-labelledby="wn-improved">
        <h2 class="wn-group-title" id="wn-improved">Improved</h2>
        <div class="wn-items">
          <article class="wn-item">
            <img class="wn-preview" src="/release-notes/synced-lyrics.png" alt="Now Playing showing a track, artist and synced lyrics" width="1280" height="720" loading="lazy" />
            <div class="wn-copy">
              <h4>Now Playing &amp; synced lyrics</h4>
              <p>Track and artist metadata sit above lyrics that stay in sync with playback.</p>
            </div>
          </article>
        </div>
      </section>
    `;
  content.appendChild(page);
  content.scrollTop = 0;
  page.querySelector<HTMLElement>(".wn-group-title")?.focus();
}

async function renderContributors(): Promise<void> {
  closeMenu();
  unmountPaneComponents();
  contributorsOpen = true;
  whatsNewOpen = false;
  title.textContent = "Contributing";
  document.title = "Contributing — Piko Settings";
  if (!animateCurrentPaneOut()) content.innerHTML = "";
  const page = document.createElement("div");
  page.className = "pane wn-page contributor-page";
  page.innerHTML = `
    <h2 class="wn-group-title" tabindex="-1">Contributors</h2>
    <div class="card contributor-card">
      <ul class="contributor-list" aria-label="Contributor profiles" aria-busy="true" data-contributor-list>
        <li class="contributor-skeleton-list" role="status" aria-label="Loading contributor profiles">
          ${Array.from(
            { length: 8 },
            () => `
              <span class="contributor-skeleton-row" aria-hidden="true">
                <span class="contributor-skeleton contributor-skeleton-avatar"></span>
                <span class="contributor-skeleton contributor-skeleton-name"></span>
              </span>`,
          ).join("")}
        </li>
      </ul>
    </div>`;
  content.appendChild(page);
  content.scrollTop = 0;

  const list = page.querySelector<HTMLElement>("[data-contributor-list]");
  if (!list) return;

  const renderList = (contributors: RepoContributor[]) => {
    list.setAttribute("aria-busy", "false");
    list.innerHTML = contributors
      .map(
        ({ login, avatar_url, html_url }, index) => `
          <li>
            <a class="contributor-row" href="${escapeAttr(html_url)}" target="_blank" rel="noopener noreferrer">
              <span class="contributor-avatar-wrap" aria-hidden="true">
                <img class="contributor-avatar" src="${escapeAttr(avatar_url)}" alt="" width="32" height="32" decoding="async" loading="${index < 10 ? "eager" : "lazy"}" />
              </span>
              <span class="contributor-name">${escapeAttr(login)}</span>
            </a>
          </li>`,
      )
      .join("");
    page.querySelectorAll<HTMLImageElement>(".contributor-avatar").forEach((image) => {
      const wrapper = image.parentElement;
      if (!wrapper) return;
      const markImageState = () => {
        wrapper.classList.add(image.naturalWidth > 0 ? "is-loaded" : "is-failed");
      };
      image.addEventListener("load", markImageState, { once: true });
      image.addEventListener("error", markImageState, { once: true });
      if (image.complete) markImageState();
    });
    page.querySelector<HTMLAnchorElement>(".contributor-row")?.focus();
  };

  const cached = readContributorCache();
  if (cached.length) renderList(cached);

  try {
    const contributors = await loadRepoContributors();
    if (!contributors.length) {
      list.setAttribute("aria-busy", "false");
      list.innerHTML = `<li class="contributor-empty">No contributors found.</li>`;
      return;
    }
    renderList(contributors);
  } catch (error) {
    console.error("Could not load GitHub contributors:", error);
    if (!cached.length) {
      list.setAttribute("aria-busy", "false");
      const message =
        typeof error === "string"
          ? error
          : error instanceof Error
            ? error.message
            : "Could not load contributors. Check the repository URL and try again.";
      list.innerHTML = `<li class="contributor-empty">${escapeAttr(message)}</li>`;
    }
  }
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
let socialRoot: HTMLElement | null = null;

function unmountPaneComponents(): void {
  if (socialRoot) {
    unmountSocialPane();
    socialRoot = null;
  }
  unmountSwitches?.();
  unmountSwitches = null;
}

function renderPane(animate = true): void {
  closeMenu();
  if ([WHATS_NEW_ENTRY, CONTRIBUTORS_ENTRY].includes(paneHistory[paneHistoryAt])) {
    paneHistoryAt = Math.max(0, paneHistoryAt - 1);
  }
  whatsNewOpen = false;
  contributorsOpen = false;
  unmountPaneComponents();

  const pane = PANES.find((entry) => entry.id === active) ?? PANES[0];
  title.textContent = pane.title;
  document.title = `${pane.title} — Piko Settings`;

  if (!(animate && animateCurrentPaneOut())) content.innerHTML = "";

  const nextPane = document.createElement("div");
  nextPane.className = animate ? "pane" : "pane is-static";
  nextPane.innerHTML = pane.build().map(groupHTML).join("");
  content.appendChild(nextPane);
  syncPrayerLocationRows();

  unmountSwitches = mountSwitches(content, {
    get: (key) => {
      const pageId = notchPageIdFromSwitch(key);
      if (pageId) return prefs.notchPages.some((page) => page.id === pageId && page.enabled);
      if (key === "startWithWindows") return startWithWindows;
      return Boolean(prefs[key as BoolKey]);
    },
    set: (key, value) => {
      const pageId = notchPageIdFromSwitch(key);
      if (pageId) {
        setPrefs({
          notchPages: prefs.notchPages.map((page) =>
            page.id === pageId ? { ...page, enabled: value } : page,
          ),
        });
        syncNotchPageSwitchDisabled();
        return;
      }
      if (key === "startWithWindows") {
        startWithWindows = value;
        if (isTauri) {
          void invoke<boolean>("set_start_with_windows", { enabled: value })
            .then((actual) => {
              startWithWindows = actual;
            })
            .catch(() => {});
        }
        return;
      }
      if (key === "liquidGlass") {
        setPrefs(value ? { notchStyle: "classic", liquidGlass: true } : { liquidGlass: false });
        content.querySelectorAll<HTMLButtonElement>("[data-style]").forEach((card) => {
          const selected = card.dataset.style === prefs.notchStyle;
          card.classList.toggle("is-on", selected);
          card.setAttribute("aria-pressed", String(selected));
        });
        return;
      }
      setPref(key as BoolKey, value);
    },
    disabled: (key) => {
      const pageId = notchPageIdFromSwitch(key);
      if (!pageId) return false;
      return (
        prefs.notchPages.filter((page) => page.enabled).length === 1 &&
        prefs.notchPages.some((page) => page.id === pageId && page.enabled)
      );
    },
  });
  content.scrollTop = 0;
  syncCustomGlowRows();
  placeThumbs(true);
  paintBotPreviews();
  requestAnimationFrame(() => placeThumbs(true));
  if (active === "about") void syncContributorPreview();
  if (active === "ai") void loadCatalog();

  // Mount the Social pane, which keeps its rows in the same store.
  if (active === "social") {
    socialRoot = content.querySelector<HTMLElement>("#social-pane-root");
    if (socialRoot) {
      mountSocialPane(socialRoot);
    }
  }
}

function setPane(id: string, record = true): void {
  if (id === WHATS_NEW_ENTRY || id === CONTRIBUTORS_ENTRY) {
    if (record) {
      paneHistory.splice(paneHistoryAt + 1);
      paneHistory.push(id);
      paneHistoryAt = paneHistory.length - 1;
    }
    active = "about";
    syncNav();
    if (id === WHATS_NEW_ENTRY) renderWhatsNew();
    else renderContributors();
    syncHistoryButtons();
    return;
  }
  if (id === active) {
    if (whatsNewOpen || contributorsOpen) {
      if (
        [WHATS_NEW_ENTRY, CONTRIBUTORS_ENTRY].includes(paneHistory[paneHistoryAt]) &&
        paneHistoryAt > 0
      ) {
        paneHistoryAt -= 1;
      }
      renderPane();
      syncHistoryButtons();
      return;
    }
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

/* Exiting the panel forgets where you were: the next fresh showing opens on
   General (the settings://shown listener renders it), while a restore from the
   taskbar keeps its pane. A tray hint or settings://goto lands right after and
   still wins. */
function resetPaneForReopen(): void {
  paneHistory.splice(0, paneHistory.length, "general");
  paneHistoryAt = 0;
  active = "general";
  syncHistoryButtons();
}

/* ── preferences ──────────────────────────────────────────────────── */

function setPrefs(updates: Partial<Prefs>): void {
  const next: Prefs = { ...readPrefs(), ...updates };
  prefs = next;
  writePrefs(prefs);
}

function setPref(key: PrefKey, value: Prefs[PrefKey]): void {
  setPrefs({ [key]: value } as Partial<Prefs>);
}

type PrayerCityLookupResult = {
  name: string;
  admin1?: string;
  country?: string;
  latitude?: number;
  longitude?: number;
};

let prayerCitySearchTimer = 0;
let prayerCitySearchId = 0;
let prayerCitySearchController: AbortController | null = null;

function showPrayerCityStatus(popover: HTMLElement, message: string): void {
  const status = popover.querySelector<HTMLElement>("[data-prayer-city-status]");
  if (!status) return;
  status.textContent = message;
  status.hidden = !message;
}

function renderPrayerCityResults(
  popover: HTMLElement,
  cities: {
    name: string;
    region: string;
    country: string;
    latitude?: number | null;
    longitude?: number | null;
  }[],
): void {
  const results = popover.querySelector<HTMLElement>(".menu-list");
  if (!results) return;
  const fragment = document.createDocumentFragment();
  for (const city of cities) {
    const option = document.createElement("button");
    option.type = "button";
    option.className = "menu-item prayer-city-menu-item";
    option.setAttribute("role", "option");
    option.dataset.value = city.name;
    option.dataset.country = city.country;
    if (typeof city.latitude === "number") option.dataset.latitude = String(city.latitude);
    if (typeof city.longitude === "number") option.dataset.longitude = String(city.longitude);
    option.dataset.search = `${city.name} ${city.region} ${city.country}`.toLowerCase();
    const selected =
      prefs.prayerLocation === "city" &&
      prefs.prayerCity === city.name &&
      prefs.prayerCountry.toLowerCase() === city.country.toLowerCase();
    option.classList.toggle("is-on", selected);
    option.setAttribute("aria-selected", String(selected));

    const name = document.createElement("span");
    name.className = "menu-item-label";
    name.textContent = city.name;
    const region = document.createElement("span");
    region.className = "prayer-city-menu-region";
    region.textContent = [city.region, city.country].filter(Boolean).join(", ");
    const check = document.createElement("span");
    check.className = "menu-item-check";
    check.setAttribute("aria-hidden", "true");
    check.innerHTML = '<svg viewBox="0 0 12 12"><path d="M2.4 6.3 4.9 8.8 9.6 3.5"/></svg>';

    option.append(name, region, check);
    fragment.append(option);
  }
  results.replaceChildren(fragment);
}

async function searchPrayerCities(popover: HTMLElement, query: string): Promise<void> {
  const normalized = query.trim();
  prayerCitySearchController?.abort();
  prayerCitySearchController = null;
  const requestId = ++prayerCitySearchId;
  const currentCity = [{
    name: prefs.prayerCity,
    region: "",
    country: prefs.prayerCountry,
    latitude: prefs.prayerLatitude,
    longitude: prefs.prayerLongitude,
  }];

  if (!normalized) {
    showPrayerCityStatus(popover, "");
    renderPrayerCityResults(popover, currentCity);
    return;
  }
  if (normalized.length < 2) {
    const matches = currentCity.filter(({ name, country }) =>
      `${name} ${country}`.toLowerCase().includes(normalized.toLowerCase()),
    );
    showPrayerCityStatus(popover, "Type at least 2 characters to search.");
    renderPrayerCityResults(popover, matches);
    return;
  }

  const controller = new AbortController();
  prayerCitySearchController = controller;
  showPrayerCityStatus(popover, "Searching cities…");
  renderPrayerCityResults(popover, []);
  try {
    const url = new URL("https://geocoding-api.open-meteo.com/v1/search");
    url.searchParams.set("name", normalized);
    url.searchParams.set("count", "30");
    url.searchParams.set("language", "en");
    url.searchParams.set("format", "json");
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`City search failed (${response.status}).`);
    const body = (await response.json()) as { results?: PrayerCityLookupResult[] };
    if (requestId !== prayerCitySearchId) return;

    const cities = (body.results ?? [])
      .filter(
        (city): city is PrayerCityLookupResult & { country: string } =>
          typeof city.name === "string" &&
          typeof city.country === "string" &&
          Boolean(city.country.trim()) &&
          typeof city.latitude === "number" &&
          Number.isFinite(city.latitude) &&
          typeof city.longitude === "number" &&
          Number.isFinite(city.longitude),
      )
      .map((city) => ({
        name: city.name,
        region: city.admin1 ?? "",
        country: city.country,
        latitude: city.latitude,
        longitude: city.longitude,
      }));
    showPrayerCityStatus(popover, cities.length ? "" : "No city found in any country.");
    renderPrayerCityResults(popover, cities);
  } catch (error) {
    if (controller.signal.aborted || requestId !== prayerCitySearchId) return;
    showPrayerCityStatus(
      popover,
      error instanceof Error && error.message.startsWith("City search failed")
        ? error.message
        : "Could not search cities. Check your internet connection and try again.",
    );
    renderPrayerCityResults(popover, []);
  }
}

function syncPrayerLocationRows(): void {
  const cityRow = content.querySelector<HTMLElement>(".prayer-city-row");
  if (cityRow) cityRow.hidden = prefs.prayerLocation !== "city";
  content.querySelectorAll<HTMLElement>(".prayer-islam-only").forEach((row) => {
    row.hidden = prefs.prayerReligion !== "islam";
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
  type PageDrag = {
    pointerId: number;
    handle: HTMLButtonElement;
    row: HTMLElement;
    list: HTMLElement;
    startY: number;
    lastY: number;
    startRect: DOMRect;
    startScrollTop: number;
    before: HTMLElement | null;
    targetRow: HTMLElement | null;
    active: boolean;
    frameId: number | null;
    lastFrameTime: number;
  };
  let pageDrag: PageDrag | null = null;

  const updatePageDrag = (drag: PageDrag): void => {
    const scrollDelta = content.scrollTop - drag.startScrollTop;
    drag.row.style.translate = `0 ${drag.lastY - drag.startY + scrollDelta}px`;

    const bounds = drag.list.getBoundingClientRect();
    const y = Math.min(Math.max(drag.lastY, bounds.top), bounds.bottom);
    const sourceTop = drag.startRect.top - scrollDelta;
    if (y >= sourceTop && y <= sourceTop + drag.startRect.height) {
      drag.before = drag.row;
    } else {
      const rows = [...drag.list.querySelectorAll<HTMLElement>(".notch-page-row")].filter(
        (row) => row !== drag.row,
      );
      drag.before =
        rows.find((row) => {
          const rect = row.getBoundingClientRect();
          return y <= rect.top + rect.height / 2;
        }) ?? null;
    }

    const targetRow = drag.before && drag.before !== drag.row ? drag.before : null;
    if (drag.targetRow !== targetRow) {
      drag.targetRow?.classList.remove("is-drop-target");
      targetRow?.classList.add("is-drop-target");
      drag.targetRow = targetRow;
    }
  };

  const autoScrollPageDrag = (time: number): void => {
    const drag = pageDrag;
    if (!drag?.active) return;

    const bounds = content.getBoundingClientRect();
    const edgeSize = Math.min(48, content.clientHeight / 3);
    const edgeDistance =
      drag.lastY < bounds.top + edgeSize
        ? drag.lastY - (bounds.top + edgeSize)
        : drag.lastY > bounds.bottom - edgeSize
          ? drag.lastY - (bounds.bottom - edgeSize)
          : 0;
    const direction = edgeDistance < 0 ? -1 : 1;
    const speed = edgeDistance === 0
      ? 0
      : direction * Math.min(1.6, Math.pow(Math.abs(edgeDistance) / edgeSize, 1.4)) * 420;
    const elapsed = drag.lastFrameTime === 0 ? 0 : time - drag.lastFrameTime;
    drag.lastFrameTime = time;

    if (speed !== 0 && elapsed > 0) {
      const previousScrollTop = content.scrollTop;
      content.scrollTop = Math.max(
        0,
        Math.min(
          content.scrollHeight - content.clientHeight,
          previousScrollTop + (speed * elapsed) / 1000,
        ),
      );
      if (content.scrollTop !== previousScrollTop) updatePageDrag(drag);
    }

    drag.frameId = requestAnimationFrame(autoScrollPageDrag);
  };

  const finishPageDrag = (commit: boolean): void => {
    const drag = pageDrag;
    if (!drag) return;
    const noMove =
      drag.before === drag.row ||
      drag.before === drag.row.nextElementSibling ||
      (!drag.before && drag.row === drag.list.lastElementChild);
    const previousRects =
      commit && drag.active && !noMove
        ? new Map(
            [...drag.list.querySelectorAll<HTMLElement>(".notch-page-row")].map(
              (row) => [row, row.getBoundingClientRect()] as const,
            ),
          )
        : null;
    const scrollTop = content.scrollTop;
    pageDrag = null;
    if (drag.frameId !== null) cancelAnimationFrame(drag.frameId);
    drag.row.classList.remove("is-dragging");
    drag.row.style.translate = "";
    drag.targetRow?.classList.remove("is-drop-target");
    if (drag.handle.hasPointerCapture(drag.pointerId)) {
      drag.handle.releasePointerCapture(drag.pointerId);
    }

    if (!commit || !drag.active) return;
    if (noMove) return;

    const moveBeforeList = drag.list as HTMLElement & {
      moveBefore?: (node: Node, child: Node | null) => void;
    };
    if (moveBeforeList.moveBefore) {
      moveBeforeList.moveBefore(drag.row, drag.before);
    } else if (drag.before) {
      drag.list.insertBefore(drag.row, drag.before);
    } else {
      drag.list.append(drag.row);
    }
    drag.handle.focus({ preventScroll: true });
    content.scrollTop = scrollTop;

    const rows = [...drag.list.querySelectorAll<HTMLElement>(".notch-page-row")];
    if (
      previousRects &&
      !prefs.reduceMotion &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      rows.forEach((row) => {
        const previous = previousRects.get(row);
        if (!previous) return;
        const next = row.getBoundingClientRect();
        const x = previous.left - next.left;
        const y = previous.top - next.top;
        if (Math.abs(x) < 1 && Math.abs(y) < 1) return;
        row.animate(
          [{ translate: `${x}px ${y}px` }, { translate: "0px 0px" }],
          { duration: 220, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
        );
      });
    }
    rows.forEach((row, index) => {
      row.querySelectorAll<HTMLButtonElement>("[data-notch-page-move]").forEach((button) => {
        button.disabled =
          button.dataset.notchPageMove === "up" ? index === 0 : index === rows.length - 1;
      });
    });
    const orderedIds = rows.map((row) => row.dataset.notchPageId);
    const notchPages = orderedIds
      .map((id) => prefs.notchPages.find((page) => page.id === id))
      .filter((page) => page !== undefined);
    setPrefs({ notchPages });
    const position = rows.indexOf(drag.row) + 1;
    const label = drag.row.querySelector(".notch-page-name")?.textContent?.trim() || "Page";
    const status = drag.list.querySelector<HTMLElement>("[data-notch-page-status]");
    if (status) status.textContent = `${label} moved to position ${position} of ${rows.length}.`;
  };

  content.addEventListener("pointerdown", (event) => {
    const target = event.target as Element | null;
    const handle = target?.closest<HTMLButtonElement>("[data-notch-page-drag]");
    const row = handle?.closest<HTMLElement>(".notch-page-row");
    const list = row?.closest<HTMLElement>("[data-notch-page-list]");
    if (!handle || !row || !list || !event.isPrimary || event.button !== 0) return;
    pageDrag = {
      pointerId: event.pointerId,
      handle,
      row,
      list,
      startY: event.clientY,
      lastY: event.clientY,
      startRect: row.getBoundingClientRect(),
      startScrollTop: content.scrollTop,
      before: row,
      targetRow: null,
      active: false,
      frameId: null,
      lastFrameTime: 0,
    };
    handle.setPointerCapture(event.pointerId);
  });

  content.addEventListener("pointermove", (event) => {
    const drag = pageDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (!drag.active && Math.abs(event.clientY - drag.startY) < 4) return;
    event.preventDefault();
    drag.lastY = event.clientY;
    drag.active = true;
    drag.row.classList.add("is-dragging");
    updatePageDrag(drag);
    if (drag.frameId === null) {
      drag.frameId = requestAnimationFrame(autoScrollPageDrag);
    }
  });

  content.addEventListener("pointerup", (event) => {
    if (pageDrag?.pointerId === event.pointerId) finishPageDrag(true);
  });
  content.addEventListener("pointercancel", (event) => {
    if (pageDrag?.pointerId === event.pointerId) finishPageDrag(false);
  });
  content.addEventListener("lostpointercapture", (event) => {
    if (pageDrag?.pointerId === event.pointerId) finishPageDrag(false);
  });
  content.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && pageDrag?.active) {
      event.preventDefault();
      finishPageDrag(false);
    }
  });

  document.addEventListener("keydown", onRecordKeydown, true);
  win.addEventListener("click", (event) => {
    const item = (event.target as Element | null)?.closest<HTMLElement>("[data-chip-mod]");
    if (!item) return;
    const choice = item.dataset.chipMod as HotkeyModifier | undefined;
    applyChipChoice(choice ?? null);
  });
  // A fixed-position menu would drift away from its chip.
  content.addEventListener(
    "scroll",
    () => {
      closeChipMenu();
      if (pageDrag?.active) updatePageDrag(pageDrag);
    },
    { passive: true },
  );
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

    const scaleAction = target.closest<HTMLButtonElement>("[data-notch-scale-action]");
    if (scaleAction) {
      const action = scaleAction.dataset.notchScaleAction;
      const next = action === "auto"
        ? 85
        : prefs.notchScale + (action === "increase" ? 1 : -1);
      const value = Math.round(Math.max(50, Math.min(150, next)));
      const output = content.querySelector<HTMLOutputElement>("[data-notch-scale-value]");
      if (output) output.value = `${value}%`;
      content
        .querySelector<HTMLButtonElement>('[data-notch-scale-action="decrease"]')
        ?.toggleAttribute("disabled", value <= 50);
      content
        .querySelector<HTMLButtonElement>('[data-notch-scale-action="increase"]')
        ?.toggleAttribute("disabled", value >= 150);
      scaleAction
        .closest<HTMLElement>(".notch-scale-control")
        ?.querySelector<HTMLButtonElement>('[data-notch-scale-action="auto"]')
        ?.setAttribute("aria-pressed", String(action === "auto"));
      setPrefs({ notchScale: value, notchScaleAuto: action === "auto" });
      if (isTauri) {
        void invoke("sync_tray_notch_size", { scale: value, auto: action === "auto" }).catch(() => {});
      }
      return;
    }

    const resetPages = target.closest<HTMLButtonElement>("[data-reset-notch-pages]");
    if (resetPages) {
      const pagesById = new Map(prefs.notchPages.map((page) => [page.id, page] as const));
      const notchPages = NOTCH_PAGES.flatMap(({ id }) => {
        const page = pagesById.get(id);
        return page ? [page] : [];
      });
      if (notchPages.every((page, index) => page.id === prefs.notchPages[index]?.id)) return;
      setPrefs({ notchPages });
      reRenderKeepingScroll();
      return;
    }

    const pageMove = target.closest<HTMLButtonElement>("[data-notch-page-move]");
    if (pageMove) {
      const pageId = pageMove.dataset.notchPageId;
      const index = prefs.notchPages.findIndex((page) => page.id === pageId);
      const direction = pageMove.dataset.notchPageMove === "up" ? -1 : 1;
      const nextIndex = index + direction;
      if (index < 0 || nextIndex < 0 || nextIndex >= prefs.notchPages.length) return;
      const notchPages = [...prefs.notchPages];
      [notchPages[index], notchPages[nextIndex]] = [notchPages[nextIndex], notchPages[index]];
      setPrefs({ notchPages });
      reRenderKeepingScroll();
      return;
    }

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
      if (key === "prayerLocation") {
        syncPrayerLocationRows();
        if (value !== "city" && activeMenu?.key === "prayerCity") closeMenu();
      }
      if (key === "aiGlow") {
        syncCustomGlowRows();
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

    const style = target.closest<HTMLElement>("[data-style]");
    if (style) {
      const value = style.dataset.style;
      if (value !== "classic" && value !== "floating") return;
      const notchStyle: Prefs["notchStyle"] = value;
      const liquidGlass = value === "floating" ? false : prefs.liquidGlass;
      setPrefs({ notchStyle, liquidGlass });
      reRenderKeepingScroll();
      return;
    }

    const contributing = target.closest<HTMLElement>("[data-contributing]");
    if (contributing) {
      openContributors();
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

    if (targetEl.closest('[data-color="botColor"]')) {
      paintBotPreviews();
      return;
    }

    const select = (event.target as Element | null)?.closest<HTMLSelectElement>("[data-pick]");
    const key = select?.dataset.pick as PrefKey | undefined;
    if (!select || !key) return;
    setPref(key, select.value as Prefs[PrefKey]);
  });

  content.addEventListener("input", (event) => {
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
      // Rest behind the loading frame when preloader is on, and always reset
      // the active pane back to General on exit so reopening starts fresh.
      clearPreloaderSchedule();
      resetPaneForReopen();
      syncNav();
      renderPane(false);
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
      if (whatsNewOpen || contributorsOpen) {
        if (contributorsOpen) closeContributors();
        else closeWhatsNew();
        return;
      }
      void hideWindow();
    }
  });

  window.addEventListener("resize", () => placeThumbs(true));

  window.addEventListener("storage", (event) => {
    if (event.key && event.key !== PREFS_KEY) return;
    prefs = readPrefs();
    if (active === "social") syncSocialPane();
  });

  if (isTauri) {
    // Alt+F4 is swallowed by Rust's CloseRequested, which tells us here so the
    // panel also goes away behind the loading frame and resets to General.
    void listen("settings://hiding", () => {
      clearPreloaderSchedule();
      resetPaneForReopen();
      syncNav();
      renderPane(false);
    });
    void listen<boolean>("piko://autostart", (event) => {
      startWithWindows = Boolean(event.payload);
      if (active === "general") renderPane(false);
    });
    void listen<{ scale: number; auto: boolean }>("piko://notch-size", (event) => {
      const { scale, auto } = event.payload;
      setPrefs({ notchScale: scale, notchScaleAuto: auto });
      if (active === "notch") renderPane(false);
    });
    // The payload reports whether the window was only minimised: a restore
    // from the taskbar keeps the panel as it was, every other showing (closed
    // or Alt+F4'd, then opened again) starts over — the pane back on General
    // and the preloader replayed (if enabled).
    void listen<boolean>("settings://shown", (event) => {
      const freshShow = event.payload !== true;
      prefs = readPrefs();
      if (freshShow) resetPaneForReopen();
      if (isTauri) {
        void invoke<boolean>("get_start_with_windows")
          .then((enabled) => {
            if (startWithWindows !== enabled) {
              startWithWindows = enabled;
              if (active === "general") renderPane(false);
            }
          })
          .catch(() => {});
      }
      syncNav();
      renderPane();
      consumePaneHint();
      if (freshShow) startSettingsPreloader(true);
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

/* ── loading overlay ──────────────────────────────────────────────── */

const settingsPreloader = document.getElementById("settings-preloader") as HTMLDivElement | null;
const preloaderFrame = settingsPreloader?.querySelector("iframe") as HTMLIFrameElement | null;
let preloaderTimers: number[] = [];
let pendingLoadFrame: HTMLIFrameElement | null = null;
let pendingLoadHandler: (() => void) | null = null;
/* Bumped whenever a run is cleared: a dismissal scheduled by an older run must
   never hide the overlay after the window has been put away behind it. */
let preloaderRun = 0;

/* Drop the scheduled dismissal and lift `is-done`, leaving the overlay up.
   Every entry point clears first so a second showing never races the first
   one's fade-out. */
function clearPreloaderSchedule(): void {
  preloaderRun += 1;
  preloaderTimers.forEach((id) => window.clearTimeout(id));
  preloaderTimers = [];
  if (pendingLoadFrame && pendingLoadHandler) {
    pendingLoadFrame.removeEventListener("load", pendingLoadHandler);
  }
  pendingLoadFrame = null;
  pendingLoadHandler = null;
  if (!prefs.settingsPreloader) {
    if (settingsPreloader) {
      settingsPreloader.hidden = true;
      settingsPreloader.classList.add("is-done");
    }
    return;
  }
  if (settingsPreloader) {
    settingsPreloader.hidden = false;
    settingsPreloader.classList.remove("is-done");
  }
}

/* (Re)start the overlay: clear whatever a previous showing left behind,
   optionally restart the iframe's morph, then dismiss it on the usual
   schedule. */
function startSettingsPreloader(replay: boolean): void {
  if (!settingsPreloader || !preloaderFrame) return;
  clearPreloaderSchedule();
  if (!prefs.settingsPreloader) return;

  if (replay) {
    // Reload instead of calling Preloader.replay(): a replay while the first
    // run is still busy is a silent no-op and would leave the overlay flat
    // for seconds. A reload always restarts the morph from the top.
    try {
      preloaderFrame.contentWindow?.location.reload();
    } catch {
      /* the frame may still be settling; its own load plays anyway */
    }
  }

  const finish = (): void => {
    pendingLoadFrame = null;
    pendingLoadHandler = null;
    const run = preloaderRun;
    let settled: unknown;
    try {
      settled = (preloaderFrame?.contentWindow as { Preloader?: { done?: () => unknown } } | null)?.Preloader?.done?.();
    } catch {
      /* cross-origin or not ready */
    }
    const hide = (): void => {
      if (run !== preloaderRun) return; // the window was closed or re-shown since
      settingsPreloader?.classList.add("is-done");
    };
    if (settled && typeof (settled as Promise<unknown>).then === "function") {
      // Fade the gray overlay together with the logo leaving rather than
      // waiting for the logo to finish first.
      preloaderTimers.push(window.setTimeout(hide, 760));
      void (settled as Promise<unknown>).then(hide, hide);
    } else {
      hide();
    }
  };

  const dismiss = (): void => {
    if (preloaderFrame.contentDocument?.readyState !== "complete") {
      pendingLoadFrame = preloaderFrame;
      pendingLoadHandler = finish;
      preloaderFrame.addEventListener("load", finish, { once: true });
    } else {
      finish();
    }
    // Safety net only: the promise above normally hides the overlay first.
    preloaderTimers.push(window.setTimeout(() => settingsPreloader?.classList.add("is-done"), 7000));
  };

  preloaderTimers.push(window.setTimeout(dismiss, 1400));
}

function boot(): void {
  try {
    renderNav();
  } catch (e) { console.error("renderNav error", e); }
  syncNav();
  renderPane();
  renderPane();
  syncHistoryButtons();
  consumePaneHint();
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

  // The browser preview has no showing event to drive it, so it runs the
  // sequence here. In Tauri the overlay is already up from the markup and the
  // first settings://shown restarts it — dismissing it now would only park the
  // panel behind a window that is still hidden.
  if (!isTauri) startSettingsPreloader(false);
  else if (!prefs.settingsPreloader && settingsPreloader) {
    settingsPreloader.hidden = true;
    settingsPreloader.classList.add("is-done");
  }
  if (isTauri) {
    void invoke<boolean>("get_start_with_windows")
      .then((enabled) => {
        startWithWindows = enabled;
        if (active === "general") renderPane(false);
      })
      .catch(() => {});
  }
  window.setTimeout(() => {
    win.classList.add("is-visible");
    placeThumbs();
    syncNav();
  }, 16);
  bindContent();
  bindWindow();

  const stripTitles = (root: ParentNode): void => {
    if (root instanceof HTMLElement && root.hasAttribute("title")) root.removeAttribute("title");
    root.querySelectorAll<HTMLElement>("[title]").forEach((el) => el.removeAttribute("title"));
  };
  stripTitles(win);
  new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.type === "attributes" && m.target instanceof HTMLElement) stripTitles(m.target);
      else if (m.type === "childList") {
        m.addedNodes.forEach((n) => {
          if (n instanceof HTMLElement) stripTitles(n);
        });
      }
    }
  }).observe(win, { childList: true, subtree: true, attributes: true, attributeFilter: ["title"] });

  nav.addEventListener("click", (event) => {
    const row = (event.target as Element | null)?.closest<HTMLElement>(".nav-row");
    if (row?.dataset.pane) setPane(row.dataset.pane);
  });
}

boot();
