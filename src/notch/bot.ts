const SAMPLES = 64;
const ANGLES = Array.from({ length: SAMPLES }, (_, i) => (i / SAMPLES) * 2 * Math.PI);
const COS = ANGLES.map(Math.cos);
const SIN = ANGLES.map(Math.sin);

const CLASSIC_GLOW: [number, number, number][] = [
  [0.56, 0.4, 1],
  [0.27, 0.56, 1],
  [0.22, 0.84, 0.96],
];

type Radii = Float64Array;

const normalize = (radii: number[], peak = 1): Radii => {
  const most = Math.max(...radii);
  return Float64Array.from(radii, (r) => (r * peak) / most);
};

function unionOfCircles(circles: { x: number; y: number; r: number }[]): number[] {
  return ANGLES.map((_, i) =>
    Math.max(
      0,
      ...circles.map(({ x, y, r }) => {
        const b = COS[i] * x + SIN[i] * y;
        const disc = b * b - (x * x + y * y - r * r);
        return disc < 0 ? 0 : b + Math.sqrt(disc);
      }),
    ),
  );
}

function fromPolygon(points: [number, number][]): number[] {
  return ANGLES.map((_, k) => {
    let best = 0;
    for (let i = 0; i < points.length; i++) {
      const [ax, ay] = points[i];
      const [bx, by] = points[(i + 1) % points.length];
      const ex = bx - ax;
      const ey = by - ay;
      const den = COS[k] * ey - SIN[k] * ex;
      if (Math.abs(den) < 1e-9) continue;
      const t = (ax * ey - ay * ex) / den;
      const u = (ax * SIN[k] - ay * COS[k]) / den;
      if (t > best && u >= 0 && u <= 1) best = t;
    }
    return best;
  });
}

function hullOfCircles(x1: number, y1: number, r1: number, x2: number, y2: number, r2: number) {
  const base = Math.atan2(y2 - y1, x2 - x1);
  const spread = Math.acos(
    Math.max(-1, Math.min(1, (r1 - r2) / (Math.hypot(x2 - x1, y2 - y1) || 1e-6))),
  );
  const points: [number, number][] = [];
  for (let i = 0; i <= 48; i++) {
    const a = base + spread + ((2 * Math.PI - 2 * spread) * i) / 48;
    points.push([x1 + Math.cos(a) * r1, y1 + Math.sin(a) * r1]);
  }
  for (let i = 0; i <= 48; i++) {
    const a = base - spread + (2 * spread * i) / 48;
    points.push([x2 + Math.cos(a) * r2, y2 + Math.sin(a) * r2]);
  }
  return points;
}

function roundedPolygon(sides: number, radius: number, round: number, turn = 0) {
  const points: [number, number][] = [];
  for (let i = 0; i < sides; i++) {
    const a = turn + (i / sides) * 2 * Math.PI;
    const [cx, cy] = [Math.cos(a) * (radius - round), Math.sin(a) * (radius - round)];
    const from = a - Math.PI / sides;
    const to = a + Math.PI / sides;
    for (let k = 0; k <= 10; k++) {
      const b = from + ((to - from) * k) / 10;
      points.push([cx + Math.cos(b) * round, cy + Math.sin(b) * round]);
    }
  }
  return points;
}

function ghost() {
  const points: [number, number][] = [];
  for (let i = 0; i <= 32; i++) {
    const a = Math.PI + (Math.PI * i) / 32;
    points.push([Math.cos(a), -0.08 + Math.sin(a)]);
  }
  for (let i = 0; i <= 48; i++) {
    const u = i / 48;
    points.push([1 - 2 * u, 0.74 + 0.17 * Math.abs(Math.sin(3 * Math.PI * u))]);
  }
  return points;
}

export const SHAPES = {
  circle: { label: "Circle", radii: new Float64Array(SAMPLES).fill(1) },
  pebble: {
    label: "Pebble",
    radii: normalize(ANGLES.map((a) => 1 + 0.075 * Math.cos(2 * a + 0.5) + 0.035 * Math.cos(3 * a + 2.1)), 1.02),
  },
  squircle: {
    label: "Squircle",
    radii: normalize(ANGLES.map((_, i) => (Math.abs(COS[i]) ** 4.2 + Math.abs(SIN[i]) ** 4.2) ** (-1 / 4.2)), 1.1),
  },
  capsule: { label: "Capsule", radii: normalize(fromPolygon(hullOfCircles(-0.42, 0, 0.62, 0.42, 0, 0.62)), 1.08) },
  cloud: {
    label: "Cloud",
    radii: normalize(
      unionOfCircles([
        { x: -0.44, y: 0.2, r: 0.54 },
        { x: 0.46, y: 0.2, r: 0.5 },
        { x: 0.02, y: 0.3, r: 0.6 },
        { x: -0.24, y: -0.3, r: 0.48 },
        { x: 0.3, y: -0.24, r: 0.44 },
      ]),
      1.06,
    ),
  },
  hexagon: { label: "Hexagon", radii: normalize(fromPolygon(roundedPolygon(6, 1.04, 0.26)), 1.04) },
  drop: { label: "Drop", radii: normalize(fromPolygon(hullOfCircles(0, 0.28, 0.66, 0, -0.96, 0.05)), 1.06) },
  ghost: { label: "Ghost", radii: normalize(fromPolygon(ghost()), 1.04) },
};

