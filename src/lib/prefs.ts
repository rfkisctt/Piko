import { canonicalHotkey } from "./hotkeys";
import { defaultModelFor, normalizeProviderId, providerMeta } from "./ai-providers";
import type { BotColor } from "../notch/bot";

export const NOTCH_PAGES = [
  { id: "now", label: "Now playing" },
  { id: "shelf", label: "Shelf" },
  { id: "timer", label: "Timer" },
  { id: "calendar", label: "Calendar" },
  { id: "reminders", label: "Reminders and note" },
  { id: "money", label: "Money" },
  { id: "weather", label: "Weather" },
  { id: "github", label: "GitHub" },
  { id: "social", label: "Social" },
  { id: "sysmon", label: "System Monitor" },
  { id: "prayer", label: "Prayer" },
] as const;

export type NotchPageId = (typeof NOTCH_PAGES)[number]["id"];
type NotchPagePreference = { id: NotchPageId; enabled: boolean };

export type Prefs = {
  /* General */
  clock24: boolean;
  clockSeconds: boolean;
  showDate: boolean;
  openOn: "hover" | "click";
  animationSpeed: "normal" | "fast";
  reduceMotion: boolean;

  /* Appearance */
  notchStyle: "classic" | "floating";
  minimalNotch: boolean;
  notchScale: number;
  notchScaleAuto: boolean;
  notchPages: NotchPagePreference[];

  /* The Ask Piko character*/
  botShape:
    | "circle"
    | "pebble"
    | "squircle"
    | "capsule"
    | "cloud"
    | "hexagon"
    | "drop"
    | "ghost";
  botColor: BotColor;

  aiGlow: "blue" | "violet" | "mint" | "rose" | "graphite" | "custom";
  songGradient: "album" | "blue" | "violet" | "mint" | "rose" | "graphite" | "custom";
  syncGradient: boolean;
  customGlowA: string;
  customGlowB: string;
  customGlowC: string;
  liquidGlass: boolean;

  /* Status ring */
  ring: boolean;

  /* Display */
  showBattery: boolean;
  batteryPriority: "auto" | "battery" | "music";
  showBars: boolean;

  /* Music and lyrics */
  showArt: boolean;
  lyrics: boolean;
  compactLyrics: boolean;
  showProgress: boolean;

  /* Notifications */
  notes: boolean;
  notesQuiet: boolean;

  /* To-do */
  todo: boolean;

  /* Calendar */
  calendar: boolean;
  weekStart: "mon" | "sun";
  calendarEvents: boolean;
  holidayCountry: string;

  /* Prayer schedules and reminders. */
  prayerLocation: "city" | "my-location";
  prayerCity: string;
  prayerCountry: string;
  prayerLatitude: number | null;
  prayerLongitude: number | null;
  prayerReligion:
    | "islam"
    | "christianity"
    | "judaism"
    | "hinduism"
    | "buddhism"
    | "sikhism"
    | "confucianism";
  prayerMethod: "20" | "1" | "2" | "3" | "4" | "5" | "13";
  prayerReminder: boolean;
  prayerPreReminder: boolean;
  prayerSound: boolean;
  prayerPauseMedia: boolean;
  prayerFineTune: "all" | "fajr" | "dhuhr" | "asr" | "maghrib" | "isha";
  prayerShift: number;

  /* Shelf */
  shelf: boolean;

  /* Social tab */
  socialAccounts: SocialAccount[];

  /* HUD and popups */
  hudDuration: number;
  hudVolume: boolean;
  hudBrightness: boolean;
  hudCharging: boolean;
  hudDevice: boolean;
  hudAgent: boolean;
  hudTooltips: boolean;

  /* Timer */
  timerChime: boolean;

  /* Preloader */
  settingsPreloader: boolean;

  /* Piko AI */
  aiEnabled: boolean;
  aiCloseOnBlur: boolean;
  agentAura: boolean;
  agentAccess: "smart" | "ask" | "full";
  agentAutoRoute: boolean;
  agentLiveView: boolean;
  agentNativeCursor: boolean;
  aiProvider: string;
  aiEndpoint: string;
  aiModel: string;
  aiApiKey: string;
  aiShortcut: string;
  agentShortcut: string;
  ocrShortcut: string;
  translateShortcut: string;

};

