// Piko's Desktop Clock.
//
// Apple iOS 26 Lock Screen style desktop widget: centered by default,
// transparent background, authentic Apple Lock Screen fonts (`tall.ttf`,
// `rounded.ttf`, `rail.ttf`, `stencil.ttf`, `black.ttf`, `SF-Pro.woff2`),
// uniform visual digit height across every font and numeral script, bounded
// optical stretch (`100%..175%`), optional Lock mode that hides all hover chrome,
// and DivveFlow-style Liquid Glass rendered exclusively on the clock digits.

import "./clock.css";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  availableMonitors,
  currentMonitor,
  getCurrentWindow,
  LogicalPosition,
  LogicalSize,
  primaryMonitor,
  type Monitor,
} from "@tauri-apps/api/window";
import { PREFS_KEY, readPrefs, writePrefs, type Prefs } from "../lib/prefs";
import {
  alignClockRect,
  clampClockOpacity,
  clampClockStretch,
  clearClockMetricsCache,
  clockFont,
  clockFontSupportsStretch,
  clockWindowDimensions,
  formatClockDate,
  formatClockTime,
  measureClockInkMetrics,
  resolveClockStretch,
  toClockDigits,
} from "../lib/clock";
import {
  destroyClockGlass,
  mountClockGlass,
  refreshClockGlass,
  setClockGlassLive,
  syncClockGlass,
} from "./clockGlass";

const isTauri = "__TAURI_INTERNALS__" in window;
const app = isTauri ? getCurrentWindow() : null;
const demoMode = !isTauri && new URLSearchParams(window.location.search).has("demo");

const clamp = (min: number, value: number, max: number): number =>
  Math.max(min, Math.min(max, value));

function must<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`clock: #${id} is missing`);
  return element as T;
}

const dc = must<HTMLDivElement>("dc");
const surface = must<HTMLDivElement>("dc-surface");
const inner = must<HTMLDivElement>("dc-inner");
const dateEl = must<HTMLDivElement>("dc-date");
const timeEl = must<HTMLDivElement>("dc-time");
const timeWrap = must<HTMLDivElement>("dc-time-wrap");
const meridiemEl = must<HTMLSpanElement>("dc-meridiem");
const toolbar = must<HTMLDivElement>("dc-toolbar");
const topButton = must<HTMLButtonElement>("dc-top");
const centerButton = must<HTMLButtonElement>("dc-center");
const lockButton = must<HTMLButtonElement>("dc-lock");
const editButton = must<HTMLButtonElement>("dc-edit");
const settingsButton = must<HTMLButtonElement>("dc-settings");
const stretchGrip = must<HTMLSpanElement>("dc-stretch");
const measure = must<HTMLDivElement>("dc-measure");

let prefs: Prefs = readPrefs();
let editing = false;
let hovering = false;
let fullscreen = false;
let glassMounted = false;
let pointerInside = false;
let stretching = false;

let chromeTimer = 0;
let tickTimer = 0;
let positionTimer = 0;
let geometryGuard = 0;
let lastText = "";
let lastMonitorSignature = "";

/* ── type and colour ─────────────────────────────────────────────── */

function activeFontInfo() {
  const stretchLayout = resolveClockStretch(
    prefs.clockFont,
    prefs.clockNumerals,
    prefs.clockStretch,
  );
  const font = clockFont(prefs.clockFont);
  return {
    font,
    family: stretchLayout.effectiveFamily,
    weight: stretchLayout.effectiveWeight,
    tracking: stretchLayout.effectiveTracking,
    stretchLayout,
  };
}

