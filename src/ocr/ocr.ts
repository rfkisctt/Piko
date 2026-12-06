import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen as listenEvent } from "@tauri-apps/api/event";
import { hotkeyMatches } from "../lib/hotkeys";
import "./ocr.css";

const isTauri = "__TAURI_INTERNALS__" in window;

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as unknown as T;
}

const stage = el<HTMLDivElement>("stage");
const shot = el<HTMLImageElement>("shot");
const screenAura = el<HTMLDivElement>("screen-aura");
const sel = el<HTMLDivElement>("sel");

let factor = 1;
let start: { x: number; y: number } | null = null;
let working = false;
let runTimer = 0;
let frameToken = 0;

const RUN_TIMEOUT_MS = 20_000;

const FRAME_ATTEMPTS = 6;
const FRAME_WAIT_MS = 400;
const FRAME_GAP_MS = 150;

const HINT_DEFAULT = "Select any text or image · Esc to cancel";
const HINT_NO_FRAME = "Screen unavailable — press Ctrl+Alt+T again";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function setHint(text: string, bad = false): void {
  if (!isTauri) return;
  void emitTo("main", "piko://ocr-hint", { text, bad }).catch(() => {});
}

function userError(error: unknown): string {
  const raw = String(error || "").replace(/^Error:\s*/, "");
  if (/not frozen|frame unavailable/i.test(raw)) return HINT_NO_FRAME;
  return raw.slice(0, 90);
}

function setAura(on: boolean): void {
  screenAura.classList.toggle("is-hidden", !on);
}

let auraFrame = 0;
function revealAura(): void {
  window.cancelAnimationFrame(auraFrame);
  auraFrame = window.requestAnimationFrame(() => {
    auraFrame = window.requestAnimationFrame(() => {
      if (!start && !working) setAura(true);
    });
  });
}

let closing = false;
function closeOverlay(): void {
  if (closing) return;
  closing = true;
  stage.classList.add("is-closing");
  window.setTimeout(() => {
    if (isTauri) void invoke("ocr_cancel").catch(() => {});
    else window.close();
  }, 200);
}

function resetSession(): void {
  start = null;
  working = false;
  closing = false;
  stage.classList.remove("is-closing");
  window.clearTimeout(runTimer);
  sel.classList.remove("is-reading");
  sel.hidden = true;
  sel.style.cssText = "";
  setAura(false);
  revealAura();
  setHint(HINT_DEFAULT);
  void loadFrame();
}

function cancel(): void {
  closeOverlay();
}

async function finish(box: { x: number; y: number; w: number; h: number }): Promise<void> {
  if (working) return;
  working = true;
  sel.classList.add("is-reading");
  setHint("Reading text…");
  const read = invoke<string>("ocr_run", {
    x: box.x,
    y: box.y,
    width: box.w,
    height: box.h,
    factor,
  });
  const deadline = new Promise<never>((_, reject) => {
    runTimer = window.setTimeout(
      () => reject(new Error("Reading that selection took too long.")),
      RUN_TIMEOUT_MS,
    );
  });
  try {
    const text = await Promise.race([read, deadline]);
    window.clearTimeout(runTimer);
    sel.classList.remove("is-reading");
    const line = text.split("\n").filter(Boolean).length;
    setHint(`Copied ${line} line${line === 1 ? "" : "s"} ✓`);
    window.setTimeout(cancel, 160);
  } catch (error) {
    window.clearTimeout(runTimer);
    working = false;
    sel.classList.remove("is-reading");
    setHint(userError(error) || "No readable text found", true);
    window.setTimeout(cancel, 600);
  }
}

function paint(box: { x: number; y: number; w: number; h: number }): void {
  if (box.w < 2 && box.h < 2) {
    sel.hidden = true;
    return;
  }
  sel.hidden = false;
  sel.style.left = `${box.x}px`;
  sel.style.top = `${box.y}px`;
  sel.style.width = `${box.w}px`;
  sel.style.height = `${box.h}px`;
}

