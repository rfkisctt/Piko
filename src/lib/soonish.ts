export type SoonishKind =
  | "thinking"
  | "searching"
  | "reading"
  | "tool"
  | "retry"
  | "image";

type LoaderDef = {
  anim: string;
  grid: number;
  duration: number;
  easing: string;
  delay: (x: number, y: number, i: number, grid: number) => number;
};

const lead = (frac: number, duration: number): number => -(1 - (frac % 1)) * duration;

const DMX = 1.5;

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

const LOADERS: Record<SoonishKind, LoaderDef> = {
  thinking: {
    anim: "dmx-snake-trail",
    grid: 3,
    duration: DMX,
    easing: "linear",
    delay: (x, y, _i, grid) => lead((SNAKE_3[y * grid + x] / 8) * DMX, DMX),
  },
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
  searching: {
    anim: "pg-search",
    grid: 3,
    duration: 1.6,
    easing: "ease-in-out",
    delay: (x, y, _i, grid) => -((y / grid) * 1.6 + (Math.abs(x - (grid - 1) / 2) / ((grid - 1) / 2)) * 0.3),
  },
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
