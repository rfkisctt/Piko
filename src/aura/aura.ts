// The aura window is deliberately tiny: it paints a colour and a state, and
// nothing else. Rust creates it only while an agent works, hands it the accent
// of that agent, and hides it the moment the session ends.
//
// The colour itself is never chosen here. It arrives from main.ts, which reads
// the base stop of the gradient picked in Settings, so the glow, the notch and
// the AI panel are always the same colour.

import "./aura.css";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { auraAccent, hexToRgbTriplet } from "../lib/agent-colors";
import { onPrefsChange, readPrefs } from "../lib/prefs";

type AuraPayload = {
  active: boolean;
  color: string;
  agent: string;
  status: "working" | "waiting" | "done" | "error" | string;
};

const isTauri = "__TAURI_INTERNALS__" in window;
const params = new URLSearchParams(window.location.search);
const aura = document.getElementById("aura") as HTMLElement;

let payload: AuraPayload = {
  active: false,
  color: "#458fff",
  agent: "",
  status: "working",
};
let enabled = true;
let lastAuraPaint = "";

function paint(): void {
  // The payload's own hex wins; the preference is only the fallback for a
  // payload that arrived before main.ts sent its colour.
  const accents = auraAccent(readPrefs());
  const color = /^#?[\da-f]{6}$/i.test(payload.color) ? payload.color : accents.color;
  const status = payload.status || "working";
  const isOff = !enabled || !payload.active;
  const key = `${isOff ? 0 : 1}|${color}|${status}|${payload.agent}`;
  if (key !== lastAuraPaint) {
    lastAuraPaint = key;
    document.documentElement.style.setProperty("--aura-rgb", hexToRgbTriplet(color));
    aura.dataset.state = status;
    aura.classList.toggle("is-off", isOff);
    document.title = payload.agent ? `${payload.agent} · Piko aura` : "Piko Agent Aura";
  }
  paintCursor();
}

type CursorPayload = {
  active?: boolean;
  x?: number | null;
  y?: number | null;
  label?: string;
  status?: string;
};

const cursor = document.getElementById("agent-cursor") as HTMLElement;
const cursorTrail = cursor?.querySelector<HTMLElement>(".agent-cursor-trail") ?? null;
const cursorRipple = cursor?.querySelector<HTMLElement>(".agent-cursor-ripple") ?? null;

let cursorPayload: CursorPayload = { active: false, status: "idle" };
let cursorShown = false;
let lastPaintKey = "";
let targetX = window.innerWidth / 2;
let targetY = 8;
let pointerX = targetX;
let pointerY = targetY;
let velocityX = 0;
let velocityY = 0;
let cursorFrame = 0;
let lastFrame = 0;
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

const STIFFNESS = 1400;
const DAMPING = 70;
const FIXED = 1 / 360;

function spring(now: number): void {
  const dt = Math.min((now - lastFrame) / 1000, 1 / 30);
  lastFrame = now;
  const sub = Math.max(1, Math.ceil(dt / FIXED));
  const h = dt / sub;
  for (let i = 0; i < sub; i++) {
    const ax = STIFFNESS * (targetX - pointerX) - DAMPING * velocityX;
    const ay = STIFFNESS * (targetY - pointerY) - DAMPING * velocityY;
    velocityX += ax * h;
    velocityY += ay * h;
    pointerX += velocityX * h;
    pointerY += velocityY * h;
  }
  cursor.style.transform = `translate3d(${pointerX}px, ${pointerY}px, 0)`;
  if (cursorTrail) cursorTrail.style.transform = `translate3d(${pointerX}px, ${pointerY}px, 0)`;
  cursorFrame = requestAnimationFrame(spring);
}

function moveCursor(x: number, y: number, snap: boolean): void {
  targetX = x;
  targetY = y;
  if (snap || reduceMotion.matches) {
    if (cursorFrame) cancelAnimationFrame(cursorFrame);
    cursorFrame = 0;
    pointerX = x;
    pointerY = y;
    velocityX = 0;
    velocityY = 0;
    cursor.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    if (cursorTrail) cursorTrail.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    return;
  }
  if (!cursorFrame) {
    lastFrame = performance.now();
    cursorFrame = requestAnimationFrame(spring);
  }
}

function paintCursor(): void {
  const active = Boolean(cursorPayload.active);
  const firstShow = active && !cursorShown;
  cursorShown = active;
  const status = cursorPayload.status || "idle";
  cursor.dataset.active = active ? "true" : "false";
  cursor.dataset.status = status;

  const paintKey = `${cursorPayload.x}|${cursorPayload.y}|${cursorPayload.label}|${status}`;
  if (
    active &&
    (status === "click" || status === "press") &&
    paintKey !== lastPaintKey &&
    cursorRipple
  ) {
    cursorRipple.classList.remove("is-on");
    void cursorRipple.offsetWidth;
    cursorRipple.classList.add("is-on");
  }
  if (status !== "click" && status !== "press" && cursorRipple) {
    cursorRipple.classList.remove("is-on");
  }
  lastPaintKey = paintKey;

  if (!active) {
    if (cursorFrame) cancelAnimationFrame(cursorFrame);
    cursorFrame = 0;
    velocityX = 0;
    velocityY = 0;
    return;
  }

  const x = typeof cursorPayload.x === "number" ? cursorPayload.x : null;
  const y = typeof cursorPayload.y === "number" ? cursorPayload.y : null;
  if (x !== null && y !== null) {
    moveCursor(x * window.innerWidth, y * window.innerHeight, firstShow);
    cursor.dataset.edge = x > 0.82 ? "left" : "right";
  }
}

if (params.has("demo")) {
  document.body.classList.add("demo");
  const accent = auraAccent({
    ...readPrefs(),
    aiGlow: params.get("demo") ?? "blue",
  });
  payload = {
    active: true,
    color: accent.color,
    agent: `${accent.name} gradient`,
    status: params.get("state") ?? "working",
  };
  cursorPayload = {
    active: true,
    x: 0.62,
    y: 0.44,
    label: "Click Save",
    status: "click",
  };
  enabled = true;
}

function boot(): void {
  const prefs = readPrefs();
  enabled = prefs.agentAura !== false;
  onPrefsChange((next) => {
    enabled = next.agentAura !== false;
    paint();
  });

  paint();
  if (!isTauri || params.has("demo")) return;

  function mergeCursorPayload(incoming: CursorPayload): void {
    const next: CursorPayload = { ...cursorPayload, ...incoming };
    if (typeof incoming.x !== "number") next.x = cursorPayload.x ?? null;
    if (typeof incoming.y !== "number") next.y = cursorPayload.y ?? null;
    cursorPayload = next;
  }

  const refresh = async (): Promise<void> => {
    try {
      const state = await invoke<AuraPayload | null>("agent_aura_state");
      if (state) {
        payload = { ...payload, ...state };
        paint();
      }
    } catch {
    }
    try {
      const pointer = await invoke<CursorPayload | null>("agent_cursor_state");
      if (pointer) {
        mergeCursorPayload(pointer);
        paintCursor();
      }
    } catch {
    }
  };
  void refresh();

  void listen<AuraPayload>("piko://aura", (event) => {
    payload = { ...payload, ...event.payload };
    paint();
  });

  void listen<CursorPayload>("piko://cursor", (event) => {
    mergeCursorPayload(event.payload);
    paintCursor();
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void refresh();
  });
  window.addEventListener("focus", () => void refresh());
  window.setInterval(() => {
    if (document.visibilityState === "visible") void refresh();
  }, 1500);
}

boot();
