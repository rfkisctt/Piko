import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveTranslateShortcut } from "../src/lib/translate-shortcut.ts";

const key = (key, modifiers = {}) => ({
  key,
  shiftKey: false,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  ...modifiers,
});

test("bare Tab opens Translate from Piko AI and returns from Translate", () => {
  assert.equal(resolveTranslateShortcut("tab", "ai", "now", key("Tab")), "translate");
  assert.equal(resolveTranslateShortcut("tab", "open", "translate", key("Tab")), "ai");
});

test("bare Tab stays available for focus navigation outside the AI flow", () => {
  assert.equal(resolveTranslateShortcut("tab", "open", "timer", key("Tab")), null);
  assert.equal(resolveTranslateShortcut("tab", "open", "translate", key("Tab", { shiftKey: true })), null);
});

test("configured Ctrl+T and Alt+T shortcuts still open Translate", () => {
  assert.equal(resolveTranslateShortcut("ctrl-t", "open", "timer", key("t", { ctrlKey: true })), "translate");
  assert.equal(resolveTranslateShortcut("alt-t", "idle", "now", key("t", { altKey: true })), "translate");
  assert.equal(
    resolveTranslateShortcut("ctrl-t", "open", "timer", { ...key("Unidentified", { ctrlKey: true }), code: "KeyT" }),
    "translate",
  );
});
