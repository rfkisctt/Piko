// Liquid Glass for the Desktop Clock.
//
// Only the digits themselves are glass: the background stays 100% transparent.
// Digits are rasterized at native devicePixelRatio using the real Apple iOS 26
// fonts, converted via GPU-blurred heightfield + tight EDT into a wrinkle-free
// curvature=0.20 displacement map (`nico-glass-kit` encoding), and shaded with
// the exact same Notch Liquid Glass highlight taming, Fresnel rim, and optics
// from `NICO_GLASS_OPTICS` / `desktopLens.ts`.

import { invoke } from "@tauri-apps/api/core";
import { hexToRgb, type ClockFontId, type ClockNumeralId } from "../lib/clock";
import { compileShader, createDesktopCapture, type LensZone } from "../lib/desktopLens";
import { NICO_GLASS_OPTICS } from "../lib/glassOptics";

export type ClockGlassState = {
  enabled: boolean;
  live: boolean;
  capturable: boolean;
  text: string;
  fontId: ClockFontId;
  numeralId: ClockNumeralId;
  size: number;
  scaleX: number;
  scaleY: number;
  family: string;
  weight: number;
  fontStretch: "normal" | "condensed";
  tracking: number;
  tint: string;
  tintOpacity: number;
  ascentPerPx: number;
  descentPerPx: number;
  shiftX: number;
};

const isTauri = "__TAURI_INTERNALS__" in window;

let state: ClockGlassState = {
  enabled: false,
  live: false,
  capturable: false,
  text: "00:00",
  fontId: "sf",
  numeralId: "western",
  size: 92,
  scaleX: 1,
  scaleY: 1,
  family: '"SF Pro", system-ui, sans-serif',
  weight: 600,
  fontStretch: "normal",
  tracking: -0.02,
  tint: "#ffffff",
  tintOpacity: 0,
  ascentPerPx: 0.72,
  descentPerPx: 0.0,
  shiftX: 0,
};

const GLYPH_VERT = `
attribute vec2 a_pos;
uniform vec2 u_winSize;
varying vec2 v_px;
void main() {
  v_px = vec2((a_pos.x + 1.0) * 0.5 * u_winSize.x, (1.0 - a_pos.y) * 0.5 * u_winSize.y);
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const GLYPH_FRAG = `
precision highp float;
uniform sampler2D u_desktop;
uniform sampler2D u_glyphMap;
uniform vec2 u_winSize;
uniform vec4 u_glyphRect;
uniform float u_depthRange;
uniform float u_rim;
uniform float u_dispScale;
uniform float u_dpr;
uniform float u_refraction;
uniform float u_dispersion;
uniform vec3 u_tint;
uniform float u_tintOpacity;
uniform float u_isBgr;
varying vec2 v_px;

vec3 sampleDesktop(vec2 uv) {
  vec2 m = abs(uv);
  m = min(m, 2.0 - m);
  vec4 c = texture2D(u_desktop, clamp(m, 0.0, 1.0));
  return u_isBgr > 0.5 ? c.bgr : c.rgb;
}

