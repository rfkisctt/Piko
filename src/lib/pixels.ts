// Piko's face is a 5 × 5 pixel grid. No image assets, no glow, just blocks.
export type FacePattern = "idle" | "working" | "waiting" | "done";

const IDLE = [
  0, 0, 0, 0, 0,
  0, 1, 0, 1, 0,
  0, 0, 0, 0, 0,
  0, 1, 1, 1, 0,
  0, 0, 0, 0, 0,
];

const WORKING = [
  [
    0, 0, 0, 0, 0,
    0, 1, 0, 1, 0,
    0, 0, 0, 0, 0,
    0, 1, 1, 1, 0,
    0, 0, 1, 0, 0,
  ],
  [
    0, 0, 0, 0, 0,
    0, 1, 0, 1, 0,
    0, 0, 0, 0, 0,
    0, 0, 1, 0, 0,
    0, 1, 0, 1, 0,
  ],
  [
    0, 0, 0, 0, 0,
    0, 0, 0, 0, 0,
    0, 0, 0, 0, 0,
    0, 1, 1, 1, 0,
    0, 0, 0, 0, 0,
  ],
  [
    0, 0, 0, 0, 0,
    0, 1, 0, 1, 0,
    0, 0, 0, 0, 0,
    0, 1, 0, 1, 0,
    0, 0, 1, 1, 0,
  ],
];

const WAITING = [
  0, 0, 0, 0, 0,
  0, 1, 0, 1, 0,
  0, 1, 0, 1, 0,
  0, 0, 1, 0, 0,
  0, 0, 0, 0, 0,
];

const DONE = [
  0, 0, 0, 0, 0,
  0, 1, 0, 1, 0,
  0, 0, 0, 0, 0,
  0, 1, 0, 1, 0,
  0, 0, 1, 1, 0,
];

export function createFace(el: HTMLElement, pattern: FacePattern = "idle"): void {
  el.replaceChildren();
  for (let i = 0; i < 25; i++) {
    const cell = document.createElement("span");
    cell.style.setProperty("--i", String(i));
    el.appendChild(cell);
  }
  el.dataset.pattern = pattern;
  el.dataset.frame = "0";
  paintFace(el, pattern);
}

export function paintFace(el: HTMLElement, pattern: FacePattern): void {
  el.dataset.pattern = pattern;
  el.classList.toggle("is-waiting", pattern === "waiting");
  const cells = [...el.children] as HTMLElement[];
  const values =
    pattern === "working"
      ? WORKING[Number(el.dataset.frame ?? "0") % WORKING.length]
      : pattern === "waiting"
        ? WAITING
        : pattern === "done"
          ? DONE
          : IDLE;
  cells.forEach((cell, i) => cell.classList.toggle("on", values[i] === 1));
}

/* The collapsed notch uses the 3 x 3 pixel block from the reference clips:
   nine squares on a canvas, glowing in the agent's colour, cycling a
   checkerboard / diagonal wave / spinner depending on what the agent is doing.
   Same maths as the example files, scaled down to fit beside the text. */
const stops = new WeakMap<HTMLElement, () => void>();
const TAU = Math.PI * 2;
const RING = [0, 1, 2, 5, 8, 7, 6, 3];

export function mountPixelBlocks(el: HTMLElement, pattern: FacePattern, customColor?: string): void {
  stops.get(el)?.();
  el.replaceChildren();
  const mood = pattern === "waiting" ? "wait" : pattern === "done" ? "done" : pattern === "working" ? "work" : "idle";
  const defaultColor = mood === "wait" ? "#60c4ff" : mood === "done" ? "#3fdc6d" : mood === "work" ? "#60c4ff" : "#8d8d88";
  const color = customColor || defaultColor;
  const mode = mood === "wait" ? "checker" : mood === "done" ? "diagonal" : "spinner";
  el.dataset.pixel = mode;

  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  el.append(canvas);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  // Touching cells: no gutters, so the block reads as one lit square. The peek
  // shows it at this size, so the glow stays tight enough to stay crisp.
  const px = 5;
  const gap = 0;
  const glow = 4;
  const margin = glow + 1;
  const size = px * 3 + gap * 2 + margin * 2;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.style.width = `${size}px`;
  canvas.style.height = `${size}px`;
  canvas.width = Math.round(size * dpr);
  canvas.height = Math.round(size * dpr);

  let raf = 0;
  let t = 0;
  let last = performance.now();
  const frame = (now: number): void => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    t += dt * 4.6;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);
    for (let i = 0; i < 9; i += 1) {
      const r = Math.floor(i / 3);
      const c = i % 3;
      let v: number;
      if (mode === "checker") {
        v = 0.5 + 0.5 * Math.sin(t * 1.6 + ((r + c) % 2) * Math.PI);
      } else if (mode === "diagonal") {
        v = 0.5 + 0.5 * Math.sin(t * 1.6 - (r + c) * 0.9);
      } else {
        const ring = RING.indexOf(i);
        v = ring < 0 ? 0 : Math.pow(0.5 + 0.5 * Math.cos((ring / 8) * TAU - (t * Math.PI) / 4), 3);
      }
      const alpha = Math.max(0, Math.min(1, v));
      if (alpha <= 0.02) continue;
      const x = margin + c * (px + gap);
      const y = margin + r * (px + gap);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = color;
      ctx.shadowColor = color;
      ctx.shadowBlur = glow;
      ctx.beginPath();
      if (typeof ctx.roundRect === "function") ctx.roundRect(x, y, px, px, 1.6);
      else ctx.rect(x, y, px, px);
      ctx.fill();
      ctx.restore();
    }
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);
  stops.set(el, () => cancelAnimationFrame(raf));
}

/* Drops the animation for a mark that is no longer on screen. */
export function stopPixelBlocks(el: HTMLElement): void {
  stops.get(el)?.();
  stops.delete(el);
  el.replaceChildren();
}

export function startPixelAnimation(): void {
  let tick = 0;
  window.setInterval(() => {
    const notch = document.getElementById("notch");
    if (!notch || (notch.dataset.mode !== "open" && notch.dataset.mode !== "peek")) return;
    tick += 1;
    document
      .querySelectorAll<HTMLElement>('.pixel-face[data-pattern="working"]')
      .forEach((el) => {
        el.dataset.frame = String(tick);
        paintFace(el, "working");
      });
  }, 360);
}