export type BotShape = keyof typeof SHAPES;

const EYE_FIT: Partial<Record<BotShape, { y: number; size: number }>> = {
  cloud: { y: 0.1, size: 1 },
  drop: { y: 0.2, size: 0.9 },
  hexagon: { y: 0, size: 0.95 },
  ghost: { y: -0.06, size: 1 },
};

type RGB = [number, number, number];

const hex = (value: string): RGB =>
  [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16) / 255) as RGB;

const mix = (a: RGB, b: RGB, t: number): RGB => a.map((v, i) => v + (b[i] - v) * t) as RGB;

const luminance = ([r, g, b]: RGB): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;

export const COLORS = {
  cloud: { label: "Cloud", body: "#f5f5f8", glow: CLASSIC_GLOW },
  ink: { label: "Ink", body: "#2a2a33", glow: ["#7f8cff", "#b9c2ff", "#5fb4ff"] },
  peach: { label: "Peach", body: "#ffb48f", glow: ["#ff7a59", "#ffb36b", "#ff8fa3"] },
  coral: { label: "Coral", body: "#ff6f61", glow: ["#ff4d6d", "#ff7a45", "#ffb347"] },
  amber: { label: "Amber", body: "#ffc94a", glow: ["#ff9f0a", "#ffd60a", "#ff7a2f"] },
  mint: { label: "Mint", body: "#63e2ad", glow: ["#30d158", "#5fe0c0", "#b4f05a"] },
  teal: { label: "Teal", body: "#2fc6b8", glow: ["#30c8d8", "#30d1a0", "#4f9dff"] },
  sky: { label: "Sky", body: "#5eaaff", glow: ["#4f7dff", "#3fb6ff", "#6fe3ff"] },
  lavender: { label: "Lavender", body: "#ab8eff", glow: ["#8f66ff", "#c77dff", "#5e7bff"] },
  rose: { label: "Rose", body: "#ff80b8", glow: ["#ff5fa2", "#c86bff", "#ff8a7a"] },
  graphite: { label: "Graphite", body: "#8f909c", glow: ["#a0a8c0", "#d6dae6", "#7d8bb0"] },
};

export type BotColor = keyof typeof COLORS | `#${string}`;

const rgb = (colour: string | RGB): RGB => (typeof colour === "string" ? hex(colour) : colour);

function glowAround(base: RGB): RGB[] {
  const [r, g, b] = base;
  const most = Math.max(r, g, b);
  const least = Math.min(r, g, b);
  if (most - least < 0.08) return CLASSIC_GLOW;
  const turn = (degrees: number): RGB => {
    const a = (degrees * Math.PI) / 180;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const k = (1 - c) / 3;
    const q = Math.sqrt(1 / 3) * s;
    const m = [
      [c + k, k - q, k + q],
      [k + q, c + k, k - q],
      [k - q, k + q, c + k],
    ];
    const out = m.map((row) => row[0] * r + row[1] * g + row[2] * b);
    const top = Math.max(...out, 1e-3);
    return out.map((v) => Math.max(0, Math.min(1, 0.25 + (0.75 * v) / top))) as RGB;
  };
  return [turn(-28), turn(0), turn(30)];
}

interface BotPalette {
  base: RGB;
  light: RGB;
  shade: RGB;
  eyes: RGB;
  glow: RGB[];
  dark: boolean;
}