void main() {
  vec2 gUv = (v_px - u_glyphRect.xy) / max(u_glyphRect.zw, vec2(1.0));
  if (gUv.x < 0.0 || gUv.x > 1.0 || gUv.y < 0.0 || gUv.y > 1.0) {
    gl_FragColor = vec4(0.0);
    return;
  }

  vec4 g = texture2D(u_glyphMap, gUv);
  float alpha = g.a;
  if (alpha < 0.004) {
    gl_FragColor = vec4(0.0);
    return;
  }

  // Float32-precomputed nico-glass-kit curvature=0.20 vector field:
  // zero staircase quantization, zero balloon wrinkles, zero folding.
  vec2 dispVec = (g.rg - (128.0 / 255.0)) * (255.0 / 127.0);
  float m = clamp(length(dispVec), 0.0, 1.0);
  vec2 n = m > 0.002 ? dispVec / m : vec2(0.0, -1.0);
  float edgeMask = smoothstep(0.0, 0.08, m);

  vec2 off = -dispVec * u_dispScale * u_refraction;
  float disp = 0.04 * u_dispersion * m;

  vec3 refracted = vec3(
    sampleDesktop((v_px + off * (1.0 - disp)) / max(u_winSize, vec2(1.0))).r,
    sampleDesktop((v_px + off) / max(u_winSize, vec2(1.0))).g,
    sampleDesktop((v_px + off * (1.0 + disp)) / max(u_winSize, vec2(1.0))).b
  );

  // Exact Notch Liquid Glass body optics (desktopLens.ts):
  // highlight taming keeps bright white areas crisp so glass rims read cleanly.
  vec3 col = refracted * 1.03 + 0.012;
  col -= max(col - 0.62, 0.0) * 0.48;
  col = mix(col, u_tint, clamp(u_tintOpacity * (0.72 + 0.28 * m), 0.0, 0.92));

  // Exact Notch Fresnel glass rim & directional specular glints.
  float depth = g.b * u_depthRange;
  float edge = exp(-depth / max(1.35 * u_dpr, 1.0));
  float band = exp(-depth / max(u_rim * 0.34, 1.0));
  vec2 lightDir = normalize(vec2(-0.55, -0.83));
  float s1 = pow(max(dot(n, lightDir), 0.0), 5.0) * edgeMask;
  float s2 = pow(max(dot(n, -lightDir), 0.0), 5.0) * 0.38 * edgeMask;

  vec3 rimTint = mix(vec3(1.0), u_tint, clamp(u_tintOpacity * 0.4, 0.0, 0.4));
  col += rimTint * (s1 + s2) * (edge * 0.85 + band * 0.18);
  col += rimTint * edge * 0.10;
  col *= 1.0 - 0.06 * m;

  gl_FragColor = vec4(col * alpha, alpha);
}`;

/* ── 1D-separable Exact Euclidean Distance Transform (Felzenszwalb) ── */

const INF = 1e12;
let edtV = new Int32Array(0);
let edtZ = new Float32Array(0);
let edtF = new Float32Array(0);
let edtD = new Float32Array(0);
let edtOut = new Float32Array(0);
let edtIn = new Float32Array(0);
let edtSdf = new Float32Array(0);

function ensureEdtScratch(len: number, maxDim: number): void {
  if (edtV.length < maxDim + 1) {
    edtV = new Int32Array(maxDim + 1);
    edtZ = new Float32Array(maxDim + 2);
    edtF = new Float32Array(maxDim + 1);
    edtD = new Float32Array(maxDim + 1);
  }
  if (edtSdf.length < len) {
    edtOut = new Float32Array(len);
    edtIn = new Float32Array(len);
    edtSdf = new Float32Array(len);
  }
}

function edt1d(n: number): void {
  let k = 0;
  edtV[0] = 0;
  edtZ[0] = -INF;
  edtZ[1] = INF;
  for (let q = 1; q < n; q += 1) {
    let s = (edtF[q] + q * q - (edtF[edtV[k]] + edtV[k] * edtV[k])) / (2 * q - 2 * edtV[k]);
    while (s <= edtZ[k]) {
      k -= 1;
      s = (edtF[q] + q * q - (edtF[edtV[k]] + edtV[k] * edtV[k])) / (2 * q - 2 * edtV[k]);
    }
    k += 1;
    edtV[k] = q;
    edtZ[k] = s;
    edtZ[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q += 1) {
    while (edtZ[k + 1] < q) k += 1;
    const dx = q - edtV[k];
    edtD[q] = dx * dx + edtF[edtV[k]];
  }
}

function edt2d(grid: Float32Array, w: number, h: number): void {
  for (let x = 0; x < w; x += 1) {
    for (let y = 0; y < h; y += 1) edtF[y] = grid[y * w + x];
    edt1d(h);
    for (let y = 0; y < h; y += 1) grid[y * w + x] = edtD[y];
  }
  for (let y = 0; y < h; y += 1) {
    const row = y * w;
    for (let x = 0; x < w; x += 1) edtF[x] = grid[row + x];
    edt1d(w);
    for (let x = 0; x < w; x += 1) grid[row + x] = edtD[x];
  }
}

function boxBlurH(src: Float32Array, dst: Float32Array, w: number, h: number, r: number): void {
  const denom = 2 * r + 1;
  for (let y = 0; y < h; y += 1) {
    const row = y * w;
    let sum = src[row] * (r + 1);
    for (let dx = 1; dx <= r; dx += 1) {
      sum += src[row + Math.min(w - 1, dx)];
    }
    for (let x = 0; x < w; x += 1) {
      dst[row + x] = sum / denom;
      const addIdx = Math.min(w - 1, x + r + 1);
      const subIdx = Math.max(0, x - r);
      sum += src[row + addIdx] - src[row + subIdx];
    }
  }
}

function boxBlurV(src: Float32Array, dst: Float32Array, w: number, h: number, r: number): void {
  const denom = 2 * r + 1;
  for (let x = 0; x < w; x += 1) {
    let sum = src[x] * (r + 1);
    for (let dy = 1; dy <= r; dy += 1) {
      sum += src[Math.min(h - 1, dy) * w + x];
    }
    for (let y = 0; y < h; y += 1) {
      dst[y * w + x] = sum / denom;
      const addY = Math.min(h - 1, y + r + 1);
      const subY = Math.max(0, y - r);
      sum += src[addY * w + x] - src[subY * w + x];
    }
  }
}

function blurField3Pass(buf: Float32Array, tmp: Float32Array, w: number, h: number, r: number): void {
  if (r < 1) return;
  for (let pass = 0; pass < 3; pass += 1) {
    boxBlurH(buf, tmp, w, h, r);
    boxBlurV(tmp, buf, w, h, r);
  }
}

/** Exact nico-glass-kit curvature response curve (`Vs` in core/displacementMap). */
function curvatureResponse(t: number, curvature: number): number {
  const omt = 1 - t;
  const base = omt * omt;
  if (curvature <= 0) return base;
  const r = omt * omt * omt * omt;
  const squircle = 1 - Math.sqrt(Math.sqrt(Math.max(0, 1 - r)));
  return base + (squircle - base) * curvature;
}

function encodeVector(v: number): number {
  return Math.max(1, Math.min(255, 128 + Math.round(v * 127)));
}

function buildGlyphSdfMap(
  crispAlpha: Uint8ClampedArray,
  smoothHeightData: Uint8ClampedArray | null,
  w: number,
  h: number,
  depthRange: number,
  dpr: number,
): { packed: Uint8Array; maxInteriorDepth: number; rimPx: number } {
  const n = w * h;
  ensureEdtScratch(n, Math.max(w, h));

  // Measure tight interior thickness using 1D EDT (fast!) ONLY on foreground ink.
  for (let i = 0; i < n; i += 1) {
    const inside = crispAlpha[i * 4 + 3] >= 128;
    edtIn[i] = inside ? INF : 0;
  }
  edt2d(edtIn, w, h);

  let maxInteriorDepth = 0;
  for (let i = 0; i < n; i += 1) {
    const a = crispAlpha[i * 4 + 3] / 255;
    if (a < 0.004) {
      edtSdf[i] = 0;
      continue;
    }
    const d = Math.sqrt(edtIn[i]);
    const depth = d <= 1.05 && a < 1 ? a : Math.max(0, d - 0.5);
    edtSdf[i] = depth;
    if (depth > maxInteriorDepth) maxInteriorDepth = depth;
  }

  // Adaptive rim thickness tailored to actual font stroke width (thin Clock Tall
  // vs thick Clock Black), never crossing past the opposite wall of a letter.
  const strokeHalf = maxInteriorDepth > 1 ? maxInteriorDepth : 5 * dpr;
  const rimPx = Math.min(9 * dpr, Math.max(2.6 * dpr, strokeHalf * 0.58));

  // Load GPU-blurred heightfield if available, else compute C2 box blur fallback.
  if (smoothHeightData) {
    for (let i = 0; i < n; i += 1) {
      edtOut[i] = smoothHeightData[i * 4 + 3] / 255;
    }
  } else {
    for (let i = 0; i < n; i += 1) {
      edtOut[i] = crispAlpha[i * 4 + 3] / 255;
    }
    blurField3Pass(edtOut, edtIn, w, h, Math.max(2, Math.round(2.5 * dpr)));
  }

  // Build smooth Float32 isotropic Sobel gradient & track max slope for normalization.
  const curvature = Math.max(0, Math.min(1, NICO_GLASS_OPTICS.curvature ?? 0.2));
  const gxArr = edtIn;
  let maxGrad = 0.001;
  for (let y = 0; y < h; y += 1) {
    const ym = y > 0 ? y - 1 : 0;
    const yp = y + 1 < h ? y + 1 : h - 1;
    for (let x = 0; x < w; x += 1) {
      const xm = x > 0 ? x - 1 : 0;
      const xp = x + 1 < w ? x + 1 : w - 1;
      const tl = edtOut[ym * w + xm];
      const tc = edtOut[ym * w + x];
      const tr = edtOut[ym * w + xp];
      const ml = edtOut[y * w + xm];
      const mr = edtOut[y * w + xp];
      const bl = edtOut[yp * w + xm];
      const bc = edtOut[yp * w + x];
      const br = edtOut[yp * w + xp];
      const gx = (tl + 2 * ml + bl) - (tr + 2 * mr + br);
      const gy = (tl + 2 * tc + tr) - (bl + 2 * bc + br);
      const gl2 = Math.hypot(gx, gy);
      gxArr[y * w + x] = gl2;
      if (gl2 > maxGrad) maxGrad = gl2;
    }
  }

  const slopeGate = maxGrad * 0.34;
  const out = new Uint8Array(n * 4);
  for (let y = 0; y < h; y += 1) {
    const ym = y > 0 ? y - 1 : 0;
    const yp = y + 1 < h ? y + 1 : h - 1;
    for (let x = 0; x < w; x += 1) {
      const xm = x > 0 ? x - 1 : 0;
      const xp = x + 1 < w ? x + 1 : w - 1;
      const idx = y * w + x;
      const p = idx * 4;
      const aByte = crispAlpha[p + 3];
      if (aByte === 0) {
        out[p] = 128;
        out[p + 1] = 128;
        out[p + 2] = 0;
        out[p + 3] = 0;
        continue;
      }

      const tl = edtOut[ym * w + xm];
      const tc = edtOut[ym * w + x];
      const tr = edtOut[ym * w + xp];
      const ml = edtOut[y * w + xm];
      const mr = edtOut[y * w + xp];
      const bl = edtOut[yp * w + xm];
      const bc = edtOut[yp * w + x];
      const br = edtOut[yp * w + xp];
      const gx = (tl + 2 * ml + bl) - (tr + 2 * mr + br);
      const gy = (tl + 2 * tc + tr) - (bl + 2 * bc + br);
      const gl2 = gxArr[idx];

      // Smooth fade to zero at spine centers so walls never fold or crease.
      const gRatio = Math.max(0, Math.min(1, gl2 / Math.max(1e-5, slopeGate)));
      const slope = gRatio * gRatio * (3 - 2 * gRatio);
      const t = Math.max(0, Math.min(1, edtSdf[idx] / rimPx));
      const m = curvatureResponse(t, curvature) * slope;

      const nx = gl2 > 1e-5 ? gx / gl2 : 0;
      const ny = gl2 > 1e-5 ? gy / gl2 : -1;

      out[p] = encodeVector(nx * m);
      out[p + 1] = encodeVector(ny * m);
      out[p + 2] = Math.max(0, Math.min(255, Math.round((edtSdf[idx] / depthRange) * 255)));
      out[p + 3] = aByte;
    }
  }
  return { packed: out, maxInteriorDepth, rimPx };
}

/* ── WebGL host & lifecycle ──────────────────────────────────────── */

let surfaceHost: HTMLElement | null = null;
let canvas: HTMLCanvasElement | null = null;
let gl: WebGLRenderingContext | null = null;
let program: WebGLProgram | null = null;
let quadBuf: WebGLBuffer | null = null;
let desktopTex: WebGLTexture | null = null;
let glyphTex: WebGLTexture | null = null;

let deskTexW = 0;
let deskTexH = 0;
let hasDesktopFrame = false;
let isBgrDesktop = true;

let glyphCanvas: HTMLCanvasElement | null = null;
let blurCanvas: HTMLCanvasElement | null = null;
let glyphDirty = true;
let lastGlyphKey = "";
let glyphRectPx: [number, number, number, number] = [0, 0, 1, 1];
let glyphDepthRange = 14;
let glyphRimPx = 5;
let glyphMaxStrokeDepth = 6;
let hasGlyphMap = false;
let demoImageLoaded = false;

function setHasGlassFrame(ready: boolean): void {
  document.getElementById("dc")?.classList.toggle("has-glass-frame", ready);
}

function ensureGl(): boolean {
  if (!surfaceHost) return false;
  if (canvas && canvas.isConnected && gl && program) return true;

  if (!canvas) {
    canvas = document.createElement("canvas");
    canvas.className = "dc-glass-digits";
    canvas.setAttribute("aria-hidden", "true");
  }
  if (!canvas.isConnected) {
    surfaceHost.prepend(canvas);
  }

  gl = canvas.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false });
  if (!gl) return false;

  const vert = compileShader(gl, gl.VERTEX_SHADER, GLYPH_VERT);
  const frag = compileShader(gl, gl.FRAGMENT_SHADER, GLYPH_FRAG);
  if (!vert || !frag) return false;
  const linked = gl.createProgram();
  if (!linked) return false;
  gl.attachShader(linked, vert);
  gl.attachShader(linked, frag);
  gl.linkProgram(linked);
  program = linked;

  quadBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

  const makeTex = () => {
    const tex = gl!.createTexture();
    gl!.bindTexture(gl!.TEXTURE_2D, tex);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MIN_FILTER, gl!.LINEAR);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MAG_FILTER, gl!.LINEAR);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_S, gl!.CLAMP_TO_EDGE);
    gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_T, gl!.CLAMP_TO_EDGE);
    return tex;
  };
  desktopTex = makeTex();
  glyphTex = makeTex();
  return true;
}

function updateGlyphSdf(): void {
  if (!state.enabled || !ensureGl() || !gl || !glyphTex) return;
  const timeWrap = document.getElementById("dc-time-wrap");
  if (!timeWrap) return;

  const wrapRect = timeWrap.getBoundingClientRect();
  if (wrapRect.width < 8 || wrapRect.height < 8) return;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  // Render glyph SDF across the full window so tall ascenders, colon dots,
  // and wide non-Western numerals never clip at the edge of a tight box.
  const pxW = Math.max(8, Math.round(window.innerWidth * dpr));
  const pxH = Math.max(8, Math.round(window.innerHeight * dpr));

  const key = [
    state.text,
    state.fontId,
    state.numeralId,
    state.size.toFixed(2),
    state.scaleX.toFixed(3),
    state.scaleY.toFixed(3),
    state.family,
    state.weight,
    state.fontStretch,
    state.tracking.toFixed(4),
    state.shiftX.toFixed(1),
    wrapRect.left.toFixed(1),
    wrapRect.top.toFixed(1),
    wrapRect.width.toFixed(1),
    wrapRect.height.toFixed(1),
    pxW,
    pxH,
  ].join("|");

  if (!glyphDirty && key === lastGlyphKey) return;
  glyphDirty = false;
  lastGlyphKey = key;

  if (!glyphCanvas) glyphCanvas = document.createElement("canvas");
  glyphCanvas.width = pxW;
  glyphCanvas.height = pxH;
  const ctx = glyphCanvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return;

  ctx.clearRect(0, 0, pxW, pxH);
  const wrapCenterX = (wrapRect.left + wrapRect.width / 2 - state.shiftX) * dpr;
  const wrapCenterY = (wrapRect.top + wrapRect.height / 2) * dpr;

  ctx.save();
  ctx.font = `${state.fontStretch === "condensed" ? "condensed " : ""}${state.weight} ${state.size * dpr}px ${state.family}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#ffffff";
  if ("letterSpacing" in ctx) {
    (ctx as CanvasRenderingContext2D & { letterSpacing?: string }).letterSpacing =
      `${state.tracking * state.size * dpr}px`;
  }
  if ("fontVariantNumeric" in ctx) {
    (ctx as CanvasRenderingContext2D & { fontVariantNumeric?: string }).fontVariantNumeric =
      "lining-nums tabular-nums";
  }

  const ascentPx = state.ascentPerPx * state.size * dpr;
  const descentPx = state.descentPerPx * state.size * dpr;
  const baselineOffset = (ascentPx - descentPx) / 2;

  ctx.translate(wrapCenterX, wrapCenterY);
  ctx.scale(state.scaleX, state.scaleY);
  ctx.fillText(state.text, 0, baselineOffset);
  ctx.restore();

  const img = ctx.getImageData(0, 0, pxW, pxH);

  // Also draw GPU-blurred vector glyphs for analytically smooth normals (zero staircase).
  let smoothData: Uint8ClampedArray | null = null;
  if (!blurCanvas) blurCanvas = document.createElement("canvas");
  blurCanvas.width = pxW;
  blurCanvas.height = pxH;
  const bCtx = blurCanvas.getContext("2d", { willReadFrequently: true });
  if (bCtx && "filter" in bCtx) {
    bCtx.clearRect(0, 0, pxW, pxH);
    const blurPx = Math.max(2, Math.round(2.8 * dpr));
    bCtx.filter = `blur(${blurPx}px)`;
    bCtx.drawImage(glyphCanvas, 0, 0);
    bCtx.filter = "none";
    smoothData = bCtx.getImageData(0, 0, pxW, pxH).data;
  }

  glyphDepthRange = Math.max(10, 14 * dpr);
  const { packed, maxInteriorDepth, rimPx } = buildGlyphSdfMap(
    img.data,
    smoothData,
    pxW,
    pxH,
    glyphDepthRange,
    dpr,
  );
  glyphMaxStrokeDepth = maxInteriorDepth;
  glyphRimPx = rimPx;

  gl.bindTexture(gl.TEXTURE_2D, glyphTex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, pxW, pxH, 0, gl.RGBA, gl.UNSIGNED_BYTE, packed);

  glyphRectPx = [0, 0, pxW, pxH];
  hasGlyphMap = true;
}

