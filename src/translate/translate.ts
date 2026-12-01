import TRANSLATE_PROMPT from "../../system_prompts/context/translate.md?raw";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { normalizeProviderId, providerLabel } from "../lib/ai-providers";
import { LANGS, detectLanguage, labelOf } from "../lib/lang";
import { readPrefs } from "../lib/prefs";
import "./translate.css";

const isTauri = "__TAURI_INTERNALS__" in window;

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as unknown as T;
}

const srcText = el<HTMLTextAreaElement>("src-text");
const outPane = el<HTMLElement>("out-text").parentElement as HTMLElement;
const outText = el<HTMLDivElement>("out-text");
const srcCount = el<HTMLSpanElement>("src-count");
const srcPill = el<HTMLDivElement>("src-pill");
const srcLabel = el<HTMLSpanElement>("src-label");
const tgtLabel = el<HTMLSpanElement>("tgt-label");
const copyBtn = el<HTMLButtonElement>("copy");
const statusEl = el<HTMLSpanElement>("status");
const closeBtn = el<HTMLButtonElement>("close");

const LIMIT = 800;
const TARGETS = LANGS.filter((lang) => lang.code !== "auto");

let sourceMode = "auto";
let targetCode = "id";
let detected = "en";
let requestSeq = 0;
let autoTimer = 0;

/* ---------- language pills ---------- */

function paintLanguages(): void {
  const auto = sourceMode === "auto";
  srcPill.classList.toggle("is-auto", auto);
  srcLabel.textContent = auto ? `Detect language · ${labelOf(detected)}` : labelOf(sourceMode);
  tgtLabel.textContent = labelOf(targetCode);
}

function cycleSource(direction: number): void {
  const codes = ["auto", ...TARGETS.map((lang) => lang.code)];
  const at = Math.max(0, codes.indexOf(sourceMode));
  sourceMode = codes[(at + direction + codes.length) % codes.length];
  paintLanguages();
}

function cycleTarget(direction: number): void {
  const at = Math.max(0, TARGETS.findIndex((lang) => lang.code === targetCode));
  const next = (step: number): string =>
    TARGETS[(at + direction * step + TARGETS.length * step) % TARGETS.length].code;
  let candidate = next(1);
  // Skipping the language that was just detected keeps "auto → same" from
  // ever being the state the user lands on.
  if (sourceMode === "auto" && candidate === detected) candidate = next(2);
  targetCode = candidate;
  paintLanguages();
  scheduleTranslate(120);
}

function swapLanguages(): void {
  const from = sourceMode === "auto" ? detected : sourceMode;
  // Swapping puts the current source on the right and hands the old target to
  // the left pane; an auto source becomes explicit, since "auto → auto" says
  // nothing.
  if (from === targetCode) {
    sourceMode = from;
    targetCode = from === "id" ? "en" : "id";
  } else {
    sourceMode = targetCode;
    targetCode = from;
  }
  paintLanguages();
  requestTranslate();
}

/* ---------- text state ---------- */

function updateDetected(): void {
  const text = srcText.value;
  detected = text.trim() ? detectLanguage(text).code : "en";
  // Never translate a language into itself: mirror what translate apps do.
  if (sourceMode === "auto" && detected === targetCode) {
    targetCode = detected === "id" ? "en" : "id";
  }
  paintLanguages();
}

function setSource(text: string): void {
  srcText.value = text.slice(0, LIMIT);
  updateCount();
  updateDetected();
  srcText.focus();
  srcText.setSelectionRange(srcText.value.length, srcText.value.length);
  scheduleTranslate(260);
}

function updateCount(): void {
  srcCount.textContent = `${srcText.value.length}/${LIMIT}`;
}

function setStatus(text: string): void {
  statusEl.textContent = text;
}

function setOutput(text: string, error = false): void {
  outText.textContent = text;
  outPane.classList.toggle("is-error", error);
  copyBtn.hidden = !text || error;
  copyBtn.textContent = "Copy";
}

/* ---------- translation ---------- */

function promptFor(text: string): string {
  const from = sourceMode === "auto" ? labelOf(detected) : labelOf(sourceMode);
  const to = labelOf(targetCode);
  return TRANSLATE_PROMPT.replace("{from}", from)
    .replace("{to}", to)
    .replace("{text}", text)
    .trimEnd();
}

