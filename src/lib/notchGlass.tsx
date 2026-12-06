import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { GlassProvider, GlassSurface, type GlassOptics } from "nico-glass-kit";
import "nico-glass-kit/style.css";
import "./glass.css";
import { createDesktopLens } from "./desktopLens";
import { NICO_GLASS_OPTICS } from "./glassOptics";

interface GlassSlot {
  id: string;
  host: HTMLElement;
  cornerRadius: number;
  isShell?: boolean;
}

interface GlassTargetSpec {
  selector: string;
  cornerRadius: number;
  isShell?: boolean;
}

const TARGET_SPECS: GlassTargetSpec[] = [
  { selector: "#pillbar", cornerRadius: 999 },
  { selector: "#dock", cornerRadius: 999 },
  // Timer Start / Reset
  { selector: "#timer-play", cornerRadius: 14 },
  { selector: "#timer-reset", cornerRadius: 14 },
  // Calendar controls & weekday bar
  { selector: "#cal-prev", cornerRadius: 6 },
  { selector: "#cal-today-btn", cornerRadius: 6 },
  { selector: "#cal-next", cornerRadius: 6 },
  { selector: ".cal-dows-bar", cornerRadius: 7 },
  { selector: "#cal-side-add", cornerRadius: 999 },
  { selector: ".cal-side-save", cornerRadius: 8 },
  { selector: ".cal-time-card", cornerRadius: 16 },
  // Reminders & Note
  { selector: "#todo-count", cornerRadius: 999 },
  { selector: "#todo-form", cornerRadius: 999 },
  { selector: ".note-card", cornerRadius: 14 },
  // Money / Balance
  { selector: ".money-hero", cornerRadius: 20 },
  { selector: ".money-filters", cornerRadius: 8 },
  { selector: "#money-add", cornerRadius: 999 },
  { selector: ".money-save", cornerRadius: 8 },
  // Translate
  { selector: "#ai-tr-src-pill", cornerRadius: 9 },
  { selector: "#ai-tr-swap", cornerRadius: 999 },
  { selector: "#ai-tr-tgt-pill", cornerRadius: 9 },
  { selector: ".ai-tr-pane", cornerRadius: 14 },
  { selector: "#ai-tr-copy", cornerRadius: 999 },
  { selector: "#ai-tr-dropdown", cornerRadius: 14 },
];

function isNotchVisiblyExpanded(notch: HTMLElement): boolean {
  if (notch.classList.contains("is-collapsing")) return true;
  const mode = notch.getAttribute("data-mode");
  if (mode === "open") return true;
  return mode === "ai" && notch.classList.contains("ai-expanded");
}

function isElementVisibleForGlass(el: HTMLElement): boolean {
  const notch = document.getElementById("notch");
  if (!notch || !isNotchVisiblyExpanded(notch)) {
    return false;
  }
  const page = el.closest<HTMLElement>(".page");
  if (page && !page.classList.contains("is-active")) {
    return false;
  }
  return true;
}

function collectSlots(): GlassSlot[] {
  const slots: GlassSlot[] = [];
  let idx = 0;

  for (const spec of TARGET_SPECS) {
    const nodes = document.querySelectorAll<HTMLElement>(spec.selector);
    nodes.forEach((el) => {
      if (!isElementVisibleForGlass(el)) return;
      let host = Array.from(el.children).find((child): child is HTMLElement =>
        child.classList.contains("piko-glass-host"),
      );
      if (!host) {
        host = document.createElement("span");
        host.className = spec.isShell
          ? "piko-glass-host piko-glass-host--shell"
          : "piko-glass-host";
        host.setAttribute("aria-hidden", "true");
        el.prepend(host);
      }
      if (!host.dataset.glassId) {
        host.dataset.glassId = `piko-glass-${++idx}`;
      }
      slots.push({
        id: host.dataset.glassId,
        host,
        cornerRadius: spec.cornerRadius,
        isShell: spec.isShell,
      });
    });
  }

  return slots;
}

function clearHosts(): void {
  document.querySelectorAll(".piko-glass-host").forEach((el) => el.remove());
}

let modeObserver: MutationObserver | null = null;

const notchLens = createDesktopLens({
  surface: () => document.getElementById("surface"),
  zone: () => {
    const w = Math.min(window.innerWidth, 720);
    const h = Math.min(window.innerHeight, 520);
    const x = Math.max(0, Math.round((window.innerWidth - w) / 2));
    return { x, y: 0, w, h };
  },
  canvasClass: "piko-glass-frame",
  onFrame: (hasFrame) => {
    document.getElementById("notch")?.classList.toggle("has-glass-frame", hasFrame);
  },
});