function drawGlassDigits(): void {
  if (!state.enabled || !state.live || !hasDesktopFrame || !ensureGl() || !gl || !program || !canvas) {
    return;
  }
  updateGlyphSdf();
  if (!hasGlyphMap) return;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const winW = Math.max(8, Math.round(window.innerWidth * dpr));
  const winH = Math.max(8, Math.round(window.innerHeight * dpr));
  if (canvas.width !== winW) canvas.width = winW;
  if (canvas.height !== winH) canvas.height = winH;

  gl.viewport(0, 0, winW, winH);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);

  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
  const loc = gl.getAttribLocation(program, "a_pos");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, desktopTex);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, glyphTex);

  const rgb = hexToRgb(state.tint) ?? { r: 255, g: 255, b: 255 };
  const tintOpacity = Math.max(0, Math.min(1, state.tintOpacity));
  // Adapt displacement strictly below half the stroke width so thin faces stay
  // 1-to-1 refractive without folding edges into echoed stripes.
  const strokeHalfWidth = glyphMaxStrokeDepth > 1 ? glyphMaxStrokeDepth : 5 * dpr;
  const dispScale = Math.min(3.8 * dpr, Math.max(1.8 * dpr, strokeHalfWidth * 0.42));

  gl.uniform1i(gl.getUniformLocation(program, "u_desktop"), 0);
  gl.uniform1i(gl.getUniformLocation(program, "u_glyphMap"), 1);
  gl.uniform2f(gl.getUniformLocation(program, "u_winSize"), winW, winH);
  gl.uniform4f(
    gl.getUniformLocation(program, "u_glyphRect"),
    glyphRectPx[0],
    glyphRectPx[1],
    glyphRectPx[2],
    glyphRectPx[3],
  );
  gl.uniform1f(gl.getUniformLocation(program, "u_depthRange"), glyphDepthRange);
  gl.uniform1f(gl.getUniformLocation(program, "u_rim"), glyphRimPx);
  gl.uniform1f(gl.getUniformLocation(program, "u_dispScale"), dispScale);
  gl.uniform1f(gl.getUniformLocation(program, "u_dpr"), dpr);
  gl.uniform1f(gl.getUniformLocation(program, "u_refraction"), NICO_GLASS_OPTICS.refraction ?? 1);
  gl.uniform1f(gl.getUniformLocation(program, "u_dispersion"), NICO_GLASS_OPTICS.dispersion ?? 1);
  gl.uniform3f(gl.getUniformLocation(program, "u_tint"), rgb.r / 255, rgb.g / 255, rgb.b / 255);
  gl.uniform1f(gl.getUniformLocation(program, "u_tintOpacity"), tintOpacity);
  gl.uniform1f(gl.getUniformLocation(program, "u_isBgr"), isBgrDesktop ? 1.0 : 0.0);

  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

