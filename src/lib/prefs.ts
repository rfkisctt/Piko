// One preference store for two windows. The notch applies the values, the
// settings window edits them, and localStorage is the only thing they share —
// WebView2 fires a storage event in the other window, so a toggle lands in the
// notch without any IPC.
//
// The store is deliberately flat and typed: the settings window builds its
// controls from the same object the notch reads, so a key can never exist in
// one place and be missing in the other.

import { canonicalHotkey } from "./hotkeys";
import {
  clampClockOpacity,
  clampClockScale,
  clampClockStretch,
  clockFont,
  clockSize,
  type ClockAlign,
  type ClockFontId,
  type ClockNumeralId,
  type ClockSizePreset,
} from "./clock";
import CONTEXT7_SKILL from "../../system_prompts/skills/context7.md?raw";
import PONYTAILS_SKILL from "../../system_prompts/skills/ponytails.md?raw";
import GRAPHIFY_SKILL from "../../system_prompts/skills/graphify.md?raw";
import { defaultModelFor, normalizeProviderId, providerMeta } from "./ai-providers";

export type Prefs = {
  /* General */
  launchAtLogin: boolean;
  clock24: boolean;
  clockSeconds: boolean;
  showDate: boolean;
  openOn: "hover" | "click";
  pageIcons: boolean;
  animationSpeed: "normal" | "fast";
  reduceMotion: boolean;

  /* Appearance */
  notchStyle: "classic" | "floating";
  minimalNotch: boolean;

  /* The Ask Piko character. The shape keys and colour keys are the ones
     `src/notch/bot.ts` draws; an unknown value falls back to the default. */
  botShape:
    | "circle"
    | "pebble"
    | "squircle"
    | "capsule"
    | "cloud"
    | "hexagon"
    | "drop"
    | "ghost";
  botColor:
    | "cloud"
    | "ink"
    | "peach"
    | "coral"
    | "amber"
    | "mint"
    | "teal"
    | "sky"
    | "lavender"
    | "rose"
    | "graphite";

  /* Gradient. The shelf and the AI panel always share one colour set, so a
     change in either lands on both; the song keeps its own choice until it is
     synced to them. */
  aiGlow: "blue" | "violet" | "mint" | "rose" | "graphite" | "custom";
  songGradient: "album" | "blue" | "violet" | "mint" | "rose" | "graphite" | "custom";
  syncGradient: boolean;
  /* The three stops the "custom" preset paints with, written as hex so the
     settings window can hand them to a colour input. Order matches AI_GLOW:
     base, cool lobe, warm lobe. */
  customGlowA: string;
  customGlowB: string;
  customGlowC: string;
  /* Liquid glass: the gradient's own patch turns see-through so whatever
     sits behind the notch supplies the colour there; the shell stays black.
     The Desktop Clock reads this same switch and never gets a material
     setting of its own. */
  liquidGlass: boolean;

  /* Desktop Clock. It is a separate desktop window, so its whole visual state
     lives here: the settings pane writes it, the clock window applies it, and
     the storage event between the two is the live preview. Geometry is kept in
     logical pixels against the monitor's work area. */
  desktopClock: boolean;
  clockShowInBackground: boolean;
  clockLayer: "top" | "desktop";
  clockClickThrough: boolean;
  clockLocked: boolean;
  clockInteraction: "hover" | "click";
  clockCapturable: boolean;
  clockFont: ClockFontId;
  clockWeight: number;
  clockFontScale: number;
  clockLetterSpacing: number;
  clockCharWidth: number;
  clockStretch: number;
  clockNumerals: ClockNumeralId;
  clockFormat24: boolean;
  clockShowAmPm: boolean;
  clockDateShow: boolean;
  clockDateFormat: string;
  clockDateScale: number;
  clockColor: string;
  clockColorOpacity: number;
  /* How the colour field is written, not what the colour is: the clock always
     stores a hex value, this only decides the notation the user types in. */
  clockColorFormat: "hex" | "rgb" | "hsl";
  clockSizePreset: ClockSizePreset;
  clockWidth: number;
  clockHeight: number;
  clockAlign: ClockAlign;
  clockOffsetX: number;
  clockOffsetY: number;
  clockX: number;
  clockY: number;
  clockMonitor: string;
  clockSchemaVersion: number;

  /* Status ring */
  ring: boolean;
  ringSource: "battery" | "media" | "timer";
  ringThickness: number;
  ringGlow: boolean;

  /* Display */
  showBattery: boolean;
  batteryPriority: "auto" | "battery" | "music";
  showBars: boolean;

  /* Music and lyrics */
  showArt: boolean;
  lyrics: boolean;
  compactLyrics: boolean;
  showProgress: boolean;
  marquee: boolean;

  /* Notifications */
  notes: boolean;
  notesAgents: boolean;
  notesTimer: boolean;
  notesQuiet: boolean;
  notesDuration: number;

  /* To-do */
  todo: boolean;
  todoRollover: boolean;
  todoShowDone: boolean;
  todoSort: "manual" | "due";

  /* Calendar */
  calendar: boolean;
  weekStart: "mon" | "sun";
  calendarEvents: boolean;
  calendarCountdown: boolean;
  /* ISO country code whose public holidays the calendar marks in red. */
  holidayCountry: string;

  /* Water */
  water: boolean;
  waterGoal: number;
  waterReminder: number;
  waterUnit: "glass" | "ml";

  /* Prayer */
  prayer: boolean;
  prayerCity: string;
  prayerMadhab: "shafi" | "hanafi";
  prayerAdhan: boolean;

  /* Shelf */
  shelf: boolean;
  shelfClipboard: boolean;
  shelfDays: number;
  shelfDropzone: boolean;

  /* HUD and popups — one row per event kind, no master switch. */
  hudPosition: "auto" | "top" | "bottom";
  hudDuration: number;
  hudVolume: boolean;
  hudBrightness: boolean;
  hudCharging: boolean;
  hudDevice: boolean;
  hudAgent: boolean;

  /* Timer */
  timerChime: boolean;

  /* Piko AI */
  aiEnabled: boolean;
  /* Dismiss the panel when another app takes focus. The chat is always saved,
     so closing never loses a conversation. */
  aiCloseOnBlur: boolean;
  /* A screen-wide glow in the Piko AI gradient's colour. It is a separate
     click-through window, so the switch is what keeps it off the desktop. */
  agentAura: boolean;
  /* How much the built-in desktop agent may do without asking:
     "smart" only confirms payment, deletion, sending and secrets,
     "ask" confirms every action, "full" confirms nothing.
     "auto" is the old name for smart and is migrated on read. */
  agentAccess: "smart" | "ask" | "full";
  /* Send an obvious desktop command ("buka notepad") straight to the agent
     instead of answering it as chat. The Agent button still forces it. */
  agentAutoRoute: boolean;
  /* The live mini-map and step log inside the AI card while an agent runs. */
  agentLiveView: boolean;
  /* Use agent-desktop's own pointer overlay instead of Piko's painted cursor. */
  agentNativeCursor: boolean;
  /* A models.dev provider id (google, openrouter, nvidia, …). */
  aiProvider: string;
  /* OpenAI-compatible base URL unless the provider speaks its own shape. */
  aiEndpoint: string;
  aiModel: string;
  aiApiKey: string;
  /* Accelerators the user records in Settings, in the format hotkeys.ts
     parses: `ctrl+shift+space`, `ctrl+alt+a`, `tab`. */
  aiShortcut: string;
  agentShortcut: string;
  ocrShortcut: string;
  translateShortcut: string;

  /* Skills & MCP Extensions */
  skills: SkillItem[];
  mcpServers: McpServerItem[];
};

