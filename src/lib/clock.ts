// The Desktop Clock's shared vocabulary: fonts, numeral systems, colours,
// alignment maths and the time/date formatter. The widget page and the
// Settings pane both read from here, so a preset can never mean one thing on
// the desktop and another in the panel.
//
// Framework-free on purpose: `clock.ts` (the window) and `settings.ts` (the
// pane) are two different pages, and neither should own the other's copy.

import "@fontsource/quicksand/500.css";
import "@fontsource/quicksand/700.css";
import "@fontsource/saira-stencil-one/400.css";
import "@fontsource/roboto-slab/400.css";
import "@fontsource/roboto-slab/700.css";

export type ClockFontId =
  | "sf"
  | "tall"
  | "thin"
  | "rounded"
  | "serif"
  | "stencil"
  | "black"
  | "rails"
  | "slab";

export type ClockNumeralId =
  | "western"
  | "arabic"
  | "persian"
  | "devanagari"
  | "bengali"
  | "thai"
  | "fullwidth";

export type ClockAlign =
  | "free"
  | "left"
  | "center"
  | "right"
  | "top"
  | "middle"
  | "bottom"
  | "top-left"
  | "top-center"
  | "top-right"
  | "bottom-left"
  | "bottom-center"
  | "bottom-right";

export type ClockSizePreset = "small" | "medium" | "large" | "xlarge" | "custom";

export const CLOCK_STRETCH_MIN = 100;
export const CLOCK_STRETCH_MAX = 175;
export const CLOCK_SCALE_MIN = 70;
export const CLOCK_SCALE_MAX = 140;
export const CLOCK_OPACITY_MIN = 0;
export const CLOCK_OPACITY_MAX = 100;

export function clampClockStretch(value: number): number {
  if (!Number.isFinite(value)) return CLOCK_STRETCH_MIN;
  return Math.max(CLOCK_STRETCH_MIN, Math.min(CLOCK_STRETCH_MAX, Math.round(value)));
}

export function clampClockScale(value: number): number {
  if (!Number.isFinite(value)) return 100;
  return Math.max(CLOCK_SCALE_MIN, Math.min(CLOCK_SCALE_MAX, Math.round(value)));
}

export function clampClockOpacity(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(CLOCK_OPACITY_MIN, Math.min(CLOCK_OPACITY_MAX, Math.round(value)));
}

export type ClockFont = {
  id: ClockFontId;
  label: string;
  /* Primary typeface stack without generic tail so script fallbacks can sit
     after the display face instead of hijacking every preset into Segoe UI. */
  family: string;
  generic: "sans-serif" | "serif";
  stretch: "normal" | "condensed";
  /* The weight the preset is drawn with when it is picked. */
  weight: number;
  /* Preset-only tracking: Rails and Stencil need air, Thin needs less. */
  tracking: number;
  /* The characteristic Apple style this preset is imitating, for the tile. */
  note: string;
};

export const CLOCK_FONTS: ClockFont[] = [
  {
    id: "sf",
    label: "San Francisco",
    family: '"SF Pro", "SF Pro Display", "Segoe UI Variable Display", "Segoe UI"',
    generic: "sans-serif",
    stretch: "normal",
    weight: 600,
    tracking: -2,
    note: "Default",
  },
  {
    id: "thin",
    label: "Thin",
    family: '"SF Pro", "SF Pro Display", "Segoe UI Variable Display", "Segoe UI Light"',
    generic: "sans-serif",
    stretch: "normal",
    weight: 200,
    tracking: 1,
    note: "Light",
  },
  {
    id: "rounded",
    label: "Rounded",
    family: '"Clock Rounded", "Quicksand", "SF Pro Rounded"',
    generic: "sans-serif",
    stretch: "normal",
    weight: 400,
    tracking: 0,
    note: "Rounded",
  },
  {
    id: "serif",
    label: "Serif",
    family: '"New York", "Georgia", "Times New Roman"',
    generic: "serif",
    stretch: "normal",
    weight: 600,
    tracking: -1,
    note: "Editorial",
  },
  {
    id: "stencil",
    label: "Stencil",
    family: '"Clock Stencil", "Saira Stencil One", "Impact"',
    generic: "sans-serif",
    stretch: "normal",
    weight: 400,
    tracking: 1,
    note: "Stencil",
  },
  {
    id: "black",
    label: "Black",
    family: '"Clock Black", "SF Pro"',
    generic: "sans-serif",
    stretch: "normal",
    weight: 400,
    tracking: -2,
    note: "Heavy",
  },
  {
    id: "slab",
    label: "Slab",
    family: '"Roboto Slab", "Rockwell"',
    generic: "serif",
    stretch: "normal",
    weight: 500,
    tracking: -1,
    note: "Slab",
  },
  {
    id: "rails",
    label: "Rails",
    family: '"Clock Rail", "Arial Narrow", "Bahnschrift"',
    generic: "sans-serif",
    stretch: "normal",
    weight: 400,
    tracking: 1,
    note: "Rail",
  },
];