function loadDemoBackdrop(): void {
  if (isTauri || demoImageLoaded) return;
  demoImageLoaded = true;
  const img = new Image();
  img.onload = () => {
    if (!ensureGl() || !gl || !desktopTex) return;
    gl.bindTexture(gl.TEXTURE_2D, desktopTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    isBgrDesktop = false;
    hasDesktopFrame = true;
    setHasGlassFrame(state.enabled && state.live);
    drawGlassDigits();
  };
  img.src = "/style-bg.webp";
}

const capture = createDesktopCapture({
  zone: (): LensZone => ({ x: 0, y: 0, w: window.innerWidth, h: window.innerHeight }),
  onPixels: (width, height, pixels) => {
    if (!ensureGl() || !gl || !desktopTex) return;
    gl.bindTexture(gl.TEXTURE_2D, desktopTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    if (deskTexW === width && deskTexH === height) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    } else {
      deskTexW = width;
      deskTexH = height;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    }
    isBgrDesktop = true;
    if (!hasDesktopFrame) {
      hasDesktopFrame = true;
      setHasGlassFrame(true);
    }
    drawGlassDigits();
  },
  onTick: () => {
    if (hasDesktopFrame && glyphDirty) drawGlassDigits();
  },
  onStop: () => {
    hasDesktopFrame = false;
    deskTexW = 0;
    deskTexH = 0;
    setHasGlassFrame(false);
    if (gl && canvas) {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
  },
});

function paintVisibility(): void {
  const shouldRun = state.enabled && state.live;
  if (canvas) {
    canvas.style.display = shouldRun ? "block" : "none";
  }
  if (shouldRun) {
    if (isTauri) {
      void invoke("glass_layer_set_below_only", { belowOnly: true }).catch(() => {});
      void invoke("glass_layer_set_capturable", { capturable: true }).catch(() => {});
      capture.setVisible(true);
    } else {
      loadDemoBackdrop();
      setHasGlassFrame(hasDesktopFrame);
    }
    drawGlassDigits();
  } else {
    capture.setVisible(false);
    setHasGlassFrame(false);
  }
}

export function mountClockGlass(surface: HTMLElement): void {
  surfaceHost = surface;
}

export function syncClockGlass(next: Partial<ClockGlassState>): void {
  state = { ...state, ...next };
  glyphDirty = true;
  paintVisibility();
}

export function setClockGlassLive(live: boolean): void {
  if (state.live === live) return;
  state = { ...state, live };
  paintVisibility();
}

export function refreshClockGlass(): void {
  glyphDirty = true;
  drawGlassDigits();
}

export function destroyClockGlass(): void {
  capture.destroy();
  canvas?.remove();
  canvas = null;
  if (gl) {
    if (program) gl.deleteProgram(program);
    if (desktopTex) gl.deleteTexture(desktopTex);
    if (glyphTex) gl.deleteTexture(glyphTex);
    if (quadBuf) gl.deleteBuffer(quadBuf);
  }
  gl = null;
  program = null;
  desktopTex = null;
  glyphTex = null;
  quadBuf = null;
  glyphCanvas = null;
  blurCanvas = null;
  hasDesktopFrame = false;
  hasGlyphMap = false;
}
