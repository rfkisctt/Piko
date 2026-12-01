/* Local answers for Ask Piko.
   Two things never need a model, so they answer in the same frame the user
   presses Enter:
   - arithmetic / a trailing "=" — a tiny parser, no eval, works offline;
   - currency ("100 usd to idr") — one rate table per day, cached in
     localStorage so the conversion still works with the Wi-Fi off. */

const RATES_KEY = "piko:fx:rates";
const RATES_TTL = 24 * 60 * 60 * 1000;
const RATES_URL = "https://open.er-api.com/v6/latest/USD";

export type LocalResult = {
  kind: "math" | "fx";
  /** Markdown, because the transcript renders answers as markdown. */
  text: string;
};

type RateCache = { at: number; stamp: number; rates: Record<string, number> };

const SYMBOL_CODES: Record<string, string> = {
  $: "USD",
  us$: "USD",
  "€": "EUR",
  "£": "GBP",
  "¥": "JPY",
  "₹": "INR",
  "₩": "KRW",
  "₽": "RUB",
  "₺": "TRY",
  "₱": "PHP",
  "₫": "VND",
  "฿": "THB",
  "₪": "ILS",
  "₴": "UAH",
  "r$": "BRL",
  "a$": "AUD",
  "c$": "CAD",
  "s$": "SGD",
  "hk$": "HKD",
  rp: "IDR",
  rm: "MYR",
  zł: "PLN",
  "chf": "CHF",
};

const WORD_CODES: Record<string, string> = {
  usd: "USD",
  dollar: "USD",
  dollars: "USD",
  bucks: "USD",
  idr: "IDR",
  rupiah: "IDR",
  perak: "IDR",
  eur: "EUR",
  euro: "EUR",
  gbp: "GBP",
  pound: "GBP",
  sterling: "GBP",
  jpy: "JPY",
  yen: "JPY",
  sgd: "SGD",
  myr: "MYR",
  ringgit: "MYR",
  inr: "INR",
  rupee: "INR",
  cny: "CNY",
  yuan: "CNY",
  rmb: "CNY",
  krw: "KRW",
  won: "KRW",
  aud: "AUD",
  cad: "CAD",
  chf: "CHF",
  hkd: "HKD",
  thb: "THB",
  baht: "THB",
  php: "PHP",
  peso: "PHP",
  vnd: "VND",
  dong: "VND",
  brl: "BRL",
  real: "BRL",
  rub: "RUB",
  try: "TRY",
  lira: "TRY",
  pln: "PLN",
  egp: "EGP",
  sar: "SAR",
  aed: "AED",
  nzd: "NZD",
  sek: "SEK",
  nok: "NOK",
  dkk: "DKK",
  zar: "ZAR",
  mxn: "MXN",
};

const DISPLAY: Record<string, { symbol: string; decimals: number }> = {
  USD: { symbol: "$", decimals: 2 },
  EUR: { symbol: "€", decimals: 2 },
  GBP: { symbol: "£", decimals: 2 },
  JPY: { symbol: "¥", decimals: 0 },
  IDR: { symbol: "Rp ", decimals: 0 },
  INR: { symbol: "₹", decimals: 2 },
  KRW: { symbol: "₩", decimals: 0 },
  CNY: { symbol: "¥", decimals: 2 },
  SGD: { symbol: "S$", decimals: 2 },
  MYR: { symbol: "RM ", decimals: 2 },
  THB: { symbol: "฿", decimals: 2 },
  PHP: { symbol: "₱", decimals: 2 },
  VND: { symbol: "₫", decimals: 0 },
  BRL: { symbol: "R$ ", decimals: 2 },
  RUB: { symbol: "₽", decimals: 2 },
  TRY: { symbol: "₺", decimals: 2 },
  AUD: { symbol: "A$ ", decimals: 2 },
  CAD: { symbol: "C$ ", decimals: 2 },
  CHK: { symbol: "CHF ", decimals: 2 },
  HKD: { symbol: "HK$ ", decimals: 2 },
  PLN: { symbol: "zł ", decimals: 2 },
};

/* ---------- numbers ---------- */

/* "1.234,56" is one thousand two hundred thirty four; "1,234.56" is the same
   number written the other way round. Indonesian input wins when it is
   ambiguous, because that is who is typing. */
function normalizeNumbers(input: string): string {
  return input.replace(/\d[\d.,]*/g, (raw) => {
    const tidy = raw.replace(/[.,]+$/, "");
    if (tidy.includes(",") && tidy.includes(".")) {
      const lastComma = tidy.lastIndexOf(",");
      const lastDot = tidy.lastIndexOf(".");
      if (lastComma > lastDot) return tidy.replace(/\./g, "").replace(",", ".");
      return tidy.replace(/,/g, "");
    }
    if (tidy.includes(",")) {
      const tail = tidy.slice(tidy.lastIndexOf(",") + 1);
      if (tail.length === 3 && tidy.split(",").length === 2) return tidy.replace(",", "");
      return tidy.replace(/,/g, ".");
    }
    return tidy;
  });
}