export function clockFont(id: string): ClockFont {
  if (id === "tall") return CLOCK_FONTS[0];
  return CLOCK_FONTS.find((font) => font.id === id) ?? CLOCK_FONTS[0];
}

export type ClockNumeral = {
  id: ClockNumeralId;
  label: string;
  digits: string;
  sample: string;
  /* Script-specific fallback placed AFTER the chosen display face so the
     date, colons, and script-capable faces keep the user's selected font. */
  fallback: string;
};

export const CLOCK_NUMERALS: ClockNumeral[] = [
  {
    id: "western",
    label: "Western Arabic",
    digits: "0123456789",
    sample: "12:34",
    fallback: '"SF Pro", "Segoe UI"',
  },
  {
    id: "arabic",
    label: "Arabic-Indic",
    digits: "٠١٢٣٤٥٦٧٨٩",
    sample: "١٢:٣٤",
    fallback: '"Segoe UI", "Traditional Arabic", "Arial"',
  },
  {
    id: "persian",
    label: "Persian",
    digits: "۰۱۲۳۴۵۶۷۸۹",
    sample: "۱۲:۳۴",
    fallback: '"Segoe UI", "Tahoma", "Arial"',
  },
  {
    id: "devanagari",
    label: "Devanagari",
    digits: "०१२३४५६७८९",
    sample: "१२:३४",
    fallback: '"Nirmala UI", "Mangal", "Segoe UI"',
  },
  {
    id: "bengali",
    label: "Bengali",
    digits: "০১২৩৪৫৬৭৮৯",
    sample: "১২:৩৪",
    fallback: '"Nirmala UI", "Vrinda", "Segoe UI"',
  },
  {
    id: "thai",
    label: "Thai",
    digits: "๐๑๒๓๔๕๖๗๘๙",
    sample: "๑๒:๓๔",
    fallback: '"Leelawadee UI", "Tahoma", "Segoe UI"',
  },
  {
    id: "fullwidth",
    label: "Fullwidth",
    digits: "０１２３４５６７８９",
    sample: "１２：３４",
    fallback: '"Yu Gothic UI", "Meiryo UI", "Segoe UI"',
  },
];

export function clockNumeral(id: string): ClockNumeral {
  return CLOCK_NUMERALS.find((set) => set.id === id) ?? CLOCK_NUMERALS[0];
}

/** Composes the CSS font-family stack with the chosen display font first,
 *  followed by the script fallback and generic family at the very end. */
export function resolveClockFontFamily(fontId: string, numeralId: string): string {
  const font = clockFont(fontId);
  if (numeralId === "western") {
    return `${font.family}, system-ui, ${font.generic}`;
  }
  return `${font.family}, ${clockNumeral(numeralId).fallback}, system-ui, ${font.generic}`;
}

/** Only the primary iOS 26 default SF face (with Western numerals) supports tall stretching. */
export function clockFontSupportsStretch(fontId: string, numeralId: string): boolean {
  return (fontId === "sf" || fontId === "tall") && numeralId === "western";
}

