// The slash-command catalogue. One entry per thing the bar can actually do:
// commands marked `local` are answered by src/toolkit.ts on this PC, the rest
// are actions on the notch itself (src/main.ts reads them after the tools).
// Nothing here is advertised unless it works.
import type { GlyphName } from "./icons";

export type SlashGroup = "Ask" | "Web" | "Text" | "Numbers" | "Dev" | "Colour" | "Time" | "Piko";

export interface SlashCommand {
  cmd: string;
  hint: string;
  icon: GlyphName;
  group: SlashGroup;
  local?: boolean;
}

const LOCAL_TOOLS: Array<[string, string, GlyphName, SlashGroup]> = [
  // Text
  ["/upper", "Text in capitals", "sparkle", "Text"],
  ["/lower", "Text in lowercase", "sparkle", "Text"],
  ["/title", "Every word capitalised", "sparkle", "Text"],
  ["/sentence", "Sentence case, tidy spacing", "sparkle", "Text"],
  ["/camel", "camelCase a name", "code", "Text"],
  ["/snake", "snake_case a name", "code", "Text"],
  ["/slug", "URL-safe slug from a title", "globe", "Text"],
  ["/reverse", "Letters backwards", "sparkle", "Text"],
  ["/reverse-words", "Word order backwards", "sparkle", "Text"],
  ["/sort", "Sort lines — add -n or -r", "hash", "Text"],
  ["/dedupe", "Drop repeated lines", "hash", "Text"],
  ["/shuffle", "Shuffle lines or a list", "sparkle", "Text"],
  ["/trim", "Trim spaces, collapse blanks", "hash", "Text"],
  ["/wrap", "Wrap a paragraph — /wrap 60", "hash", "Text"],
  ["/join", "Join lines — /join , then text", "hash", "Text"],
  ["/split", "Split text into parts — /split 3", "hash", "Text"],
  ["/replace", "Swap a word — /replace old new", "hash", "Text"],
  ["/count", "Words, characters, reading time", "hash", "Text"],
  ["/truncate", "Cut text — /truncate 80", "hash", "Text"],
  ["/striphtml", "HTML down to plain text", "code", "Text"],
  ["/extract", "Pull out links, emails, numbers", "search", "Text"],
  ["/freq", "Most used words", "chart", "Text"],
  ["/lorem", "Placeholder paragraphs", "paperclip", "Text"],
  ["/mdtable", "CSV into a Markdown table", "code", "Text"],
  ["/csv", "CSV into JSON records", "code", "Text"],
  ["/json-csv", "JSON records into CSV", "code", "Text"],
  ["/query", "Read a query string as JSON", "globe", "Text"],
  ["/urlparse", "Break a URL into its parts", "globe", "Text"],
  ["/jwt", "Read a JWT's header and claims", "key", "Text"],
  ["/regex", "Test a pattern — /regex /\\d+/g text", "code", "Text"],
  ["/diff", "Two blocks, one `---`, line diff", "code", "Text"],
  // Numbers
  ["/bin", "Number to binary — -d to read", "hash", "Numbers"],
  ["/hex", "Number to hex — -d to read", "hash", "Numbers"],
  ["/oct", "Number to octal — -d to read", "hash", "Numbers"],
  ["/base", "Any base — /base 10 16 255", "hash", "Numbers"],
  ["/roman", "Roman numerals, either way", "hash", "Numbers"],
  ["/words", "Spell a number out", "hash", "Numbers"],
  ["/stats", "Mean, median, spread of a list", "chart", "Numbers"],
  ["/sum", "Total of some numbers", "chart", "Numbers"],
  ["/avg", "Average of some numbers", "chart", "Numbers"],
  ["/median", "Middle of some numbers", "chart", "Numbers"],
  ["/prime", "Prime check and factors", "hash", "Numbers"],
  ["/gcd", "Greatest common divisor and LCM", "hash", "Numbers"],
  ["/fib", "Fibonacci terms up to n", "hash", "Numbers"],
  ["/fact", "Factorial of n", "hash", "Numbers"],
  ["/random", "A number in a range", "sparkle", "Numbers"],
  ["/dice", "Roll dice — /dice 2d6", "sparkle", "Numbers"],
  ["/coin", "Flip a coin, one or many", "sparkle", "Numbers"],
  ["/pick", "Choose from a comma list", "sparkle", "Numbers"],
  ["/pin", "A random numeric PIN", "key", "Numbers"],
  ["/percent", "Percent of, or percent change", "chart", "Numbers"],
  ["/tip", "Tip and split — bill, %, people", "wallet", "Numbers"],
  ["/loan", "Monthly payment — amount, rate, years", "wallet", "Numbers"],
  ["/bmi", "Body mass index — kg and cm", "pulse", "Numbers"],
  ["/pace", "Running pace — km and minutes", "timer", "Numbers"],
  ["/temp", "Celsius, Fahrenheit, Kelvin", "weather", "Numbers"],
  ["/unit", "Convert units — /unit 5km->mi", "chart", "Numbers"],
  ["/bytes", "Bytes in every size — /bytes 2GB", "disk", "Numbers"],
  // Dev
  ["/ipcalc", "Subnet maths for IPv4", "wifi", "Dev"],
  ["/port", "What a port is usually for", "wifi", "Dev"],
  ["/http", "What a status code means", "globe", "Dev"],
  ["/mime", "MIME type for an extension", "paperclip", "Dev"],
  ["/cron", "Explain a five-field cron line", "clock", "Dev"],
  // Colour
  ["/palette", "Tints and shades of a colour", "sparkle", "Colour"],
  ["/contrast", "WCAG contrast of two colours", "appearance", "Colour"],
  ["/gradient", "CSS gradient from two colours", "appearance", "Colour"],
  // Time
  ["/now", "Local time, ISO, unix, week", "clock", "Time"],
  ["/unix", "Unix stamp and a date, either way", "clock", "Time"],
  ["/weekday", "Which weekday a date falls on", "calendar", "Time"],
  ["/age", "Age from a birthdate", "calendar", "Time"],
  ["/days", "Days between two dates", "calendar", "Time"],
  ["/countdown", "Time left until a date", "timer", "Time"],
  ["/duration", "Seconds as days, hours, minutes", "timer", "Time"],
  ["/tz", "The time in another zone — /tz Asia/Tokyo", "globe", "Time"],
];