export function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return "∞";
  const abs = Math.abs(value);
  if (abs !== 0 && (abs < 1e-6 || abs >= 1e15)) return value.toExponential(4);
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 6 }).format(value);
}

/* ---------- expression parser ---------- */

type Token = { kind: "num"; value: number } | { kind: "op"; value: string } | { kind: "name"; value: string };

const FUNCTIONS: Record<string, (n: number) => number> = {
  sqrt: Math.sqrt,
  cbrt: Math.cbrt,
  abs: Math.abs,
  round: Math.round,
  floor: Math.floor,
  ceil: Math.ceil,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  log: Math.log10,
  ln: Math.log,
  exp: Math.exp,
};

const CONSTANTS: Record<string, number> = { pi: Math.PI, e: Math.E };

function tokenize(input: string): Token[] | null {
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (ch === " ") {
      i += 1;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      const match = /^[0-9]*\.?[0-9]*/.exec(input.slice(i));
      const raw = match?.[0] ?? "";
      const value = Number(raw);
      if (!raw || Number.isNaN(value)) return null;
      tokens.push({ kind: "num", value });
      i += raw.length;
      continue;
    }
    if (/[a-zA-Z]/.test(ch)) {
      const raw = /^[a-zA-Z]+/.exec(input.slice(i))?.[0] ?? "";
      tokens.push({ kind: "name", value: raw.toLowerCase() });
      i += raw.length;
      continue;
    }
    if ("+-*/^%()".includes(ch)) {
      tokens.push({ kind: "op", value: ch });
      i += 1;
      continue;
    }
    return null;
  }
  return tokens;
}

function parse(tokens: Token[]): number | null {
  let at = 0;
  const peek = (): Token | undefined => tokens[at];

  const primary = (): number | null => {
    const token = peek();
    if (!token) return null;
    if (token.kind === "num") {
      at += 1;
      return token.value;
    }
    if (token.kind === "name") {
      at += 1;
      const constant = CONSTANTS[token.value];
      if (constant !== undefined) return constant;
      const fn = FUNCTIONS[token.value];
      if (!fn) return null;
      // Allow both sqrt 9 and sqrt(9).
      const inner = peek()?.kind === "op" && peek()?.value === "(" ? power() : unary();
      return inner === null ? null : fn(inner);
    }
    if (token.kind === "op" && token.value === "(") {
      at += 1;
      const value = expression();
      if (peek()?.kind === "op" && peek()?.value === ")") at += 1;
      return value;
    }
    return null;
  };

  const unary = (): number | null => {
    const token = peek();
    if (token?.kind === "op" && (token.value === "-" || token.value === "+")) {
      at += 1;
      const value = unary();
      if (value === null) return null;
      return token.value === "-" ? -value : value;
    }
    return primary();
  };

  const power = (): number | null => {
    const base = unary();
    if (base === null) return null;
    const token = peek();
    if (token?.kind === "op" && token.value === "^") {
      at += 1;
      const exponent = power();
      return exponent === null ? null : Math.pow(base, exponent);
    }
    return base;
  };

  const term = (): number | null => {
    let value = power();
    if (value === null) return null;
    for (;;) {
      const token = peek();
      if (token?.kind !== "op" || !"*/%".includes(token.value)) return value;
      at += 1;
      const right = power();
      if (right === null) return null;
      if (token.value === "*") value *= right;
      else if (token.value === "/") value /= right;
      else value %= right;
    }
  };

  const expression = (): number | null => {
    let value = term();
    if (value === null) return null;
    for (;;) {
      const token = peek();
      if (token?.kind !== "op" || (token.value !== "+" && token.value !== "-")) return value;
      at += 1;
      const right = term();
      if (right === null) return null;
      value = token.value === "+" ? value + right : value - right;
    }
  };

  const result = expression();
  if (result === null || at !== tokens.length || !Number.isFinite(result)) return null;
  return result;
}

