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

/** Real screen pixels per CSS pixel; the crop in Rust works in screen pixels. */
let factor = 1;
let start: { x: number; y: number } | null = null;
let working = false;
let runTimer = 0;
/** Identifies the newest frame request so a superseded one stays quiet. */
let frameToken = 0;

/** A read that never settles would strand the overlay — and the shell hidden
 *  behind it — forever, so the drag gets a deadline of its own. Rust times out
 *  too, but this is the timer that puts the user back in control first. */
const RUN_TIMEOUT_MS = 20_000;

/** The frame can be legitimately empty for a moment — a fresh capture is still
 *  in flight while the window comes up — so a first refusal is retried rather
 *  than reported. Each attempt carries its own deadline as well: a request
 *  that never settled used to leave the overlay on a message with no way back
 *  to the shell, which is what made the tool look like it worked once only. */
const FRAME_ATTEMPTS = 6;
const FRAME_WAIT_MS = 400;
const FRAME_GAP_MS = 150;

const HINT_DEFAULT = "Select any text or image · Esc to cancel";
/** Deliberately not the backend's wording: the user should never be told the
 *  screen "is not frozen" — only that this attempt did not take. */
const HINT_NO_FRAME = "Screen unavailable — press Ctrl+Alt+T again";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/** The instruction is not painted here: the notch owns it. The notch is the one
 *  surface still standing when the overlay fades, so the text lives there and
 *  every line — the default, the read, the copy confirmation, a refusal — is
 *  handed over as it changes. Nothing is drawn twice, and the shell can never
 *  show a line this window has already abandoned. */
function setHint(text: string, bad = false): void {
  if (!isTauri) return;
  void emitTo("main", "piko://ocr-hint", { text, bad }).catch(() => {});
}

/** Backend wording is diagnostic, not UI. Only the short, actionable part is
 *  ever shown, and a refusal about the frozen frame is rewritten outright:
 *  telling the user "the screen is not frozen" was both alarming and untrue —
 *  the screen was frozen, the capture is what went missing. */
function userError(error: unknown): string {
  const raw = String(error || "").replace(/^Error:\s*/, "");
  if (/not frozen|frame unavailable/i.test(raw)) return HINT_NO_FRAME;
  return raw.slice(0, 90);
}

/** The aura is only ever shown or hidden through this: the pulse animation
 *  owns `opacity`, so an inline style would be ignored and the glow stayed. */
function setAura(on: boolean): void {
  screenAura.classList.toggle("is-hidden", !on);
}

/** The aura's entrance. Two frames are deliberate: the hidden state has to be
 *  painted once before the browser has a value to fade and defocus *from*, or
 *  the glow snaps on with the window instead of resolving into shape. */
let auraFrame = 0;
function revealAura(): void {
  window.cancelAnimationFrame(auraFrame);
  auraFrame = window.requestAnimationFrame(() => {
    auraFrame = window.requestAnimationFrame(() => {
      // A drag that started while the frame was still arriving owns the
      // overlay now, and it wants the aura gone.
      if (!start && !working) setAura(true);
    });
  });
}

/** The exit is the entrance played in reverse: the whole overlay dissolves in
 *  place. Nothing scales, nothing slides — the frozen screen, the dim mask and
 *  the hint simply fade together. The backend is told only after the fade has
 *  played, otherwise the window would vanish mid-transition and the close would
 *  snap instead of melt. */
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

/** Back to a clean session: nothing half-dragged, nothing half-read, frame
 *  reloaded. The backend's refresh event does this, and so does the window
 *  simply becoming visible — if either were ever missed, `working` stayed
 *  stuck and every later Ctrl+Alt+T did nothing, which is what made the tool
 *  feel like it only worked once. */