function computeClockLayout() {
  const { font, family, weight, tracking, stretchLayout } = activeFontInfo();
  const trackingEm = tracking / 100;
  const metrics = measureClockInkMetrics(
    family,
    weight,
    font.stretch,
    prefs.clockNumerals,
    trackingEm,
  );
  const baseDims = clockWindowDimensions(
    prefs.clockSizePreset,
    prefs.clockFont,
    prefs.clockNumerals,
    prefs.clockStretch,
    prefs.clockFontScale,
    prefs.clockDateShow,
  );

  const meridiemText = meridiemEl.hidden ? "" : meridiemEl.textContent ?? "";
  let meridiemPerPx = 0;
  if (meridiemText) {
    measure.style.fontFamily = family;
    measure.style.fontWeight = String(weight);
    measure.style.fontStretch = font.stretch;
    measure.style.letterSpacing = "0.02em";
    measure.style.fontSize = "100px";
    measure.textContent = meridiemText;
    meridiemPerPx = measure.getBoundingClientRect().width / 100;
  }

  // Normalize base font-size so every font & numeral style renders at the exact
  // same painted digit height (`baseDims.digitHeight`), then apply optical
  // stretch (`sizeFactor`, `scaleX`, `scaleY`) when SF is active.
  const baseSize = baseDims.digitHeight / Math.max(metrics.inkHeightPerPx, 0.35);
  const fontSize = baseSize * stretchLayout.sizeFactor;
  const groupGap = meridiemText ? 8 : 0;
  const merPxAtBase = meridiemText ? meridiemPerPx * baseSize * 0.19 + groupGap : 0;
  const padX = 28;
  const digitWidth = fontSize * metrics.sampleWidthPerPx * stretchLayout.scaleX;
  const requiredWidth = Math.ceil(digitWidth + merPxAtBase + padX * 2 + 16);
  const dims = clockWindowDimensions(
    prefs.clockSizePreset,
    prefs.clockFont,
    prefs.clockNumerals,
    prefs.clockStretch,
    prefs.clockFontScale,
    prefs.clockDateShow,
    requiredWidth,
  );

  return {
    font,
    family,
    weight,
    trackingEm,
    metrics,
    stretchLayout,
    baseSize,
    fontSize,
    meridiemText,
    meridiemPerPx,
    groupGap,
    dims,
  };
}

function applyAppearance(): void {
  const { font, family, weight, tracking } = activeFontInfo();
  dc.style.setProperty("--dc-font", family);
  dc.style.setProperty("--dc-weight", String(weight));
  dc.style.setProperty("--dc-font-stretch", font.stretch);
  dc.style.setProperty("--dc-tracking", `${tracking / 100}em`);
  dc.style.setProperty("--dc-color", prefs.clockColor);
  const opacityPct = clampClockOpacity(prefs.clockColorOpacity);
  dc.style.setProperty(
    "--dc-solid-opacity",
    String(opacityPct === 0 ? 1 : Math.max(0.15, opacityPct / 100)),
  );
  dc.style.setProperty("--dc-radius", `${plateRadius()}px`);

  dc.dataset.material = prefs.liquidGlass ? "glass" : "solid";

  if (!glassMounted) {
    mountClockGlass(surface);
    glassMounted = true;
  }

  dateEl.hidden = !prefs.clockDateShow;
  renderTime();
  fit();
  updateVisibility();
}

function plateRadius(): number {
  return clamp(18, window.innerHeight * 0.16, 34);
}

/* ── time and date ───────────────────────────────────────────────── */

function renderTime(): void {
  const now = new Date();
  const { time, meridiem } = formatClockTime(now, prefs.clockFormat24);
  const label = toClockDigits(time, prefs.clockNumerals);
  if (label !== lastText) {
    timeEl.textContent = label;
    lastText = label;
  }

  const meridiemText = !prefs.clockFormat24 && meridiem ? meridiem : "";
  meridiemEl.textContent = meridiemText;
  meridiemEl.hidden = meridiemText.length === 0;

  if (prefs.clockDateShow) {
    dateEl.textContent = toClockDigits(
      formatClockDate(now, "dddd, d MMMM"),
      prefs.clockNumerals,
    );
  } else {
    dateEl.textContent = "";
  }
}

