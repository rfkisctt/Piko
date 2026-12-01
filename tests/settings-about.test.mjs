import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const settings = readFileSync(new URL("../src/settings/settings.ts", import.meta.url), "utf8");
const main = readFileSync(new URL("../src/notch/main.ts", import.meta.url), "utf8");

test("About pane credits rfkisctt as the developer", () => {
  assert.match(
    settings,
    /<span class="info-label">Developer<\/span><span class="info-value">rfkisctt<\/span>/,
  );
});

test("About pane uses product-focused copy instead of listing its tech stack", () => {
  assert.match(
    settings,
    /Music, lyrics, and everyday tools in one place\./,
  );
  assert.doesNotMatch(settings, /<span class="info-label">Built with<\/span>/);
});

test("Piko does not offer or show charging notifications", () => {
  assert.doesNotMatch(settings, /key:\s*"notesCharging"/);
  assert.doesNotMatch(main, /prefs\.notesCharging/);
});
