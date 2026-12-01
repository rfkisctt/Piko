import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const main = readFileSync(new URL("../src/notch/main.ts", import.meta.url), "utf8");
const visualizer = main.match(/function vizFrame\(\): void \{([\s\S]*?)\n\}/)?.[1];

test("desktop visualizer uses live spectrum without a guessed beat or second smoothing pass", () => {
  assert.ok(visualizer, "vizFrame should exist");
  assert.match(visualizer, /isTauri\s*\?\s*\[0,\s*0,\s*0,\s*0,\s*0\]\s*:\s*vizHeights/);
  assert.match(visualizer, /const drawn = live\s*\?\s*heights\s*:/);
});