function fit(): void {
  const width = window.innerWidth;
  const height = window.innerHeight;
  if (width < 40 || height < 24) return;

  const {
    font,
    family,
    weight,
    trackingEm,
    metrics,
    stretchLayout,
    baseSize,
    fontSize,
    meridiemText,
    meridiemPerPx,
    groupGap,
    dims,
  } = computeClockLayout();

  // Keep CSS font variables synced even when `sf` transitions into `tall.ttf`.
  dc.style.setProperty("--dc-font", family);
  dc.style.setProperty("--dc-weight", String(weight));
  dc.style.setProperty("--dc-font-stretch", font.stretch);
  dc.style.setProperty("--dc-tracking", `${trackingEm}em`);

  const padX = 24;
  const padY = 18;
  const gap = prefs.clockDateShow ? 8 : 0;

  dateEl.style.fontSize = `${dims.dateSize}px`;
  inner.style.padding = `${padY}px ${padX}px`;
  inner.style.gap = `${gap}px`;

  const availW = Math.max(60, Math.max(width, dims.width) - padX * 2);
  const dateHeight = prefs.clockDateShow ? dateEl.getBoundingClientRect().height : 0;
  const availH = Math.max(24, Math.max(height, Math.min(580, dims.height)) - padY * 2 - dateHeight - gap);
  const label = lastText || "00:00";

  const merAtBase = meridiemText ? meridiemPerPx * baseSize * 0.19 + groupGap : 0;
  const widthRatio = Math.min(
    1,
    availW / Math.max(1, fontSize * metrics.sampleWidthPerPx * stretchLayout.scaleX + merAtBase),
  );
  const maxHeightSize = availH / Math.max(metrics.inkHeightPerPx * stretchLayout.scaleY, 0.35);
  const size = Math.max(12, Math.min(fontSize * widthRatio, maxHeightSize));

  const visualHeight = Math.ceil(size * metrics.inkHeightPerPx * stretchLayout.scaleY + 4);
  const visualWidth = Math.min(availW, size * metrics.sampleWidthPerPx * stretchLayout.scaleX);
  const merPx = meridiemText ? meridiemPerPx * Math.min(baseSize, size) * 0.19 : 0;
  const shift = meridiemText ? (merPx + groupGap) / 2 : 0;

  dc.style.setProperty("--dc-size", `${size}px`);
  dc.style.setProperty("--dc-stretch", String(stretchLayout.scaleY));
  dc.style.setProperty("--dc-visual-h", `${visualHeight}px`);
  dc.style.setProperty("--dc-date-size", `${dims.dateSize}px`);

  timeEl.style.transform = `translateX(${-shift}px) scale(${stretchLayout.scaleX}, ${stretchLayout.scaleY})`;
  timeWrap.style.height = `${visualHeight}px`;

  if (meridiemText) {
    meridiemEl.style.fontSize = `${Math.max(9, Math.min(baseSize, size) * 0.19)}px`;
    meridiemEl.style.left = `calc(50% + ${visualWidth / 2 + (groupGap - merPx) / 2}px)`;
    meridiemEl.style.bottom = `${Math.max(0, visualHeight * 0.04)}px`;
  }

  syncClockGlass({
    enabled: prefs.liquidGlass,
    capturable: false,
    live: visibleNow(),
    text: label,
    fontId: font.id,
    numeralId: prefs.clockNumerals,
    size,
    scaleX: stretchLayout.scaleX,
    scaleY: stretchLayout.scaleY,
    family,
    weight,
    fontStretch: font.stretch,
    tracking: trackingEm,
    tint: prefs.clockColor,
    tintOpacity: clampClockOpacity(prefs.clockColorOpacity) / 100,
    ascentPerPx: metrics.ascentPerPx,
    descentPerPx: metrics.descentPerPx,
    shiftX: shift,
  });
}

function scheduleTick(): void {
  window.clearTimeout(tickTimer);
  const now = new Date();
  const delay = (60 - now.getSeconds()) * 1000 - now.getMilliseconds() + 60;
  tickTimer = window.setTimeout(() => {
    const before = lastText;
    renderTime();
    if (before !== lastText) fit();
    scheduleTick();
  }, Math.max(300, delay));
}

/* ── material & visibility ───────────────────────────────────────── */

function visibleNow(): boolean {
  if (!demoMode && !prefs.desktopClock) return false;
  if (fullscreen) return false;
  return true;
}

function updateVisibility(): void {
  const visible = visibleNow();
  dc.classList.toggle("is-hidden", !visible);
  setClockGlassLive(visible && prefs.liquidGlass);
  void syncClickThrough();
}

