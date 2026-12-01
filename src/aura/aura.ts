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

function paint(): void {
  // The payload's own hex wins; the preference is only the fallback for a
  // payload that arrived before main.ts sent its colour.
  const accents = auraAccent(readPrefs());
  const color = /^#?[\da-f]{6}$/i.test(payload.color) ? payload.color : accents.color;
  // On the document root, so the glow and the painted agent cursor share it.
  document.documentElement.style.setProperty("--aura-rgb", hexToRgbTriplet(color));
  aura.dataset.state = payload.status || "working";
  aura.classList.toggle("is-off", !enabled || !payload.active);
  document.title = payload.agent ? `${payload.agent} · Piko aura` : "Piko Agent Aura";
  paintCursor();
}

/* ── agent cursor ───────────────────────────────────────────────────── */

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

/* The same damped spring the smooth-cursor build uses: a stiff spring with
   fixed sub-steps stays stable at any refresh rate, and a moving target simply
   redirects the velocity instead of starting a new animation. */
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
  // The trail is the same point with a CSS transition, so it lags behind the
  // spring instead of needing a second simulation.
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

  // A click or key press restarts the ripple, but only for a new event: the
  // 1.5s state poll must not replay it. The key covers position, label and
  // status, so two clicks on the same spot still read as two events.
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

  // The pill is fixed text in the markup: just "Piko".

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
    // Flip the pill to the arrow's left near the right edge so it never
    // disappears off screen.
    cursor.dataset.edge = x > 0.82 ? "left" : "right";
  }

  // No morph, no ripple — just the arrow. The status is kept for the aura
  // window's own state, not for the pointer.
}

/* The browser preview has no desktop behind the window and no Rust to push
   state, so `?demo=blue&state=waiting` fakes both. It is stripped from the
   native window, whose URL never carries a query. */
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
    // Status updates like "Reading the UI" send x/y as null; keep the last
    // known coordinates so the cursor stays resting where it last acted.
    const next: CursorPayload = { ...cursorPayload, ...incoming };
    if (typeof incoming.x !== "number") next.x = cursorPayload.x ?? null;
    if (typeof incoming.y !== "number") next.y = cursorPayload.y ?? null;
    cursorPayload = next;
  }

  // The first payload can land before this page exists, so ask for the state
  // Rust is holding as well as subscribing to the next one.
  const refresh = async (): Promise<void> => {
    try {
      const state = await invoke<AuraPayload | null>("agent_aura_state");
      if (state) {
        payload = { ...payload, ...state };
        paint();
      }
    } catch {
      /* the app is closing; nothing to paint */
    }
    try {
      const pointer = await invoke<CursorPayload | null>("agent_cursor_state");
      if (pointer) {
        mergeCursorPayload(pointer);
        paintCursor();
      }
    } catch {
      /* the cursor is presentation only; the glow still works without it */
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

  // A hidden WebView2 throttles its page, so the event Rust emitted while the
  // window was still hidden can arrive before the listener exists. Becoming
  // visible is the reliable moment to ask for the current state, and the slow
  // poll keeps a missed event from leaving the wrong colour on screen.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void refresh();
  });
  window.addEventListener("focus", () => void refresh());
  window.setInterval(() => {
    if (document.visibilityState === "visible") void refresh();
  }, 1500);
}

boot();