export type ClockStretchLayout = {
  /** Primary typeface family override when SF stretches tall into `Clock Tall`. */
  effectiveFamily: string;
  /** Font weight used with `effectiveFamily`. */
  effectiveWeight: number;
  /** Tracking used with `effectiveFamily`. */
  effectiveTracking: number;
  /** Factor applied directly to fontSize so stroke thickness grows cleanly. */
  sizeFactor: number;
  /** Horizontal scale applied to the digits element. */
  scaleX: number;
  /** Vertical scale applied to the digits element. */
  scaleY: number;
};

/** Computes Apple iOS 26 style optical stretch: ONLY Default SF (+ Western
 *  numerals) stretches tall into Apple's condensed Lock Screen face; all other
 *  fonts stay fixed-aspect at their true proportions. */
export function resolveClockStretch(
  fontId: ClockFontId,
  numeralId: string,
  stretchPct: number,
): ClockStretchLayout {
  const base = clockFont(fontId);
  // Windows script fallback digits (Arabic-Indic, Persian, Devanagari, Fullwidth)
  // have wider tabular sidebearings, so pull tracking slightly tighter.
  const scriptTracking =
    numeralId === "arabic" || numeralId === "persian"
      ? Math.min(base.tracking, -4)
      : numeralId === "fullwidth"
        ? Math.min(base.tracking, -6)
        : numeralId !== "western"
          ? Math.min(base.tracking, -3)
          : base.tracking;
  if (!clockFontSupportsStretch(base.id, numeralId)) {
    return {
      effectiveFamily: resolveClockFontFamily(base.id, numeralId),
      effectiveWeight: base.weight,
      effectiveTracking: scriptTracking,
      sizeFactor: 1,
      scaleX: 1,
      scaleY: 1,
    };
  }

  const stretch = clampClockStretch(stretchPct) / 100;
  // Once stretched >= 120%, switch into Apple's genuine LockTime26 `Clock Tall`
  // face (`tall.ttf` = SFPro-LightUltraCondensed) while keeping bold iOS 26
  // visual presence (preventing thin condensed glyphs from looking tiny).
  if (stretch >= 1.2) {
    const tallT = (stretch - 1.2) / 0.55;
    return {
      effectiveFamily: '"Clock Tall", "SF Pro", system-ui, sans-serif',
      effectiveWeight: 400,
      effectiveTracking: 0,
      sizeFactor: Math.pow(stretch, 1.06),
      scaleX: 1.22 - tallT * 0.14,
      scaleY: Math.pow(stretch, 0.14),
    };
  }

  const p = Math.max(0, Math.min(1, (stretch - 1) / 0.2));
  const sizeFactor = 1 + p * 0.2;
  return {
    effectiveFamily: resolveClockFontFamily("sf", numeralId),
    effectiveWeight: Math.round(580 - p * 230),
    effectiveTracking: Math.round(base.tracking + p * 2),
    sizeFactor,
    scaleX: 1 - p * 0.36,
    scaleY: (stretch * (1 + p * 0.04)) / sizeFactor,
  };
}

/** Rewrites ASCII digits into the chosen numeral system, one character at a
 *  time, so colons, spaces and AM/PM keep their position and the label never
 *  reverses or reshapes. */
export function toClockDigits(text: string, numerals: string): string {
  const set = clockNumeral(numerals).digits;
  return text.replace(/[0-9]/g, (digit) => set[Number(digit)]);
}

export type ClockColorPreset = { id: string; label: string; value: string };

/* The lock screen's colour row: neutrals first, then the spectrum in the
   order iOS shows it. */