async function translate(): Promise<void> {
  const text = srcText.value.trim();
  if (!text) {
    setOutput("");
    setStatus("");
    return;
  }
  const prefs = readPrefs();
  const provider = normalizeProviderId(prefs.aiProvider || "google");
  const model = prefs.aiModel || "";
  const apiKey = prefs.aiApiKey || "";
  const endpoint = prefs.aiEndpoint || "";

  const seq = ++requestSeq;
  outPane.classList.add("is-busy");
  setStatus(`${providerLabel(provider)} menerjemahkan…`);

  if (!isTauri) {
    // Browser preview has no Rust bridge; show the prompt instead of failing
    // silently, so the layout can still be reviewed.
    outPane.classList.remove("is-busy");
    setOutput("(preview) The Translate window calls the model through the Piko app.", true);
    setStatus("browser preview — no IPC");
    return;
  }
  if (!apiKey) {
    outPane.classList.remove("is-busy");
    setOutput("Add an API key under Settings › Piko AI to translate.", true);
    setStatus("");
    return;
  }

  try {
    const result = await invoke<string>("ask_ai", {
      provider,
      apiKey,
      model,
      prompt: promptFor(text),
      endpoint,
    });
    if (seq !== requestSeq) return;
    setOutput(result.trim());
    setStatus(`${providerLabel(provider)} · ${labelOf(sourceMode === "auto" ? detected : sourceMode)} → ${labelOf(targetCode)}`);
  } catch (error) {
    if (seq !== requestSeq) return;
    const raw = String(error || "");
    const short = raw.replace(/\s+/g, " ").slice(0, 180);
    setOutput(short || "Translation failed.", true);
    setStatus("failed");
  } finally {
    if (seq === requestSeq) {
        outPane.classList.remove("is-busy");
    }
  }
}

function requestTranslate(): void {
  window.clearTimeout(autoTimer);
  void translate();
}

/* Typing settles for a beat, then the translation follows on its own — the
   point of a translate panel is that nobody presses a button twice. */
function scheduleTranslate(delay = 700): void {
  window.clearTimeout(autoTimer);
  if (!srcText.value.trim()) {
    setOutput("");
    setStatus("");
    return;
  }
  autoTimer = window.setTimeout(() => void translate(), delay);
}

async function copyTranslation(): Promise<void> {
  const text = outText.textContent ?? "";
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    document.body.appendChild(area);
    area.select();
    document.execCommand("copy");
    area.remove();
  }
  copyBtn.textContent = "Copied";
  copyBtn.classList.add("is-done");
  window.setTimeout(() => {
    copyBtn.textContent = "Copy";
    copyBtn.classList.remove("is-done");
  }, 1400);
}

async function closeSelf(): Promise<void> {
  if (isTauri) {
    try {
      await getCurrentWindow().hide();
    } catch {
      await getCurrentWindow().close();
    }
  } else {
    window.close();
  }
}

/* ---------- wiring ---------- */

srcText.addEventListener("input", () => {
  updateCount();
  updateDetected();
  scheduleTranslate();
});

srcText.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.preventDefault();
    closeSelf();
    return;
  }
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    requestTranslate();
  }
});

el<HTMLButtonElement>("src-prev").addEventListener("click", () => cycleSource(-1));
el<HTMLButtonElement>("src-next").addEventListener("click", () => cycleSource(1));
el<HTMLButtonElement>("tgt-prev").addEventListener("click", () => cycleTarget(-1));
el<HTMLButtonElement>("tgt-next").addEventListener("click", () => cycleTarget(1));
el<HTMLButtonElement>("swap").addEventListener("click", swapLanguages);
copyBtn.addEventListener("click", () => void copyTranslation());
closeBtn.addEventListener("click", closeSelf);

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    event.preventDefault();
    closeSelf();
  }
});

// Ctrl/Cmd+Enter is the habit from chat apps; accept it too.
document.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    requestTranslate();
  }
});

async function boot(): Promise<void> {
  paintLanguages();
  updateCount();
  const fromQuery = new URLSearchParams(window.location.search).get("text") ?? "";
  if (fromQuery) setSource(fromQuery);

  if (!isTauri) {
    if (!fromQuery) setStatus("browser preview — no IPC");
    return;
  }
  // Subscribe before reading the buffer: a hand-off that lands while this page
  // is still booting is then caught either way.
  void listen<string>("translate://seed", (event) => {
    if (typeof event.payload === "string" && event.payload) setSource(event.payload);
    srcText.focus();
    srcText.select();
  });
  try {
    // The notch hands the text over through a small pending buffer, so a
    // freshly built window never misses it while the page is loading.
    const seed = await invoke<string>("translate_seed");
    if (seed && !fromQuery) setSource(seed);
  } catch {
    /* no seed is fine — the panel opens empty */
  }
  srcText.focus();
}

void boot();