const ACTIONS: Array<[string, string, GlyphName, SlashGroup]> = [
  // Piko itself
  ["/play", "Resume whatever is playing", "play", "Piko"],
  ["/pause", "Pause the music", "pause", "Piko"],
  ["/next", "Next track", "next", "Piko"],
  ["/prev", "Previous track", "prev", "Piko"],
  ["/mute", "Mute the speakers", "muted", "Piko"],
  ["/unmute", "Unmute the speakers", "volume", "Piko"],
  ["/volume", "Set the volume — /volume 40", "volume", "Piko"],
  ["/about", "Piko's version and this machine", "info", "Piko"],
  ["/ocr", "Read text off the screen", "search", "Piko"],
];

const localOf = (group: SlashGroup): SlashCommand[] =>
  LOCAL_TOOLS.filter((entry) => entry[3] === group).map(([cmd, hint, icon, groupName]) => ({
    cmd,
    hint,
    icon,
    group: groupName,
    local: true,
  }));

// Listed group by group, because the menu draws a caption whenever the group
// changes. Inside a group the most reached-for command comes first.
const CATALOGUE: SlashCommand[] = [
  { cmd: "/status", hint: "Battery, volume and what is playing", icon: "pulse", group: "Piko" },
  { cmd: "/help", hint: "List every command, by group", icon: "info", group: "Piko" },
  { cmd: "/clipboard", hint: "Send whatever you just copied", icon: "clipboard", group: "Piko" },
  { cmd: "/remind", hint: "Add something to your reminders", icon: "todo", group: "Piko" },
  { cmd: "/storage", hint: "Disk usage and the biggest folders", icon: "disk", group: "Piko" },
  { cmd: "/network", hint: "Connection, latency and DNS check", icon: "wifi", group: "Piko" },
  ...ACTIONS.map(([cmd, hint, icon, group]) => ({ cmd, hint, icon, group })),
  { cmd: "/image", hint: "Draw an image from a prompt", icon: "image", group: "Ask" },
  { cmd: "/translate", hint: "Translate a line of text", icon: "translate", group: "Ask" },
  { cmd: "/search", hint: "Search the web for a query", icon: "search", group: "Web" },
  { cmd: "/fetch", hint: "Read a page — google.com works too", icon: "globe", group: "Web" },
  { cmd: "/weather", hint: "Live weather where you are", icon: "weather", group: "Web" },
  { cmd: "/news", hint: "Latest headlines on a topic", icon: "news", group: "Web" },
  { cmd: "/finance", hint: "Coins, currencies and market prices", icon: "chart", group: "Web" },
  { cmd: "/stock", hint: "Quote for a ticker or coin", icon: "chart", group: "Web" },
  { cmd: "/define", hint: "English dictionary meaning", icon: "info", group: "Web" },
  { cmd: "/wiki", hint: "Wikipedia summary of a topic", icon: "globe", group: "Web" },
  { cmd: "/repo", hint: "GitHub stats — owner/name", icon: "code", group: "Web" },
  { cmd: "/npm", hint: "npm package version and downloads", icon: "code", group: "Web" },
  { cmd: "/hn", hint: "Hacker News front page", icon: "news", group: "Web" },
  { cmd: "/rate", hint: "Convert money — /rate 100 USD IDR", icon: "chart", group: "Web" },
  { cmd: "/ip", hint: "Public IP, city and ISP", icon: "wifi", group: "Web" },
  ...localOf("Text"),
  { cmd: "/calc", hint: "Work a sum out — /calc (18*4)+7", icon: "hash", group: "Numbers" },
  ...localOf("Numbers"),
  { cmd: "/uuid", hint: "A fresh random UUID", icon: "hash", group: "Dev" },
  { cmd: "/password", hint: "A strong random password", icon: "key", group: "Dev" },
  { cmd: "/hash", hint: "SHA-256 of some text", icon: "hash", group: "Dev" },
  { cmd: "/base64", hint: "Encode text — add -d to decode", icon: "code", group: "Dev" },
  { cmd: "/json", hint: "Check JSON and tidy it up", icon: "code", group: "Dev" },
  { cmd: "/url", hint: "Encode text — add -d to decode", icon: "globe", group: "Dev" },
  ...localOf("Dev"),
  { cmd: "/color", hint: "Convert a colour — hex, rgb or hsl", icon: "sparkle", group: "Colour" },
  ...localOf("Colour"),
  { cmd: "/time", hint: "Date and time on this PC", icon: "clock", group: "Time" },
  ...localOf("Time"),
];

export const SLASH_COMMANDS: SlashCommand[] = CATALOGUE;

export const SLASH_BY_CMD = new Map(CATALOGUE.map((entry) => [entry.cmd, entry]));

export const SLASH_GROUPS: SlashGroup[] = ["Piko", "Ask", "Web", "Text", "Numbers", "Dev", "Colour", "Time"];

/** `/sort -n text` as its command and its argument. */
export function parseSlash(text: string): { entry: SlashCommand; arg: string } | null {
  const match = /^\/([a-z][a-z0-9-]*)(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!match) return null;
  const entry = SLASH_BY_CMD.get(`/${match[1].toLowerCase()}`);
  return entry ? { entry, arg: match[2] ?? "" } : null;
}
