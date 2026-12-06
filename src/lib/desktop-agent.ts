// Pure rules for the desktop agent: when a prompt is a desktop task, which
// actions need a confirmation, how to spot a loop, and how to turn element
// bounds into the normalised points the cursor and mini-map draw with.
//
// Kept free of DOM and Tauri calls so the rules can be tested with node:test.

export type DesktopActionLike = {
  type?: string;
  ref?: string;
  name?: string;
  text?: string;
  key?: string;
  direction?: string;
  amount?: number;
  ms?: number;
  app?: string;
  url?: string;
};

type MonitorRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

const STRONG_VERBS =
  /^(buka|bukain|jalankan|klik|ketik|tulis|tekan|pencet|gulir|scroll|geser|seret|tarik|simpan|unduh|download|install|navigasi|kunjungi|browse|open|launch|run|start|click|double-click|right-click|type|press|hit|scroll|drag|save|navigate|visit|login|sign in|isi|fill|submit|kirim|send|unggah|upload|publish|posting|bagikan|share|tutup|close|minimize|maximize|restart|refresh|reload|zoom|salin|copy|paste|tempel|fokus|focus)\b/i;

const WEAK_VERBS =
  /\b(cari|telusuri|pilih|centang|hapus|ganti|pindah|buka|open|search|find|select|check|delete|remove|move)\b/i;

const DESKTOP_NOUNS =
  /\b(desktop|layar|screen|window|jendela|aplikasi|app|notepad|chrome|firefox|edge|browser|excel|word|powerpoint|vscode|visual studio code|spotify|calculator|kalkulator|settings|pengaturan|file explorer|explorer|task manager|terminal|cmd|powershell|website|situs|halaman|tab|url|youtube|google|instagram|whatsapp|telegram|discord|gmail|email|toko|shop|checkout|form|kolom|field|tombol|button|menu|folder|file|berkas|clipboard|address bar|search bar|kotak pencarian)\b/i;

const QUESTION_START =
  /^(apa|apakah|bagaimana|gimana|kenapa|mengapa|siapa|kapan|di ?mana|berapa|bisakah|dapatkah|jelaskan|terangkan|what|why|how|who|when|where|which|is|are|does|do|can|could|should|would|explain|tell me|describe)\b/i;

const TUTORIAL_WORDS =
  /\b(cara|tutorial|langkah|langkah-langkah|contoh|arti|penjelasan|jelaskan|kode|script|fungsi|function|difference|perbedaan|maksud|definition|meaning)\b/i;

function normalise(prompt: string): string {
  return String(prompt || "")
    .replace(/\s+/g, " ")
    .trim();
}

export function looksLikeDesktopTask(prompt: string): boolean {
  const text = normalise(prompt);
  if (!text) return false;
  if (text.length > 1200) return false;

  if (/^\/do\b/i.test(text)) return true;
  if (text.startsWith("/")) return false;

  if (QUESTION_START.test(text) && !/^\/do\b/i.test(text)) return false;

  if (/\bhttps?:\/\/\S+/i.test(text)) return true;
  if (/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(text)) return true;

  const startsStrong = STRONG_VERBS.test(text);
  const afterPolite = text.replace(
    /^(tolong|coba|bisa|bisakah|please|kindly|piko|hey piko|hai piko)\s+/i,
    "",
  );
  const politeStrong = STRONG_VERBS.test(afterPolite);
  const hasNoun = DESKTOP_NOUNS.test(text);

  if (!startsStrong && !politeStrong && !hasNoun) {
    return false;
  }

  if (TUTORIAL_WORDS.test(text) && !startsStrong && !politeStrong) return false;

  if (politeStrong) return true;
  if (startsStrong) return true;

  return hasNoun && WEAK_VERBS.test(text);
}

export function desktopTaskText(prompt: string): string {
  return normalise(prompt).replace(/^\/do\s*/i, "");
}