async function syncClickThrough(): Promise<void> {
  if (!app) return;
  const ignore =
    !visibleNow() || prefs.clockLocked || (!editing && prefs.clockClickThrough);
  try {
    await app.setIgnoreCursorEvents(ignore);
  } catch {
    /* window closing */
  }
}

/* ── window chrome ───────────────────────────────────────────────── */

function paintChrome(): void {
  const show = !prefs.clockLocked && (editing || hovering || stretching);
  dc.dataset.chrome = show ? "on" : "off";
  editButton.textContent = editing ? "Done" : "Edit";
  topButton.hidden = prefs.clockAlign === "top-center" || prefs.clockAlign === "top";
  centerButton.hidden = prefs.clockAlign === "center";
  stretchGrip.hidden = !clockFontSupportsStretch(prefs.clockFont, prefs.clockNumerals);
}

function revealChrome(): void {
  if (prefs.clockLocked) return;
  window.clearTimeout(chromeTimer);
  hovering = true;
  paintChrome();
}

function hideChrome(): void {
  if (editing || stretching) return;
  hovering = false;
  paintChrome();
}

function scheduleHideChrome(): void {
  if (editing || stretching) return;
  window.clearTimeout(chromeTimer);
  chromeTimer = window.setTimeout(hideChrome, 900);
}

async function setEditing(next: boolean): Promise<void> {
  editing = prefs.clockLocked ? false : next;
  if (!editing) {
    hovering = false;
    pointerInside = false;
  }
  paintChrome();
  if (isTauri) {
    try {
      await invoke("desktop_clock_set_editing", { editing });
      if (editing) await app?.setFocus();
    } catch {
      /* ignore */
    }
  }
  await syncClickThrough();
  if (!editing) void applyLayer();
}

/* ── geometry ────────────────────────────────────────────────────── */

function monitorKey(monitor: Monitor | null): string {
  if (!monitor) return "primary";
  return monitor.name ?? `${monitor.position.x}:${monitor.position.y}`;
}

async function pickMonitor(): Promise<Monitor | null> {
  if (!isTauri) return null;
  try {
    const list = await availableMonitors();
    if (!list.length) return null;
    if (prefs.clockMonitor === "primary") {
      return (await primaryMonitor()) ?? list[0];
    }
    const saved = list.find((monitor) => monitorKey(monitor) === prefs.clockMonitor);
    return saved ?? (await currentMonitor()) ?? list[0];
  } catch {
    return null;
  }
}

function workAreaOf(monitor: Monitor | null): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  if (!monitor) {
    return { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };
  }
  const scale = monitor.scaleFactor > 0 ? monitor.scaleFactor : 1;
  return {
    x: monitor.workArea.position.x / scale,
    y: monitor.workArea.position.y / scale,
    width: monitor.workArea.size.width / scale,
    height: monitor.workArea.size.height / scale,
  };
}

function currentTargetSize(workWidth = 1400): { width: number; height: number } {
  const { dims } = computeClockLayout();
  return {
    width: clamp(300, dims.width, Math.max(360, Math.floor(workWidth * 0.92))),
    height: clamp(120, dims.height, 580),
  };
}

function clockPosition(
  size: { width: number; height: number },
  work: { x: number; y: number; width: number; height: number },
): { x: number; y: number } {
  if (prefs.clockAlign === "free") {
    return {
      x: clamp(work.x - size.width + 64, prefs.clockX, work.x + work.width - 64),
      y: clamp(work.y, prefs.clockY, work.y + work.height - 64),
    };
  }
  return alignClockRect(prefs.clockAlign, size.width, size.height, work, 0, 0);
}

