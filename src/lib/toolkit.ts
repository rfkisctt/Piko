// Local tools for Piko's slash commands: text, numbers, dates, colours and
// network maths that answer on this PC with no model and no network. Every
// tool takes the text after the command and returns the answer as markdown;
// the catalogue that advertises them lives in commands.ts.

function code(text: string): string {
  return "```\n" + text + "\n```";
}

function bold(text: string): string {
  return `**${text}**`;
}

function usage(example: string): string {
  return `Add what to work on — ${example}`;
}

function words(arg: string): string[] {
  return arg.trim().split(/\s+/).filter(Boolean);
}

function numbers(arg: string): number[] {
  return (arg.match(/-?\d+(?:[.,]\d+)?/g) ?? [])
    .map((part) => Number(part.replace(",", ".")))
    .filter((value) => Number.isFinite(value));
}

function fmt(value: number, digits = 6): string {
  if (!Number.isFinite(value)) return String(value);
  const rounded = Number(value.toFixed(digits));
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

function thousands(value: number): string {
  return value.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

/* ---------- text ---------- */

function textCase(arg: string, mode: "upper" | "lower" | "title" | "sentence"): string {
  if (!arg.trim()) return usage("`/upper hello there`");
  if (mode === "upper") return code(arg.toUpperCase());
  if (mode === "lower") return code(arg.toLowerCase());
  if (mode === "sentence") {
    const flat = arg.toLowerCase().replace(/\s+/g, " ").trim();
    return code(flat.charAt(0).toUpperCase() + flat.slice(1));
  }
  return code(
    arg
      .toLowerCase()
      .replace(/(^|\s)(\p{L})/gu, (_all, space: string, letter: string) => space + letter.toUpperCase()),
  );
}

function identifier(arg: string, style: "camel" | "snake"): string {
  if (!arg.trim()) return usage("`/camel make me a variable`");
  const parts = arg
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (!parts.length) return "Nothing in there can be an identifier.";
  const name =
    style === "snake"
      ? parts.join("_")
      : parts[0] + parts.slice(1).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join("");
  return code(name);
}

function slugify(arg: string): string {
  if (!arg.trim()) return usage("`/slug My Great Title`");
  const value = arg
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return code(value || "untitled");
}

function sortLines(arg: string): string {
  const numeric = /(^|\s)-n\b/.test(arg);
  const descend = /(^|\s)-r\b/.test(arg);
  const body = arg.replace(/(^|\s)-[nr]\b/g, "").replace(/^\s+/, "");
  const lines = body.split(/\r?\n/).filter((line) => line.trim());
  if (!lines.length) return usage("`/sort -n` then paste the lines");
  lines.sort((a, b) =>
    numeric
      ? (Number(a.replace(/[^-\d.]/g, "")) || 0) - (Number(b.replace(/[^-\d.]/g, "")) || 0)
      : a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }),
  );
  if (descend) lines.reverse();
  return code(lines.join("\n"));
}

function dedupe(arg: string): string {
  const lines = arg.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return usage("`/dedupe` then paste the lines");
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const line of lines) {
    const key = line.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(line);
  }
  return `${bold(`${kept.length} unique line(s), ${lines.length - kept.length} removed`)}\n\n${code(kept.join("\n"))}`;
}

function shuffle(arg: string): string {
  const items = arg.includes("\n")
    ? arg.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
    : arg.split(/\s*,\s*|\s+/).filter(Boolean);
  if (items.length < 2) return usage("`/shuffle red, green, blue`");
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return code(arg.includes("\n") ? items.join("\n") : items.join(", "));
}

function trimText(arg: string): string {
  const lines = arg.split(/\r?\n/).map((line) => line.trim());
  const out: string[] = [];
  let blank = false;
  for (const line of lines) {
    if (!line) {
      if (blank || !out.length) continue;
      blank = true;
      out.push("");
    } else {
      blank = false;
      out.push(line);
    }
  }
  return code(out.join("\n").replace(/\n+$/, ""));
}

function wrap(arg: string): string {
  const width = Math.min(200, Math.max(20, Number(/^\s*(\d+)\s+/.exec(arg)?.[1] || 80)));
  const body = arg.replace(/^\s*\d+\s+/, "").replace(/\s+/g, " ").trim();
  if (!body) return usage("`/wrap 60` then the paragraph");
  const lines: string[] = [];
  let line = "";
  for (const word of body.split(" ")) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return code(lines.join("\n"));
}

function joinLines(arg: string): string {
  const match = /^(\S+)\s+([\s\S]+)$/.exec(arg.trim());
  const separator = match ? match[1].replace(/\\n/g, "\n").replace(/\\t/g, "\t") : ", ";
  const body = match ? match[2] : arg;
  const lines = body.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return usage("`/join , then the lines`");
  return code(lines.join(separator));
}

function splitText(arg: string): string {
  const requested = Number(/^\s*(\d+)\s+/.exec(arg)?.[1] || 2);
  const parts = Math.min(20, Math.max(2, requested));
  const body = arg.replace(/^\s*\d+\s+/, "").trim();
  if (!body) return usage("`/split 3` then the text");
  const tokens = body.split(/\s+/);
  const size = Math.ceil(tokens.length / parts);
  const chunks: string[] = [];
  for (let i = 0; i < tokens.length; i += size) chunks.push(tokens.slice(i, i + size).join(" "));
  return code(chunks.map((chunk, index) => `${index + 1}. ${chunk}`).join("\n\n"));
}

function replaceText(arg: string): string {
  const match = /^(\S+)\s+(\S+)\s+([\s\S]+)$/.exec(arg.trim());
  if (!match) return usage("`/replace foo bar` then the text (no spaces in the two words)");
  const [, from, to, body] = match;
  const needle = from.replace(/\\n/g, "\n");
  const found = body.split(needle).length - 1;
  return `${bold(`${found} replacement(s)`)}\n\n${code(body.split(needle).join(to.replace(/\\n/g, "\n")))}`;
}

function countText(arg: string): string {
  if (!arg.trim()) return usage("`/count` then the text");
  const chars = [...arg].length;
  const wordsCount = arg.trim().split(/\s+/).filter(Boolean).length;
  const lines = arg.split(/\r?\n/).length;
  const sentences = arg.split(/[.!?…]+\s|[.!?…]+$/).filter((part) => part.trim()).length;
  const reading = Math.max(1, Math.round(wordsCount / 220));
  return [
    bold(`${thousands(wordsCount)} words · ${thousands(chars)} characters`),
    "",
    `Lines: ${thousands(lines)}`,
    `Sentences: ${thousands(sentences)}`,
    `Paragraphs: ${thousands(arg.split(/\n\s*\n/).filter((part) => part.trim()).length)}`,
    `Reading time: about ${reading} min`,
    `Speaking time: about ${Math.max(1, Math.round(wordsCount / 130))} min`,
  ].join("\n");
}

