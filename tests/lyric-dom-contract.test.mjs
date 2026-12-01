import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const main = readFileSync(new URL("../src/notch/main.ts", import.meta.url), "utf8");

test("main only binds lyric elements present in the page", () => {
  const declaredIds = new Set(
    [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]),
  );
  const requiredIds = [...main.matchAll(/\bel(?:<[^>]+>)?\("([^"]+)"\)/g)].map(
    (match) => match[1],
  );

  assert.deepEqual(requiredIds.filter((id) => !declaredIds.has(id)), []);
});