async function applyGeometry(): Promise<void> {
  if (!app) {
    fit();
    refreshClockGlass();
    return;
  }

  const monitor = await pickMonitor();
  const work = workAreaOf(monitor);
  const size = currentTargetSize(work.width);
  const { x, y } = clockPosition(size, work);

  geometryGuard = Date.now() + 650;
  try {
    await app.setSizeConstraints({ minWidth: 280, minHeight: 110, maxWidth: 1600, maxHeight: 620 });
    await app.setSize(new LogicalSize(size.width, size.height));
    await app.setPosition(new LogicalPosition(Math.round(x), Math.round(y)));
  } catch {
    /* monitor gone mid-call */
  }
  lastMonitorSignature = monitorSignature(monitor);
  fit();
  refreshClockGlass();

  window.setTimeout(() => {
    fit();
    refreshClockGlass();
  }, 40);

  if (monitor) {
    window.setTimeout(() => {
      void (async () => {
        if (!app) return;
        const scale = await app.scaleFactor().catch(() => 0);
        if (!scale || Math.abs(scale - monitor.scaleFactor) < 0.01) return;
        const again = clockPosition(size, work);
        await app
          .setPosition(new LogicalPosition(Math.round(again.x), Math.round(again.y)))
          .catch(() => {});
      })();
    }, 180);
  }
}

function monitorSignature(monitor: Monitor | null): string {
  if (!monitor) return "";
  return `${monitor.size.width}x${monitor.size.height}@${monitor.scaleFactor}:${monitor.workArea.position.x},${monitor.workArea.position.y}`;
}

function savePosition(physicalX: number, physicalY: number): void {
  if (!app || Date.now() < geometryGuard) return;
  window.clearTimeout(positionTimer);
  positionTimer = window.setTimeout(() => {
    void (async () => {
      if (!app) return;
      const scale = (await app.scaleFactor()) || 1;
      const monitor = await currentMonitor();
      const latest = readPrefs();
      const next: Prefs = {
        ...latest,
        clockAlign: "free",
        clockX: physicalX / scale,
        clockY: physicalY / scale,
        clockMonitor: monitorKey(monitor),
      };
      prefs = { ...prefs, ...next };
      writePrefs(next);
      paintChrome();
    })();
  }, 500);
}

/* ── preference changes ──────────────────────────────────────────── */

function geometryKey(value: Prefs): string {
  return [
    value.clockSizePreset,
    value.clockFontScale,
    value.clockStretch,
    value.clockFont,
    value.clockNumerals,
    value.clockDateShow,
    value.clockFormat24,
    value.clockAlign,
    value.clockX,
    value.clockY,
    value.clockMonitor,
  ].join("|");
}

function applyPrefs(next: Prefs): void {
  const geometryChanged = geometryKey(prefs) !== geometryKey(next);
  const visibilityChanged =
    prefs.desktopClock !== next.desktopClock ||
    prefs.clockClickThrough !== next.clockClickThrough ||
    prefs.clockLocked !== next.clockLocked;
  const layerChanged = prefs.clockLayer !== next.clockLayer;
  prefs = next;

  if (prefs.clockLocked) {
    editing = false;
    hovering = false;
    stretching = false;
    pointerInside = false;
  }

  applyAppearance();
  if (geometryChanged) void applyGeometry();
  if (layerChanged || visibilityChanged) void applyLayer();
  if (visibilityChanged) void syncClickThrough();
  paintChrome();
}

/* ── boot & chrome ───────────────────────────────────────────────── */

