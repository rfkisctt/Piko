import { icon } from "../lib/icons";
import {
  readPrefs,
  writePrefs,
  SOCIAL_PLATFORMS,
  type SocialAccount,
  type SocialPlatform,
} from "../lib/prefs";

const LABEL: Record<SocialPlatform, string> = {
  tiktok: "TikTok",
  instagram: "Instagram",
  x: "X",
  threads: "Threads",
  bluesky: "Bluesky",
};

// Each row wears the network's own mark, white like the rest of the pane.
const GLYPH: Record<
  SocialPlatform,
  "tiktok" | "instagram" | "x" | "threads" | "bluesky"
> = {
  tiktok: "tiktok",
  instagram: "instagram",
  x: "x",
  threads: "threads",
  bluesky: "bluesky",
};

let root: HTMLElement | null = null;
// The network chosen in the add row. Kept outside the DOM so a re-render from
// the notch does not reset it while a username is being typed.
let addPlatform: SocialPlatform = "tiktok";
let openMenu: { wrap: HTMLElement; pop: HTMLElement } | null = null;
let detachDocument: (() => void) | null = null;

function accounts(): SocialAccount[] {
  return readPrefs().socialAccounts;
}

function freePlatforms(): SocialPlatform[] {
  const used = new Set(accounts().map((account) => account.platform));
  return SOCIAL_PLATFORMS.filter((platform) => !used.has(platform));
}

function clean(value: string): string {
  return value.trim().replace(/^@/, "").replace(/\/.*$/, "");
}