export function guideContract(raw: string, limit = 2400): string {
  const text = String(raw || "").replace(/\r\n?/g, "\n");
  if (!text.trim()) return "";
  const sections = new Set(["refs", "delivery and retry"]);
  const lines: string[] = [];
  let section = "";
  let chars = 0;
  for (const line of text.split("\n")) {
    const heading = line.match(/^##\s+(.+)$/);
    if (heading) {
      section = heading[1].trim().toLowerCase();
      continue;
    }
    if (!sections.has(section)) continue;
    if (!/^\s*-\s+/.test(line)) continue;
    const bullet = line
      .replace(/^\s*-\s+/, "")
      .replace(/`|\*\*/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!bullet) continue;
    if (chars + bullet.length > limit) break;
    lines.push(`- ${bullet}`);
    chars += bullet.length + 3;
  }
  return lines.join("\n");
}

const MONEY =
  /\b(bayar|pembayaran|payment|checkout|check out|transfer|kirim uang|top ?up|topup|beli|purchase|order|pesan sekarang|subscribe|langganan|donate|donasi|saldo|wallet|dompet digital|qris|virtual account|kartu kredit|credit card|debit card|paypal|stripe)\b/i;

const DESTRUCTIVE =
  /\b(hapus|menghapus|delete|remove|uninstall|uninstal|format|wipe|factory reset|reset pabrik|trash|recycle bin|tempat sampah|timpa|overwrite|replace file|rename|ganti nama)\b/i;

const SEND =
  /\b(kirim|mengirim|send|submit|upload|unggah|publish|posting|post|share|bagikan|tweet|comment|komentar|reply|balas|kirim pesan|send message|invite|undang)\b/i;

const SECRET =
  /\b(password|kata sandi|sandi|otp|2fa|two-factor|verification code|kode verifikasi|passcode|seed phrase|recovery phrase|api key|access token|pin)\b/i;

const SYSTEM =
  /\b(regedit|registry|diskpart|format c|cmd|command prompt|powershell|terminal|task manager|taskmgr|gpedit|services\.msc|control panel|system settings|pengaturan sistem|win\+r|alt\+f4|ctrl\+shift\+esc)\b/i;

type SensitiveReason =
  | "money"
  | "destructive"
  | "send"
  | "secret"
  | "system";

type SensitiveContext = {
  task?: string;
  app?: string;
  url?: string;
};

const REASON_TEXT: Record<SensitiveReason, string> = {
  money: "This touches a payment, checkout or money transfer.",
  destructive: "This deletes or overwrites something permanently.",
  send: "This sends, publishes or uploads data.",
  secret: "This enters a password, PIN or verification code.",
  system: "This opens a system tool with broad access.",
};

export function sensitiveReason(
  action: DesktopActionLike,
  context: SensitiveContext = {},
): SensitiveReason | null {
  const type = String(action.type || "").toLowerCase();
  const parts = [
    action.name,
    action.text,
    action.key,
    action.app,
    action.url,
    type === "launch" ? action.app : "",
    context.app,
    context.url,
    context.task,
  ]
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (!parts) return null;

  if (SECRET.test(parts)) return "secret";
  if (MONEY.test(parts)) return "money";
  if (SYSTEM.test(parts)) return "system";
  if (DESTRUCTIVE.test(parts)) return "destructive";
  if (SEND.test(parts)) return "send";
  return null;
}

export function sensitiveText(reason: SensitiveReason): string {
  return REASON_TEXT[reason];
}

export function actionSignature(action: DesktopActionLike): string {
  const type = String(action.type || "").toLowerCase();
  const target = String(
    action.name || action.text || action.key || action.app || action.url || action.ref || "",
  )
    .trim()
    .toLowerCase()
    .slice(0, 80);
  return `${type}|${target}`;
}

type LoopVerdict = { stop: boolean; correction?: string };

export function treeHash(text: string): string {
  let hash = 0x811c9dc5;
  const value = String(text || "");
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

export class AgentLoopGuard {
  private readonly maxSteps: number;
  private readonly maxRepeat: number;
  private steps = 0;
  private lastSignature = "";
  private sameSignature = 0;
  private lastTree = "";
  private sameTree = 0;
  private waitStreak = 0;

  constructor(maxSteps = 20, maxRepeat = 3) {
    this.maxSteps = Math.max(1, maxSteps);
    this.maxRepeat = Math.max(2, maxRepeat);
  }

  beginStep(): boolean {
    this.steps += 1;
    return this.steps <= this.maxSteps;
  }

  get step(): number {
    return this.steps;
  }

  get max(): number {
    return this.maxSteps;
  }

  observe(hash: string): LoopVerdict {
    if (hash && hash === this.lastTree) {
      this.sameTree += 1;
    } else {
      this.sameTree = 0;
      this.lastTree = hash;
    }
    if (this.sameTree >= this.maxRepeat) {
      return {
        stop: true,
        correction:
          "Piko stopped because the screen did not change across three reads, so repeating the same move would not help.",
      };
    }
    return { stop: false };
  }

  act(action: DesktopActionLike): LoopVerdict {
    const type = String(action.type || "").toLowerCase();
    this.waitStreak = type === "wait" ? this.waitStreak + 1 : 0;
    if (this.waitStreak >= this.maxRepeat) {
      return {
        stop: true,
        correction:
          "Piko stopped because three waits in a row did not change anything.",
      };
    }

    const signature = actionSignature(action);
    if (signature === this.lastSignature) {
      this.sameSignature += 1;
    } else {
      this.sameSignature = 0;
      this.lastSignature = signature;
    }
    if (this.sameSignature >= this.maxRepeat - 1) {
      return {
        stop: true,
        correction:
          "Piko stopped because the same action already failed twice and repeating it would not help.",
      };
    }
    if (this.sameSignature >= 1) {
      return {
        stop: false,
        correction:
          "That is the second time for this exact action. Verify the screen and choose a different move, or finish.",
      };
    }
    return { stop: false };
  }
}

type BoundsNode = {
  ref_id?: string;
  name?: string;
  role?: string;
  bounds?: { x?: number; y?: number; width?: number; height?: number };
  children?: BoundsNode[];
};

export type RefPoint = { nx: number; ny: number; label: string };

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

export function refPointsFromTree(
  tree: unknown,
  monitor: MonitorRect | null,
): Record<string, RefPoint> {
  const points: Record<string, RefPoint> = {};
  if (!monitor || monitor.width <= 0 || monitor.height <= 0) return points;
  const walk = (node: BoundsNode | null | undefined): void => {
    if (!node || typeof node !== "object") return;
    const bounds = node.bounds;
    if (node.ref_id && bounds) {
      const x = Number(bounds.x);
      const y = Number(bounds.y);
      const width = Number(bounds.width);
      const height = Number(bounds.height);
      if ([x, y, width, height].every((value) => Number.isFinite(value)) && width > 0 && height > 0) {
        points[node.ref_id] = {
          nx: clamp01((x + width / 2 - monitor.x) / monitor.width),
          ny: clamp01((y + height / 2 - monitor.y) / monitor.height),
          label: String(node.name || node.role || "").replace(/\s+/g, " ").slice(0, 60),
        };
      }
    }
    for (const child of node.children || []) walk(child);
  };
  walk(tree as BoundsNode);
  return points;
}