function bindStretchGrip(): void {
  stretchGrip.addEventListener("pointerdown", (event) => {
    if (
      event.button !== 0 ||
      prefs.clockLocked ||
      !clockFontSupportsStretch(prefs.clockFont, prefs.clockNumerals)
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();

    stretching = true;
    dc.classList.add("is-stretching");
    const startY = event.screenY;
    const startStretch = clampClockStretch(prefs.clockStretch);
    const startWinW = window.innerWidth;
    const startWinH = window.innerHeight;
    let startPosX = 0;
    let startPosY = 0;
    let scale = 1;

    if (app) {
      void Promise.all([app.outerPosition(), app.scaleFactor()])
        .then(([pos, sf]) => {
          scale = sf || 1;
          startPosX = pos.x / scale;
          startPosY = pos.y / scale;
        })
        .catch(() => {});
    }

    stretchGrip.setPointerCapture(event.pointerId);
    let lastCommitted = startStretch;
    let resizing = false;
    let needsResize = false;

    const flushResize = () => {
      if (!app || resizing) return;
      resizing = true;
      needsResize = false;
      const size = currentTargetSize();
      geometryGuard = Date.now() + 450;
      const nextY =
        prefs.clockAlign === "free"
          ? Math.round(startPosY + (startWinH - size.height) / 2)
          : undefined;
      const nextX =
        prefs.clockAlign === "free"
          ? Math.round(startPosX + (startWinW - size.width) / 2)
          : undefined;

      void (async () => {
        try {
          await app.setSize(new LogicalSize(size.width, size.height));
          if (nextX !== undefined && nextY !== undefined) {
            await app.setPosition(new LogicalPosition(nextX, nextY));
          } else {
            const monitor = await pickMonitor();
            const work = workAreaOf(monitor);
            const pos = clockPosition(size, work);
            await app.setPosition(new LogicalPosition(Math.round(pos.x), Math.round(pos.y)));
          }
        } catch {
          /* ignore */
        } finally {
          resizing = false;
          fit();
          refreshClockGlass();
          if (needsResize) flushResize();
        }
      })();
    };

    const updateStretch = (clientScreenY: number) => {
      const deltaY = clientScreenY - startY;
      const nextStretch = clampClockStretch(startStretch + Math.round(deltaY * 0.85));
      if (nextStretch === lastCommitted) return;
      lastCommitted = nextStretch;
      prefs = { ...prefs, clockStretch: nextStretch };
      fit();
      refreshClockGlass();

      if (app) {
        needsResize = true;
        flushResize();
      }
    };

    const onMove = (moveEvent: PointerEvent) => {
      updateStretch(moveEvent.screenY);
    };

    const onEnd = () => {
      stretching = false;
      dc.classList.remove("is-stretching");
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      const latest = readPrefs();
      const next: Prefs = {
        ...latest,
        clockStretch: clampClockStretch(prefs.clockStretch),
      };
      prefs = { ...prefs, ...next };
      writePrefs(next);
      void applyGeometry();
      paintChrome();
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  });
}

function bindChrome(): void {
  surface.addEventListener("pointerenter", () => {
    if (!visibleNow() || prefs.clockLocked) return;
    if (editing) {
      revealChrome();
      return;
    }
    if (!prefs.clockClickThrough) revealChrome();
  });
  surface.addEventListener("pointerleave", scheduleHideChrome);

  surface.addEventListener("dblclick", (event) => {
    if (prefs.clockLocked) return;
    if ((event.target as Element | null)?.closest("button")) return;
    if (prefs.clockClickThrough && !editing) return;
    void setEditing(!editing);
  });

  topButton.addEventListener("click", (event) => {
    event.stopPropagation();
    const next: Prefs = {
      ...readPrefs(),
      clockAlign: "top-center",
      clockOffsetX: 0,
      clockOffsetY: 0,
    };
    prefs = { ...prefs, ...next };
    writePrefs(next);
    paintChrome();
    void applyGeometry();
  });

  centerButton.addEventListener("click", (event) => {
    event.stopPropagation();
    const next: Prefs = {
      ...readPrefs(),
      clockAlign: "center",
      clockOffsetX: 0,
      clockOffsetY: 0,
    };
    prefs = { ...prefs, ...next };
    writePrefs(next);
    paintChrome();
    void applyGeometry();
  });

  lockButton.addEventListener("click", (event) => {
    event.stopPropagation();
    const next: Prefs = {
      ...readPrefs(),
      clockLocked: true,
    };
    prefs = { ...prefs, ...next };
    writePrefs(next);
    void setEditing(false);
  });

  editButton.addEventListener("click", (event) => {
    event.stopPropagation();
    void setEditing(!editing);
  });

  settingsButton.addEventListener("click", (event) => {
    event.stopPropagation();
    try {
      window.localStorage.setItem("piko:settings-goto", "clock");
    } catch {
      /* ignore */
    }
    if (isTauri) void invoke("open_settings_window").catch(() => {});
    else window.open("settings.html", "piko-settings", "popup,width=780,height=720");
  });

  toolbar.addEventListener("pointerenter", revealChrome);
  toolbar.addEventListener("pointerleave", scheduleHideChrome);

  bindStretchGrip();

  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && editing) {
      event.preventDefault();
      void setEditing(false);
    }
  });
}