function save(next: SocialAccount[]): void {
  const prefs = readPrefs();
  prefs.socialAccounts = next;
  writePrefs(prefs);
  render();
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function rowHtml(account: SocialAccount): string {
  return `<div class="socp-row" data-socp-row="${escapeHtml(account.id)}">
    <span class="socp-mark">${icon(GLYPH[account.platform])}</span>
    <span class="socp-platform">${LABEL[account.platform]}</span>
    <span class="socp-field">
      <span>@</span>
      <input class="socp-input" type="text" value="${escapeHtml(account.username)}"
        data-socp-input="${escapeHtml(account.id)}" placeholder="username"
        aria-label="${LABEL[account.platform]} username" autocomplete="off"
        autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="64" />
    </span>
    <button class="socp-remove" type="button" data-socp-remove="${escapeHtml(account.id)}"
      aria-label="Remove ${LABEL[account.platform]}" title="Remove">${icon("bin")}</button>
  </div>`;
}

function menuItemHtml(platform: SocialPlatform, current: SocialPlatform): string {
  return `<button class="menu-item${platform === current ? " is-on" : ""}" type="button" role="option"
    aria-selected="${platform === current}" data-socp-option="${platform}">
    <span class="socp-menu-item-mark">${icon(GLYPH[platform])}</span>
    <span class="menu-item-label">${LABEL[platform]}</span>
    <span class="menu-item-badges"></span>
    <span class="menu-item-check" aria-hidden="true">
      <svg viewBox="0 0 12 12"><path d="M2.4 6.3 4.9 8.8 9.6 3.5"/></svg>
    </span>
  </button>`;
}

function addHtml(): string {
  const free = freePlatforms();
  if (!free.length) {
    return `<div class="socp-add is-full">
      <span class="socp-add-note">All five networks are on the tab. Remove one to swap it for another.</span>
    </div>`;
  }
  if (!free.includes(addPlatform)) addPlatform = free[0];
  const choices = [addPlatform, ...free.filter((platform) => platform !== addPlatform)];
  return `<div class="socp-add">
    <div class="socp-menu" data-socp-menu>
      <button class="socp-menu-btn" type="button" aria-haspopup="listbox" aria-expanded="false"
        aria-label="Network: ${LABEL[addPlatform]}">
        <span class="socp-add-mark" aria-hidden="true">${icon(GLYPH[addPlatform])}</span>
        <span class="socp-menu-label">${LABEL[addPlatform]}</span>
        <span class="menu-chevron" aria-hidden="true"></span>
      </button>
      <template class="socp-menu-template">${choices
        .map((platform) => menuItemHtml(platform, addPlatform))
        .join("")}</template>
    </div>
    <span class="socp-field">
      <span>@</span>
      <input class="socp-input" type="text" data-socp-new placeholder="username"
        aria-label="${LABEL[addPlatform]} username" autocomplete="off"
        autocapitalize="none" autocorrect="off" spellcheck="false" maxlength="64" />
    </span>
    <button class="socp-add-btn" type="button" data-socp-add
      aria-label="Add ${LABEL[addPlatform]} account" title="Add ${LABEL[addPlatform]} account">${icon("plus")}</button>
  </div>`;
}

function render(): void {
  if (!root) return;
  closeDropdown();
  const list = accounts();
  const rows = list.length
    ? list.map(rowHtml).join("")
    : `<div class="socp-empty">No accounts yet. Add one below — TikTok and Instagram ship by default.</div>`;
  root.innerHTML = `<div class="socp">
    <div class="socp-card">
      <span class="socp-label">Accounts</span>
      ${rows}
      ${addHtml()}
    </div>
  </div>`;
}

function closeDropdown(): void {
  if (!openMenu) return;
  openMenu.pop.remove();
  openMenu.wrap.classList.remove("is-open");
  openMenu.wrap
    .querySelector<HTMLElement>(".socp-menu-btn")
    ?.setAttribute("aria-expanded", "false");
  openMenu = null;
}

function placeDropdown(wrap: HTMLElement, pop: HTMLElement): void {
  const rect = wrap.getBoundingClientRect();
  const frame = (
    document.getElementById("win") ?? document.body
  ).getBoundingClientRect();
  const pad = 8;
  const width = Math.max(rect.width, 168);
  const height = pop.offsetHeight || 12;
  const left = Math.min(Math.max(pad, rect.left - frame.left), frame.width - width - pad);
  let top = rect.bottom - frame.top + 6;
  if (top + height > frame.height - pad) {
    top = Math.max(pad, rect.top - frame.top - height - 6);
  }
  pop.style.left = `${left + frame.left}px`;
  pop.style.top = `${top + frame.top}px`;
  pop.style.width = `${width}px`;
}

function choosePlatform(value: SocialPlatform): void {
  const free = freePlatforms();
  if (!free.includes(value)) return;
  addPlatform = value;
  const menu = root?.querySelector<HTMLElement>("[data-socp-menu]");
  const label = menu?.querySelector<HTMLElement>(".socp-menu-label");
  if (label) label.textContent = LABEL[value];
  const mark = menu?.querySelector<HTMLElement>(".socp-add-mark");
  if (mark) mark.innerHTML = icon(GLYPH[value]);
  const template = menu?.querySelector<HTMLTemplateElement>(".socp-menu-template");
  if (template) {
    template.innerHTML = [value, ...free.filter((platform) => platform !== value)]
      .map((platform) => menuItemHtml(platform, value))
      .join("");
  }
  root
    ?.querySelector<HTMLButtonElement>("[data-socp-menu] .socp-menu-btn")
    ?.setAttribute("aria-label", `Network: ${LABEL[value]}`);
  const addButton = root?.querySelector<HTMLButtonElement>("[data-socp-add]");
  addButton?.setAttribute("aria-label", `Add ${LABEL[value]} account`);
  addButton?.setAttribute("title", `Add ${LABEL[value]} account`);
  root
    ?.querySelector<HTMLInputElement>("[data-socp-new]")
    ?.setAttribute("aria-label", `${LABEL[value]} username`);
  closeDropdown();
  root?.querySelector<HTMLInputElement>("[data-socp-new]")?.focus();
}

function toggleDropdown(wrap: HTMLElement): void {
  if (openMenu?.wrap === wrap) {
    closeDropdown();
    return;
  }
  closeDropdown();
  const template = wrap.querySelector<HTMLTemplateElement>(".socp-menu-template");
  if (!template) return;
  const pop = document.createElement("div");
  pop.className = "menu-pop socp-menu-pop";
  pop.setAttribute("role", "listbox");
  pop.innerHTML = template.innerHTML;
  (document.getElementById("win") ?? document.body).appendChild(pop);
  // The list lives on #win so no scroll container can clip it, which also puts
  // it outside the pane's own listener — hence its own click.
  pop.addEventListener("click", (event) => {
    const option = (event.target as Element | null)?.closest<HTMLElement>("[data-socp-option]");
    if (option) choosePlatform(option.dataset.socpOption as SocialPlatform);
  });
  wrap.classList.add("is-open");
  wrap
    .querySelector<HTMLElement>(".socp-menu-btn")
    ?.setAttribute("aria-expanded", "true");
  openMenu = { wrap, pop };
  placeDropdown(wrap, pop);
}

export function mountSocialPane(target: HTMLElement): void {
  root = target;
  render();

  const onOutside = (event: Event): void => {
    if (!openMenu) return;
    const target = event.target as Element | null;
    if (target?.closest(".socp-menu-pop") || target?.closest("[data-socp-menu]")) return;
    closeDropdown();
  };
  const onKey = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && openMenu) {
      event.stopPropagation();
      closeDropdown();
    }
  };
  document.addEventListener("mousedown", onOutside, true);
  document.addEventListener("keydown", onKey, true);
  detachDocument = () => {
    document.removeEventListener("mousedown", onOutside, true);
    document.removeEventListener("keydown", onKey, true);
    detachDocument = null;
  };

  root.addEventListener("change", (event) => {
    const input = (event.target as Element | null)?.closest<HTMLInputElement>("[data-socp-input]");
    if (!input) return;
    const id = input.dataset.socpInput || "";
    const username = clean(input.value);
    save(accounts().map((account) => (account.id === id ? { ...account, username } : account)));
  });

  root.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    const input = (event.target as Element | null)?.closest<HTMLInputElement>("[data-socp-input]");
    if (!input) return;
    event.preventDefault();
    input.blur();
  });

  root.addEventListener("click", (event) => {
    const target = event.target as Element | null;
    const remove = target?.closest<HTMLElement>("[data-socp-remove]");
    if (remove) {
      const id = remove.dataset.socpRemove || "";
      save(accounts().filter((account) => account.id !== id));
      return;
    }

    const trigger = target?.closest<HTMLElement>(".socp-menu-btn");
    if (trigger) {
      const wrap = trigger.closest<HTMLElement>("[data-socp-menu]");
      if (wrap) toggleDropdown(wrap);
      return;
    }

    const add = target?.closest<HTMLElement>("[data-socp-add]");
    if (!add) return;
    const newInput = root?.querySelector<HTMLInputElement>("[data-socp-new]");
    const platform = addPlatform;
    const username = clean(newInput?.value || "");
    if (!SOCIAL_PLATFORMS.includes(platform)) return;
    const next = accounts().filter((account) => account.platform !== platform);
    next.push({ id: `social-${platform}-${Date.now().toString(36)}`, platform, username });
    save(next);
  });
}

// The notch can connect a card inline, so the list here follows along.
export function syncSocialPane(): void {
  if (!root) return;
  const active = document.activeElement;
  if (active instanceof HTMLElement && root.contains(active) && active.tagName === "INPUT") return;
  render();
}

export function unmountSocialPane(): void {
  closeDropdown();
  detachDocument?.();
  root = null;
}