export const CLOCK_COLORS: ClockColorPreset[] = [
  { id: "white", label: "White", value: "#ffffff" },
  { id: "gray", label: "Gray", value: "#8e8e93" },
  { id: "black", label: "Black", value: "#000000" },
  { id: "red", label: "Red", value: "#ff3b30" },
  { id: "orange", label: "Orange", value: "#ff9500" },
  { id: "yellow", label: "Yellow", value: "#ffcc00" },
  { id: "lime", label: "Lime", value: "#b6f24a" },
  { id: "green", label: "Green", value: "#30d158" },
  { id: "mint", label: "Mint", value: "#63e6e2" },
  { id: "cyan", label: "Cyan", value: "#64d2ff" },
  { id: "sky", label: "Sky Blue", value: "#5ac8fa" },
  { id: "blue", label: "Blue", value: "#0a84ff" },
  { id: "indigo", label: "Indigo", value: "#5e5ce6" },
  { id: "purple", label: "Purple", value: "#bf5af2" },
  { id: "pink", label: "Pink", value: "#ff375f" },
];

export type ClockAlignment = { id: ClockAlign; label: string; col: number; row: number };

/* The picker is a 3x4 grid. `free` has no cell: it is what dragging leaves
   behind, and the grid shows nothing selected in that state. */
export const CLOCK_ALIGNMENTS: ClockAlignment[] = [
  { id: "top-left", label: "Top left", col: 1, row: 1 },
  { id: "top-center", label: "Top center", col: 2, row: 1 },
  { id: "top-right", label: "Top right", col: 3, row: 1 },
  { id: "left", label: "Left", col: 1, row: 2 },
  { id: "center", label: "Center", col: 2, row: 2 },
  { id: "right", label: "Right", col: 3, row: 2 },
  { id: "bottom-left", label: "Bottom left", col: 1, row: 3 },
  { id: "bottom-center", label: "Bottom center", col: 2, row: 3 },
  { id: "bottom-right", label: "Bottom right", col: 3, row: 3 },
];

export const CLOCK_SIZE_PRESETS: {
  id: "small" | "medium" | "large";
  label: string;
  width: number;
  height: number;
  digitHeight: number;
}[] = [
  { id: "small", label: "Small", width: 380, height: 140, digitHeight: 68 },
  { id: "medium", label: "Medium", width: 500, height: 176, digitHeight: 92 },
  { id: "large", label: "Large", width: 640, height: 220, digitHeight: 118 },
];

export function clockSizePresetMeta(id: string) {
  if (id === "xlarge") return CLOCK_SIZE_PRESETS[2];
  return CLOCK_SIZE_PRESETS.find((entry) => entry.id === id) ?? CLOCK_SIZE_PRESETS[1];
}

export function clockSize(id: string): { width: number; height: number } {
  const preset = clockSizePresetMeta(id);
  return { width: preset.width, height: preset.height };
}

export function clockWindowDimensions(
  sizePreset: string,
  fontId: string,
  numeralId: string,
  stretchPct: number,
  scalePct: number,
  showDate: boolean,
  requiredWidth = 0,
): { width: number; height: number; digitHeight: number; dateSize: number } {
  const preset = clockSizePresetMeta(sizePreset);
  const scale = clampClockScale(scalePct) / 100;
  const stretchPlan = resolveClockStretch(fontId as ClockFontId, numeralId, stretchPct);
  const visualStretch = clockFontSupportsStretch(fontId, numeralId)
    ? stretchPlan.sizeFactor * stretchPlan.scaleY
    : 1;
  const digitHeight = Math.round(preset.digitHeight * scale);
  const dateSize = Math.round(Math.max(11, Math.min(24, digitHeight * 0.165)));
  const dateBlock = showDate ? dateSize * 1.25 + 10 : 0;
  const padY = Math.max(62, Math.round(digitHeight * 0.42));
  const height = Math.round(digitHeight * visualStretch + dateBlock + padY);
  const width = Math.max(Math.round(preset.width * Math.max(scale, 0.9)), Math.ceil(requiredWidth));
  return { width, height, digitHeight, dateSize };
}

export type ClockInkMetrics = {
  /** Actual painted ink height of digits per 1px of CSS font-size. */
  inkHeightPerPx: number;
  /** Distance from alphabetic baseline up to ink top per 1px of font-size. */
  ascentPerPx: number;
  /** Distance from alphabetic baseline down to ink bottom per 1px of font-size. */
  descentPerPx: number;
  /** Width of a wide sample time (`88:88`) per 1px of font-size. */
  sampleWidthPerPx: number;
};