function startLensTracking(): void {
  notchLens.setVisible(true);
}

function stopLensTracking(): void {
  notchLens.setVisible(false);
}

function syncGlassState(): void {
  const notch = document.getElementById("notch");
  if (!notch) return;
  const live = glassEnabled && isNotchVisiblyExpanded(notch);
  notch.classList.toggle("is-glass-live", live);
  if (live) startLensTracking();
  else stopLensTracking();
}

function startBackdropTracking(): void {
  const notch = document.getElementById("notch");
  if (!notch) return;

  if (!modeObserver) {
    let prevMode = notch.getAttribute("data-mode");
    let prevPage = notch.getAttribute("data-page");
    let prevCollapsing = notch.classList.contains("is-collapsing");
    let prevExpanded = isNotchVisiblyExpanded(notch);

    modeObserver = new MutationObserver(() => {
      const nextMode = notch.getAttribute("data-mode");
      const nextPage = notch.getAttribute("data-page");
      const nextCollapsing = notch.classList.contains("is-collapsing");
      const nextExpanded = isNotchVisiblyExpanded(notch);
      if (
        nextMode === prevMode &&
        nextPage === prevPage &&
        nextCollapsing === prevCollapsing &&
        nextExpanded === prevExpanded
      ) {
        return;
      }
      prevMode = nextMode;
      prevPage = nextPage;
      prevCollapsing = nextCollapsing;
      prevExpanded = nextExpanded;
      refreshNotchGlass();
      syncGlassState();
    });
    modeObserver.observe(notch, {
      attributes: true,
      attributeFilter: ["data-mode", "data-page", "class"],
    });
  }

  syncGlassState();
}

function stopBackdropTracking(): void {
  modeObserver?.disconnect();
  modeObserver = null;
  document.getElementById("notch")?.classList.remove("is-glass-live");
  stopLensTracking();
}

type Listener = () => void;
const listeners = new Set<Listener>();
let glassEnabled = false;
let currentSlots: GlassSlot[] = [];
let currentOptics: Partial<GlassOptics> = NICO_GLASS_OPTICS;

function notify(): void {
  listeners.forEach((fn) => fn());
}

function NotchGlassApp() {
  const [, setTick] = useState(0);

  useEffect(() => {
    const onUpdate = () => setTick((n) => n + 1);
    listeners.add(onUpdate);
    return () => {
      listeners.delete(onUpdate);
    };
  }, []);

  if (!glassEnabled) return null;

  return (
    <GlassProvider quality="high" overLight={false} lensMapRasterScale={0.35}>
      {currentSlots.map((slot) =>
        createPortal(
          <GlassSurface
            key={slot.id}
            className={
              slot.isShell ? "piko-glass-surface piko-glass-surface--shell" : "piko-glass-surface"
            }
            optics={currentOptics}
            highlightIntensity={1}
            elasticity={0}
            cornerRadius={slot.cornerRadius}
            style={{
              position: "absolute",
              inset: 0,
              width: "100%",
              height: "100%",
              borderRadius: "inherit",
              pointerEvents: "none",
            }}
          />,
          slot.host,
          slot.id,
        ),
      )}
    </GlassProvider>
  );
}

let root: Root | null = null;
let rootEl: HTMLElement | null = null;

function ensureRoot(): void {
  if (root) return;
  rootEl = document.createElement("div");
  rootEl.id = "piko-nico-glass-root";
  rootEl.style.position = "fixed";
  rootEl.style.inset = "0";
  rootEl.style.pointerEvents = "none";
  rootEl.style.zIndex = "-1";
  document.body.appendChild(rootEl);
  root = createRoot(rootEl);
  root.render(<NotchGlassApp />);
}

export function syncNotchGlass(enabled: boolean, optics: Partial<GlassOptics>): void {
  const opticsChanged = JSON.stringify(optics) !== JSON.stringify(currentOptics);
  currentOptics = optics;
  if (enabled === glassEnabled) {
    if (enabled && opticsChanged) notify();
    return;
  }
  glassEnabled = enabled;
  if (enabled) {
    ensureRoot();
    currentSlots = collectSlots();
    startBackdropTracking();
  } else {
    stopBackdropTracking();
    currentSlots = [];
    clearHosts();
    notchLens.destroy();
  }
  notify();
}

export function refreshNotchGlass(): void {
  if (!glassEnabled) return;
  currentSlots = collectSlots();
  notify();
}