export function evaluateExpression(raw: string): number | null {
  let input = normalizeNumbers(
    raw
      .replace(/[×xX](?=\s*\d)/g, "*")
      .replace(/÷/g, "/")
      .replace(/[−–]/g, "-")
      .replace(/π/g, "pi")
      .replace(/\bof\b/gi, "*")
      .replace(/%\s*\*/g, "*0.01*"),
  );
  // A percent sign only means "of a hundred" when nothing numeric follows it;
  // "100%5" stays a modulo.
  input = input.replace(/(\d+(?:\.\d+)?)\s*%(?![0-9(])/g, "($1*0.01)");
  const tokens = tokenize(input);
  if (!tokens || !tokens.some((token) => token.kind === "num")) return null;
  // A lone number is not a question worth answering.
  if (!tokens.some((token) => token.kind === "op" || token.kind === "name")) return null;
  return parse(tokens);
}

/* ---------- currency ---------- */

function currencyCode(raw: string | undefined): string | null {
  if (!raw) return null;
  const key = raw.trim().toLowerCase();
  const bySymbol = SYMBOL_CODES[key];
  if (bySymbol) return bySymbol;
  const byWord = WORD_CODES[key];
  if (byWord) return byWord;
  if (/^[a-z]{3}$/.test(key)) return key.toUpperCase();
  return null;
}

function readCache(): RateCache | null {
  try {
    const raw = window.localStorage.getItem(RATES_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as RateCache;
    if (!parsed?.rates?.USD) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function rateTable(): Promise<{ cache: RateCache; stale: boolean } | null> {
  const cached = readCache();
  if (cached && Date.now() - cached.at < RATES_TTL) return { cache: cached, stale: false };
  try {
    const response = await fetch(RATES_URL, { cache: "no-store" });
    if (!response.ok) throw new Error(String(response.status));
    const payload = (await response.json()) as {
      rates?: Record<string, number>;
      time_last_update_unix?: number;
    };
    if (!payload.rates?.USD) throw new Error("no rates");
    const fresh: RateCache = {
      at: Date.now(),
      stamp: (payload.time_last_update_unix ?? Math.round(Date.now() / 1000)) * 1000,
      rates: payload.rates,
    };
    try {
      window.localStorage.setItem(RATES_KEY, JSON.stringify(fresh));
    } catch {
      /* storage full — the fetch result is still usable this session */
    }
    return { cache: fresh, stale: false };
  } catch {
    // Offline: yesterday's table is far better than an error.
    if (cached) return { cache: cached, stale: true };
    return null;
  }
}

function money(amount: number, code: string): string {
  const meta = DISPLAY[code] ?? { symbol: `${code} `, decimals: 2 };
  const digits = Math.abs(amount) >= 1000 ? Math.max(meta.decimals - 2, 0) : meta.decimals;
  const body = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: digits,
  }).format(amount);
  return `${meta.symbol}${body}`;
}

function dayStamp(ms: number): string {
  return new Date(ms).toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric" });
}

type FxRequest = { amount: number; from: string; to: string };

function parseFx(query: string): FxRequest | null {
  // "100usd to idr", "$100 → idr", "usd to idr" all reduce
  // to the same shape: <amount?> <code> to <code>.
  const parts = query
    .replace(/[=?]+$/g, "")
    .replace(/^(convert|berapa|brp|hitung)\s+/i, "")
    .replace(/(?:->|→|=>|\binto\b|\bke\b|\bin\b|\bjadi\b|\bmenjadi\b|:)/gi, " to ")
    .replace(/(\d)\s*([^\s\d.,])/g, "$1 $2")
    .replace(/([^\s\d.,])\s*(\d)/g, "$1 $2")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const at = parts.findIndex((part) => part.toLowerCase() === "to");
  if (at < 1 || at >= parts.length - 1) return null;
  const left = parts.slice(0, at);
  const targetRaw = parts.slice(at + 1).join("");
  const numeric = left.find((part) => /^-?\d/.test(part));
  const coded = left.find((part) => !/^-?\d/.test(part));
  if (numeric && left.length > 2) return null;
  const amount = numeric ? Number(normalizeNumbers(numeric)) : 1;
  // No source currency written means the number is dollars, the usual way a
  // price is typed ("100 to idr").
  const from = currencyCode(coded ?? "usd");
  const to = currencyCode(targetRaw);
  if (!Number.isFinite(amount) || !from || !to) return null;
  return { amount, from, to };
}

/* ---------- entry point ---------- */

export async function localAnswer(query: string): Promise<LocalResult | null> {
  const q = query.trim();
  if (!q || q.length > 140) return null;

  const fx = parseFx(q);
  if (fx) {
    const table = await rateTable();
    if (!table) {
      return {
        kind: "fx",
        text: `⚠️ Exchange rates are not available offline. One internet connection is needed to download daily rates.`,
      };
    }
    const { rates } = table.cache;
    const fromRate = rates[fx.from];
    const toRate = rates[fx.to];
    if (!fromRate || !toRate) {
      return {
        kind: "fx",
        text: `⚠️ ${fromRate ? fx.to : fx.from} is not in today's rate table.`,
      };
    }
    const converted = (fx.amount / fromRate) * toRate;
    const unit = (1 / fromRate) * toRate;
    const note = table.stale
      ? `rates cached ${dayStamp(table.cache.stamp)} — connect to the internet to refresh`
      : `kurs ${dayStamp(table.cache.stamp)} · 1 ${fx.from} = ${money(unit, fx.to)}`;
    return {
      kind: "fx",
      text: `**${money(fx.amount, fx.from)} = ${money(converted, fx.to)}**\n\n_${note}_`,
    };
  }

  // Everything that looks like a sum, with or without the trailing "=".
  const body = q.replace(/[=\s]+$/, "");
  if (!body || !/\d/.test(body) || !/[+\-*/^%]|\b(sqrt|abs|round|floor|ceil|sin|cos|tan|log|ln|exp)\b|pi\b/i.test(body)) {
    return null;
  }
  const value = evaluateExpression(body);
  if (value === null) return null;
  return { kind: "math", text: `**${body.trim()} = ${formatNumber(value)}**` };
}