export type SkillItem = {
  id: string;
  name: string;
  description: string;
  content: string;
  enabled: boolean;
  isBuiltin?: boolean;
  author?: string;
  category?: string;
};

export type McpServerItem = {
  id: string;
  name: string;
  description?: string;
  type: "stdio" | "sse";
  command?: string;
  args?: string[];
  url?: string;
  enabled: boolean;
  isBuiltin?: boolean;
};

export const DEFAULT_BUILTIN_SKILLS: SkillItem[] = [
  {
    id: "builtin-context7",
    name: "Context7 (Token Optimizer)",
    description: "Extremely token-frugal AI context compression. Delivers current official documentation references with no filler.",
    content: CONTEXT7_SKILL.trimEnd(),
    enabled: true,
    isBuiltin: true,
    author: "Context7 Community",
    category: "Optimization",
  },
  {
    id: "builtin-ponytails",
    name: "Ponytails (Cupertino UI Engine)",
    description: "Modern Apple macOS/iOS UI design: precise typography, frosted blur, and layout that never shifts.",
    content: PONYTAILS_SKILL.trimEnd(),
    enabled: true,
    isBuiltin: true,
    author: "Ponytails Labs",
    category: "Design & UI",
  },
  {
    id: "builtin-graphify",
    name: "Graphify (Context Mapper)",
    description: "Maps the structure behind a question — code paths, schemas and dependencies — so the answer is accurate and complete.",
    content: GRAPHIFY_SKILL.trimEnd(),
    enabled: true,
    isBuiltin: true,
    author: "Graphify OSS",
    category: "Visualization",
  },
];