export type SocialPlatform = "tiktok" | "instagram" | "x" | "threads" | "bluesky";

export type SocialAccount = {
  id: string;
  platform: SocialPlatform;
  username: string;
};

export const SOCIAL_PLATFORMS: SocialPlatform[] = [
  "tiktok",
  "instagram",
  "x",
  "threads",
  "bluesky",
];

const DEFAULT_SOCIAL_ACCOUNTS: SocialAccount[] = [
  { id: "social-tiktok", platform: "tiktok", username: "" },
  { id: "social-instagram", platform: "instagram", username: "" },
];

export type PrefKey = keyof Prefs;

export const PREFS_KEY = "piko:prefs";

export const PREFS_DEFAULTS: Prefs = {
  clock24: true,
  clockSeconds: false,
  showDate: true,
  openOn: "hover",
  animationSpeed: "normal",
  reduceMotion: false,

  notchStyle: "classic",
  minimalNotch: false,
  notchScale: 85,
  notchScaleAuto: true,
  notchPages: NOTCH_PAGES.map(({ id }) => ({ id, enabled: true })),
  botShape: "circle",
  botColor: "cloud",

  aiGlow: "blue",
  songGradient: "album",
  syncGradient: false,
  customGlowA: "#458fff",
  customGlowB: "#8f66ff",
  customGlowC: "#38d6f5",
  liquidGlass: false,

  ring: true,

  showBattery: true,
  batteryPriority: "auto",
  showBars: true,

  showArt: true,
  lyrics: false,
  compactLyrics: true,
  showProgress: true,

  notes: true,
  notesQuiet: false,

  todo: false,

  socialAccounts: DEFAULT_SOCIAL_ACCOUNTS.map((account) => ({ ...account })),

  calendar: false,
  weekStart: "mon",
  calendarEvents: true,
  holidayCountry: "ID",

  prayerLocation: "city",
  prayerCity: "Bengkulu",
  prayerCountry: "Indonesia",
  prayerLatitude: null,
  prayerLongitude: null,
  prayerReligion: "islam",
  prayerMethod: "20",
  prayerReminder: true,
  prayerPreReminder: false,
  prayerSound: false,
  prayerPauseMedia: false,
  prayerFineTune: "fajr",
  prayerShift: 0,

  shelf: true,

  hudDuration: 4,
  hudVolume: true,
  hudBrightness: true,
  hudCharging: true,
  hudDevice: true,
  hudAgent: true,
  hudTooltips: true,

  timerChime: false,

  settingsPreloader: true,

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
};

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

const DESKTOP_CLOCK_PREF_KEYS = [
  "desktopClock",
  "clockClickThrough",
  "clockLocked",
  "clockFont",
  "clockFontScale",
  "clockStretch",
  "clockNumerals",
  "clockFormat24",
  "clockDateShow",
  "clockColor",
  "clockColorOpacity",
  "clockSizePreset",
  "clockAlign",
  "clockOffsetX",
  "clockOffsetY",
  "clockX",
  "clockY",
  "clockMonitor",
  "clockSchemaVersion",
  "clockCapturable",
  "clockCharWidth",
  "clockLetterSpacing",
  "clockDateScale",
  "clockColorFormat",
  "clockLayer",
] as const;
type DesktopClockPrefKey = (typeof DESKTOP_CLOCK_PREF_KEYS)[number];

const REMOVED_EXTENSION_PREF_KEYS = ["skills", "mcpServers"] as const;
type RemovedExtensionPrefKey = (typeof REMOVED_EXTENSION_PREF_KEYS)[number];
const REMOVED_GLASS_PREF_KEYS = ["glassBlur", "glassFrost", "glassRefraction"] as const;
type RemovedGlassPrefKey = (typeof REMOVED_GLASS_PREF_KEYS)[number];