const inkMetricsCache = new Map<string, ClockInkMetrics>();
let metricsCanvas: HTMLCanvasElement | null = null;

export function clearClockMetricsCache(): void {
  inkMetricsCache.clear();
}

/** Measures the true painted ink bounding box of the active font + numeral set
 *  so every font and script renders at the exact same visual digit height. */
export function measureClockInkMetrics(
  family: string,
  weight: number,
  stretchAttr: "normal" | "condensed",
  numeralId: string,
  trackingEm: number,
): ClockInkMetrics {
  const bucketWeight = Math.round(weight / 25) * 25;
  const key = `${family}|${bucketWeight}|${stretchAttr}|${numeralId}|${trackingEm.toFixed(3)}`;
  const cached = inkMetricsCache.get(key);
  if (cached) return cached;

  const fallback: ClockInkMetrics = {
    inkHeightPerPx: 0.72,
    ascentPerPx: 0.72,
    descentPerPx: 0.0,
    sampleWidthPerPx: 2.7,
  };
  if (typeof document === "undefined") return fallback;

  if (!metricsCanvas) {
    metricsCanvas = document.createElement("canvas");
    metricsCanvas.width = 480;
    metricsCanvas.height = 180;
  }
  const ctx = metricsCanvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return fallback;

  const refSize = 100;
  const baselineY = 132;
  const sampleDigits = toClockDigits("0123456789:", numeralId);
  const sampleClock = toClockDigits("88:88", numeralId);

  ctx.clearRect(0, 0, metricsCanvas.width, metricsCanvas.height);
  ctx.font = `${stretchAttr === "condensed" ? "condensed " : ""}${weight} ${refSize}px ${family}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#ffffff";
  if ("fontVariantCaps" in ctx) {
    // Keep digits uniform height when Canvas supports font-variant-numeric.
    (ctx as CanvasRenderingContext2D & { fontVariantNumeric?: string }).fontVariantNumeric =
      "lining-nums tabular-nums";
  }

  // Paint a subset of digits so the 480px canvas stays comfortably wide even
  // for Fullwidth numerals, capturing the full vertical ink span.
  const probe = sampleDigits.slice(0, 5) + sampleDigits.slice(5);
  ctx.save();
  ctx.scale(0.35, 1);
  ctx.fillText(probe, 20, baselineY);
  ctx.restore();

  const img = ctx.getImageData(0, 0, metricsCanvas.width, metricsCanvas.height).data;
  let minY = metricsCanvas.height;
  let maxY = -1;
  for (let y = 0; y < metricsCanvas.height; y += 1) {
    const rowOff = y * metricsCanvas.width * 4 + 3;
    for (let x = 0; x < metricsCanvas.width; x += 1) {
      if (img[rowOff + x * 4] > 16) {
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        break;
      }
    }
  }

  // Measure horizontal advance of `88:88` including tracking.
  if ("letterSpacing" in ctx) {
    (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing =
      `${trackingEm * refSize}px`;
  }
  const width88 = ctx.measureText(sampleClock).width;
  if ("letterSpacing" in ctx) {
    (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing = "0px";
  }

  const inkHeight = maxY >= minY ? maxY - minY + 1 : 72;
  const inkHeightPerPx = Math.max(0.38, Math.min(1.1, inkHeight / refSize));
  const ascentPerPx = maxY >= minY ? (baselineY - minY) / refSize : 0.72;
  const descentPerPx = maxY >= minY ? (maxY - baselineY) / refSize : 0;
  const sampleWidthPerPx = Math.max(1.2, width88 / refSize);

  const metrics: ClockInkMetrics = {
    inkHeightPerPx,
    ascentPerPx,
    descentPerPx,
    sampleWidthPerPx,
  };
  inkMetricsCache.set(key, metrics);
  return metrics;
}

/* Date tokens, longest first so `dddd` is not eaten by `d`. Bracketed text is
   left alone, which lets a format keep a literal word. */
const DATE_TOKENS: { token: string; format: Intl.DateTimeFormatOptions }[] = [
  { token: "dddd", format: { weekday: "long" } },
  { token: "ddd", format: { weekday: "short" } },
  { token: "MMMM", format: { month: "long" } },
  { token: "MMM", format: { month: "short" } },
  { token: "yyyy", format: { year: "numeric" } },
  { token: "yy", format: { year: "2-digit" } },
  { token: "dd", format: { day: "2-digit" } },
  { token: "d", format: { day: "numeric" } },
  { token: "MM", format: { month: "2-digit" } },
  { token: "M", format: { month: "numeric" } },
];

const datePart = (date: Date, options: Intl.DateTimeFormatOptions): string =>
  new Intl.DateTimeFormat("en-US", options).format(date);

/** Expands a user format like `dddd, d MMMM` into a real date label. */
export function formatClockDate(date: Date, format: string): string {
  const source = format.trim() || "dddd, d MMMM";
  let out = "";
  let index = 0;
  while (index < source.length) {
    if (source[index] === "[") {
      const end = source.indexOf("]", index + 1);
      if (end > index) {
        out += source.slice(index + 1, end);
        index = end + 1;
        continue;
      }
    }
    const match = DATE_TOKENS.find((entry) => source.startsWith(entry.token, index));
    if (match) {
      out += datePart(date, match.format);
      index += match.token.length;
      continue;
    }
    out += source[index];
    index += 1;
  }
  return out;
}

export type ClockTime = { time: string; meridiem: string };

/** The time string without numerals converted yet; `.time` already contains
 *  the colon so a numeral system can rewrite the whole label in one pass. */
export function formatClockTime(date: Date, use24: boolean): ClockTime {
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const shown = use24 ? hours : hours % 12 === 0 ? 12 : hours % 12;
  const time = `${use24 ? String(shown).padStart(2, "0") : String(shown)}:${String(minutes).padStart(2, "0")}`;
  const meridiem = use24 ? "" : hours < 12 ? "AM" : "PM";
  return { time, meridiem };
}

/* ── colour parsing ──────────────────────────────────────────────── */

export type Rgb = { r: number; g: number; b: number };

export function hexToRgb(hex: string): Rgb | null {
  const value = hex.trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(value)) {
    return {
      r: parseInt(value[0] + value[0], 16),
      g: parseInt(value[1] + value[1], 16),
      b: parseInt(value[2] + value[2], 16),
    };
  }
  if (/^[0-9a-f]{6}$/i.test(value)) {
    return {
      r: parseInt(value.slice(0, 2), 16),
      g: parseInt(value.slice(2, 4), 16),
      b: parseInt(value.slice(4, 6), 16),
    };
  }
  return null;
}

export function rgbToHex({ r, g, b }: Rgb): string {
  const clamp = (n: number): number => Math.max(0, Math.min(255, Math.round(n)));
  return `#${[clamp(r), clamp(g), clamp(b)].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
}

