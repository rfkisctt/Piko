import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const clockLib = readFileSync(new URL("../src/lib/clock.ts", import.meta.url), "utf8");
const prefs = readFileSync(new URL("../src/lib/prefs.ts", import.meta.url), "utf8");
const settings = readFileSync(new URL("../src/settings/settings.ts", import.meta.url), "utf8");
const clockGlass = readFileSync(new URL("../src/clock/clockGlass.tsx", import.meta.url), "utf8");
const clockCss = readFileSync(new URL("../src/clock/clock.css", import.meta.url), "utf8");
const clockTs = readFileSync(new URL("../src/clock/clock.ts", import.meta.url), "utf8");
const clockHtml = readFileSync(new URL("../clock.html", import.meta.url), "utf8");
const desktopLens = readFileSync(new URL("../src/lib/desktopLens.ts", import.meta.url), "utf8");
const rustLib = readFileSync(new URL("../src-tauri/src/lib.rs", import.meta.url), "utf8");
const rustGlass = readFileSync(new URL("../src-tauri/src/glass.rs", import.meta.url), "utf8");

test("Desktop Clock defaults to centered on screen", () => {
  assert.match(prefs, /clockAlign:\s*"center"/);
  assert.match(rustLib, /fn place_clock_default[\s\S]*?\(work_w - size\.width as f64\) \/ 2\.0/);
});

test("Settings removes In screenshots and extra desktop clock clutter", () => {
  assert.doesNotMatch(settings, /In screenshots/);
  assert.doesNotMatch(settings, /clockCapturable/);
  assert.doesNotMatch(settings, /clockCharWidth/);
  assert.doesNotMatch(settings, /clockLetterSpacing/);
  assert.doesNotMatch(settings, /clockDateScale/);
  assert.doesNotMatch(settings, /clockColorFormat/);
  assert.match(settings, /key:\s*"clockFontScale"/);
  assert.match(settings, /key:\s*"clockColorOpacity"/);
  assert.match(settings, />\s*12\s*<\/span>/);
});

test("Clock scale & stretch follow iOS 26 rules (only SF Western stretches tall)", () => {
  assert.match(clockLib, /CLOCK_STRETCH_MIN\s*=\s*100/);
  assert.match(clockLib, /CLOCK_STRETCH_MAX\s*=\s*175/);
  assert.match(clockLib, /CLOCK_SCALE_MIN\s*=\s*70/);
  assert.match(clockLib, /CLOCK_SCALE_MAX\s*=\s*140/);
  assert.match(clockLib, /CLOCK_OPACITY_MIN\s*=\s*0/);
  assert.match(clockLib, /CLOCK_OPACITY_MAX\s*=\s*100/);
  assert.match(clockLib, /export function clockFontSupportsStretch/);
  assert.match(prefs, /clampClockStretch/);
  assert.match(prefs, /clampClockScale/);
  assert.match(prefs, /clampClockOpacity/);
});

test("Selected clock font stays primary even with non-Western numeral scripts", () => {
  assert.match(
    clockLib,
    /export function resolveClockFontFamily[\s\S]*?\$\{font\.family\},\s*\$\{clockNumeral\(numeralId\)\.fallback\}/,
  );
  assert.match(clockCss, /font-variant-numeric:\s*lining-nums tabular-nums/);
});

test("Liquid Glass uses Notch optics (curvature 0.20, highlight taming) & wrinkle-free vector map", () => {
  assert.doesNotMatch(clockGlass, /createDesktopLens\(/);
  assert.match(clockGlass, /if \(alpha < 0\.004\)\s*\{\s*gl_FragColor = vec4\(0\.0\)/);
  assert.match(clockGlass, /NICO_GLASS_OPTICS\.curvature/);
  assert.match(clockGlass, /curvatureResponse/);
  assert.match(clockGlass, /col -= max\(col - 0\.62, 0\.0\) \* 0\.48/);
  assert.match(clockGlass, /u_tintOpacity/);
  assert.match(clockGlass, /window\.innerWidth \* dpr/);
  assert.match(desktopLens, /-n \* \(rim \* 1\.15 \* m\)/);
  assert.match(clockTs, /measureClockInkMetrics/);
});

test("LockTime26 fonts and continuous SF-only stretch morphing are configured", () => {
  assert.match(clockCss, /@font-face[\s\S]*?font-family:\s*"Clock Tall"/);
  assert.match(clockCss, /@font-face[\s\S]*?font-family:\s*"Clock Rail"/);
  assert.match(clockCss, /@font-face[\s\S]*?font-family:\s*"Clock Stencil"/);
  assert.match(clockLib, /export function resolveClockStretch/);
  assert.match(clockLib, /"Clock Tall"/);
  assert.match(clockLib, /CLOCK_TOP_NOTCH_CLEARANCE\s*=\s*76/);
  assert.match(clockHtml, /id="dc-top"/);
  assert.match(settings, /key:\s*"clockAlign"/);
  assert.match(clockTs, /stretchGrip\.hidden = !clockFontSupportsStretch/);
});

test("Clock lock mode hides hover chrome and ignores cursor", () => {
  assert.match(prefs, /clockLocked:\s*false/);
  assert.match(settings, /key:\s*"clockLocked"/);
  assert.match(clockHtml, /id="dc-lock"/);
  assert.match(clockTs, /if \(prefs\.clockLocked\)/);
  assert.match(clockTs, /!prefs\.clockLocked && \(editing \|\| hovering \|\| stretching\)/);
});

test("Native glass capture includes DXGI adapter enumeration, reopen force flag, and GDI hash dedup", () => {
  assert.match(rustGlass, /CreateDXGIFactory1/);
  assert.match(rustGlass, /force_next:\s*AtomicBool/);
  assert.match(rustGlass, /fn capture_gdi_bgra/);
  assert.match(rustGlass, /fn capture_below_window_bgra/);
  assert.match(rustGlass, /pub fn set_below_only/);
  assert.match(rustGlass, /fn hash_bgra/);
  assert.match(rustGlass, /sampler\.seen == 0/);
});

test("Desktop clock Liquid Glass isolates windows below HWND without hiding from Notch capture", () => {
  assert.match(clockGlass, /glass_layer_set_below_only/);
  assert.match(clockGlass, /belowOnly:\s*true/);
  assert.match(clockGlass, /capturable:\s*true/);
  assert.match(clockTs, /layerChanged\s*\|\|\s*visibilityChanged/);
});
