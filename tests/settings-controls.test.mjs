import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const switchSource = readFileSync(new URL("../src/lib/switch.tsx", import.meta.url), "utf8");
const liquidGlassPatch = readFileSync(
  new URL("../patches/@zakisheriff+liquid-glass+4.0.0.patch", import.meta.url),
  "utf8",
);

test("Settings switches settle without the library's spring overshoot", () => {
  assert.match(switchSource, /springFrom/);
  assert.match(switchSource, /SPRINGS\.snap,\s*springFrom\([^,]+,\s*1\)/);
  assert.match(switchSource, /SPRINGS\.lift,\s*springFrom\([^,]+,\s*1\)/);
  assert.match(switchSource, /SPRINGS\.jelly,\s*springFrom\([^,]+,\s*1\)/);
  assert.match(liquidGlassPatch, /SETTLE = springFrom\(0\.36, 1\)/);
});