export function rgbToHsl({ r, g, b }: Rgb): { h: number; s: number; l: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l: Math.round(l * 100) };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
  else if (max === gn) h = ((bn - rn) / d + 2) / 6;
  else h = ((rn - gn) / d + 4) / 6;
  return { h: Math.round(h * 360), s: Math.round(s * 100), l: Math.round(l * 100) };
}

export type ClockColorFormat = "hex" | "rgb" | "hsl";

/** The same colour in the notation the field is set to. The store always keeps
 *  a hex string; this is only how it is shown and edited. */
export function clockColorText(hex: string, format: ClockColorFormat): string {
  const rgb = hexToRgb(hex);
  if (!rgb) return hex;
  if (format === "rgb") return `rgb(${rgb.r} ${rgb.g} ${rgb.b})`;
  if (format === "hsl") {
    const hsl = rgbToHsl(rgb);
    return `hsl(${hsl.h} ${hsl.s}% ${hsl.l}%)`;
  }
  return rgbToHex(rgb);
}

function hslToRgb(h: number, s: number, l: number): Rgb {
  const hue = ((h % 360) + 360) % 360 / 360;
  const sat = Math.max(0, Math.min(100, s)) / 100;
  const light = Math.max(0, Math.min(100, l)) / 100;
  if (sat === 0) {
    const v = Math.round(light * 255);
    return { r: v, g: v, b: v };
  }
  const q = light < 0.5 ? light * (1 + sat) : light + sat - light * sat;
  const p = 2 * light - q;
  const channel = (t: number): number => {
    let value = t;
    if (value < 0) value += 1;
    if (value > 1) value -= 1;
    if (value < 1 / 6) return p + (q - p) * 6 * value;
    if (value < 1 / 2) return q;
    if (value < 2 / 3) return p + (q - p) * (2 / 3 - value) * 6;
    return p;
  };
  return {
    r: Math.round(channel(hue + 1 / 3) * 255),
    g: Math.round(channel(hue) * 255),
    b: Math.round(channel(hue - 1 / 3) * 255),
  };
}