function bindWindowEvents(): void {
  if (!app) return;

  void app
    .onMoved(({ payload }) => {
      savePosition(payload.x, payload.y);
      updateVisibility();
    })
    .catch(() => {});

  void app
    .onResized(() => {
      fit();
      refreshClockGlass();
    })
    .catch(() => {});

  void listen<boolean>("piko://clock-edit", (event) => {
    if (event.payload && prefs.clockLocked) {
      const next: Prefs = { ...readPrefs(), clockLocked: false };
      prefs = { ...prefs, ...next };
      writePrefs(next);
    }
    void setEditing(Boolean(event.payload));
  }).catch(() => {});

  window.addEventListener("storage", (event) => {
    if (event.key && event.key !== PREFS_KEY) return;
    applyPrefs(readPrefs());
  });
}

async function pollHover(): Promise<void> {
  if (!app || prefs.clockLocked || editing || stretching || !prefs.clockClickThrough) return;
  if (!visibleNow()) return;
  const over = await invoke<boolean>("clock_cursor_over").catch(() => false);
  if (over === pointerInside) return;
  pointerInside = over;
  if (over) {
    try {
      await app.setIgnoreCursorEvents(false);
    } catch {
      /* closing */
    }
    revealChrome();
  } else {
    hideChrome();
    void syncClickThrough();
  }
}

async function pollForeground(): Promise<void> {
  if (!isTauri || !prefs.desktopClock) return;
  try {
    const isFullscreen = await invoke<boolean>("clock_fullscreen_active");
    if (isFullscreen !== fullscreen) {
      fullscreen = isFullscreen;
      updateVisibility();
    }
  } catch {
    /* shutting down */
  }
}

async function watchMonitors(): Promise<void> {
  if (!isTauri || prefs.clockAlign === "free") return;
  const monitor = await pickMonitor();
  const signature = monitorSignature(monitor);
  if (signature && lastMonitorSignature && signature !== lastMonitorSignature) {
    await applyGeometry();
  }
}

async function boot(): Promise<void> {
  if (demoMode) document.body.classList.add("is-demo");

  if (app) {
    await app
      .setSizeConstraints({ minWidth: 280, minHeight: 110, maxWidth: 1600, maxHeight: 620 })
      .catch(() => {});
  }

  void document.fonts?.load('400 100px "Clock Tall"').catch(() => {});

  applyAppearance();
  document.body.classList.add("is-ready");
  bindChrome();
  bindWindowEvents();

  if (app) {
    try {
      editing = !prefs.clockLocked && (await invoke<boolean>("desktop_clock_editing"));
    } catch {
      editing = false;
    }
  }
  paintChrome();

  await applyGeometry();
  await syncClickThrough();

  await document.fonts.ready.catch(() => {});
  clearClockMetricsCache();
  await applyGeometry();

  document.fonts.addEventListener?.("loadingdone", () => {
    clearClockMetricsCache();
    void applyGeometry();
  });

  renderTime();
  fit();
  refreshClockGlass();
  scheduleTick();
  await applyLayer();
  await pollForeground();
  await pollHover();
  window.setInterval(() => void pollForeground(), 1500);
  window.setInterval(() => void pollHover(), 180);
  window.setInterval(() => void watchMonitors(), 5000);
}

async function applyLayer(): Promise<void> {
  if (!app) return;
  try {
    if (prefs.clockLayer === "desktop") {
      await app.setAlwaysOnTop(false);
      await app.setAlwaysOnBottom(true);
    } else {
      await app.setAlwaysOnBottom(false);
      await app.setAlwaysOnTop(true);
    }
  } catch {
    /* closing */
  }
}

window.addEventListener("resize", () => {
  dc.style.setProperty("--dc-radius", `${plateRadius()}px`);
  fit();
  refreshClockGlass();
});

window.addEventListener("beforeunload", () => {
  destroyClockGlass();
  window.clearTimeout(tickTimer);
  window.clearTimeout(chromeTimer);
});

window.addEventListener("error", () => document.body.classList.add("is-ready"));
window.addEventListener("unhandledrejection", () => document.body.classList.add("is-ready"));

void boot();