function boxFrom(x0: number, y0: number, x1: number, y1: number) {
  return {
    x: Math.min(x0, x1),
    y: Math.min(y0, y1),
    w: Math.abs(x1 - x0),
    h: Math.abs(y1 - y0),
  };
}

stage.addEventListener("pointerdown", (event) => {
  if (working || event.button !== 0) return;
  if (isTauri) void invoke("ocr_raise_notch").catch(() => {});
  setAura(false);
  start = { x: event.clientX, y: event.clientY };
  try {
    stage.setPointerCapture(event.pointerId);
  } catch {
  }
  paint({ x: start.x, y: start.y, w: 0, h: 0 });
});

stage.addEventListener("pointermove", (event) => {
  if (!start || working) return;
  paint(boxFrom(start.x, start.y, event.clientX, event.clientY));
});

stage.addEventListener("pointerup", (event) => {
  if (!start || working) return;
  const box = boxFrom(start.x, start.y, event.clientX, event.clientY);
  start = null;
  if (box.w < 10 || box.h < 10) {
    sel.classList.remove("is-reading");
    sel.hidden = true;
    sel.style.cssText = "";
    setAura(true);
    return;
  }
  void finish(box);
});

function shortcutMatches(event: KeyboardEvent): boolean {
  let pref = "ctrl+alt+t";
  try {
    const raw = window.localStorage.getItem("piko:prefs");
    const saved = raw ? (JSON.parse(raw) as { ocrShortcut?: string }) : null;
    if (saved?.ocrShortcut) pref = saved.ocrShortcut;
  } catch {
  }
  return hotkeyMatches(event, pref);
}

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.preventDefault();
    cancel();
    return;
  }
  if (working || !shortcutMatches(event)) return;
  event.preventDefault();
  event.stopPropagation();
  void invoke("ocr_begin").catch(() => {
    setHint("Could not restart — press Esc", true);
    window.setTimeout(cancel, 1200);
  });
});

document.addEventListener("contextmenu", (event) => {
  event.preventDefault();
  cancel();
});

function applyFrame(frame: { data: string; width: number; height: number }): void {
  shot.src = frame.data;
  const ratio = window.devicePixelRatio || 1;
  const computed = frame.width / Math.max(window.innerWidth, 1);
  factor = Math.abs(computed - ratio) < 0.15 ? ratio : (computed || 1);
  revealAura();
}

async function loadFrame(): Promise<void> {
  const token = ++frameToken;
  for (let attempt = 0; attempt < FRAME_ATTEMPTS; attempt++) {
    if (token !== frameToken) return;
    let frame: { data: string; width: number; height: number } | null = null;
    try {
      frame = await Promise.race([
        invoke<{ data: string; width: number; height: number }>("ocr_frame"),
        delay(FRAME_WAIT_MS).then(() => null),
      ]);
    } catch {
      frame = null;
    }
    if (token !== frameToken) return;
    if (frame) {
      applyFrame(frame);
      return;
    }
    if (attempt < FRAME_ATTEMPTS - 1) await delay(FRAME_GAP_MS);
  }
  if (token !== frameToken) return;
  if (document.visibilityState !== "visible") return;
  setHint(HINT_NO_FRAME, true);
  window.setTimeout(cancel, 900);
}

window.addEventListener("resize", () => {
  if (shot.naturalWidth) {
    const ratio = window.devicePixelRatio || 1;
    const computed = shot.naturalWidth / Math.max(window.innerWidth, 1);
    factor = Math.abs(computed - ratio) < 0.15 ? ratio : (computed || 1);
  }
});

async function boot(): Promise<void> {
  if (!isTauri) {
    setHint("Preview only — press Ctrl+Alt+T in the Piko app.");
    return;
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") resetSession();
  });
  void listenEvent("ocr://refresh", resetSession).catch(() => {});
  await loadFrame();
  if (document.visibilityState === "visible") setHint(HINT_DEFAULT);
}

void boot();