export const DEFAULT_BUILTIN_MCP: McpServerItem[] = [
  {
    id: "builtin-mcp-filesystem",
    name: "Local Filesystem MCP",
    description: "Safe access to the Downloads/Piko folder and local projects.",
    type: "stdio",
    command: "npx -y @modelcontextprotocol/server-filesystem",
    args: ["Downloads/Piko"],
    enabled: true,
    isBuiltin: true,
  },
];

export type PrefKey = keyof Prefs;

/** Old name kept so call sites written against the boolean-only store compile. */
export type SettingKey = PrefKey;

export const PREFS_KEY = "piko:prefs";

export const PREFS_DEFAULTS: Prefs = {
  launchAtLogin: false,
  clock24: true,
  clockSeconds: false,
  showDate: true,
  openOn: "hover",
  pageIcons: false,
  animationSpeed: "normal",
  reduceMotion: false,

  notchStyle: "classic",
  minimalNotch: false,
  botShape: "circle",
  botColor: "cloud",

  aiGlow: "blue",
  songGradient: "album",
  syncGradient: false,
  customGlowA: "#458fff",
  customGlowB: "#8f66ff",
  customGlowC: "#38d6f5",
  liquidGlass: false,

  desktopClock: false,
  clockShowInBackground: true,
  clockLayer: "top",
  clockClickThrough: true,
  clockLocked: false,
  clockInteraction: "hover",
  clockCapturable: true,
  clockFont: "sf",
  clockWeight: 600,
  clockFontScale: 100,
  clockLetterSpacing: -2,
  clockCharWidth: 100,
  clockStretch: 100,
  clockNumerals: "western",
  clockFormat24: true,
  clockShowAmPm: true,
  clockDateShow: true,
  clockDateFormat: "dddd, d MMMM",
  clockDateScale: 100,
  clockColor: "#ffffff",
  clockColorOpacity: 0,
  clockColorFormat: "hex",
  clockSizePreset: "medium",
  clockWidth: 500,
  clockHeight: 176,
  clockAlign: "center",
  clockOffsetX: 0,
  clockOffsetY: 0,
  clockX: 0,
  clockY: 0,
  clockMonitor: "primary",
  clockSchemaVersion: 3,

  ring: true,
  ringSource: "battery",
  ringThickness: 4,
  ringGlow: true,

  showBattery: true,
  batteryPriority: "auto",
  showBars: true,

  showArt: true,
  lyrics: false,
  compactLyrics: true,
  showProgress: true,
  marquee: true,

  notes: true,
  notesAgents: true,
  notesTimer: true,
  notesQuiet: false,
  notesDuration: 6,

  todo: false,
  todoRollover: true,
  todoShowDone: false,
  todoSort: "manual",

  calendar: false,
  weekStart: "mon",
  calendarEvents: true,
  calendarCountdown: true,
  holidayCountry: "ID",

  water: false,
  waterGoal: 8,
  waterReminder: 45,
  waterUnit: "glass",

  prayer: false,
  prayerCity: "Jakarta",
  prayerMadhab: "shafi",
  prayerAdhan: true,

  shelf: true,
  shelfClipboard: true,
  shelfDays: 7,
  shelfDropzone: true,

  hudPosition: "auto",
  hudDuration: 4,
  hudVolume: true,
  hudBrightness: true,
  hudCharging: true,
  hudDevice: true,
  hudAgent: true,

  timerChime: false,

  aiEnabled: true,
  aiCloseOnBlur: true,
  agentAura: true,
  agentAccess: "smart",
  agentAutoRoute: true,
  agentLiveView: true,
  agentNativeCursor: false,
  aiProvider: "google",
  aiEndpoint: "https://generativelanguage.googleapis.com/v1beta",
  aiModel: "gemini-flash-latest",
  aiApiKey: "",
  aiShortcut: "ctrl+shift+space",
  agentShortcut: "ctrl+alt+a",
  ocrShortcut: "ctrl+alt+t",
  translateShortcut: "tab",
  skills: [...DEFAULT_BUILTIN_SKILLS],
  mcpServers: [...DEFAULT_BUILTIN_MCP],
};

