// The one Liquid Glass lens renderer in Piko.
//
// A transparent WebView cannot sample the desktop with `backdrop-filter`, so
// the native side duplicates the pixels behind a window rectangle (DXGI
// Desktop Duplication, or the magnifier when the window must stay in
// screenshots) and this module paints them through the same refringent shader
// the notch's glass uses: a rim bevel, a plano-convex dome and Cauchy
// dispersion. Both the notch and the Desktop Clock mount their own instance,
// which is what keeps the two materials identical instead of merely similar.

import { invoke } from "@tauri-apps/api/core";

export interface LensZone {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface DesktopLensConfig {
  /** The rounded surface the canvas belongs to. */
  surface: () => HTMLElement | null;
  /** The window-relative rectangle the native side should capture. */
  zone: () => LensZone;
  /** Class for the canvas, so each window keeps its own stacking styles. */
  canvasClass: string;
  /** Corner radius in CSS pixels; defaults to the surface's bottom-left. */
  radius?: () => number;
  /** True once a first desktop frame is on screen; false after stop(). */
  onFrame?: (hasFrame: boolean) => void;
  /**
   * Passthrough mode: paint the captured desktop exactly as it is, with no
   * bevel, dome or darkening. The clock uses it so its canvas can be masked
   * to the glyph ink — the mask's edge shows raw desktop (invisible against
   * the real desktop) while the kit's tiles refract what the canvas paints
   * under them. The notch keeps the glass shader: its whole surface is glass.
   */
  flat?: () => boolean;
}

export interface DesktopLens {
  setVisible(visible: boolean): void;
  render(force?: boolean): void;
  destroy(): void;
  hasFrame(): boolean;
}

export interface DesktopCaptureConfig {
  /** The window-relative rectangle the native side should capture. */
  zone: () => LensZone;
  /** Called whenever a new desktop frame arrives (BGRA Uint8Array). */
  onPixels: (width: number, height: number, pixels: Uint8Array, zone: LensZone, seq: number) => void;
  /** Called on every animation frame while visible. */
  onTick?: () => void;
  /** Called when capture stops. */
  onStop?: () => void;
}

export interface DesktopCapture {
  setVisible(visible: boolean): void;
  destroy(): void;
}

const isTauri = "__TAURI_INTERNALS__" in window;

const SHARED_SLOT0_OFFSET = 64;
const SHARED_SLOT1_OFFSET = 8 * 1024 * 1024;

const GLASS_VERT = `
attribute vec2 a_pos;
uniform vec2 u_size;
varying vec2 v_px;
void main() {
  v_px = vec2((a_pos.x + 1.0) * 0.5 * u_size.x, (1.0 - a_pos.y) * 0.5 * u_size.y);
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

/* Same optics as a physical glass slab: a bevel band that bends hardest at the
   rim, a plano-convex dome across the interior, and Cauchy dispersion pulling
   R/G/B by slightly different amounts. */
const GLASS_FRAG = `
precision highp float;
uniform sampler2D u_desktop;
uniform vec2 u_size;
uniform vec4 u_uvRect;
uniform float u_radius;
uniform float u_bevel;
varying vec2 v_px;

float sdRoundRect(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}

vec3 sampleDesktop(vec2 uv) {
  vec2 m = abs(uv);
  m = min(m, 2.0 - m);
  return texture2D(u_desktop, clamp(m, 0.0, 1.0)).bgr;
}

void main() {
  vec2 halfSize = u_size * 0.5;
  vec2 local = v_px - halfSize;
  float radius = min(u_radius, min(halfSize.x, halfSize.y));
  float sdf = sdRoundRect(local, halfSize, radius);
  float alpha = clamp(0.5 - sdf, 0.0, 1.0);
  vec3 col = vec3(0.0);

  if (sdf < 0.0) {
    float depth = -sdf;
    float rim = max(12.0, min(u_bevel * 1.45, min(halfSize.x, halfSize.y) * 0.9));
    float t = clamp(depth / rim, 0.0, 1.0);
    float m = 1.0 - sqrt(max(0.0, 1.0 - (1.0 - t) * (1.0 - t)));

    float e = 0.75;
    vec2 grad = vec2(
      sdRoundRect(local + vec2(e, 0.0), halfSize, radius) - sdRoundRect(local - vec2(e, 0.0), halfSize, radius),
      sdRoundRect(local + vec2(0.0, e), halfSize, radius) - sdRoundRect(local - vec2(0.0, e), halfSize, radius)
    );
    vec2 n = normalize(grad + vec2(1e-5));

    // DivveFlow inward circular-arc refraction: bends cleanly at the edge, flat clarity inside.
    vec2 offset = -n * (rim * 1.15 * m);
    vec2 at = halfSize + local / 1.035;
    vec2 base = u_uvRect.xy + (at / u_size) * u_uvRect.zw;
    vec2 uvOffset = (offset / u_size) * u_uvRect.zw;
    float dispersion = 0.20 * m;
    col = vec3(
      sampleDesktop(base + uvOffset * (1.0 - dispersion)).r,
      sampleDesktop(base + uvOffset).g,
      sampleDesktop(base + uvOffset * (1.0 + dispersion)).b
    );

    col = col * 1.03 + 0.012;
    col -= max(col - 0.62, 0.0) * 0.48;

    float edge = exp(-depth / 1.4);
    float band = exp(-depth / (rim * 0.32));
    vec2 lightDir = normalize(vec2(-0.55, -0.83));
    float s1 = pow(max(dot(n, lightDir), 0.0), 5.0);
    float s2 = pow(max(dot(n, -lightDir), 0.0), 5.0) * 0.38;
    col += vec3(1.0) * (s1 + s2) * (edge * 0.85 + band * 0.18);
    col += vec3(1.0) * edge * 0.08;
    col *= 1.0 - 0.07 * m;
  }

  gl_FragColor = vec4(col * alpha, alpha);
}`;

interface WebView2SharedBufferEvent {
  additionalData?: { kind?: string } | null;
  getBuffer(): ArrayBuffer;
}

interface ChromeWebView {
  addEventListener(type: "sharedbufferreceived", listener: (e: WebView2SharedBufferEvent) => void): void;
}

export function compileShader(gl: WebGLRenderingContext, type: number, source: string) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.error("piko glass shader:", gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

let windowSharedBuffer: ArrayBuffer | null = null;
let windowSharedHeader: Uint32Array | null = null;
let windowSharedInitAttempted = false;

function ensureSharedBufferChannel(): void {
  if (!isTauri || windowSharedInitAttempted) return;
  windowSharedInitAttempted = true;
  const webview = (window as unknown as { chrome?: { webview?: ChromeWebView } }).chrome?.webview;
  if (!webview) return;

  webview.addEventListener("sharedbufferreceived", (event) => {
    if (event.additionalData?.kind !== "piko-glass") return;
    const incoming = event.getBuffer();
    if (!incoming || incoming.byteLength < SHARED_SLOT1_OFFSET * 2) return;
    windowSharedBuffer = incoming;
    windowSharedHeader = new Uint32Array(incoming, 0, 4);
  });

  void invoke("glass_init_shared").catch(() => {});
}

/**
 * Shared desktop-capture transport (WebView2 shared ring buffer with IPC
 * fallback). Used by both the notch's full-surface lens and the Desktop Clock's
 * glyph-only Liquid Glass renderer.
 */
export function createDesktopCapture(config: DesktopCaptureConfig): DesktopCapture {
  let entitled = false;
  let visible = false;
  let raf = 0;
  let busy = false;
  let lastSeq: number | null = null;
  let lastSentRegionKey = "";

  function pumpSharedFrame(): boolean {
    if (!windowSharedBuffer || !windowSharedHeader) return false;
    const zone = config.zone();
    if (zone.w < 8 || zone.h < 8) return true;

    const regionKey = `${zone.x},${zone.y},${zone.w},${zone.h}`;
    if (regionKey !== lastSentRegionKey) {
      lastSentRegionKey = regionKey;
      void invoke("glass_set_region", {
        x: zone.x,
        y: zone.y,
        width: zone.w,
        height: zone.h,
      }).catch(() => {});
    }

    const seq = windowSharedHeader[1];
    if (seq !== 0 && seq !== lastSeq) {
      const slot = windowSharedHeader[0];
      const width = windowSharedHeader[2];
      const height = windowSharedHeader[3];
      if (width >= 8 && height >= 8) {
        const offset = slot === 0 ? SHARED_SLOT0_OFFSET : SHARED_SLOT1_OFFSET;
        const byteLen = width * height * 4;
        if (offset + byteLen <= windowSharedBuffer.byteLength) {
          lastSeq = seq;
          config.onPixels(width, height, new Uint8Array(windowSharedBuffer, offset, byteLen), zone, seq);
        }
      }
    }
    return true;
  }

  async function pumpFrame(): Promise<void> {
    if (!visible || busy) return;
    if (pumpSharedFrame()) return;
    const zone = config.zone();
    if (zone.w < 8 || zone.h < 8) return;
    busy = true;
    try {
      const raw = await invoke<ArrayBuffer>("glass_frame", {
        x: zone.x,
        y: zone.y,
        width: zone.w,
        height: zone.h,
        lastSeq,
      });
      if (!raw || raw.byteLength < 12) return;
      const header = new DataView(raw);
      const seq = header.getUint32(0, true);
      const width = header.getUint32(4, true);
      const height = header.getUint32(8, true);
      if (width < 8 || height < 8) return;
      lastSeq = seq;
      config.onPixels(width, height, new Uint8Array(raw, 12, width * height * 4), zone, seq);
    } catch {
      /* the surface closed while the frame was in flight */
    } finally {
      busy = false;
    }
  }

  function tick(): void {
    raf = requestAnimationFrame(tick);
    config.onTick?.();
    void pumpFrame();
  }

  function setVisible(next: boolean): void {
    if (next === visible) return;
    visible = next;
    if (next) {
      if (!isTauri) return;
      ensureSharedBufferChannel();
      entitled = true;
      lastSentRegionKey = "";
      const zone = config.zone();
      if (zone.w >= 8 && zone.h >= 8) {
        lastSentRegionKey = `${zone.x},${zone.y},${zone.w},${zone.h}`;
        void invoke("glass_set_region", {
          x: zone.x,
          y: zone.y,
          width: zone.w,
          height: zone.h,
        }).catch(() => {});
      }
      void invoke("glass_layer_set_visible", { visible: true }).catch(() => {});
      if (!raf) raf = requestAnimationFrame(tick);
      return;
    }
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    busy = false;
    lastSeq = null;
    config.onStop?.();
    if (entitled) {
      void invoke("glass_layer_set_visible", { visible: false }).catch(() => {});
    }
  }

  function destroy(): void {
    setVisible(false);
  }

  return { setVisible, destroy };
}

/**
 * Creates a lens for one window. Nothing runs until `setVisible(true)`; the
 * caller owns when the glass is live, so a closed panel or a solid-material
 * clock costs no frames and no capture thread.
 */
export function createDesktopLens(config: DesktopLensConfig): DesktopLens {
  let lastSeq: number | null = null;
  let hasFrame = false;
  let lastDrawnKey = "";
  let lastZone: LensZone = { x: 0, y: 0, w: 0, h: 0 };
  let canvas: HTMLCanvasElement | null = null;
  let gl: WebGLRenderingContext | null = null;
  let program: WebGLProgram | null = null;
  let texture: WebGLTexture | null = null;
  let buffer: WebGLBuffer | null = null;
  let texWidth = 0;
  let texHeight = 0;

  function ensureCanvas(): HTMLCanvasElement | null {
    const surface = config.surface();
    if (!surface) return null;
    if (canvas && canvas.isConnected) return canvas;

    const next = document.createElement("canvas");
    next.className = config.canvasClass;
    surface.prepend(next);
    canvas = next;

    gl = next.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false });
    if (!gl) return next;
    const vert = compileShader(gl, gl.VERTEX_SHADER, GLASS_VERT);
    const frag = compileShader(gl, gl.FRAGMENT_SHADER, GLASS_FRAG);
    if (!vert || !frag) return next;
    const linked = gl.createProgram();
    if (!linked) return next;
    gl.attachShader(linked, vert);
    gl.attachShader(linked, frag);
    gl.linkProgram(linked);
    program = linked;

    buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return next;
  }

  function render(force = false): void {
    const surface = config.surface();
    if (!hasFrame || !canvas || !surface || !gl || !program || !texture || !buffer) return;

    const rect = surface.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pxW = Math.max(8, Math.round(rect.width * dpr));
    const pxH = Math.max(8, Math.round(rect.height * dpr));
    const cssRadius =
      (config.radius?.() ?? parseFloat(getComputedStyle(surface).borderBottomLeftRadius)) || 32;

    const key = `${pxW}x${pxH}:${rect.left.toFixed(1)},${rect.top.toFixed(1)}:${cssRadius.toFixed(1)}:${lastSeq}`;
    if (!force && key === lastDrawnKey) return;
    lastDrawnKey = key;

    if (canvas.width !== pxW) canvas.width = pxW;
    if (canvas.height !== pxH) canvas.height = pxH;

    gl.viewport(0, 0, pxW, pxH);
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    const location = gl.getAttribLocation(program, "a_pos");
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);

    const radius = cssRadius * dpr;
    const u = (rect.left - lastZone.x) / Math.max(lastZone.w, 1);
    const v = (rect.top - lastZone.y) / Math.max(lastZone.h, 1);
    const uw = rect.width / Math.max(lastZone.w, 1);
    const vh = rect.height / Math.max(lastZone.h, 1);

    gl.uniform2f(gl.getUniformLocation(program, "u_size"), pxW, pxH);
    gl.uniform4f(gl.getUniformLocation(program, "u_uvRect"), u, v, uw, vh);
    gl.uniform1f(gl.getUniformLocation(program, "u_radius"), radius);
    gl.uniform1f(gl.getUniformLocation(program, "u_bevel"), Math.max(18, pxW * 0.045));
    gl.uniform1i(gl.getUniformLocation(program, "u_desktop"), 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  function upload(width: number, height: number, pixels: Uint8Array): void {
    if (!gl || !texture) return;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    if (texWidth === width && texHeight === height) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    } else {
      texWidth = width;
      texHeight = height;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    }
    if (!hasFrame) {
      hasFrame = true;
      config.onFrame?.(true);
    }
  }

  const capture = createDesktopCapture({
    zone: config.zone,
    onPixels: (width, height, pixels, zone, seq) => {
      if (!ensureCanvas() || !gl || !texture) return;
      lastZone = zone;
      lastSeq = seq;
      upload(width, height, pixels);
      render(true);
    },
    onTick: () => {
      if (hasFrame) render(false);
    },
    onStop: () => {
      hasFrame = false;
      lastSeq = null;
      texWidth = 0;
      texHeight = 0;
      lastDrawnKey = "";
      config.onFrame?.(false);
    },
  });

  function setVisible(next: boolean): void {
    if (next && isTauri) ensureCanvas();
    capture.setVisible(next);
  }

  function destroy(): void {
    capture.destroy();
    canvas?.remove();
    canvas = null;
    if (gl) {
      if (program) gl.deleteProgram(program);
      if (texture) gl.deleteTexture(texture);
      if (buffer) gl.deleteBuffer(buffer);
    }
    gl = null;
    program = null;
    texture = null;
    buffer = null;
  }

  return { setVisible, render, destroy, hasFrame: () => hasFrame };
}