function resetSession(): void {
  start = null;
  working = false;
  closing = false;
  stage.classList.remove("is-closing");
  window.clearTimeout(runTimer);
  // Everything the previous session painted has to go before the new one
  // starts: a leftover box still on screen is exactly the stale remnant that
  // makes a fresh capture look like nothing happened.
  sel.classList.remove("is-reading");
  sel.hidden = true;
  sel.style.cssText = "";
  // A fresh session starts with the glow hidden, then reveals it over the next
  // frames: that is what gives the aura a fade-and-defocus entrance instead of
  // popping on with the window.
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
  // "Reading" is the corners going pure white and the aura breathing faster —
  // no beam crosses the text while the read is in flight.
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
  // A 0×0 box would still draw its corner brackets as a speck at the click
  // point, so nothing is painted until the drag has an actual area.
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
  // Pressing here activates this window, and Windows then draws it above the
  // notch — which hides the instruction the moment the drag begins. Ask for
  // the bar back before anything is painted, then start the selection.
  if (isTauri) void invoke("ocr_raise_notch").catch(() => {});
  // Screen edge aura fades out when user starts selecting
  setAura(false);
  start = { x: event.clientX, y: event.clientY };
  // Capture keeps the drag alive outside the window; without it the selection
  // still works, so a refusal from the browser must not kill the gesture.
  try {
    stage.setPointerCapture(event.pointerId);
  } catch {
    /* pointer capture is a nicety, not a requirement */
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

/** The shell owns the Ctrl+Alt+T handler, but the shell is *hidden* while this
 *  overlay is up — so with nothing bound here, an overlay that came up wrong
 *  had no key left to press and the tool could never be started again. This is
 *  the escape hatch: the same shortcut re-freezes from inside the overlay. */
function shortcutMatches(event: KeyboardEvent): boolean {
  let pref = "ctrl+alt+t";
  try {
    const raw = window.localStorage.getItem("piko:prefs");
    const saved = raw ? (JSON.parse(raw) as { ocrShortcut?: string }) : null;
    if (saved?.ocrShortcut) pref = saved.ocrShortcut;
  } catch {
    /* an unreadable prefs blob simply means the default shortcut */
  }
  return hotkeyMatches(event, pref);
}

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.preventDefault();
    cancel();
    return;
  }
  // Mid-read the shortcut must not tear the session out from under `finish`.
  if (working || !shortcutMatches(event)) return;
  event.preventDefault();
  event.stopPropagation();
  // If restarting fails there is nothing else to press from in here, so say so
  // and hand the shell back rather than sit on the screen doing nothing.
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

/** Fetch the frozen frame, retrying briefly before giving up. Two things are
 *  deliberate: the backend's refusal is never shown to the user, and a request
 *  that hangs is abandoned by its own deadline instead of blocking the loop —
 *  an unsettled `ocr_frame` is what used to strand the overlay on an error
 *  message with the shell still hidden behind it. */
async function loadFrame(): Promise<void> {
  const token = ++frameToken;
  for (let attempt = 0; attempt < FRAME_ATTEMPTS; attempt++) {
    if (token !== frameToken) return; // a newer request owns the session now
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
  // Nothing to show after every retry: say so in plain words and hand control
  // back rather than leave a dead overlay covering a hidden shell — that is
  // the one state with no key left to press, so it must never persist. While
  // hidden nobody can read it anyway, and the next refresh will try again.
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
  // Both repair paths go in before any await. If the first frame request below
  // fails, hangs, or is superseded, these are what put a fresh one in its place
  // — losing them is what left the overlay stuck reporting a stale refusal.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") resetSession();
  });
  // This subscription only works once the window carries the event permission;
  // if it is ever refused again, `visibilitychange` above is the fallback, so
  // a rejection here must stay a warning rather than break the boot.
  void listenEvent("ocr://refresh", resetSession).catch(() => {});
  await loadFrame();
  // The very first session has no refresh behind it: the window is built for
  // it, so the line has to be announced here too — otherwise that first press
  // shows a frozen screen with no instruction anywhere, because the shell only
  // learns the text from this window. A later reset announces it again.
  if (document.visibilityState === "visible") setHint(HINT_DEFAULT);
}

void boot();
