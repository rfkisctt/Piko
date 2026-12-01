import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const styles = readFileSync(new URL("../src/notch/styles.css", import.meta.url), "utf8");
const timePopover = styles.match(/\.cal-time-pop\{([^{}]*)\}/)?.[1];

test("calendar time picker leaves the calendar behind it unblurred", () => {
  assert.ok(timePopover, "calendar time picker styles should exist");
  assert.doesNotMatch(timePopover, /backdrop-filter\s*:/);
});
