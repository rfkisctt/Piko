/* soonish — pixel loaders by Rushikesh Mahajan
   (https://soonish.rushikeshmahajan.com). The library ships as React/shadcn
   components; this is the same idea on plain DOM: a square of lamps, each one
   running the phase's keyframe with its own phase offset, so the field reads as
   a wave travelling through the card instead of dots blinking together. Only
   opacity animates, so it stays on the compositor.

   Piko uses the same 3×3 field for every loader — nine lamps, whatever the
   phase — so a status never changes size or rhythm mid-task. */

export type SoonishKind =
  | "thinking"
  | "searching"
  | "reading"
  | "tool"
  | "retry"
  | "image";

type LoaderDef = {
  /** Keyframes name, kept identical to the library's. */
  anim: string;
  /** Grid side: 3 or 5 lamps per row. */
  grid: number;
  /** Full cycle, before any speed adjustment. */
  duration: number;
  easing: string;
  /** Phase offset in seconds (negative = already part-way through at t=0). */
  delay: (x: number, y: number, i: number, grid: number) => number;
};

/** soonish's own helper: a positive delay would stall a dot on mount, so the
    equivalent negative delay starts it mid-cycle instead. */
const lead = (frac: number, duration: number): number => -(1 - (frac % 1)) * duration;

/** The library runs its CSS-driven loaders on one shared 1.5 s cycle. */
const DMX = 1.5;

/** Anti-diagonals traversed alternately, so the sweep serpentines. */
function diagonalSnakeOrder(grid: number): number[] {
  const order = new Array(grid * grid).fill(0);
  let step = 0;
  for (let d = 0; d <= (grid - 1) * 2; d++) {
    const rowStart = Math.max(0, d - (grid - 1));
    const rowEnd = Math.min(grid - 1, d);
    if (d % 2 === 0) {
      for (let r = rowEnd; r >= rowStart; r--) order[r * grid + (d - r)] = step++;
    } else {
      for (let r = rowStart; r <= rowEnd; r++) order[r * grid + (d - r)] = step++;
    }
  }
  return order;
}

const SNAKE_3 = diagonalSnakeOrder(3);

/* The phases Piko's assistant can be in. "thinking" is soonish's prism-sweep:
   a snake trail crossing the anti-diagonals of a 3×3 field. "retry" is
   echo-ring: concentric manhattan rings swelling outward from the centre. */
const LOADERS: Record<SoonishKind, LoaderDef> = {
  thinking: {
    anim: "dmx-snake-trail",
    grid: 3,
    duration: DMX,
    easing: "linear",
    // 9 cells spread across the cycle instead of the library's 25.
    delay: (x, y, _i, grid) => lead((SNAKE_3[y * grid + x] / 8) * DMX, DMX),
  },
  // soonish "echo-ring": rings out from the middle, alternating rings nudged.
  retry: {
    anim: "dmx-ripple-echo",
    grid: 3,
    duration: DMX,
    easing: "ease-in-out",
    delay: (x, y, _i, grid) => {
      const centre = (grid - 1) / 2;
      const ring = Math.min(grid - 1, Math.abs(y - centre) + Math.abs(x - centre));
      return lead(ring * 0.28 + (ring % 2) * 0.06, DMX);
    },
  },
  // soonish "searching": top-down scan with a slight side bias.
  searching: {
    anim: "pg-search",
    grid: 3,
    duration: 1.6,
    easing: "ease-in-out",
    delay: (x, y, _i, grid) => -((y / grid) * 1.6 + (Math.abs(x - (grid - 1) / 2) / ((grid - 1) / 2)) * 0.3),
  },
  // soonish "finding": lights grow outward from the centre.
  reading: {
    anim: "pg-find",
    grid: 3,
    duration: 1.8,
    easing: "ease-in-out",
    delay: (x, y, _i, grid) => {
      const centre = (grid - 1) / 2;
      const maxRadius = Math.hypot(centre, centre);
      return -(1 - Math.hypot(x - centre, y - centre) / maxRadius) * 1.8;
    },
  },
  // soonish "generating": a diagonal fill, cell by cell.
  image: {
    anim: "pg-generate",
    grid: 3,
    duration: 2.4,
    easing: "ease-out",
    delay: (x, y, _i, grid) => -((y * grid + x) / (grid * grid)) * 2.4,
  },
  tool: {
    anim: "pg-generate",
    grid: 3,
    duration: 2.4,
    easing: "ease-out",
    delay: (x, y, _i, grid) => -((y * grid + x) / (grid * grid)) * 2.4,
  },
};

/** Build the field once; the phase paints onto it afterwards. */
export function soonishDots(kind: SoonishKind = "thinking"): HTMLElement {
  const grid = document.createElement("span");
  grid.className = "soonish-dots";
  grid.setAttribute("aria-hidden", "true");
  shapeGrid(grid, (LOADERS[kind] ?? LOADERS.thinking).grid);
  return grid;
}

function shapeGrid(grid: HTMLElement, side: number): void {
  grid.dataset.grid = String(side);
  const wanted = side * side;
  while (grid.children.length > wanted) grid.lastElementChild?.remove();
  while (grid.children.length < wanted) grid.appendChild(document.createElement("i"));
}

/** Point an existing field at a phase. Safe to call on every status update. */
export function paintSoonish(grid: HTMLElement, kind: SoonishKind): void {
  const def = LOADERS[kind] ?? LOADERS.thinking;
  shapeGrid(grid, def.grid);
  const lamps = grid.children;
  for (let i = 0; i < lamps.length; i++) {
    const lamp = lamps[i] as HTMLElement;
    const x = i % def.grid;
    const y = Math.floor(i / def.grid);
    lamp.style.animationName = def.anim;
    lamp.style.animationDuration = `${def.duration}s`;
    lamp.style.animationDelay = `${def.delay(x, y, i, def.grid).toFixed(3)}s`;
    lamp.style.animationTimingFunction = def.easing;
    lamp.style.animationIterationCount = "infinite";
  }
}
