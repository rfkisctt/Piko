// The extension is explicit so `node --test` resolves the module the same way
// Vite does.
import { hotkeyMatches, parseHotkey } from "./hotkeys.ts";

export type TranslateShortcutAction = "translate" | "ai";

type ShortcutKey = Pick<KeyboardEvent, "key" | "code" | "shiftKey" | "ctrlKey" | "altKey" | "metaKey">;

export function resolveTranslateShortcut(
  preference: string,
  mode: string,
  page: string,
  event: ShortcutKey,
): TranslateShortcutAction | null {
  const hotkey = parseHotkey(preference);
  if (!hotkey) return null;

  // Bare Tab is not a normal accelerator: it never belongs to the page as a
  // key, so it is only read while the AI panel is up, and there it hops
  // between the composer and Translate instead of opening Translate flat.
  const bare = !hotkey.ctrl && !hotkey.alt && !hotkey.shift && !hotkey.win;
  if (bare && hotkey.key === "tab") {
    const bareTab =
      event.key === "Tab" && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey;
    if (!bareTab) return null;
    if (mode === "open" && page === "translate") return "ai";
    return mode === "ai" ? "translate" : null;
  }

  // Anything the recorder saved — `ctrl+shift+y`, `f8`, the old `ctrl-t`
  // presets — is matched by the shared accelerator rules.
  return hotkeyMatches(event, preference) ? "translate" : null;
}