function normalizeNotchPages(value: unknown): NotchPagePreference[] {
  const pages: NotchPagePreference[] = [];
  const seen = new Set<NotchPageId>();

  if (Array.isArray(value)) {
    for (const entry of value) {
      if (!entry || typeof entry !== "object") continue;
      const savedPage = entry as { id?: unknown; enabled?: unknown };
      const page = NOTCH_PAGES.find((candidate) => candidate.id === savedPage.id);
      if (!page || seen.has(page.id) || typeof savedPage.enabled !== "boolean") continue;
      seen.add(page.id);
      pages.push({ id: page.id, enabled: savedPage.enabled });
    }
  }

  for (const { id } of NOTCH_PAGES) {
    if (!seen.has(id)) pages.push({ id, enabled: true });
  }
  if (!pages.some((page) => page.enabled)) pages[0].enabled = true;
  return pages;
}

export function readPrefs(): Prefs {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...PREFS_DEFAULTS };
    const saved = JSON.parse(raw) as Partial<Prefs> &
      Partial<
        Record<DesktopClockPrefKey | RemovedExtensionPrefKey | RemovedGlassPrefKey, unknown>
      >;
    const merged = { ...PREFS_DEFAULTS, ...saved };
    let removedLegacyPrefs = false;
    for (const key of [
      ...DESKTOP_CLOCK_PREF_KEYS,
      ...REMOVED_EXTENSION_PREF_KEYS,
      ...REMOVED_GLASS_PREF_KEYS,
    ]) {
      if (Object.prototype.hasOwnProperty.call(merged, key)) {
        delete merged[key];
        removedLegacyPrefs = true;
      }
    }
    const savedNotchPages = saved.notchPages;
    merged.notchPages = normalizeNotchPages(savedNotchPages);
    if (
      savedNotchPages !== undefined &&
      JSON.stringify(savedNotchPages) !== JSON.stringify(merged.notchPages)
    ) {
      removedLegacyPrefs = true;
    }
    if (typeof merged.settingsPreloader !== "boolean") {
      merged.settingsPreloader = PREFS_DEFAULTS.settingsPreloader;
    }
    merged.aiCloseOnBlur = true;
    merged.agentAura = true;
    if (merged.prayerLocation !== "my-location") merged.prayerLocation = "city";
    if (typeof merged.prayerCity !== "string") {
      merged.prayerCity = PREFS_DEFAULTS.prayerCity;
    } else {
      merged.prayerCity = merged.prayerCity.trim().slice(0, 80);
    }
    if (typeof merged.prayerCountry !== "string" || !merged.prayerCountry.trim()) {
      merged.prayerCountry = PREFS_DEFAULTS.prayerCountry;
    } else {
      merged.prayerCountry = merged.prayerCountry.trim().slice(0, 80);
    }
    if (
      typeof merged.prayerLatitude !== "number" ||
      !Number.isFinite(merged.prayerLatitude) ||
      Math.abs(merged.prayerLatitude) > 90 ||
      typeof merged.prayerLongitude !== "number" ||
      !Number.isFinite(merged.prayerLongitude) ||
      Math.abs(merged.prayerLongitude) > 180
    ) {
      merged.prayerLatitude = null;
      merged.prayerLongitude = null;
    }
    if (
      ![
        "islam",
        "christianity",
        "judaism",
        "hinduism",
        "buddhism",
        "sikhism",
        "confucianism",
      ].includes(merged.prayerReligion)
    ) {
      merged.prayerReligion = PREFS_DEFAULTS.prayerReligion;
    }
    if (!["20", "1", "2", "3", "4", "5", "13"].includes(merged.prayerMethod)) {
      merged.prayerMethod = PREFS_DEFAULTS.prayerMethod;
    }
    if (!["all", "fajr", "dhuhr", "asr", "maghrib", "isha"].includes(merged.prayerFineTune)) {
      merged.prayerFineTune = PREFS_DEFAULTS.prayerFineTune;
    }
    if (typeof merged.prayerShift !== "number" || !Number.isFinite(merged.prayerShift)) {
      merged.prayerShift = PREFS_DEFAULTS.prayerShift;
    } else {
      merged.prayerShift = Math.round(Math.max(-60, Math.min(60, merged.prayerShift)));
    }
    for (const key of [
      "prayerReminder",
      "prayerPreReminder",
      "prayerSound",
      "prayerPauseMedia",
    ] as const) {
      if (typeof merged[key] !== "boolean") merged[key] = PREFS_DEFAULTS[key];
    }
    const notchScale = merged.notchScale;
    merged.notchScale =
      typeof notchScale === "number" && Number.isFinite(notchScale)
        ? Math.round(Math.max(50, Math.min(150, notchScale)))
        : PREFS_DEFAULTS.notchScale;
    if (typeof saved.notchScaleAuto === "boolean") {
      merged.notchScaleAuto = saved.notchScaleAuto;
      if (merged.notchScaleAuto && merged.notchScale !== 85) {
        merged.notchScale = 85;
        removedLegacyPrefs = true;
      }
    } else {
      merged.notchScaleAuto = saved.notchScale === undefined || saved.notchScale === 100;
      if (merged.notchScaleAuto) merged.notchScale = 85;
      removedLegacyPrefs = true;
    }
    merged.aiShortcut = canonicalHotkey(merged.aiShortcut, PREFS_DEFAULTS.aiShortcut);
    merged.agentShortcut = canonicalHotkey(merged.agentShortcut, PREFS_DEFAULTS.agentShortcut);
    merged.ocrShortcut = canonicalHotkey(merged.ocrShortcut, PREFS_DEFAULTS.ocrShortcut);
    merged.translateShortcut = canonicalHotkey(
      merged.translateShortcut,
      PREFS_DEFAULTS.translateShortcut,
    );

    if ((merged.agentAccess as string) === "auto") merged.agentAccess = "smart";
    if (merged.agentAccess !== "ask" && merged.agentAccess !== "full") {
      merged.agentAccess = "smart";
    }

    const provider = normalizeProviderId(String(merged.aiProvider || PREFS_DEFAULTS.aiProvider));
    merged.aiProvider = provider;
    if (typeof merged.aiEndpoint !== "string" || !merged.aiEndpoint.trim()) {
      merged.aiEndpoint = providerMeta(provider)?.endpoint ?? "";
    }
    if (!merged.aiModel || LEGACY_AI_MODELS.has(merged.aiModel)) {
      merged.aiModel = defaultModelFor(provider);
    }

    const savedSocial = (merged as Partial<Prefs>).socialAccounts;
    if (!Array.isArray(savedSocial)) {
      merged.socialAccounts = DEFAULT_SOCIAL_ACCOUNTS.map((account) => ({ ...account }));
    } else {
      const seen = new Set<string>();
      merged.socialAccounts = savedSocial
        .filter((account): account is SocialAccount => {
          if (!account || typeof account !== "object") return false;
          if (!SOCIAL_PLATFORMS.includes(account.platform)) return false;
          if (typeof account.id !== "string" || !account.id) return false;
          if (seen.has(account.id)) return false;
          seen.add(account.id);
          return true;
        })
        .slice(0, 6)
        .map((account) => ({
          id: account.id,
          platform: account.platform,
          username: typeof account.username === "string" ? account.username.trim() : "",
        }));
    }

    if (removedLegacyPrefs) {
      try {
        window.localStorage.setItem(PREFS_KEY, JSON.stringify(merged));
      } catch {
      }
    }

    return merged;
  } catch {
    return { ...PREFS_DEFAULTS };
  }
}

export function writePrefs(next: Prefs): void {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
  } catch {
  }
}

export function onPrefsChange(handler: (prefs: Prefs) => void): void {
  window.addEventListener("storage", (event) => {
    if (event.key && event.key !== PREFS_KEY) return;
    handler(readPrefs());
  });
}