/** Accepts `#rgb`, `#rrggbb`, `rgb(…)/rgba(…)` and `hsl(…)/hsla(…)`. */
export function parseClockColor(input: string): string | null {
  const value = input.trim();
  const hex = hexToRgb(value);
  if (hex) return rgbToHex(hex);

  const rgb = value.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i);
  if (rgb) {
    return rgbToHex({ r: Number(rgb[1]), g: Number(rgb[2]), b: Number(rgb[3]) });
  }

  const hsl = value.match(/^hsla?\(\s*([\d.]+)(?:deg)?[\s,]+([\d.]+)%?[\s,]+([\d.]+)%?/i);
  if (hsl) {
    const { r, g, b } = hslToRgb(Number(hsl[1]), Number(hsl[2]), Number(hsl[3]));
    return rgbToHex({ r, g, b });
  }
  return null;
}

/* ── geometry ────────────────────────────────────────────────────── */

export type WorkArea = { x: number; y: number; width: number; height: number } & {
  /* Same rectangle as logical pixels, pre-divided by the monitor scale. */
  logical: { x: number; y: number; width: number; height: number };
};

/** The margin a docked widget keeps from the taskbar and the screen edges. */
export const CLOCK_EDGE_MARGIN = 22;
/** Vertical offset for centered Top placement so the clock stays clearly below the idle notch (40px). */
export const CLOCK_TOP_NOTCH_CLEARANCE = 76;

/**
 * Where an aligned clock sits on a monitor's work area.
 *
 * Everything here is logical pixels: Tauri's work area is physical, so the
 * caller converts first. The taskbar is already excluded by the work area,
 * which is what keeps a bottom-aligned clock above it instead of under it.
 */
export function alignClockRect(
  align: ClockAlign,
  width: number,
  height: number,
  work: { x: number; y: number; width: number; height: number },
  offsetX: number,
  offsetY: number,
): { x: number; y: number } {
  const margin = CLOCK_EDGE_MARGIN;
  const left = work.x + margin;
  const right = work.x + work.width - width - margin;
  const center = work.x + (work.width - width) / 2;
  const top =
    align === "top" || align === "top-center"
      ? work.y + CLOCK_TOP_NOTCH_CLEARANCE
      : work.y + margin;
  const bottom = work.y + work.height - height - margin;
  const middle = work.y + (work.height - height) / 2;

  const horizontal = (): number => {
    switch (align) {
      case "left":
      case "top-left":
      case "bottom-left":
        return left;
      case "right":
      case "top-right":
      case "bottom-right":
        return right;
      default:
        return center;
    }
  };

  const vertical = (): number => {
    switch (align) {
      case "top":
      case "top-left":
      case "top-center":
      case "top-right":
        return top;
      case "bottom":
      case "bottom-left":
      case "bottom-center":
      case "bottom-right":
        return bottom;
      default:
        return middle;
    }
  };

  if (align === "free") {
    return { x: work.x + offsetX, y: work.y + offsetY };
  }
  return { x: horizontal() + offsetX, y: vertical() + offsetY };
}
