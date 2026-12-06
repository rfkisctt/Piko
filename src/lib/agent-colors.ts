type GlowPrefs = {
  aiGlow: string;
  customGlowA: string;
  customGlowB: string;
  customGlowC: string;
};

export const AI_GLOW: Record<string, [string, string, string]> = {
  blue: ["69 143 255", "143 102 255", "56 214 245"],
  violet: ["175 82 222", "191 90 242", "94 92 230"],
  mint: ["48 209 148", "100 210 255", "50 173 230"],
  rose: ["255 69 58", "255 138 128", "191 90 242"],
  graphite: ["142 142 147", "174 174 178", "99 99 102"],
};

const GLOW_LABELS: Record<string, string> = {
  blue: "Blue",
  violet: "Violet",
  mint: "Mint",
  rose: "Rose",
  graphite: "Graphite",
  custom: "Custom",
};

function hexStop(hex: string, fallback: string): string {
  const match = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(String(hex || "").trim());
  if (!match) return fallback;
  return `${parseInt(match[1], 16)} ${parseInt(match[2], 16)} ${parseInt(match[3], 16)}`;
}

export function glowStops(name: string, prefs?: Partial<GlowPrefs>): [string, string, string] {
  if (name === "custom" && prefs) {
    return [
      hexStop(prefs.customGlowA ?? "", AI_GLOW.blue[0]),
      hexStop(prefs.customGlowB ?? "", AI_GLOW.blue[1]),
      hexStop(prefs.customGlowC ?? "", AI_GLOW.blue[2]),
    ];
  }
  return AI_GLOW[name] ?? AI_GLOW.blue;
}

function glowLabel(name: string): string {
  return GLOW_LABELS[name] ?? GLOW_LABELS.blue;
}

export function auraAccent(prefs: Partial<GlowPrefs> | null | undefined): {
  name: string;
  color: string;
} {
  const name = String(prefs?.aiGlow ?? "blue");
  const stops = glowStops(name, prefs ?? undefined);
  return { name: glowLabel(name), color: rgbTripletToHex(stops[0]) };
}

function rgbTripletToHex(triplet: string): string {
  const parts = String(triplet || "")
    .trim()
    .split(/\s+/)
    .map(Number);
  if (parts.length !== 3 || parts.some((value) => !Number.isFinite(value))) {
    return "#458fff";
  }
  return `#${parts
    .map((value) =>
      Math.max(0, Math.min(255, Math.round(value)))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

export function hexToRgbTriplet(hex: string): string {
  const match = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(String(hex || "").trim());
  if (!match) return "69 143 255";
  return `${parseInt(match[1], 16)} ${parseInt(match[2], 16)} ${parseInt(match[3], 16)}`;
}