/* Model ids that only existed in the old four-provider dropdown. They are no
   longer in the catalogue, so a saved pick has to slide to the new default. */
const LEGACY_AI_MODELS = new Set([
  "gemini-2.0-flash",
  "gemini-1.5-flash",
  "gemini-1.5-pro",
  "gpt-4o-mini",
  "gpt-4o",
  "gpt-3.5-turbo",
  "claude-3-5-sonnet-20241022",
  "claude-3-5-haiku-20241022",
  "claude-3-opus-20240229",
  "grok-2",
  "grok-2-mini",
  "grok-beta",
]);

export function readPrefs(): Prefs {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...PREFS_DEFAULTS, skills: [...DEFAULT_BUILTIN_SKILLS], mcpServers: [...DEFAULT_BUILTIN_MCP] };
    const saved = JSON.parse(raw) as Partial<Prefs>;
    const merged = { ...PREFS_DEFAULTS, ...saved };
    // Shortcuts used to be a handful of dash-joined presets. They are recorded
    // now, so everything is stored in the canonical `ctrl+alt+t` form.
    merged.aiShortcut = canonicalHotkey(merged.aiShortcut, PREFS_DEFAULTS.aiShortcut);
    merged.agentShortcut = canonicalHotkey(merged.agentShortcut, PREFS_DEFAULTS.agentShortcut);
    merged.ocrShortcut = canonicalHotkey(merged.ocrShortcut, PREFS_DEFAULTS.ocrShortcut);
    merged.translateShortcut = canonicalHotkey(
      merged.translateShortcut,
      PREFS_DEFAULTS.translateShortcut,
    );

    // "auto" was the old middle access level; it now means "smart".
    if ((merged.agentAccess as string) === "auto") merged.agentAccess = "smart";
    if (merged.agentAccess !== "ask" && merged.agentAccess !== "full") {
      merged.agentAccess = "smart";
    }

    // Preferences written by the old four-provider build carry aliases
    // (gemini, claude, grok) and model ids the catalogue has since dropped.
    const provider = normalizeProviderId(String(merged.aiProvider || PREFS_DEFAULTS.aiProvider));
    merged.aiProvider = provider;
    if (typeof merged.aiEndpoint !== "string" || !merged.aiEndpoint.trim()) {
      merged.aiEndpoint = providerMeta(provider)?.endpoint ?? "";
    }
    if (!merged.aiModel || LEGACY_AI_MODELS.has(merged.aiModel)) {
      merged.aiModel = defaultModelFor(provider);
    }

    // Ensure Skills array is populated and contains default built-ins
    if (!Array.isArray(merged.skills) || merged.skills.length === 0) {
      merged.skills = DEFAULT_BUILTIN_SKILLS.map((s) => ({ ...s }));
    } else {
      for (const builtin of DEFAULT_BUILTIN_SKILLS) {
        const stored = merged.skills.find((s) => s.id === builtin.id);
        if (!stored) {
          merged.skills.push({ ...builtin });
          continue;
        }
        // The built-ins ship with the app, so their wording must follow the app
        // version rather than the copy saved on first run: that saved text is
        // pasted into every prompt, and an older build wrote it in another
        // language. The user's on/off choice survives, the text does not.
        Object.assign(stored, {
          name: builtin.name,
          description: builtin.description,
          content: builtin.content,
          author: builtin.author,
          category: builtin.category,
          isBuiltin: true,
        });
      }
    }

    // Ensure MCP Servers array is populated
    if (!Array.isArray(merged.mcpServers) || merged.mcpServers.length === 0) {
      merged.mcpServers = DEFAULT_BUILTIN_MCP.map((m) => ({ ...m }));
    }

    // Apple Lock Screen clock normalization: bounded stretch & scale, centered
    // default for upgraded installs, and iOS 26 unified SF font migration.
    merged.clockStretch = clampClockStretch(Number(merged.clockStretch));
    merged.clockCapturable = true;
    merged.clockShowInBackground = true;
    merged.clockInteraction = "hover";
    merged.clockCharWidth = 100;
    merged.clockDateScale = 100;
    merged.clockDateFormat = "dddd, d MMMM";
    if ((merged.clockFont as string) === "tall") {
      merged.clockFont = "sf";
      if (merged.clockStretch < 130) merged.clockStretch = 148;
    }
    if (typeof saved.clockSchemaVersion !== "number" || saved.clockSchemaVersion < 3) {
      if (merged.clockSizePreset === "small") merged.clockFontScale = 78;
      else if (merged.clockSizePreset === "large" || merged.clockSizePreset === "xlarge") {
        merged.clockFontScale = 128;
      } else {
        merged.clockFontScale = 100;
      }
      merged.clockSizePreset = "medium";
      merged.clockAlign = "center";
      merged.clockOffsetX = 0;
      merged.clockOffsetY = 0;
      const dims = clockSize("medium");
      merged.clockWidth = dims.width;
      merged.clockHeight = dims.height;
      merged.clockSchemaVersion = 3;
    }
    merged.clockSizePreset = "medium";
    merged.clockFontScale = clampClockScale(Number(merged.clockFontScale));
    merged.clockColorOpacity = clampClockOpacity(Number(merged.clockColorOpacity));
    const fontMeta = clockFont(merged.clockFont);
    merged.clockFont = fontMeta.id;
    merged.clockWeight = fontMeta.weight;
    merged.clockLetterSpacing = fontMeta.tracking;

    return merged;
  } catch {
    return { ...PREFS_DEFAULTS, skills: [...DEFAULT_BUILTIN_SKILLS], mcpServers: [...DEFAULT_BUILTIN_MCP] };
  }
}

export function writePrefs(next: Prefs): void {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
  } catch {
    /* a locked store only means the choice lasts until the app closes */
  }
}

/* `storage` fires in every other window of the same origin, which is exactly
   the notch when the settings window flips a switch. */
export function onPrefsChange(handler: (prefs: Prefs) => void): void {
  window.addEventListener("storage", (event) => {
    if (event.key && event.key !== PREFS_KEY) return;
    handler(readPrefs());
  });
}
