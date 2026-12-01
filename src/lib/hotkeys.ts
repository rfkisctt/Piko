// One accelerator format for every place a shortcut is stored, matched or
// drawn: lowercase tokens joined with `+`, modifiers first in a fixed order
// (`ctrl`, `alt`, `shift`, `win`) and the key last. Settings writes it, the
// notch and the OCR overlay match keystrokes against it, and the Rust poller
// parses the same string for the two shortcuts that have to work while another
// app owns the keyboard.

export type Hotkey = {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  win: boolean;
  /** Normalised key name: a letter, a digit, `f1`…`f24`, or a named key. */
  key: string;
};

type HotkeyEvent = Pick<
  KeyboardEvent,
  "key" | "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey"
>;

/** Physical key names, so the shortcut keeps working on any layout. */
const CODE_KEYS: Record<string, string> = {
  Space: "space",
  Tab: "tab",
  Enter: "enter",
  NumpadEnter: "enter",
  Escape: "escape",
  Backspace: "backspace",
  Delete: "delete",
  Insert: "insert",
  Home: "home",
  End: "end",
  PageUp: "pageup",
  PageDown: "pagedown",
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  Minus: "minus",
  Equal: "equal",
  BracketLeft: "bracketleft",
  BracketRight: "bracketright",
  Backslash: "backslash",
  Semicolon: "semicolon",
  Quote: "quote",
  Comma: "comma",
  Period: "period",
  Slash: "slash",
  Backquote: "backquote",
};

const ALIASES: Record<string, string> = {
  control: "ctrl",
  option: "alt",
  altgr: "alt",
  cmd: "win",
  command: "win",
  meta: "win",
  super: "win",
  escape: "escape",
  esc: "escape",
  return: "enter",
  del: "delete",
  ins: "insert",
  pgup: "pageup",
  pgdn: "pagedown",
  arrowup: "up",
  arrowdown: "down",
  arrowleft: "left",
  arrowright: "right",
  plus: "equal",
};

const CHIP_LABELS: Record<string, string> = {
  space: "Space",
  tab: "Tab",
  enter: "Enter",
  escape: "Esc",
  backspace: "Backspace",
  delete: "Del",
  insert: "Ins",
  home: "Home",
  end: "End",
  pageup: "PgUp",
  pagedown: "PgDn",
  up: "↑",
  down: "↓",
  left: "←",
  right: "→",
  minus: "-",
  equal: "=",
  bracketleft: "[",
  bracketright: "]",
  backslash: "\\",
  semicolon: ";",
  quote: "'",
  comma: ",",
  period: ".",
  slash: "/",
  backquote: "`",
};

function normaliseKey(token: string): string {
  const key = token.trim().toLowerCase();
  return ALIASES[key] ?? key;
}

/** `ctrl+shift+space` → its parts, or null when there is no key in it. */
export function parseHotkey(value: string | null | undefined): Hotkey | null {
  if (!value) return null;
  const raw = String(value).trim().toLowerCase();
  if (!raw) return null;
  // Old preferences joined the tokens with dashes; the canonical form uses
  // plus signs, and no key name contains either.
  const parts = (raw.includes("+") ? raw.split("+") : raw.split("-")).filter(Boolean);
  const hotkey: Hotkey = { ctrl: false, alt: false, shift: false, win: false, key: "" };
  for (const part of parts) {
    const token = normaliseKey(part);
    if (token === "ctrl") hotkey.ctrl = true;
    else if (token === "alt") hotkey.alt = true;
    else if (token === "shift") hotkey.shift = true;
    else if (token === "win") hotkey.win = true;
    else hotkey.key = token;
  }
  return hotkey.key ? hotkey : null;
}

/** The key a keyboard event stands for, in the same names `parseHotkey` reads. */
export function keyFromEvent(event: HotkeyEvent): string | null {
  const code = event.code || "";
  if (CODE_KEYS[code]) return CODE_KEYS[code];
  if (code.startsWith("Key")) return code.slice(3).toLowerCase();
  if (code.startsWith("Digit")) return code.slice(5);
  if (/^F\d{1,2}$/.test(code)) return code.toLowerCase();
  // Events synthesised by a test (or an older browser) carry only `key`.
  const key = normaliseKey(event.key || "");
  if (!key || key === "unidentified") return null;
  if (key.length === 1 || /^f\d{1,2}$/.test(key)) return key;
  return CODE_KEYS[key] ? CODE_KEYS[key] : key;
}

export function hotkeyMatches(event: HotkeyEvent, value: string | null | undefined): boolean {
  const hotkey = parseHotkey(value);
  if (!hotkey) return false;
  if (keyFromEvent(event) !== hotkey.key) return false;
  return (
    Boolean(event.ctrlKey) === hotkey.ctrl &&
    Boolean(event.altKey) === hotkey.alt &&
    Boolean(event.shiftKey) === hotkey.shift &&
    Boolean(event.metaKey) === hotkey.win
  );
}

/** What a recording session stores: null while only a modifier is held. */
export function hotkeyFromEvent(event: HotkeyEvent): string | null {
  const key = keyFromEvent(event);
  if (!key) return null;
  const { ctrlKey: ctrl, altKey: alt, shiftKey: shift, metaKey: win } = event;
  // A bare letter would eat typing everywhere, so a recording has to bring a
  // modifier — a function key is the one exception, it types nothing.
  if (!ctrl && !alt && !shift && !win && !/^f\d{1,2}$/.test(key)) return null;
  return [ctrl && "ctrl", alt && "alt", shift && "shift", win && "win", key]
    .filter(Boolean)
    .join("+");
}

/** The chips a row draws, e.g. `["Ctrl", "Alt", "A"]`. */
export function hotkeyChips(value: string | null | undefined): string[] {
  const hotkey = parseHotkey(value);
  if (!hotkey) return ["—"];
  const chips: string[] = [];
  if (hotkey.ctrl) chips.push("Ctrl");
  if (hotkey.alt) chips.push("Alt");
  if (hotkey.shift) chips.push("Shift");
  if (hotkey.win) chips.push("Win");
  chips.push(CHIP_LABELS[hotkey.key] ?? hotkey.key.toUpperCase());
  return chips;
}

/** The stored form of a shortcut: `canonicalHotkey("ctrl-space", "")`. */
export function canonicalHotkey(value: string | null | undefined, fallback = ""): string {
  const hotkey = parseHotkey(value);
  if (!hotkey) return fallback;
  return [
    hotkey.ctrl && "ctrl",
    hotkey.alt && "alt",
    hotkey.shift && "shift",
    hotkey.win && "win",
    hotkey.key,
  ]
    .filter(Boolean)
    .join("+");
}

export function hotkeyLabel(value: string | null | undefined): string {
  return hotkeyChips(value).join(" + ");
}