function truncate(arg: string): string {
  const limit = Math.min(2000, Math.max(10, Number(/^\s*(\d+)\s+/.exec(arg)?.[1] || 120)));
  const body = arg.replace(/^\s*\d+\s+/, "").trim();
  if (!body) return usage("`/truncate 80` then the text");
  const chars = [...body];
  return code(chars.length <= limit ? body : `${chars.slice(0, limit).join("")}…`);
}

function stripHtml(arg: string): string {
  if (!arg.trim()) return usage("`/striphtml` then the HTML");
  const text = arg
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_all, codePoint: string) => String.fromCodePoint(Number(codePoint)))
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return code(text || "No text left in that HTML.");
}

function extract(arg: string): string {
  const kind = /^\s*(urls?|links?|emails?|numbers?|hashes?)\b/i.exec(arg)?.[1]?.toLowerCase() ?? "";
  const body = arg.replace(/^\s*(urls?|links?|emails?|numbers?|hashes?)\b/i, "");
  const table: Record<string, RegExp> = {
    url: /https?:\/\/[^\s<>"')]+/gi,
    link: /https?:\/\/[^\s<>"')]+/gi,
    email: /[\w.+-]+@[\w-]+\.[\w.-]+/gi,
    number: /-?\d+(?:[.,]\d+)?/g,
    hash: /\b[a-f0-9]{32,64}\b/gi,
  };
  const pattern = table[kind];
  if (!pattern) return "Say what to pull out: `/extract emails` then the text.";
  const found = [...body.matchAll(pattern)].map((hit) => hit[0]);
  if (!found.length) return `No ${kind}s in there.`;
  const unique = [...new Set(found)];
  return `${bold(`${unique.length} ${kind}${unique.length === 1 ? "" : "s"}`)}\n\n${code(unique.join("\n"))}`;
}

function frequency(arg: string): string {
  if (!arg.trim()) return usage("`/freq` then the text");
  const counts = new Map<string, number>();
  for (const word of arg.toLowerCase().match(/[\p{L}\p{N}'’-]+/gu) ?? []) {
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
  if (!top.length) return "No words in there.";
  return `${bold(`${counts.size} distinct word(s)`)}\n\n${code(
    top.map(([word, count]) => `${String(count).padStart(4)}  ${word}`).join("\n"),
  )}`;
}

const LOREM = (
  "lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore " +
  "magna aliqua ut enim ad minim veniam quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo " +
  "consequat duis aute irure dolor in reprehenderit in voluptate velit esse cillum dolore eu fugiat nulla pariatur " +
  "excepteur sint occaecat cupidatat non proident sunt in culpa qui officia deserunt mollit anim id est laborum"
).split(" ");

function lorem(arg: string): string {
  const count = Math.min(10, Math.max(1, Number(/^\s*(\d+)/.exec(arg)?.[1] || 1)));
  const paragraphs: string[] = [];
  for (let p = 0; p < count; p += 1) {
    const sentences: string[] = [];
    for (let s = 0; s < 4; s += 1) {
      const wordsOut = Array.from({ length: 8 + Math.floor(Math.random() * 10) }, () => LOREM[Math.floor(Math.random() * LOREM.length)]);
      wordsOut[0] = wordsOut[0].charAt(0).toUpperCase() + wordsOut[0].slice(1);
      sentences.push(`${wordsOut.join(" ")}.`);
    }
    paragraphs.push(sentences.join(" "));
  }
  return code(paragraphs.join("\n\n"));
}

function csvRows(arg: string): string[][] {
  return arg
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => line.split(line.includes("\t") ? "\t" : ",").map((cell) => cell.trim().replace(/^"|"$/g, "")));
}

function markdownTable(arg: string): string {
  const rows = csvRows(arg);
  if (rows.length < 1) return usage("`/mdtable` then CSV lines");
  const width = Math.max(...rows.map((row) => row.length));
  const padded = rows.map((row) => [...row, ...Array(width - row.length).fill("")]);
  const header = `| ${padded[0].join(" | ")} |`;
  const divider = `| ${padded[0].map(() => "---").join(" | ")} |`;
  const body = padded.slice(1).map((row) => `| ${row.join(" | ")} |`);
  return code([header, divider, ...body].join("\n"));
}

function csvToJson(arg: string): string {
  const rows = csvRows(arg);
  if (rows.length < 2) return usage("`/csv` then a header line and its rows");
  const [header, ...body] = rows;
  const out = body.map((row) => Object.fromEntries(header.map((key, index) => [key, row[index] ?? ""])));
  return code(JSON.stringify(out, null, 2).slice(0, 4000));
}

function jsonToCsv(arg: string): string {
  try {
    const parsed: unknown = JSON.parse(arg);
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    if (!rows.length || typeof rows[0] !== "object" || rows[0] === null) return "That JSON is not a list of records.";
    const keys = [...new Set(rows.flatMap((row) => Object.keys(row as Record<string, unknown>)))];
    const escape = (value: unknown): string => {
      const text = value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
      return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const lines = [keys.join(","), ...rows.map((row) => keys.map((key) => escape((row as Record<string, unknown>)[key])).join(","))];
    return code(lines.join("\n").slice(0, 4000));
  } catch (error) {
    return `That is not valid JSON — ${String(error instanceof Error ? error.message : error)}`;
  }
}

function queryString(arg: string): string {
  const raw = arg.trim().replace(/^\?/, "").replace(/^.*\?/, "");
  if (!raw) return usage("`/query ?a=1&b=two`");
  const params = new URLSearchParams(raw);
  const out: Record<string, string | string[]> = {};
  for (const key of new Set(params.keys())) {
    const values = params.getAll(key);
    out[key] = values.length > 1 ? values : values[0];
  }
  return code(JSON.stringify(out, null, 2));
}

function urlParts(arg: string): string {
  const raw = arg.trim().split(/\s+/)[0] ?? "";
  if (!raw) return usage("`/urlparse https://example.com/a?b=1`");
  try {
    const url = new URL(raw.includes("://") ? raw : `https://${raw}`);
    const rows = [
      `scheme: ${url.protocol.replace(":", "")}`,
      `host: ${url.hostname}`,
      `port: ${url.port || "(default)"}`,
      `path: ${url.pathname}`,
      `query: ${url.search || "(none)"}`,
      `hash: ${url.hash || "(none)"}`,
    ];
    if (url.search) {
      rows.push("", "parameters:");
      for (const [key, value] of url.searchParams) rows.push(`  ${key} = ${value}`);
    }
    return code(rows.join("\n"));
  } catch {
    return "That does not parse as a URL.";
  }
}

function jwt(arg: string): string {
  const token = arg.trim().split(/\s+/)[0] ?? "";
  if (!token) return usage("`/jwt` then the token");
  const parts = token.split(".");
  if (parts.length < 2) return "A JWT has three dot-separated parts.";
  const decode = (part: string): string => {
    const base = part.replace(/-/g, "+").replace(/_/g, "/");
    const padded = base + "=".repeat((4 - (base.length % 4)) % 4);
    const bytes = Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  };
  try {
    const header = JSON.parse(decode(parts[0])) as Record<string, unknown>;
    const payload = JSON.parse(decode(parts[1])) as Record<string, unknown>;
    const lines = [`header\n${JSON.stringify(header, null, 2)}`, "", `payload\n${JSON.stringify(payload, null, 2)}`];
    if (typeof payload.exp === "number") {
      const when = new Date(payload.exp * 1000);
      const expired = when.getTime() < Date.now();
      lines.push("", `expires: ${when.toLocaleString()} (${expired ? "expired" : "still valid"})`);
    }
    if (typeof payload.iat === "number") lines.push(`issued: ${new Date(payload.iat * 1000).toLocaleString()}`);
    lines.push("", "Signature is not checked here — this only reads the token.");
    return code(lines.join("\n"));
  } catch {
    return "That token's header or payload is not readable JSON.";
  }
}

function regexTest(arg: string): string {
  const match = /^\/(.+?)\/([gimsuy]*)\s+([\s\S]+)$/.exec(arg) ?? /^(\S+)\s+([\s\S]+)$/.exec(arg.trim());
  if (!match) return usage("`/regex /\\d+/g invoice 42 and 7`");
  const pattern = match.length === 4 ? match[1] : match[1];
  const flags = match.length === 4 ? match[2] : "g";
  const body = match.length === 4 ? match[3] : match[2];
  try {
    const re = new RegExp(pattern, flags.includes("g") ? flags : `${flags}g`);
    const hits = [...body.matchAll(re)].map((hit) => hit[0]);
    if (!hits.length) return "No match.";
    return `${bold(`${hits.length} match(es)`)}\n\n${code(hits.map((hit) => `${JSON.stringify(hit)} at ${body.indexOf(hit)}`).join("\n"))}`;
  } catch (error) {
    return `That pattern will not compile — ${String(error instanceof Error ? error.message : error)}`;
  }
}

function lineDiff(arg: string): string {
  const [left = "", right = ""] = arg.split(/\n\s*---\s*\n/);
  if (!left.trim() || !right.trim()) return usage("paste the first block, a line with `---`, then the second");
  const a = left.split(/\r?\n/);
  const b = right.split(/\r?\n/);
  const out: string[] = [];
  const max = Math.max(a.length, b.length);
  let added = 0;
  let removed = 0;
  for (let i = 0; i < max; i += 1) {
    if (a[i] === b[i]) {
      if (a[i] !== undefined) out.push(`  ${a[i]}`);
    } else {
      if (a[i] !== undefined) {
        out.push(`- ${a[i]}`);
        removed += 1;
      }
      if (b[i] !== undefined) {
        out.push(`+ ${b[i]}`);
        added += 1;
      }
    }
  }
  return `${bold(`+${added} −${removed}`)}\n\n${code(out.join("\n"))}`;
}

/* ---------- numbers ---------- */

function baseConvert(arg: string): string {
  const [fromText, toText, ...rest] = words(arg);
  const from = Number(fromText);
  const to = Number(toText);
  const value = rest.join("");
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 2 || from > 36 || to < 2 || to > 36 || !value) {
    return "Say the bases and the value: `/base 10 16 255`.";
  }
  const parsed = parseInt(value.replace(/^0[xbo]/i, ""), from);
  if (!Number.isFinite(parsed)) return `\`${value}\` is not a base-${from} number.`;
  return `${bold(`base ${from} → base ${to}`)}\n\n${code(value.toLowerCase())} = ${code(parsed.toString(to).toUpperCase())}`;
}

function radix(arg: string, base: number, label: string): string {
  const decode = /(^|\s)-d\b/.test(arg);
  const body = arg.replace(/(^|\s)-d\b/g, "").trim();
  if (!body) return usage(`\`/${label} 255\` (add \`-d\` to read a ${label} value)`);
  try {
    if (decode) {
      const value = Number.parseInt(body.replace(/\s+/g, ""), base);
      if (!Number.isFinite(value)) return `That is not a valid ${label} number.`;
      return `${code(body)} = ${bold(String(value))}`;
    }
    const value = Number(body.replace(/[_,\s]/g, ""));
    if (!Number.isFinite(value)) return `That is not a number — try \`/${label} -d\` to decode instead.`;
    return `${bold(String(value))} = ${code(Math.trunc(value).toString(base).toUpperCase())}`;
  } catch {
    return "That conversion failed.";
  }
}

const ROMAN: Array<[number, string]> = [
  [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"],
  [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"],
];

function roman(arg: string): string {
  const body = arg.trim().toUpperCase();
  if (!body) return usage("`/roman 1994` or `/roman MCMXCIV`");
  if (/^[IVXLCDM]+$/.test(body)) {
    let total = 0;
    for (let i = 0; i < body.length; i += 1) {
      const value = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 }[body[i]] ?? 0;
      const next = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 }[body[i + 1]] ?? 0;
      total += value < next ? -value : value;
    }
    return `${code(body)} = ${bold(String(total))}`;
  }
  const value = Math.trunc(Number(body.replace(/[_,\s]/g, "")));
  if (!Number.isFinite(value) || value < 1 || value > 3999) return "Roman numerals here run from 1 to 3999.";
  let left = value;
  let out = "";
  for (const [amount, glyph] of ROMAN) {
    while (left >= amount) {
      out += glyph;
      left -= amount;
    }
  }
  return `${bold(String(value))} = ${code(out)}`;
}

const ONES = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const SCALES: Array<[number, string]> = [[1e12, "trillion"], [1e9, "billion"], [1e6, "million"], [1e3, "thousand"]];

function numberWords(arg: string): string {
  let value = Number(arg.replace(/[_,\s]/g, ""));
  if (!Number.isFinite(value)) return usage("`/words 1234`");
  if (value === 0) return code("zero");
  if (Math.abs(value) >= 1e15) return "That is too large to spell out here.";
  const negative = value < 0;
  value = Math.abs(Math.trunc(value));
  const underThousand = (n: number): string => {
    const parts: string[] = [];
    if (n >= 100) {
      parts.push(`${ONES[Math.floor(n / 100)]} hundred`);
      n %= 100;
    }
    if (n >= 20) {
      parts.push(TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : ""));
    } else if (n > 0) {
      parts.push(ONES[n]);
    }
    return parts.join(" ");
  };
  const pieces: string[] = [];
  for (const [size, name] of SCALES) {
    if (value >= size) {
      pieces.push(`${underThousand(Math.floor(value / size))} ${name}`);
      value %= size;
    }
  }
  if (value > 0) pieces.push(underThousand(value));
  return code(`${negative ? "minus " : ""}${pieces.join(" ")}`);
}

function describe(arg: string): string {
  const list = numbers(arg);
  if (!list.length) return usage("`/stats 4 8 15 16 23 42`");
  const sorted = [...list].sort((a, b) => a - b);
  const sum = list.reduce((total, value) => total + value, 0);
  const mean = sum / list.length;
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  const variance = list.reduce((total, value) => total + (value - mean) ** 2, 0) / list.length;
  return code(
    [
      `count     ${list.length}`,
      `sum       ${fmt(sum)}`,
      `mean      ${fmt(mean)}`,
      `median    ${fmt(median)}`,
      `min       ${fmt(sorted[0])}`,
      `max       ${fmt(sorted[sorted.length - 1])}`,
      `range     ${fmt(sorted[sorted.length - 1] - sorted[0])}`,
      `std dev   ${fmt(Math.sqrt(variance))}`,
    ].join("\n"),
  );
}

function total(arg: string): string {
  const list = numbers(arg);
  if (!list.length) return usage("`/sum 4 8 15`");
  return bold(`${fmt(list.reduce((sum, value) => sum + value, 0))}`) + `\n\n${list.length} numbers`;
}

function average(arg: string): string {
  const list = numbers(arg);
  if (!list.length) return usage("`/avg 4 8 15`");
  return bold(`${fmt(list.reduce((sum, value) => sum + value, 0) / list.length)}`) + `\n\n${list.length} numbers`;
}

function medianOf(arg: string): string {
  const list = numbers(arg).sort((a, b) => a - b);
  if (!list.length) return usage("`/median 4 8 15 16`");
  const middle = Math.floor(list.length / 2);
  return bold(`${fmt(list.length % 2 ? list[middle] : (list[middle - 1] + list[middle]) / 2)}`);
}

function prime(arg: string): string {
  const value = Math.trunc(Number(arg.trim()));
  if (!Number.isFinite(value)) return usage("`/prime 97`");
  if (value < 2) return `${value} is not prime.`;
  if (value % 2 === 0) return value === 2 ? "**2 is prime.**" : `${value} is even, so not prime.`;
  const factors: number[] = [];
  let left = value;
  for (let divisor = 3; divisor * divisor <= left; divisor += 2) {
    while (left % divisor === 0) {
      factors.push(divisor);
      left /= divisor;
    }
  }
  if (left > 1) factors.push(left);
  if (factors.length === 1) return `**${value} is prime.**`;
  const counts = new Map<number, number>();
  for (const factor of factors) counts.set(factor, (counts.get(factor) ?? 0) + 1);
  const spelled = [...counts.entries()].map(([factor, count]) => (count > 1 ? `${factor}^${count}` : String(factor)));
  return `${value} is **not** prime.\n\n${code(`${value} = ${spelled.join(" × ")}`)}`;
}

function gcd(arg: string): string {
  const list = numbers(arg).map((value) => Math.abs(Math.trunc(value))).filter((value) => value > 0);
  if (list.length < 2) return usage("`/gcd 84 30`");
  const two = (a: number, b: number): number => (b ? two(b, a % b) : a);
  const value = list.reduce((a, b) => two(a, b));
  const lcm = list.reduce((a, b) => (a * b) / two(a, b));
  return code(`gcd  ${value}\nlcm  ${lcm}`);
}

function fibonacci(arg: string): string {
  const n = Math.trunc(Number(arg.trim()));
  if (!Number.isFinite(n) || n < 0) return usage("`/fib 20`");
  if (n > 90) return "Fibonacci above 90 terms stops being exact in plain numbers.";
  const terms: Array<[number, number]> = [];
  let a = 0;
  let b = 1;
  for (let i = 0; i <= n; i += 1) {
    terms.push([i, a]);
    [a, b] = [b, a + b];
  }
  const last = terms[terms.length - 1]?.[1] ?? 0;
  const rows = terms.slice(Math.max(0, n - 20)).map(([index, value]) => `${String(index).padStart(3)}  ${value}`);
  return `${bold(`F(${n}) = ${last}`)}\n\n${code(rows.join("\n"))}`;
}

function factorial(arg: string): string {
  const n = Math.trunc(Number(arg.trim()));
  if (!Number.isFinite(n) || n < 0) return usage("`/fact 20`");
  if (n > 2000) return "That is too large for this one.";
  let value = 1n;
  for (let i = 2n; i <= BigInt(n); i += 1n) value *= i;
  return `${bold(`${n}!`)}\n\n${code(value.toString())}`;
}

function randomNumber(arg: string): string {
  const [low, high] = numbers(arg);
  const min = Math.ceil(low ?? 1);
  const max = Math.floor(high ?? 100);
  if (max < min) return "The high end has to be at least the low end.";
  const value = min + Math.floor(Math.random() * (max - min + 1));
  return `${bold(String(value))}\n\n${min}–${max}`;
}

function dice(arg: string): string {
  const match = /^\s*(\d{0,2})d(\d{1,3})\s*$/i.exec(arg);
  const count = Math.min(20, Math.max(1, Number(match?.[1] || 1)));
  const sides = Math.min(1000, Math.max(2, Number(match?.[2] || 6)));
  const rolls = Array.from({ length: count }, () => 1 + Math.floor(Math.random() * sides));
  const sum = rolls.reduce((total, value) => total + value, 0);
  return `${bold(`${count}d${sides} → ${sum}`)}\n\n${code(rolls.join("  "))}`;
}

function coin(arg: string): string {
  const flips = Math.min(20, Math.max(1, Number(arg.trim() || 1)));
  const result = Array.from({ length: flips }, () => (Math.random() < 0.5 ? "heads" : "tails"));
  return bold(`${result.filter((flip) => flip === "heads").length} heads · ${result.filter((flip) => flip === "tails").length} tails`) +
    `\n\n${code(result.join("  "))}`;
}

function pickOne(arg: string): string {
  const items = arg.split(/\s*,\s*|\n|\s+\/\s+/).map((item) => item.trim()).filter(Boolean);
  if (items.length < 2) return usage("`/pick pizza, sushi, tacos`");
  const chosen = items[Math.floor(Math.random() * items.length)];
  return `${bold(chosen)}\n\nout of ${items.length} option(s)`;
}

function pinCode(arg: string): string {
  const length = Math.min(12, Math.max(3, Number(arg.trim() || 6)));
  const digits = crypto.getRandomValues(new Uint32Array(length));
  return code([...digits].map((value) => String(value % 10)).join(""));
}

/* ---------- money and measures ---------- */

function percent(arg: string): string {
  const list = numbers(arg);
  if (list.length < 2) return usage("`/percent 15 of 200` or `/percent 20 25`");
  const [first, second] = list;
  if (/\b(of|dari)\b/i.test(arg)) {
    const value = (first / 100) * second;
    return `${bold(`${fmt(first)}% of ${fmt(second)} = ${fmt(value)}`)}`;
  }
  const change = ((second - first) / Math.abs(first || 1)) * 100;
  return `${bold(`${fmt(change)}% change`)}\n\n${fmt(first)} → ${fmt(second)}`;
}

function tipCalc(arg: string): string {
  const list = numbers(arg);
  if (!list.length) return usage("`/tip 250 18 4` — bill, percent, people");
  const bill = list[0];
  const pct = list[1] ?? 10;
  const people = Math.max(1, Math.trunc(list[2] ?? 1));
  const tip = (bill * pct) / 100;
  const totalBill = bill + tip;
  return code(
    [
      `bill      ${thousands(bill)}`,
      `tip ${fmt(pct)}%   ${thousands(tip)}`,
      `total     ${thousands(totalBill)}`,
      `per person ${thousands(totalBill / people)}  (${people} people)`,
    ].join("\n"),
  );
}

function loan(arg: string): string {
  const list = numbers(arg);
  if (list.length < 2) return usage("`/loan 250000000 12 5` — amount, rate, years (years default 5)");
  const principal = list[0];
  const annual = list[1];
  const years = list[2] ?? 5;
  const months = Math.max(1, Math.round(years * 12));
  const monthlyRate = annual / 100 / 12;
  const payment = monthlyRate
    ? (principal * monthlyRate) / (1 - (1 + monthlyRate) ** -months)
    : principal / months;
  const totalPaid = payment * months;
  return code(
    [
      `principal   ${thousands(principal)}`,
      `rate        ${fmt(annual)}% a year`,
      `term        ${fmt(years)} years (${months} months)`,
      `monthly     ${thousands(payment)}`,
      `total paid  ${thousands(totalPaid)}`,
      `interest    ${thousands(totalPaid - principal)}`,
    ].join("\n"),
  );
}

function bmi(arg: string): string {
  const list = numbers(arg);
  if (list.length < 2) return usage("`/bmi 70 172` — kilograms and centimetres");
  const weight = list[0];
  const centimetres = list[1];
  const metres = centimetres > 3 ? centimetres / 100 : centimetres;
  const value = weight / (metres * metres);
  const band =
    value < 18.5 ? "underweight" : value < 25 ? "healthy range" : value < 30 ? "overweight" : "obese";
  return `${bold(`BMI ${value.toFixed(1)}`)}\n\n${band}\n\n${weight} kg · ${centimetres > 3 ? centimetres : metres * 100} cm`;
}

function pace(arg: string): string {
  const list = numbers(arg);
  if (list.length < 2) return usage("`/pace 5 27` — kilometres and minutes");
  const km = list[0];
  const minutes = list[1];
  const secondsPerKm = (minutes * 60) / km;
  const speed = (km / minutes) * 60;
  const mm = Math.floor(secondsPerKm / 60);
  const ss = Math.round(secondsPerKm % 60).toString().padStart(2, "0");
  return code(`${mm}:${ss} per km\n${speed.toFixed(2)} km/h\n${km} km in ${minutes} min`);
}

function temperature(arg: string): string {
  const match = /(-?\d+(?:[.,]\d+)?)\s*(°?c|°?f|°?k)?/i.exec(arg);
  if (!match) return usage("`/temp 100C` or `/temp 212F`");
  const value = Number(match[1].replace(",", "."));
  const unit = (match[2] || "c").replace("°", "").toLowerCase();
  const celsius = unit === "f" ? ((value - 32) * 5) / 9 : unit === "k" ? value - 273.15 : value;
  return code(
    [
      `${fmt(celsius)} °C`,
      `${fmt((celsius * 9) / 5 + 32)} °F`,
      `${fmt(celsius + 273.15)} K`,
    ].join("\n"),
  );
}

const UNITS: Record<string, { family: string; toBase: number; name: string }> = {
  mm: { family: "length", toBase: 0.001, name: "millimetres" },
  cm: { family: "length", toBase: 0.01, name: "centimetres" },
  m: { family: "length", toBase: 1, name: "metres" },
  km: { family: "length", toBase: 1000, name: "kilometres" },
  in: { family: "length", toBase: 0.0254, name: "inches" },
  ft: { family: "length", toBase: 0.3048, name: "feet" },
  mi: { family: "length", toBase: 1609.344, name: "miles" },
  mg: { family: "weight", toBase: 0.001, name: "milligrams" },
  g: { family: "weight", toBase: 1, name: "grams" },
  kg: { family: "weight", toBase: 1000, name: "kilograms" },
  t: { family: "weight", toBase: 1e6, name: "tonnes" },
  oz: { family: "weight", toBase: 28.3495, name: "ounces" },
  lb: { family: "weight", toBase: 453.592, name: "pounds" },
  ml: { family: "volume", toBase: 0.001, name: "millilitres" },
  l: { family: "volume", toBase: 1, name: "litres" },
  gal: { family: "volume", toBase: 3.78541, name: "US gallons" },
};

function unit(arg: string): string {
  const match = /^\s*(-?\d+(?:[.,]\d+)?)\s*([a-z]+)\s*(?:->|to|ke|in)\s*([a-z]+)\s*$/i.exec(arg);
  if (!match) return usage("`/unit 5km->mi`");
  const value = Number(match[1].replace(",", "."));
  const from = UNITS[match[2].toLowerCase()];
  const to = UNITS[match[3].toLowerCase()];
  if (!from || !to) return `I know these units: ${Object.keys(UNITS).join(", ")}.`;
  if (from.family !== to.family) return `Those do not match — ${from.name} measure ${from.family}, ${to.name} measure ${to.family}.`;
  const out = (value * from.toBase) / to.toBase;
  return `${bold(`${fmt(value)} ${match[2]} = ${fmt(out)} ${match[3].toLowerCase()}`)}`;
}

function bytesTool(arg: string): string {
  const match = /^\s*(-?\d+(?:[.,]\d+)?)\s*(b|kb|mb|gb|tb|kib|mib|gib)?\s*$/i.exec(arg);
  if (!match) return usage("`/bytes 1536MB`");
  const value = Number(match[1].replace(",", "."));
  const unit = (match[2] || "mb").toLowerCase();
  const factor: Record<string, number> = { b: 1, kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12, kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3 };
  const bytes = value * (factor[unit] ?? 1);
  const rows = [
    `${fmt(bytes)} bytes`,
    `${fmt(bytes / 1024)} KiB`,
    `${fmt(bytes / 1024 ** 2)} MiB`,
    `${fmt(bytes / 1024 ** 3)} GiB`,
    `${fmt(bytes / 1e6)} MB (decimal)`,
    `${fmt(bytes / 1e9)} GB (decimal)`,
  ];
  return code(rows.join("\n"));
}

/* ---------- web and dev ---------- */

function ipCalc(arg: string): string {
  const match = /^\s*(\d{1,3}(?:\.\d{1,3}){3})(?:\/(\d{1,2}))?\s*$/.exec(arg);
  if (!match) return usage("`/ipcalc 192.168.1.10/24`");
  const octets = match[1].split(".").map(Number);
  if (octets.some((part) => part < 0 || part > 255)) return "That is not a valid IPv4 address.";
  const prefix = Math.min(32, Math.max(0, Number(match[2] ?? 24)));
  const toNumber = (parts: number[]): number => parts.reduce((total, part) => total * 256 + part, 0);
  const toIp = (value: number): string => [24, 16, 8, 0].map((shift) => Math.floor(value / 2 ** shift) % 256).join(".");
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  const ip = toNumber(octets) >>> 0;
  const network = (ip & mask) >>> 0;
  const broadcast = (network | (~mask >>> 0)) >>> 0;
  const hosts = prefix >= 31 ? 0 : 2 ** (32 - prefix) - 2;
  return code(
    [
      `address    ${match[1]}${match[2] ? `/${prefix}` : ""}`,
      `netmask    ${toIp(mask)}`,
      `network    ${toIp(network)}/${prefix}`,
      `broadcast  ${toIp(broadcast)}`,
      `first host ${toIp(network + 1)}`,
      `last host  ${toIp(broadcast - 1)}`,
      `hosts      ${hosts}`,
      `private    ${/^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(match[1]) ? "yes" : "no"}`,
    ].join("\n"),
  );
}

const PORTS: Record<number, string> = {
  20: "FTP data", 21: "FTP", 22: "SSH", 23: "Telnet", 25: "SMTP", 53: "DNS",
  67: "DHCP", 80: "HTTP", 110: "POP3", 123: "NTP", 143: "IMAP", 161: "SNMP",
  389: "LDAP", 443: "HTTPS", 445: "SMB", 465: "SMTPS", 587: "SMTP submission",
  631: "IPP printing", 993: "IMAPS", 995: "POP3S", 1433: "SQL Server",
  1521: "Oracle", 3000: "dev server", 3306: "MySQL", 3389: "RDP",
  5173: "Vite", 5432: "PostgreSQL", 6379: "Redis", 8080: "HTTP alt",
  8443: "HTTPS alt", 9200: "Elasticsearch", 27017: "MongoDB",
};

function portLookup(arg: string): string {
  const value = Number(arg.trim());
  if (!Number.isFinite(value)) return usage("`/port 443`");
  if (PORTS[value]) return `${bold(`port ${value}`)} — ${PORTS[value]}`;
  const matches = Object.entries(PORTS).filter(([, label]) => label.toLowerCase().includes(arg.trim().toLowerCase()));
  if (matches.length) return code(matches.map(([portNumber, label]) => `${portNumber.padStart(5)}  ${label}`).join("\n"));
  return `Nothing well known on port ${value} in this list.`;
}

const HTTP_CODES: Record<number, string> = {
  200: "OK", 201: "Created", 202: "Accepted", 204: "No content", 206: "Partial content",
  301: "Moved permanently", 302: "Found", 304: "Not modified", 307: "Temporary redirect",
  308: "Permanent redirect", 400: "Bad request", 401: "Unauthorized", 403: "Forbidden",
  404: "Not found", 405: "Method not allowed", 408: "Request timeout", 409: "Conflict",
  410: "Gone", 413: "Payload too large", 415: "Unsupported media type", 418: "I'm a teapot",
  422: "Unprocessable content", 429: "Too many requests", 451: "Unavailable for legal reasons",
  500: "Internal server error", 501: "Not implemented", 502: "Bad gateway",
  503: "Service unavailable", 504: "Gateway timeout",
};

function httpCode(arg: string): string {
  const value = Number(arg.trim());
  if (!Number.isFinite(value)) return usage("`/http 404`");
  const label = HTTP_CODES[value];
  if (!label) {
    const family =
      value < 200 ? "informational" : value < 300 ? "success" : value < 400 ? "redirect" : value < 500 ? "client error" : "server error";
    return `${bold(`${value}`)} — not a standard code, but that range is ${family}.`;
  }
  return `${bold(`${value} ${label}`)}`;
}

const MIME: Record<string, string> = {
  html: "text/html", css: "text/css", js: "text/javascript", mjs: "text/javascript",
  ts: "text/typescript", json: "application/json", xml: "application/xml", csv: "text/csv",
  txt: "text/plain", md: "text/markdown", pdf: "application/pdf", zip: "application/zip",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  svg: "image/svg+xml", ico: "image/x-icon", mp3: "audio/mpeg", wav: "audio/wav",
  mp4: "video/mp4", webm: "video/webm", woff: "font/woff", woff2: "font/woff2",
  ttf: "font/ttf", wasm: "application/wasm", gz: "application/gzip", exe: "application/vnd.microsoft.portable-executable",
};

function mimeType(arg: string): string {
  const ext = arg.trim().toLowerCase().replace(/^\./, "");
  if (!ext) return usage("`/mime webp`");
  if (MIME[ext]) return `${bold(`.${ext}`)} — ${code(MIME[ext]).replace(/`{3}/g, "")}`;
  const guess = Object.keys(MIME).filter((key) => key.startsWith(ext));
  if (guess.length) return code(guess.map((key) => `.${key}  ${MIME[key]}`).join("\n"));
  return `No MIME type on file for .${ext}.`;
}

function cronExplain(arg: string): string {
  const parts = arg.trim().split(/\s+/);
  if (parts.length !== 5) return usage("`/cron 0 9 * * 1-5` — five fields");
  const [minute, hour, dayOfMonth, month, dayOfWeek] = parts;
  const describeField = (value: string, unit: string): string => {
    if (value === "*") return `every ${unit}`;
    if (/^\*\/(\d+)$/.test(value)) return `every ${RegExp.$1} ${unit}s`;
    if (/^(\d+)-(\d+)$/.test(value)) return `${unit} ${value} of each`;
    return `${unit} ${value}`;
  };
  return code(
    [
      `minute     ${describeField(minute, "minute")}`,
      `hour       ${describeField(hour, "hour")}`,
      `day        ${describeField(dayOfMonth, "day")}`,
      `month      ${describeField(month, "month")}`,
      `weekday    ${dayOfWeek === "*" ? "every day" : `day ${dayOfWeek} (0 is Sunday)`}`,
      "",
      `runs at ${hour.includes("*") ? "every hour" : `${hour.padStart(2, "0")}`}:${minute.includes("*") ? "00" : minute.padStart(2, "0")} on ${dayOfWeek === "*" ? "every weekday" : `weekday ${dayOfWeek}`}`,
    ].join("\n"),
  );
}

function hexToRgb(hex: string): [number, number, number] | null {
  let value = hex.trim().replace(/^#/, "");
  if (value.length === 3) value = [...value].map((char) => char + char).join("");
  if (!/^[0-9a-f]{6}$/i.test(value)) return null;
  return [0, 2, 4].map((index) => parseInt(value.slice(index, index + 2), 16)) as [number, number, number];
}

function toHex(rgb: number[]): string {
  return `#${rgb.map((channel) => Math.max(0, Math.min(255, Math.round(channel))).toString(16).padStart(2, "0")).join("")}`;
}

function palette(arg: string): string {
  const rgb = hexToRgb(arg.trim().split(/\s+/)[0] ?? "");
  if (!rgb) return usage("`/palette #3d7bfd`");
  const mix = (toward: number, amount: number): string =>
    toHex(rgb.map((channel) => channel + (toward - channel) * amount));
  const rows = [
    `50% white  ${mix(255, 0.8)}`,
    `25% white  ${mix(255, 0.65)}`,
    `base       ${toHex(rgb)}`,
    `20% black  ${mix(0, 0.2)}`,
    `45% black  ${mix(0, 0.45)}`,
  ];
  return `${bold("Tints and shades")}\n\n${code(rows.join("\n"))}`;
}

function contrast(arg: string): string {
  const found = arg.match(/#[0-9a-f]{3,6}/gi) ?? [];
  if (found.length < 2) return usage("`/contrast #111111 #ffffff`");
  const luminance = (hex: string): number => {
    const rgb = hexToRgb(hex);
    if (!rgb) return 0;
    const [r, g, b] = rgb.map((channel) => {
      const value = channel / 255;
      return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [first = "#000000", second = "#ffffff"] = found;
  const a = luminance(first);
  const b = luminance(second);
  const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  const grade = ratio >= 7 ? "AAA" : ratio >= 4.5 ? "AA" : ratio >= 3 ? "AA large text only" : "fails AA";
  return `${bold(`${ratio.toFixed(2)}:1 — ${grade}`)}\n\n${first} on ${second}`;
}

function gradient(arg: string): string {
  const found = arg.match(/#[0-9a-f]{3,6}/gi) ?? [];
  if (found.length < 2) return usage("`/gradient #ff5f6d #ffc371`");
  const angle = Number(/(\d{1,3})\s*deg/.exec(arg)?.[1] ?? 135);
  return code(`background: linear-gradient(${angle}deg, ${found[0]}, ${found[1]});`);
}

/* ---------- time ---------- */

function nowText(): string {
  const now = new Date();
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "local";
  return code(
    [
      `local      ${now.toLocaleString()}`,
      `ISO        ${now.toISOString()}`,
      `unix       ${Math.floor(now.getTime() / 1000)}`,
      `timezone   ${zone}`,
      `weekday    ${now.toLocaleDateString(undefined, { weekday: "long" })}`,
      `week       ${isoWeek(now)} of ${now.getFullYear()}`,
    ].join("\n"),
  );
}

function isoWeek(date: Date): number {
  const copy = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = copy.getUTCDay() || 7;
  copy.setUTCDate(copy.getUTCDate() + 4 - day);
  const start = new Date(Date.UTC(copy.getUTCFullYear(), 0, 1));
  return Math.ceil(((copy.getTime() - start.getTime()) / 86_400_000 + 1) / 7);
}

function unixTime(arg: string): string {
  const body = arg.trim();
  if (!body) return usage("`/unix 1700000000` or `/unix 2026-11-22`");
  if (/^\d{9,13}$/.test(body.replace(/\s/g, ""))) {
    const value = Number(body);
    const date = new Date(value < 1e12 ? value * 1000 : value);
    return `${bold(date.toLocaleString())}\n\n${code(`ISO ${date.toISOString()}\nunix ${Math.floor(date.getTime() / 1000)}`)}`;
  }
  const parsed = new Date(body);
  if (Number.isNaN(parsed.getTime())) return "That is not a date or a unix stamp I can read.";
  return `${bold(parsed.toLocaleString())}\n\n${code(`unix ${Math.floor(parsed.getTime() / 1000)}`)}`;
}

function weekdayOf(arg: string): string {
  const date = new Date(arg.trim() || Date.now());
  if (Number.isNaN(date.getTime())) return usage("`/weekday 2026-11-22`");
  return `${bold(date.toLocaleDateString(undefined, { weekday: "long" }))}\n\n${date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "long",
    year: "numeric",
  })} · ISO week ${isoWeek(date)}`;
}

function ageFrom(arg: string): string {
  const born = new Date(arg.trim());
  if (Number.isNaN(born.getTime())) return usage("`/age 1999-08-17`");
  const now = new Date();
  let years = now.getFullYear() - born.getFullYear();
  let months = now.getMonth() - born.getMonth();
  let days = now.getDate() - born.getDate();
  if (days < 0) {
    months -= 1;
    days += new Date(now.getFullYear(), now.getMonth(), 0).getDate();
  }
  if (months < 0) {
    years -= 1;
    months += 12;
  }
  const totalDays = Math.floor((now.getTime() - born.getTime()) / 86_400_000);
  const next = new Date(now.getFullYear(), born.getMonth(), born.getDate());
  if (next.getTime() < now.getTime()) next.setFullYear(next.getFullYear() + 1);
  const until = Math.ceil((next.getTime() - now.getTime()) / 86_400_000);
  return code(
    [
      `${years} years, ${months} months, ${days} days`,
      `${thousands(totalDays)} days lived`,
      `next birthday in ${until} day(s)`,
    ].join("\n"),
  );
}

function daysBetween(arg: string): string {
  const dates = arg.split(/\s*(?:,|—|–|->|to|sampai)\s*/i).filter(Boolean);
  const parse = (text: string): Date | null => {
    const date = new Date(text.trim());
    return Number.isNaN(date.getTime()) ? null : date;
  };
  const first = parse(dates[0] ?? "");
  const second = dates[1] ? parse(dates[1]) : new Date();
  if (!first || !second) return usage("`/days 2026-01-01 2026-12-25`");
  const diff = Math.round((second.getTime() - first.getTime()) / 86_400_000);
  return code(
    [
      `${Math.abs(diff)} day(s)`,
      `${Math.floor(Math.abs(diff) / 7)} weeks and ${Math.abs(diff) % 7} days`,
      `${Math.abs(diff) / 30.44 >= 1 ? `${(Math.abs(diff) / 30.44).toFixed(1)} months` : ""}`,
      `${diff < 0 ? "past" : "ahead"}`,
    ].filter(Boolean).join("\n"),
  );
}

function countdown(arg: string): string {
  const target = new Date(arg.trim());
  if (Number.isNaN(target.getTime())) return usage("`/countdown 2026-12-25`");
  const ms = target.getTime() - Date.now();
  const total = Math.abs(Math.floor(ms / 1000));
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  return `${bold(`${ms < 0 ? "since" : "until"} ${target.toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })}`)}\n\n${code(
    `${days} days ${hours} hours ${minutes} minutes ${ms < 0 ? "ago" : "to go"}`,
  )}`;
}

function duration(arg: string): string {
  const value = Number(arg.replace(/[_,\s]/g, ""));
  if (!Number.isFinite(value)) return usage("`/duration 9375` (seconds)");
  const total = Math.max(0, Math.round(value));
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const parts = [days ? `${days}d` : "", hours ? `${hours}h` : "", minutes ? `${minutes}m` : "", `${seconds}s`].filter(Boolean);
  return `${bold(parts.join(" "))}\n\n${code(`${total} seconds\n${(total / 3600).toFixed(2)} hours\n${(total / 60).toFixed(1)} minutes`)}`;
}

function timezone(arg: string): string {
  const zone = arg.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone;
  try {
    const stamp = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      dateStyle: "full",
      timeStyle: "short",
    }).format(new Date());
    return `${bold(zone)}\n\n${stamp}`;
  } catch {
    return `I do not know the time zone “${zone}”. Try \`/tz Asia/Jakarta\`.`;
  }
}

/* ---------- the toolbox ---------- */

const TOOLS: Record<string, (arg: string) => string> = {
  upper: (arg) => textCase(arg, "upper"),
  lower: (arg) => textCase(arg, "lower"),
  title: (arg) => textCase(arg, "title"),
  sentence: (arg) => textCase(arg, "sentence"),
  camel: (arg) => identifier(arg, "camel"),
  snake: (arg) => identifier(arg, "snake"),
  slug: slugify,
  reverse: (arg) => (arg.trim() ? code([...arg].reverse().join("")) : usage("`/reverse hello`")),
  "reverse-words": (arg) =>
    arg.trim() ? code(arg.trim().split(/\s+/).reverse().join(" ")) : usage("`/reverse-words one two three`"),
  sort: sortLines,
  dedupe,
  shuffle,
  trim: trimText,
  wrap,
  join: joinLines,
  split: splitText,
  replace: replaceText,
  count: countText,
  truncate,
  striphtml: stripHtml,
  extract,
  freq: frequency,
  lorem,
  mdtable: markdownTable,
  csv: csvToJson,
  "json-csv": jsonToCsv,
  query: queryString,
  urlparse: urlParts,
  jwt,
  regex: regexTest,
  diff: lineDiff,
  bin: (arg) => radix(arg, 2, "bin"),
  hex: (arg) => radix(arg, 16, "hex"),
  oct: (arg) => radix(arg, 8, "oct"),
  base: baseConvert,
  roman,
  words: numberWords,
  stats: describe,
  sum: total,
  avg: average,
  median: medianOf,
  prime,
  gcd,
  fib: fibonacci,
  fact: factorial,
  random: randomNumber,
  dice,
  coin,
  pick: pickOne,
  pin: pinCode,
  percent,
  tip: tipCalc,
  loan,
  bmi,
  pace,
  temp: temperature,
  unit,
  bytes: bytesTool,
  ipcalc: ipCalc,
  port: portLookup,
  http: httpCode,
  mime: mimeType,
  cron: cronExplain,
  palette,
  contrast,
  gradient,
  now: nowText,
  unix: unixTime,
  weekday: weekdayOf,
  age: ageFrom,
  days: daysBetween,
  countdown,
  duration,
  tz: timezone,
};

/** Runs one local tool; null when the command is not one of ours. */
export function runLocalTool(cmd: string, arg: string): string | null {
  const name = cmd.replace(/^\//, "").toLowerCase();
  const tool = TOOLS[name];
  return tool ? tool(arg) : null;
}

export const LOCAL_TOOL_NAMES = Object.keys(TOOLS);