export function paletteFor(color: BotColor | string = "cloud", glow: "match" | "classic" | string = "classic"): BotPalette {
  const preset = (COLORS as Record<string, { body: string; glow: (string | RGB)[] } | undefined>)[color];
  const base = preset
    ? hex(preset.body)
    : /^#[0-9a-f]{6}$/i.test(color)
      ? hex(color)
      : hex(COLORS.cloud.body);
  const dark = luminance(base) < 0.42;
  const light = base.every((v) => v > 0.9);
  let glowColors: RGB[];
  if (glow === "classic") glowColors = CLASSIC_GLOW;
  else if (/^#[0-9a-f]{6}$/i.test(glow)) glowColors = glowAround(hex(glow));
  else glowColors = preset ? preset.glow.map(rgb) : glowAround(base);
  return {
    base,
    light: mix(base, [1, 1, 1], dark ? 0.22 : 0.55),
    shade: light ? [0.74, 0.76, 0.84] : mix(base, [0, 0, 0.04], dark ? 0.35 : 0.3),
    eyes: dark ? [0.96, 0.96, 0.98] : [0.07, 0.07, 0.09],
    glow: glowColors,
    dark,
  };
}

interface Eye {
  w: number;
  h: number;
  tilt: number;
  open: number;
  curve: number;
}

const pair = (w: number, h: number, tilt = 0, open = 1, curve = 0): Eye[] => [
  { w, h, tilt, open, curve },
  { w, h, tilt: -tilt, open, curve },
];

const EXPRESSIONS = {
  attentive: { yaw: 3, pitch: 4, roll: 0, split: 16, eyes: pair(0.22, 0.44) },
  surprised: { yaw: 0, pitch: -2, roll: 0, split: 17.5, eyes: pair(0.32, 0.5) },
  curious: { yaw: 8, pitch: -5, roll: -5, split: 16, eyes: pair(0.22, 0.42) },
  happy: { yaw: 2, pitch: 7, roll: 0, split: 17, eyes: pair(0.3, 0.27, 0, 1, 1) },
  joy: { yaw: 0, pitch: 8, roll: 0, split: 17.5, eyes: pair(0.34, 0.3, 0, 1, 1) },
  focused: { yaw: 0, pitch: -4, roll: 0, split: 15.5, eyes: pair(0.23, 0.42, 0, 0.64) },
  confused: {
    yaw: -6,
    pitch: 2,
    roll: 7,
    split: 16,
    eyes: [
      { w: 0.22, h: 0.44, tilt: 0, open: 1, curve: 0 },
      { w: 0.22, h: 0.44, tilt: 0, open: 0.66, curve: 0 },
    ],
  },
  sad: { yaw: 2, pitch: -9, roll: 0, split: 15.5, eyes: pair(0.22, 0.42, 0, 0.6) },
  sleepy: { yaw: 3, pitch: -7, roll: -2, split: 16, eyes: pair(0.22, 0.42, 0, 0.4) },
};

type Expression = (typeof EXPRESSIONS)[keyof typeof EXPRESSIONS];

const copyExpression = ({ eyes, ...turn }: Expression): Expression => ({
  ...turn,
  eyes: eyes.map((eye) => ({ ...eye })),
});

const TURN_KEYS = ["yaw", "pitch", "roll", "split"] as const;
const EYE_KEYS = ["w", "h", "tilt", "open", "curve"] as const;

interface Turn {
  yaw: number;
  pitch: number;
  roll: number;
  split: number;
  lift: number;
  squash: number;
}

const GESTURES = {
  nod: {
    length: 0.7,
    move: (t: number, out: Turn) => (out.pitch -= 11 * Math.sin((t * 2 * Math.PI) / 0.34) * (1 - t / 0.7)),
  },
  shake: {
    length: 0.62,
    move: (t: number, out: Turn) => (out.yaw += 14 * Math.sin((t * 2 * Math.PI) / 0.24) * (1 - t / 0.62)),
  },
  hop: {
    length: 0.6,
    move: (t: number, out: Turn) => {
      const up = Math.max(0, Math.sin((Math.PI * t) / 0.36));
      out.lift += t < 0.36 ? up : 0;
      out.squash += t >= 0.36 ? 0.09 * Math.sin((Math.PI * (t - 0.36)) / 0.24) : -0.05 * up;
    },
  },
};

type BotGesture = keyof typeof GESTURES;

const HEAD = 15 / 36;
const EYE_BALL = 17.3 / 15;
const EYE_UNIT = 20.3 / 15;
const LOOK_TURN = { yaw: 12, pitch: 10 };
const MAX_TURN = { yaw: 20, pitch: 16 };
const FORESHORTEN = 0.3;
const EYE_ROLL = 0.4;
const MORPH_RATE = 10;
const BLINK_S = 0.18;
const BLINK_CLOSING = 0.45;
const SMILE_S = 1.6;
const SURPRISE_S = 0.9;
const SLEEPY_S = 8;
const SACCADE = { stiffness: 420, damping: 25 };
const READ_S = 2.4;
const HEARD_PAUSE_S = 0.5;
const RAD = Math.PI / 180;

const OWN_GAZE = new Set<BotForm>(["thinking", "searching", "running", "error", "confused"]);
const OWN_GAZE_S = 1.4;

export type BotForm =
  | "listening"
  | "typing"
  | "thinking"
  | "searching"
  | "asking"
  | "running"
  | "reply"
  | "success"
  | "confused"
  | "error";

const clamp = (value: number, limit = 1): number => Math.max(-limit, Math.min(limit, value));
const easeOutBack = (x: number): number => 1 + 2.2 * (x - 1) ** 3 + 1.2 * (x - 1) ** 2;

function rotate(u: Float64Array, v: Float64Array, angle: number): void {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  for (let i = 0; i < 3; i++) {
    const x = u[i];
    const y = v[i];
    u[i] = x * c + y * s;
    v[i] = y * c - x * s;
  }
}

const rgba = (c: RGB, a = 1): string =>
  `rgba(${Math.round(c[0] * 255)}, ${Math.round(c[1] * 255)}, ${Math.round(c[2] * 255)}, ${a})`;

export function pointerLookAt(
  clientX: number,
  clientY: number,
  rect: Pick<DOMRect, "left" | "top" | "width" | "height">,
): { x: number; y: number } {
  if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
  return {
    x: clamp((clientX - rect.left - rect.width / 2) / (rect.width * 3)),
    y: clamp((clientY - rect.top - rect.height / 2) / (rect.height * 3)),
  };
}

export function pointerLookAtScreen(
  screenX: number,
  screenY: number,
  rect: Pick<DOMRect, "left" | "top" | "width" | "height">,
  windowOrigin: { x: number; y: number },
  scaleFactor: number,
): { x: number; y: number } {
  const scale = Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1;
  return pointerLookAt(screenX, screenY, {
    left: windowOrigin.x + rect.left * scale,
    top: windowOrigin.y + rect.top * scale,
    width: rect.width * scale,
    height: rect.height * scale,
  });
}

class Bot {
  palette: BotPalette;

  time = 0;
  level = 0;

  private _radii: Radii;
  private _goalRadii: Radii;
  private _fit: { y: number; size: number };
  private _goalFit: { y: number; size: number };
  private _points = new Float64Array(2 * SAMPLES);
  private _head = {
    forward: new Float64Array(3),
    across: new Float64Array(3),
    up: new Float64Array(3),
  };
  private _places = [0, 1].map(() => ({
    x: 0,
    y: 0,
    at: new Float64Array(3),
    across: new Float64Array(3),
  }));
  private _turn: Turn = { yaw: 0, pitch: 0, roll: 0, split: 0, lift: 0, squash: 0 };

  private _form: BotForm = "listening";
  private _formAt = 0;
  private _last = 0;
  private _gaze = { x: 0, y: 0, vx: 0, vy: 0 };
  private _glance = { x: 0, y: 0 };
  private _targetOut = { x: 0, y: 0 };
  private _jitter = { x: 0, y: 0, next: 0 };
  private _nextGlance = 0;
  private _lookAt = -10;
  private _blinkAt = -1;
  private _nextBlink = Infinity;
  private _surpriseAt = -SURPRISE_S;
  private _heard = false;
  private _voiceAt = 0;
  private _spokeAt = -10;
  private _speaking = 0;
  private _gesture: { length: number; move: (t: number, out: Turn) => void } | null = null;
  private _gestureAt = 0;
  private _expression: Expression = copyExpression(EXPRESSIONS.attentive);

  constructor({ shape = "circle", palette = paletteFor() }: { shape?: BotShape; palette?: BotPalette } = {}) {
    this.palette = palette;
    const radii = SHAPES[shape]?.radii ?? SHAPES.circle.radii;
    this._radii = Float64Array.from(radii);
    this._goalRadii = radii;
    this._fit = { y: 0, size: 1, ...EYE_FIT[shape] };
    this._goalFit = this._fit;
  }

  get form(): BotForm {
    return this._form;
  }

  get looksOnItsOwn(): boolean {
    const own = OWN_GAZE.has(this._form) && this.time - this._formAt < OWN_GAZE_S;
    return own || this._reading(this.time);
  }

  private _reading(time: number): boolean {
    const since = time - this._formAt;
    return this._form === "reply" && since > SMILE_S && since < SMILE_S + READ_S;
  }

  setPalette(palette: BotPalette): void {
    this.palette = palette;
  }

  setShape(shape: BotShape): void {
    const goal = SHAPES[shape]?.radii ?? SHAPES.circle.radii;
    if (goal === this._goalRadii) return;
    this._goalRadii = goal;
    this._goalFit = { y: 0, size: 1, ...EYE_FIT[shape] };
    this.blink();
  }

  setForm(form: BotForm): void {
    if (form === this._form) return;
    this._form = form;
    this._formAt = this.time;
    this._heard = false;
  }

  gesture(name: BotGesture): void {
    this._gesture = GESTURES[name] ?? null;
    this._gestureAt = this.time;
  }

  holdEyes(): void {
    this._nextBlink = Infinity;
  }

  blink(): void {
  }

  step(time: number, look: { x: number; y: number } | null, level = 0): void {
    const dt = Math.min(0.1, Math.max(0, time - this._last));
    this._last = this.time = time;
    this.level = level;
    if (look) this._lookAt = time;
    const target = look && !this.looksOnItsOwn ? look : this._target(time);

    if (time >= this._jitter.next) {
      this._jitter.x = (Math.random() * 2 - 1) * 0.05;
      this._jitter.y = (Math.random() * 2 - 1) * 0.04;
      this._jitter.next = time + 0.35 + Math.random() * 0.6;
    }

    if (Number.isFinite(target.x) && Number.isFinite(target.y)) {
      const gaze = this._gaze;
      const { stiffness, damping } = SACCADE;
      const steps = Math.max(1, Math.ceil(dt / 0.008));
      const step = dt / steps;
      for (let i = 0; i < steps; i += 1) {
        gaze.vx += ((target.x + this._jitter.x - gaze.x) * stiffness - gaze.vx * damping) * step;
        gaze.vy += ((target.y + this._jitter.y - gaze.y) * stiffness - gaze.vy * damping) * step;
        gaze.x += gaze.vx * step;
        gaze.y += gaze.vy * step;
      }
    }

    this._hear(time, dt, level);

    const goal = EXPRESSIONS[this._expressionAt(time)];
    const morph = 1 - Math.exp(-dt * MORPH_RATE);
    const shape = this._expression;
    for (const key of TURN_KEYS) shape[key] += (goal[key] - shape[key]) * morph;
    for (let index = 0; index < 2; index++) {
      for (const key of EYE_KEYS) {
        shape.eyes[index][key] += (goal.eyes[index][key] - shape.eyes[index][key]) * morph;
      }
    }
    for (let i = 0; i < SAMPLES; i++) {
      this._radii[i] += (this._goalRadii[i] - this._radii[i]) * morph;
    }
    if (this._fit !== this._goalFit) {
      this._fit = {
        y: this._fit.y + (this._goalFit.y - this._fit.y) * morph,
        size: this._fit.size + (this._goalFit.size - this._fit.size) * morph,
      };
      if (Math.abs(this._fit.y - this._goalFit.y) < 1e-3) this._fit = this._goalFit;
    }

    if (time >= this._nextBlink) {
      this._blinkAt = time;
      const sleepy = shape.eyes[0].open < 0.7;
      this._nextBlink =
        time + (sleepy ? 3.5 + Math.random() * 3 : Math.random() < 0.18 ? 0.26 : 1.9 + Math.random() * 2.7);
    }
    if (this._gesture && time - this._gestureAt > this._gesture.length) this._gesture = null;
  }

  private _hear(time: number, dt: number, level: number): void {
    if (this._form !== "listening") {
      this._speaking = 0;
      return;
    }
    if (level > 0.12) this._voiceAt = time;
    if (level > 0.3) {
      if (!this._heard) this._surpriseAt = time;
      this._heard = true;
      this._spokeAt = time;
    }
    const rate = level > 0.2 ? 6 : 1.5;
    this._speaking += ((level > 0.2 ? 1 : 0) - this._speaking) * (1 - Math.exp(-dt * rate));
    const paused = time - this._spokeAt;
    if (this._heard && paused > HEARD_PAUSE_S && paused - dt <= HEARD_PAUSE_S && !this._gesture) {
      this.gesture("nod");
    }
  }

  private _expressionAt(time: number): keyof typeof EXPRESSIONS {
    const since = time - this._formAt;
    const idle = time - Math.max(this._formAt, this._lookAt, this._voiceAt) > SLEEPY_S;
    switch (this._form) {
      case "listening":
        return time - this._surpriseAt < SURPRISE_S ? "surprised" : idle ? "sleepy" : "attentive";
      case "typing":
        return "focused";
      case "thinking":
        return "curious";
      case "running":
        return "focused";
      case "success":
        return since < SMILE_S ? "joy" : "attentive";
      case "reply":
        return since < SMILE_S ? "happy" : idle ? "sleepy" : "attentive";
      case "confused":
        return "confused";
      case "error":
        return "sad";
      default:
        return "attentive";
    }
  }

  private _target(time: number): { x: number; y: number } {
    const out = this._glance;
    switch (this._form) {
      case "thinking":
        return this._set(0.3 * Math.sin(time * 1.3), -0.15);
      case "searching":
        return this._set(0.9 * Math.sin(time * 2.2), 0.15 + 0.1 * Math.sin(time * 0.7));
      case "asking":
        return this._set(Math.sin(time * 0.5) > 0.85 ? 0 : 0.55, Math.sin(time * 0.5) > 0.85 ? 0 : 0.55);
      case "running":
        return this._set(0.25 * Math.sin(time * 0.9), 0.35);
      case "typing":
        return this._set(0.18 * Math.sin(time * 1.7), 0.3);
      case "error":
        return this._set(0.15 * Math.sin(time * 0.8), 0.1);
      case "confused":
        return this._set(0.12 * Math.sin(time * 1.6), 0);
    }
    if (this._reading(time)) {
      const at = ((time - this._formAt - SMILE_S) / READ_S) * 2;
      const line = Math.min(1, Math.floor(at));
      const along = at - Math.floor(at);
      return this._set(-0.2 + 0.85 * Math.min(1, along / 0.8), 0.18 + 0.22 * line);
    }
    if (time >= this._nextGlance) {
      out.x = (Math.random() * 2 - 1) * 0.8;
      out.y = (Math.random() * 2 - 1) * 0.5;
      this._nextGlance = time + 1 + Math.random() * 2.2;
    }
    return out;
  }

  private _set(x: number, y: number): { x: number; y: number } {
    this._targetOut.x = x;
    this._targetOut.y = y;
    return this._targetOut;
  }

  paint(ctx: CanvasRenderingContext2D, size: number): void {
    const radius = size * HEAD;
    const since = this.time - this._formAt;
    const pop = easeOutBack(Math.min(1, since / 0.3));
    const { x: gx, y: gy } = this._gaze;
    const turn = this._turn;
    const shape = this._expression;
    const t = this.time * 2 * Math.PI;

    turn.lift = 0;
    turn.squash = 0;
    turn.yaw =
      shape.yaw + gx * LOOK_TURN.yaw + 2.2 * Math.sin(t / 11.3 + 0.4) + 0.7 * Math.sin(t / 3.7 + 2.1);
    turn.pitch =
      shape.pitch - gy * LOOK_TURN.pitch + 1.7 * Math.sin(t / 9.1 + 1.3) + 0.5 * Math.sin(t / 4.3 + 0.7) - 4 * this._speaking;
    turn.roll = shape.roll + 0.9 * Math.sin(t / 13.7 + 3.2);
    turn.split = shape.split;
    if (this._gesture) this._gesture.move(this.time - this._gestureAt, turn);
    turn.yaw = clamp(turn.yaw, MAX_TURN.yaw);
    turn.pitch = clamp(turn.pitch, MAX_TURN.pitch);

    const voice = this._form === "listening" ? this.level : 0;
    const breath = 0.006 * Math.sin(t / 3.4);
    const stretch = 1 + breath + 0.05 * voice - turn.squash;
    const widen = 1 - 0.5 * (stretch - 1);
    const scale = (0.88 + 0.12 * pop) * (1 + 0.03 * voice);

    ctx.save();
    ctx.translate(size / 2 + gx * radius * 0.087, size / 2 + gy * radius * 0.067 - turn.lift * radius * 0.16);
    ctx.scale(scale * widen, scale * stretch);
    this._paintBody(ctx, radius);
    this._paintEyes(ctx, radius, turn);
    ctx.restore();
  }

  private _trace(ctx: CanvasRenderingContext2D, radius: number): void {
    const p = this._points;
    for (let i = 0; i < SAMPLES; i++) {
      p[2 * i] = radius * this._radii[i] * COS[i];
      p[2 * i + 1] = radius * this._radii[i] * SIN[i];
    }
    ctx.beginPath();
    ctx.moveTo(p[0], p[1]);
    for (let i = 0; i < SAMPLES; i++) {
      const a = 2 * ((i + SAMPLES - 1) % SAMPLES);
      const b = 2 * i;
      const c = 2 * ((i + 1) % SAMPLES);
      const d = 2 * ((i + 2) % SAMPLES);
      ctx.bezierCurveTo(
        p[b] + (p[c] - p[a]) / 6,
        p[b + 1] + (p[c + 1] - p[a + 1]) / 6,
        p[c] - (p[d] - p[b]) / 6,
        p[c + 1] - (p[d + 1] - p[b + 1]) / 6,
        p[c],
        p[c + 1],
      );
    }
    ctx.closePath();
  }

  private _paintBody(ctx: CanvasRenderingContext2D, radius: number): void {
    const { light, base, shade, glow, dark } = this.palette;
    this._trace(ctx, radius);
    const body = ctx.createRadialGradient(
      -0.38 * radius,
      -0.42 * radius,
      0,
      -0.1 * radius,
      -0.1 * radius,
      1.35 * radius,
    );
    body.addColorStop(0, rgba(light));
    body.addColorStop(0.45, rgba(base));
    body.addColorStop(1, rgba(shade));
    ctx.fillStyle = body;
    ctx.fill();

    ctx.save();
    ctx.clip();
    const caught = ctx.createLinearGradient(0, 0.35 * radius, 0, 1.15 * radius);
    caught.addColorStop(0, rgba(glow[1], 0));
    caught.addColorStop(1, rgba(glow[1], dark ? 0.55 : 0.32));
    ctx.fillStyle = caught;
    ctx.fillRect(-radius * 1.6, -radius * 1.6, radius * 3.2, radius * 3.2);

    const glint = ctx.createRadialGradient(
      -0.42 * radius,
      -0.5 * radius,
      0,
      -0.42 * radius,
      -0.5 * radius,
      0.42 * radius,
    );
    glint.addColorStop(0, `rgba(255, 255, 255, ${dark ? 0.32 : 0.6})`);
    glint.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = glint;
    ctx.fillRect(-radius * 1.6, -radius * 1.6, radius * 3.2, radius * 3.2);
    ctx.restore();

    this._trace(ctx, radius);
    ctx.lineWidth = Math.max(0.8, radius / 15);
    const rim = ctx.createLinearGradient(0, -radius, 0, radius);
    rim.addColorStop(0, `rgba(255, 255, 255, ${dark ? 0.35 : 0.5})`);
    rim.addColorStop(0.5, `rgba(255, 255, 255, ${dark ? 0.08 : 0})`);
    rim.addColorStop(1, rgba(glow[1], dark ? 0.6 : 0.25));
    ctx.strokeStyle = rim;
    ctx.stroke();
  }

  private _paintEyes(ctx: CanvasRenderingContext2D, radius: number, turn: Turn): void {
    const { forward, across, up } = this._head;
    forward.fill(0);
    across.fill(0);
    up.fill(0);
    forward[2] = across[0] = up[1] = 1;
    rotate(forward, across, turn.yaw * RAD);
    rotate(up, forward, turn.pitch * RAD);
    rotate(across, up, turn.roll * RAD);

    const ball = radius * EYE_BALL * this._fit.size;
    const shift = radius * this._fit.y;
    const unit = radius * EYE_UNIT * this._fit.size;
    const colour = rgba(this.palette.eyes);

    for (let index = 0; index < 2; index++) {
      const place = this._places[index];
      place.at.set(forward);
      place.across.set(across);
      rotate(place.at, place.across, turn.split * (index ? 1 : -1) * RAD);
      this._eye(
        ctx,
        place.at[0] * ball,
        place.at[1] * ball + shift,
        place.across,
        up,
        this._expression.eyes[index],
        unit,
        colour,
      );
    }
  }

  private _eye(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    across: Float64Array,
    up: Float64Array,
    eye: Eye,
    unit: number,
    colour: string,
  ): void {
    const since = this.time - this._blinkAt;
    const length = eye.open < 0.7 ? 2 * BLINK_S : BLINK_S;
    let lid = 1;
    if (since >= 0 && since < length) {
      const at = since / length;
      lid = at < BLINK_CLOSING ? 1 - at / BLINK_CLOSING : (at - BLINK_CLOSING) / (1 - BLINK_CLOSING);
    }
    const listening = this._form === "listening" ? 1 + 0.28 * this.level : 1;
    const w = unit * eye.w;
    const h = unit * eye.h * listening * (0.08 + 0.92 * lid);
    const angle = Math.atan2(across[1], across[0]);

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle * EYE_ROLL);
    const across1 = Math.hypot(across[0], across[1]);
    const up1 = Math.abs(-Math.sin(angle) * up[0] + Math.cos(angle) * up[1]);
    ctx.scale(1 - FORESHORTEN * (1 - across1), 1 - FORESHORTEN * (1 - up1));
    ctx.rotate(eye.tilt * RAD);

    const open = Math.max(0.12, Math.min(1, eye.open));
    if (open < 0.99) {
      ctx.beginPath();
      ctx.rect(-w, h / 2 - h * open, 2 * w, h * open + 1);
      ctx.clip();
    }

    ctx.fillStyle = colour;
    const capsule = 1 - eye.curve;
    if (capsule > 0.02 && w > 0.05) {
      const rr = Math.min(w, h) / 2;
      ctx.globalAlpha = capsule;
      ctx.beginPath();
      if (typeof ctx.roundRect === "function") ctx.roundRect(-w / 2, -h / 2, w, h, rr);
      else ctx.ellipse(0, 0, w / 2, h / 2, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    if (eye.curve > 0.02) {
      const arc = w / 2;
      ctx.globalAlpha = eye.curve;
      ctx.strokeStyle = colour;
      ctx.lineWidth = Math.max(1, w * 0.42);
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.arc(0, arc * 0.55 + (1 - lid) * arc * 0.3, arc, Math.PI * 1.18, Math.PI * 1.82);
      ctx.stroke();
    }
    ctx.restore();
  }
}

export interface BotView {
  setForm(form: BotForm): void;
  setShape(shape: BotShape): void;
  setPalette(palette: BotPalette): void;
  gesture(name: BotGesture): void;
  lookAtScreen(
    screenX: number,
    screenY: number,
    windowOrigin: { x: number; y: number },
    scaleFactor: number,
  ): void;
  setActive(active: boolean): void;
  destroy(): void;
}

export function mountBot(
  canvas: HTMLCanvasElement,
  {
    size = 22,
    shape = "circle",
    form = "listening",
    color = "cloud",
  }: { size?: number; shape?: BotShape; form?: BotForm; color?: BotColor } = {},
): BotView {
  const bot = new Bot({ shape, palette: paletteFor(color, "classic") });
  bot.setForm(form);

  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.style.width = `${size}px`;
  canvas.style.height = `${size}px`;
  canvas.width = Math.round(size * dpr);
  canvas.height = Math.round(size * dpr);
  const ctx = canvas.getContext("2d");

  let raf = 0;
  let active = false;
  let stopped = false;
  let pointerLook: { x: number; y: number } | null = null;
  const start = performance.now();
  const onPointerMove = (event: PointerEvent): void => {
    pointerLook = pointerLookAt(event.clientX, event.clientY, canvas.getBoundingClientRect());
  };

  const paintNow = (now = performance.now()): void => {
    if (!ctx || stopped) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);
    bot.step(Math.max(bot.time, (now - start) / 1000), pointerLook);
    bot.paint(ctx, size);
  };

  const frame = (now: number): void => {
    paintNow(now);
    raf = requestAnimationFrame(frame);
  };

  const run = (): void => {
    if (active && !stopped && !raf) {
      paintNow();
      raf = requestAnimationFrame(frame);
    }
  };
  const stop = (): void => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  };

  paintNow();

  return {
    setForm(next) {
      bot.setForm(next);
      if (!active) {
        for (let t = 1 / 30; t <= 0.7; t += 1 / 30) bot.step(bot.time + t, null);
        paintNow();
      }
      run();
    },
    setShape(next) {
      bot.setShape(next);
      if (!active) for (let t = 1 / 30; t <= 0.7; t += 1 / 30) bot.step(bot.time + t, null);
      paintNow();
      run();
    },
    setPalette(next) {
      bot.setPalette(next);
      if (!active) for (let t = 1 / 30; t <= 0.7; t += 1 / 30) bot.step(bot.time + t, null);
      paintNow();
      run();
    },
    gesture(name) {
      bot.gesture(name);
      run();
    },
    lookAtScreen(screenX, screenY, windowOrigin, scaleFactor) {
      pointerLook = pointerLookAtScreen(
        screenX,
        screenY,
        canvas.getBoundingClientRect(),
        windowOrigin,
        scaleFactor,
      );
    },
    setActive(next) {
      if (active === next) return;
      active = next;
      if (!next) {
        window.removeEventListener("pointermove", onPointerMove);
        pointerLook = null;
        stop();
      } else {
        window.addEventListener("pointermove", onPointerMove, { passive: true });
        run();
      }
    },
    destroy() {
      stopped = true;
      window.removeEventListener("pointermove", onPointerMove);
      stop();
    },
  };
}
