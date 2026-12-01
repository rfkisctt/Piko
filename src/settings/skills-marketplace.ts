// Skills & MCP marketplace for the Settings window.
//
// The pane is built from the same pieces as every other settings pane: an
// uppercase group label, a card of `.row`s and a small note under it. Counts
// and rows come from the live registries — skills.sh for skills and
// mcpmarket.com for MCP servers — and skeleton rows stand in until the first
// response lands, so the panel never shows a made-up number or a hand-picked
// list.

import { icon } from "../lib/icons";
import { readPrefs, writePrefs, type SkillItem, type McpServerItem, type Prefs } from "../lib/prefs";
import { mountSwitches } from "../lib/switch";
import { invoke } from "@tauri-apps/api/core";

const isTauri = "__TAURI_INTERNALS__" in window;

type SkillsMode = "all-time" | "trending" | "hot";
type MarketplaceView = "skills" | "mcp";
type LoadStatus = "idle" | "loading" | "ready" | "error";

type MarketItem = {
  id: string;
  name: string;
  description: string;
  type: "skill" | "mcp";
  author: string;
  category: string;
  sourceUrl: string;
  isBuiltin?: boolean;
  skillContent?: string;
  rank?: number;
  installs?: number;
  weeklyInstalls?: number[];
  installsYesterday?: number;
  change?: number;
  /* Connection details for an MCP server. Empty when the registry publishes
     none for that entry. */
  mcpUrl?: string;
};

interface MarketplaceState {
  view: MarketplaceView;
  skillsMode: SkillsMode;
  searchQuery: string;
  selectedCategory: string | null;
}

const SKILLS_MODES: SkillsMode[] = ["all-time", "trending", "hot"];

const SKILLS_MODE_LABEL: Record<SkillsMode, string> = {
  "all-time": "All Time",
  trending: "Trending",
  hot: "Hot",
};

const SKILLS_MODE_DESC: Record<SkillsMode, string> = {
  "all-time": "Most installed skills of all time.",
  trending: "Skills climbing fastest over the last 24 hours.",
  hot: "Highest install activity in the last hour.",
};

const MCP_TOTAL_TTL = 5 * 60_000;
const SKILLS_TOTAL_TTL = 3 * 60_000;
const COUNT_REFRESH_MS = 60_000;

let state: MarketplaceState = {
  view: "skills",
  skillsMode: "all-time",
  searchQuery: "",
  selectedCategory: null,
};

let prefs: Prefs = readPrefs();
let mounted = false;
let container: HTMLElement | null = null;
let unmountMarketplaceSwitches: (() => void) | null = null;
let sentinelObserver: IntersectionObserver | null = null;

/* Live skills list for the active ranking. Ranks arrive in order from
   skills.sh, so the rows stay stable across refreshes. */
let liveSkills: MarketItem[] = [];
let skillsStatus: LoadStatus = "idle";
let skillsError = "";
let skillsPage = 1;
let skillsHaveMore = false;
let loadingMore = false;
let skillsTotals: Record<SkillsMode, number | null> = {
  "all-time": null,
  trending: null,
  hot: null,
};
let skillsTotalAt: Record<SkillsMode, number> = {
  "all-time": 0,
  trending: 0,
  hot: 0,
};
let totalsLoading = false;
let totalsRequest = 0;
let countTimer = 0;
let catalogueRequest = 0;

/* Search is a separate request so typing never throws away the ranking. */
let searchResults: MarketItem[] | null = null;
let searching = false;
let searchError = "";
let searchRequest = 0;
let searchTimer = 0;

/* mcpmarket.com publishes the whole server directory across its category
   pages; Rust collects and de-duplicates it. The total in the header is the
   registry's own count, which is larger than the public directory. */
let mcpServers: MarketItem[] = [];
let mcpListStatus: LoadStatus = "idle";
let mcpListError = "";
let mcpListRequest = 0;
let mcpTotal: number | null = null;
let mcpTotalStatus: LoadStatus = "idle";
let mcpTotalAt = 0;
let mcpTotalRequest = 0;

/* ── catalog helpers ──────────────────────────────────────────────── */

function getInstalledSkills(): SkillItem[] {
  return prefs.skills || [];
}

function getInstalledMcp(): McpServerItem[] {
  return prefs.mcpServers || [];
}

function isSkillInstalled(item: MarketItem): boolean {
  return getInstalledSkills().some((skill) => skill.id === item.id || skill.name === item.name);
}

function isMcpInstalled(item: MarketItem): boolean {
  return getInstalledMcp().some((server) => server.id === item.id || server.name === item.name);
}

function mcpCategories(): string[] {
  const categories = mcpServers
    .map((item) => item.category)
    .filter((value): value is string => Boolean(value));
  return Array.from(new Set(categories)).sort((a, b) => a.localeCompare(b));
}

function visibleItems(): MarketItem[] {
  const query = state.searchQuery.trim().toLowerCase();

  if (state.view === "mcp") {
    let items = mcpServers;
    if (state.selectedCategory) {
      items = items.filter((item) => item.category === state.selectedCategory);
    }
    if (!query) return items;
    return items.filter(
      (item) =>
        item.name.toLowerCase().includes(query) ||
        item.description.toLowerCase().includes(query) ||
        item.category.toLowerCase().includes(query) ||
        item.author.toLowerCase().includes(query),
    );
  }

  let items = query.length >= 2 && searchResults !== null ? searchResults : liveSkills;
  if (query && searchResults === null) {
    items = items.filter(
      (item) =>
        item.name.toLowerCase().includes(query) ||
        item.author.toLowerCase().includes(query) ||
        item.category.toLowerCase().includes(query),
    );
  }
  return items;
}

/* ── formatting ───────────────────────────────────────────────────── */

function formatNumber(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (value >= 10_000) return `${(value / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return Math.max(0, Math.round(value)).toLocaleString("en-US");
}

function formatFullNumber(value: number): string {
  return Math.max(0, value).toLocaleString("en-US");
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function escapeAttr(value: string): string {
  return escapeHtml(value);
}

/* ── live data ────────────────────────────────────────────────────── */

type SkillsApiRecord = {
  source?: unknown;
  skillId?: unknown;
  name?: unknown;
  installs?: unknown;
  weeklyInstalls?: unknown;
  installsYesterday?: unknown;
  change?: unknown;
};

type SkillsApiResponse = {
  skills?: SkillsApiRecord[];
  total?: number;
  hasMore?: boolean;
};

type McpApiRecord = {
  id?: unknown;
  name?: unknown;
  description?: unknown;
  category?: unknown;
  author?: unknown;
  pageUrl?: unknown;
  mcpUrl?: unknown;
};

type McpApiResponse = {
  servers?: McpApiRecord[];
};

function mapSkills(records: SkillsApiRecord[], offset = 0): MarketItem[] {
  return records.flatMap((record, index) => {
    if (
      typeof record.source !== "string" ||
      typeof record.skillId !== "string" ||
      typeof record.name !== "string"
    ) {
      return [];
    }

    const sourcePath = record.source.includes("/")
      ? `${record.source}/${record.skillId}`
      : `site/${record.source}/${record.skillId}`;
    return [{
      id: `skills.sh:${record.source}/${record.skillId}`,
      name: record.name,
      description: "",
      type: "skill",
      author: record.source,
      category: "",
      sourceUrl: `https://skills.sh/${sourcePath}`,
      rank: offset + index + 1,
      installs: typeof record.installs === "number" ? record.installs : undefined,
      weeklyInstalls: Array.isArray(record.weeklyInstalls)
        ? record.weeklyInstalls.filter((value): value is number => typeof value === "number")
        : undefined,
      installsYesterday: typeof record.installsYesterday === "number"
        ? record.installsYesterday
        : undefined,
      change: typeof record.change === "number" ? record.change : undefined,
    }];
  });
}

function mapMcp(records: McpApiRecord[]): MarketItem[] {
  return records.flatMap((record) => {
    if (typeof record.id !== "string" || typeof record.name !== "string" || !record.name) {
      return [];
    }
    return [{
      id: record.id,
      name: record.name,
      description: typeof record.description === "string" ? record.description : "",
      type: "mcp",
      author: typeof record.author === "string" ? record.author : "",
      category: typeof record.category === "string" ? record.category : "",
      sourceUrl: typeof record.pageUrl === "string" ? record.pageUrl : "",
      mcpUrl: typeof record.mcpUrl === "string" && record.mcpUrl ? record.mcpUrl : undefined,
    }];
  });
}

async function requestSkills(mode: string, query: string, page: number): Promise<SkillsApiResponse> {
  if (!isTauri) {
    throw new Error("The live catalog is only available in the Piko app.");
  }
  return invoke<SkillsApiResponse>("skills_marketplace", { mode, query, page });
}

/* `silent` is a background refresh: cached rows stay on screen instead of
   collapsing into skeleton bars while the same request is in flight. */
async function loadSkillsPage(page: number, replace: boolean, silent = false): Promise<void> {
  const mode = state.skillsMode;
  const requestId = ++catalogueRequest;
  let succeeded = false;

  if (replace) {
    if (!silent) {
      skillsStatus = "loading";
      skillsError = "";
      liveSkills = [];
      searchResults = null;
      searchError = "";
    }
  } else {
    loadingMore = true;
  }
  if (!silent) refreshResults();

  try {
    const response = await requestSkills(mode, "", page);
    if (requestId !== catalogueRequest || state.view !== "skills" || state.skillsMode !== mode) {
      return;
    }
    if (!response || !Array.isArray(response.skills)) {
      throw new Error("skills.sh returned an unreadable catalog.");
    }

    const items = mapSkills(response.skills, (page - 1) * 200);
    if (items.length !== response.skills.length) {
      throw new Error("skills.sh returned incomplete skill data.");
    }

    liveSkills = replace ? items : [...liveSkills, ...items];
    if (typeof response.total === "number") {
      skillsTotals[mode] = response.total;
      skillsTotalAt[mode] = Date.now();
    } else if (replace) {
      skillsTotals[mode] = items.length;
      skillsTotalAt[mode] = Date.now();
    }
    skillsPage = page;
    skillsHaveMore = response.hasMore === true;
    skillsStatus = "ready";
    skillsError = "";
    succeeded = true;
  } catch (error) {
    if (requestId !== catalogueRequest) return;
    if (replace && !silent) {
      liveSkills = [];
      skillsStatus = "error";
      skillsError = String(error);
    }
    // A failed silent refresh keeps the last good list on screen.
  } finally {
    if (requestId === catalogueRequest) {
      loadingMore = false;
      if (!silent || succeeded) refreshResults();
    }
  }
}

/* The ranking chips show a live total per tab. The active tab gets its total
   with the list itself; the other two are fetched quietly so the chips show
   real numbers instead of shimmering forever. Totals are cached briefly so
   flipping between panes does not hammer skills.sh. */
async function prefetchSkillTotals(force = false): Promise<void> {
  if (!isTauri || totalsLoading) return;

  const stale = SKILLS_MODES.filter(
    (mode) =>
      mode !== state.skillsMode &&
      (force ||
        skillsTotals[mode] === null ||
        Date.now() - skillsTotalAt[mode] >= SKILLS_TOTAL_TTL),
  );
  if (stale.length === 0) return;

  totalsLoading = true;
  const requestId = ++totalsRequest;
  try {
    const results = await Promise.allSettled(stale.map((mode) => requestSkills(mode, "", 1)));
    if (requestId !== totalsRequest) return;
    let changed = false;
    results.forEach((result, index) => {
      if (result.status !== "fulfilled") return;
      const total = result.value?.total;
      if (typeof total !== "number" || !Number.isFinite(total) || total < 0) return;
      skillsTotals[stale[index]] = Math.round(total);
      skillsTotalAt[stale[index]] = Date.now();
      changed = true;
    });
    if (changed) refreshChrome();
  } finally {
    if (requestId === totalsRequest) totalsLoading = false;
  }
}

/* Background refresh for the ranking the user is looking at. Only the total
   moves; the rows on screen keep their order and scroll position. */
async function refreshActiveSkillTotal(): Promise<void> {
  if (!isTauri) return;
  const mode = state.skillsMode;
  if (skillsTotals[mode] !== null && Date.now() - skillsTotalAt[mode] < SKILLS_TOTAL_TTL) {
    return;
  }
  try {
    const response = await requestSkills(mode, "", 1);
    const total = response?.total;
    if (typeof total !== "number" || !Number.isFinite(total) || total < 0) return;
    skillsTotals[mode] = Math.round(total);
    skillsTotalAt[mode] = Date.now();
    refreshChrome();
  } catch {
    // Keep the last good total; a failed poll is not worth an error row.
  }
}

function scheduleSearch(rawQuery: string): void {
  window.clearTimeout(searchTimer);
  searchTimer = 0;
  searchRequest++;

  const query = rawQuery.trim();
  if (query.length < 2) {
    searchResults = null;
    searching = false;
    searchError = "";
    return;
  }
  if (!isTauri) return;

  searching = true;
  searchError = "";
  const requestId = searchRequest;
  searchTimer = window.setTimeout(async () => {
    searchTimer = 0;
    try {
      const response = await requestSkills("search", query, 1);
      if (requestId !== searchRequest || state.searchQuery.trim() !== query) return;
      if (!response || !Array.isArray(response.skills)) {
        throw new Error("skills.sh returned unreadable search results.");
      }
      const results = mapSkills(response.skills);
      if (results.length !== response.skills.length) {
        throw new Error("skills.sh returned incomplete search data.");
      }
      searchResults = results;
      searchError = "";
    } catch (error) {
      if (requestId !== searchRequest) return;
      searchResults = null;
      searchError = String(error);
    } finally {
      if (requestId === searchRequest) {
        searching = false;
        refreshResults();
      }
    }
  }, 260);
}

/* The full MCP directory, straight from mcpmarket.com. */
async function loadMcpServers(force = false): Promise<void> {
  if (!isTauri) {
    mcpListStatus = "error";
    mcpListError = "The live directory is only available in the Piko app.";
    refreshChrome();
    return;
  }
  if (!force && mcpListStatus === "loading") return;

  const requestId = ++mcpListRequest;
  const hadRows = mcpServers.length > 0;
  if (!hadRows) {
    mcpListStatus = "loading";
    mcpListError = "";
    refreshResults();
  }

  try {
    const response = await invoke<McpApiResponse>("mcp_marketplace_list");
    if (requestId !== mcpListRequest) return;
    if (!response || !Array.isArray(response.servers)) {
      throw new Error("mcpmarket.com returned an unreadable directory.");
    }
    mcpServers = mapMcp(response.servers);
    if (mcpServers.length === 0) {
      throw new Error("mcpmarket.com returned no servers.");
    }
    mcpListStatus = "ready";
    mcpListError = "";
  } catch (error) {
    if (requestId !== mcpListRequest) return;
    if (!hadRows) {
      mcpServers = [];
      mcpListStatus = "error";
      mcpListError = String(error);
    }
  } finally {
    if (requestId === mcpListRequest) refreshResults();
  }
}

async function loadMcpTotal(force = false): Promise<void> {
  if (!isTauri) {
    mcpTotalStatus = "error";
    refreshChrome();
    return;
  }
  if (
    !force &&
    mcpTotal !== null &&
    Date.now() - mcpTotalAt < MCP_TOTAL_TTL &&
    mcpTotalStatus === "ready"
  ) {
    return;
  }

  const requestId = ++mcpTotalRequest;
  const hadTotal = mcpTotal !== null;
  // A background refresh keeps the last good number on screen instead of
  // flashing the skeleton every minute.
  if (!hadTotal) {
    mcpTotalStatus = "loading";
    refreshChrome();
  }

  try {
    const total = await invoke<number>("mcp_marketplace_count");
    if (requestId !== mcpTotalRequest) return;
    if (typeof total !== "number" || !Number.isFinite(total) || total < 0) {
      throw new Error("mcpmarket.com returned an unreadable server total.");
    }
    mcpTotal = Math.round(total);
    mcpTotalAt = Date.now();
    mcpTotalStatus = "ready";
  } catch {
    if (requestId !== mcpTotalRequest) return;
    if (!hadTotal) mcpTotalStatus = "error";
  } finally {
    if (requestId === mcpTotalRequest) refreshChrome();
  }
}

/* ── markup ───────────────────────────────────────────────────────── */

/* A count is either a real number, a shimmer while it is on its way, or a
   dash once the request has failed — a chip must never shimmer forever after
   an error, since that reads as "still loading" when nothing is coming. */
function countChip(value: number | null, key: string, failed: boolean): string {
  if (value === null) {
    return failed
      ? `<span class="mk-count" data-count-key="${key}">—</span>`
      : `<span class="mk-count is-skeleton" data-count-key="${key}" aria-hidden="true"></span>`;
  }
  return `<span class="mk-count" data-count-key="${key}">${formatNumber(value)}</span>`;
}

function skillsSubtitle(): string {
  const total = skillsTotals[state.skillsMode];
  const source = '<a href="https://skills.sh" target="_blank" rel="noopener">skills.sh</a>';
  if (total === null) {
    if (skillsStatus === "error") return `Skill count from ${source} is unavailable`;
    return `Loading skills from ${source}…`;
  }
  return `${formatFullNumber(total)} skills from ${source}`;
}

function mcpSubtitle(): string {
  const source = '<a href="https://mcpmarket.com" target="_blank" rel="noopener">mcpmarket.com</a>';
  if (mcpTotal === null) {
    if (mcpTotalStatus === "error") return `Server count from ${source} is unavailable`;
    return `Loading servers from ${source}…`;
  }
  return `${formatFullNumber(mcpTotal)} servers on ${source} · ${formatFullNumber(mcpServers.length)} in the public directory`;
}

function renderViewToggle(): string {
  const skillsOn = state.view === "skills";
  const mcpOn = state.view === "mcp";
  return (
    '<div class="mk-seg" role="group" aria-label="Choose a catalog">' +
    `<button class="mk-seg-btn${skillsOn ? " is-on" : ""}" type="button" data-view="skills" aria-pressed="${skillsOn}">` +
    `<span>Skills</span>${countChip(skillsTotals[state.skillsMode], "skills", skillsStatus === "error")}` +
    "</button>" +
    `<button class="mk-seg-btn${mcpOn ? " is-on" : ""}" type="button" data-view="mcp" aria-pressed="${mcpOn}">` +
    `<span>MCP</span>${countChip(mcpTotal, "mcp", mcpTotalStatus === "error")}` +
    "</button>" +
    "</div>"
  );
}

function renderTabs(): string {
  if (state.view === "mcp") return "";
  const buttons = SKILLS_MODES.map((mode) => {
    const on = state.skillsMode === mode;
    return (
      `<button class="mk-seg-btn${on ? " is-on" : ""}" type="button" role="tab" aria-selected="${on}" data-skills-mode="${mode}">` +
      `<span>${SKILLS_MODE_LABEL[mode]}</span>${countChip(skillsTotals[mode], `tab-${mode}`, skillsStatus === "error")}` +
      "</button>"
    );
  }).join("");
  return `<div class="mk-seg" role="tablist" aria-label="Skill ranking">${buttons}</div>`;
}

/* Same drawn dropdown every other pane uses: a quiet fill that opens a
   floating list. The category filter carries hundreds of entries, so the
   list scrolls inside itself. */
function categoryMenuHTML(): string {
  if (state.view !== "mcp") return "";
  const current = state.selectedCategory ?? "All categories";
  return (
    '<div class="row mk-filter-row">' +
    '<span class="row-text">' +
    '<span class="row-name">Category</span>' +
    `<span class="row-desc" data-mk-category-desc>${state.selectedCategory ? escapeHtml(state.selectedCategory) : "Every server in the public directory."}</span>` +
    "</span>" +
    '<div class="menu" data-mk-category data-value="' + escapeAttr(state.selectedCategory ?? "") + '">' +
    `<button class="menu-btn" type="button" aria-haspopup="listbox" aria-expanded="false" aria-label="Category">` +
    `<span class="menu-label">${escapeHtml(current)}</span>` +
    '<span class="menu-chevron" aria-hidden="true"></span>' +
    "</button>" +
    "</div>" +
    "</div>"
  );
}

function itemMeta(item: MarketItem): string {
  if (item.type === "mcp") {
    return [item.author, item.category].filter(Boolean).map(escapeHtml).join(" · ") ||
      escapeHtml(item.description);
  }
  if (item.description) {
    return escapeHtml(item.description);
  }
  const author = item.author ? `by ${escapeHtml(item.author)}` : "";
  const category = item.category ? escapeHtml(item.category) : "";
  return [author, category].filter(Boolean).join(" · ");
}

function itemStat(item: MarketItem): string {
  if (item.type !== "skill") return "";
  if (state.skillsMode === "hot" && item.change !== undefined) {
    const change = Math.max(0, item.change);
    return `<span class="mk-stat">+${formatNumber(change)}</span>`;
  }
  if (item.installs === undefined) return "";
  return `<span class="mk-stat">${formatNumber(item.installs)}</span>`;
}

function removeButton(type: "skill" | "mcp", id: string, name: string): string {
  return (
    `<button class="mk-remove-btn" type="button" data-remove-type="${type}" data-remove-id="${escapeAttr(id)}" ` +
    `title="Remove ${escapeAttr(name)}" aria-label="Remove ${escapeAttr(name)}">${icon("bin")}</button>`
  );
}

function renderMarketRow(item: MarketItem, index: number): string {
  const installed = state.view === "skills" ? isSkillInstalled(item) : isMcpInstalled(item);
  const rank = item.rank ?? index + 1;
  const title = item.sourceUrl
    ? `<a class="mk-row-link" href="${escapeAttr(item.sourceUrl)}" target="_blank" rel="noopener">${escapeHtml(item.name)}</a>`
    : escapeHtml(item.name);
  const action = installed
    ? '<span class="mk-action">' +
      `<span class="lg-slot" data-switch="${item.type}:${escapeAttr(item.id)}" data-switch-label="${escapeAttr(item.name)}"></span>` +
      (item.isBuiltin ? "" : removeButton(item.type, item.id, item.name)) +
      "</span>"
    : '<span class="mk-action">' +
      `<button class="mk-install-btn" type="button" data-install="${escapeAttr(item.id)}" data-type="${item.type}" aria-label="Install ${escapeAttr(item.name)}">Install</button>` +
      "</span>";

  return (
    `<div class="row mk-row${installed ? " is-installed" : ""}" data-id="${escapeAttr(item.id)}" data-type="${item.type}">` +
    `<span class="mk-rank">${rank}</span>` +
    '<span class="row-text">' +
    `<span class="row-name">${title}</span>` +
    `<span class="row-desc">${itemMeta(item)}</span>` +
    "</span>" +
    itemStat(item) +
    action +
    "</div>"
  );
}

function renderInstalledRow(item: SkillItem | McpServerItem, type: "skill" | "mcp"): string {
  const builtin = item.isBuiltin ? '<span class="mk-chip">Built-in</span>' : "";
  const skill = type === "skill" ? (item as SkillItem) : null;
  const server = type === "mcp" ? (item as McpServerItem) : null;
  const desc = skill
    ? [skill.author, skill.category].filter(Boolean).map((value) => escapeHtml(String(value))).join(" · ") ||
      escapeHtml(skill.description)
    : `${server?.type ?? "stdio"} · ${escapeHtml(server?.command || server?.url || "")}`;

  return (
    '<div class="row mk-row is-installed">' +
    '<span class="mk-rank mk-rank-dot" aria-hidden="true"></span>' +
    '<span class="row-text">' +
    `<span class="row-name">${escapeHtml(item.name)}${builtin}</span>` +
    `<span class="row-desc">${desc}</span>` +
    "</span>" +
    '<span class="mk-stat"></span>' +
    '<span class="mk-action">' +
    `<span class="lg-slot" data-switch="${type}:${escapeAttr(item.id)}" data-switch-label="${escapeAttr(item.name)}"></span>` +
    (item.isBuiltin ? "" : removeButton(type, item.id, item.name)) +
    "</span>" +
    "</div>"
  );
}

function renderInstalledGroup(): string {
  const rows =
    state.view === "skills"
      ? getInstalledSkills().map((item) => renderInstalledRow(item, "skill"))
      : getInstalledMcp().map((item) => renderInstalledRow(item, "mcp"));
  if (rows.length === 0) return "";
  return (
    '<section class="group">' +
    '<h2 class="group-label">Installed</h2>' +
    `<div class="card">${rows.join("")}</div>` +
    "</section>"
  );
}

/* The skeleton is the row itself, with the text replaced by bars in the same
   four columns, so the list never shifts when the data lands. */
function renderSkeletonRows(count: number): string {
  const row =
    '<div class="row mk-row mk-skeleton" aria-hidden="true">' +
    '<span class="mk-skel mk-rank-skel"></span>' +
    '<span class="row-text"><span class="mk-skel mk-line-skel is-wide"></span><span class="mk-skel mk-line-skel is-narrow"></span></span>' +
    '<span class="mk-skel mk-stat-skel"></span>' +
    '<span class="mk-skel mk-action-skel"></span>' +
    "</div>";
  return row.repeat(Math.max(1, count));
}

function renderErrorRow(title: string, detail: string, retry: "skills" | "mcp"): string {
  return (
    '<div class="row mk-row mk-error-row">' +
    '<span class="mk-rank mk-rank-error" aria-hidden="true">!</span>' +
    '<span class="row-text">' +
    `<span class="row-name">${escapeHtml(title)}</span>` +
    `<span class="row-desc">${escapeHtml(detail)}</span>` +
    "</span>" +
    '<span class="mk-stat"></span>' +
    `<span class="mk-action"><button class="mk-install-btn" type="button" data-retry="${retry}">Retry</button></span>` +
    "</div>"
  );
}

function renderEmptyRow(title: string, detail: string): string {
  return (
    '<div class="row mk-row mk-empty-row">' +
    '<span class="mk-rank mk-rank-empty" aria-hidden="true">·</span>' +
    '<span class="row-text">' +
    `<span class="row-name">${escapeHtml(title)}</span>` +
    `<span class="row-desc">${escapeHtml(detail)}</span>` +
    "</span>" +
    '<span class="mk-stat"></span><span class="mk-action"></span>' +
    "</div>"
  );
}

function shouldShowSentinel(): boolean {
  return (
    state.view === "skills" &&
    !state.searchQuery.trim() &&
    skillsHaveMore &&
    !loadingMore &&
    skillsStatus === "ready"
  );
}

function renderList(): string {
  if (state.view === "skills") {
    if (skillsStatus === "loading" && liveSkills.length === 0) {
      return renderSkeletonRows(7);
    }
    if (skillsStatus === "error") {
      return renderErrorRow("Could not load skills.sh", skillsError, "skills");
    }
    const items = visibleItems();
    if (items.length === 0) {
      const title = state.searchQuery.trim() ? "No matching skills" : "No skills yet";
      const detail = state.searchQuery.trim()
        ? `Nothing matched "${state.searchQuery.trim()}".`
        : "Reload the skills.sh catalog.";
      return renderEmptyRow(title, detail);
    }
    const rows = items.map((item, index) => renderMarketRow(item, index)).join("");
    const sentinel = shouldShowSentinel()
      ? '<div class="mk-sentinel" data-mk-sentinel aria-hidden="true"></div>'
      : "";
    return rows + sentinel;
  }

  if (mcpListStatus === "loading" && mcpServers.length === 0) {
    return renderSkeletonRows(7);
  }
  if (mcpListStatus === "error" && mcpServers.length === 0) {
    return renderErrorRow("Could not load mcpmarket.com", mcpListError, "mcp");
  }

  const items = visibleItems();
  if (items.length === 0) {
    return renderEmptyRow(
      "No matching servers",
      state.selectedCategory
        ? `Nothing in "${state.selectedCategory}" matched this search.`
        : "Try a different keyword.",
    );
  }
  return items.map((item, index) => renderMarketRow(item, index)).join("");
}

function statusMarkup(): string {
  if (state.view === "skills") {
    const query = state.searchQuery.trim();
    if (searching) return "Searching skills.sh…";
    if (skillsStatus === "loading") return "Loading the skills.sh ranking…";
    if (loadingMore) return "Loading more…";
    if (searchError) return `Live search failed: ${escapeHtml(searchError)}`;
    if (skillsStatus === "error") return "";
    if (query.length >= 2) {
      if (searchResults === null) return "";
      const noun = searchResults.length === 1 ? "result" : "results";
      return `${formatFullNumber(searchResults.length)} ${noun} for “${escapeHtml(query)}” from skills.sh`;
    }
    if (liveSkills.length > 0) {
      const total = skillsTotals[state.skillsMode];
      const shown = formatFullNumber(liveSkills.length);
      if (total !== null && liveSkills.length < total) {
        return `${shown} of ${formatFullNumber(total)} skills shown · scroll for more`;
      }
      return `${shown} skills shown`;
    }
    return "";
  }

  if (mcpListStatus === "loading") return "Loading the mcpmarket.com directory…";
  if (mcpListStatus === "error") {
    return `The live directory is unavailable.${mcpListError ? ` ${escapeHtml(mcpListError)}` : ""}`;
  }
  const items = visibleItems();
  const suffix = state.selectedCategory ? ` in ${escapeHtml(state.selectedCategory)}` : "";
  const noun = items.length === 1 ? "server" : "servers";
  return `${formatFullNumber(items.length)} ${noun}${suffix} · listing the whole public directory`;
}

function listLabel(): string {
  if (state.view === "skills") {
    return SKILLS_MODE_LABEL[state.skillsMode];
  }
  return state.selectedCategory ?? "All Servers";
}

function render(): string {
  return (
    '<div class="mk-marketplace" data-mk-root>' +
    '<section class="group">' +
    '<h2 class="group-label">Catalog</h2>' +
    '<div class="card">' +
    '<div class="row mk-head-row">' +
    '<span class="row-text">' +
    `<span class="row-name">${state.view === "skills" ? "Skills" : "MCP servers"}</span>` +
    `<span class="row-desc" data-mk-subtitle>${state.view === "skills" ? skillsSubtitle() : mcpSubtitle()}</span>` +
    "</span>" +
    renderViewToggle() +
    "</div>" +
    '<div class="row mk-search-row">' +
    '<span class="mk-search-field">' +
    `<input class="row-input mk-search-input" type="search" data-mk-search spellcheck="false" autocomplete="off" ` +
    `placeholder="Search ${state.view === "skills" ? "skills" : "servers"}…" value="${escapeAttr(state.searchQuery)}" aria-label="Search the catalog" />` +
    `<button class="mk-search-clear" type="button" data-mk-clear-search aria-label="Clear search"${state.searchQuery ? "" : " hidden"}>${icon("close")}</button>` +
    "</span>" +
    "</div>" +
    categoryMenuHTML() +
    (state.view === "skills"
      ? '<div class="row mk-tabs-row">' +
        '<span class="row-text">' +
        '<span class="row-name">Ranking</span>' +
        `<span class="row-desc">${SKILLS_MODE_DESC[state.skillsMode]}</span>` +
        "</span>" +
        renderTabs() +
        "</div>"
      : "") +
    "</div>" +
    "</section>" +
    renderInstalledGroup() +
    '<section class="group">' +
    `<h2 class="group-label" data-mk-list-label>${listLabel()}</h2>` +
    `<div class="card mk-list" data-mk-list>${renderList()}</div>` +
    `<p class="row-foot mk-status" data-mk-status aria-live="polite">${statusMarkup()}</p>` +
    "</section>" +
    "</div>"
  );
}

/* ── category dropdown ────────────────────────────────────────────── */

type OpenMenu = { wrap: HTMLElement; pop: HTMLElement };

let openMenu: OpenMenu | null = null;

function closeCategoryMenu(): void {
  if (!openMenu) return;
  openMenu.pop.remove();
  openMenu.wrap.classList.remove("is-open");
  openMenu.wrap.querySelector(".menu-btn")?.setAttribute("aria-expanded", "false");
  openMenu = null;
}

function placeMenu(wrap: HTMLElement, pop: HTMLElement): void {
  const rect = wrap.getBoundingClientRect();
  const pad = 8;
  const width = Math.max(rect.width, 196);
  const height = pop.offsetHeight || 12;
  const left = Math.min(Math.max(pad, rect.right - width), window.innerWidth - width - pad);
  let top = rect.bottom + 6;
  if (top + height > window.innerHeight - pad) {
    top = Math.max(pad, rect.top - height - 6);
  }
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
  pop.style.width = `${width}px`;
}

function toggleCategoryMenu(wrap: HTMLElement): void {
  const wasOpen = openMenu?.wrap === wrap;
  closeCategoryMenu();
  if (wasOpen) return;

  const options = ["", ...mcpCategories()];
  const pop = document.createElement("div");
  pop.className = "menu-pop";
  pop.setAttribute("role", "listbox");
  pop.innerHTML =
    '<div class="menu-list">' +
    options
      .map((category) => {
        const value = category || "";
        const label = category || "All categories";
        const on = (state.selectedCategory ?? "") === value;
        return (
          `<button class="menu-item${on ? " is-on" : ""}" type="button" role="option" aria-selected="${on}" ` +
          `data-category-value="${escapeAttr(value)}">` +
          `<span class="menu-item-label">${escapeHtml(label)}</span>` +
          "</button>"
        );
      })
      .join("") +
    "</div>";
  // The list floats outside the pane so no scroll container can clip it, so
  // it carries its own click handler instead of relying on the pane's.
  pop.addEventListener("click", (event) => {
    const item = (event.target as Element | null)?.closest<HTMLElement>("[data-category-value]");
    if (!item) return;
    state.selectedCategory = item.dataset.categoryValue || null;
    closeCategoryMenu();
    refreshMarketplace();
  });
  document.body.appendChild(pop);
  wrap.classList.add("is-open");
  wrap.querySelector(".menu-btn")?.setAttribute("aria-expanded", "true");
  placeMenu(wrap, pop);
  openMenu = { wrap, pop };
}

function onDocumentPointerDown(event: Event): void {
  if (!openMenu) return;
  const target = event.target as Node | null;
  if (!target) return;
  if (openMenu.pop.contains(target) || openMenu.wrap.contains(target)) return;
  closeCategoryMenu();
}

/* ── partial updates ──────────────────────────────────────────────── */

function setCount(key: string, value: number | null, failed = false): void {
  const node = container?.querySelector<HTMLElement>(`[data-count-key="${key}"]`);
  if (!node) return;
  node.classList.toggle("is-skeleton", value === null && !failed);
  node.textContent = value === null ? (failed ? "—" : "") : formatNumber(value);
}

function refreshChrome(): void {
  if (!mounted || !container) return;

  const skillsFailed = skillsStatus === "error";
  setCount("skills", skillsTotals[state.skillsMode], skillsFailed);
  setCount("mcp", mcpTotal, mcpTotalStatus === "error");
  for (const mode of SKILLS_MODES) setCount(`tab-${mode}`, skillsTotals[mode], skillsFailed);

  const subtitle = container.querySelector<HTMLElement>("[data-mk-subtitle]");
  if (subtitle) subtitle.innerHTML = state.view === "skills" ? skillsSubtitle() : mcpSubtitle();

  const label = container.querySelector<HTMLElement>("[data-mk-list-label]");
  if (label) label.textContent = listLabel();

  const status = container.querySelector<HTMLElement>("[data-mk-status]");
  if (status) status.innerHTML = statusMarkup();

  const clear = container.querySelector<HTMLButtonElement>("[data-mk-clear-search]");
  if (clear) clear.hidden = !state.searchQuery;

  const categoryDesc = container.querySelector<HTMLElement>("[data-mk-category-desc]");
  if (categoryDesc) {
    categoryDesc.textContent = state.selectedCategory ?? "Every server in the public directory.";
  }
  const categoryLabel = container.querySelector<HTMLElement>("[data-mk-category] .menu-label");
  if (categoryLabel) categoryLabel.textContent = state.selectedCategory ?? "All categories";
}

function clearMarketplaceSwitches(): void {
  const unmount = unmountMarketplaceSwitches;
  unmountMarketplaceSwitches = null;
  unmount?.();
}

function mountMarketplaceSwitches(root: HTMLElement): void {
  clearMarketplaceSwitches();
  unmountMarketplaceSwitches = mountSwitches(root, {
    get: (key) => {
      const separator = key.indexOf(":");
      const type = key.slice(0, separator);
      const id = key.slice(separator + 1);
      const installed =
        type === "skill"
          ? getInstalledSkills().find((item) => item.id === id)
          : getInstalledMcp().find((item) => item.id === id);
      return installed?.enabled ?? false;
    },
    set: (key, enabled) => {
      const separator = key.indexOf(":");
      const type = key.slice(0, separator);
      if (type !== "skill" && type !== "mcp") return;
      toggleItem(type, key.slice(separator + 1), enabled);
    },
  });
}

function observeSentinel(): void {
  sentinelObserver?.disconnect();
  if (!container) return;
  const sentinel = container.querySelector<HTMLElement>("[data-mk-sentinel]");
  if (!sentinel || !sentinelObserver) return;
  sentinelObserver.observe(sentinel);
}

function refreshResults(): void {
  if (!mounted || !container) return;
  prefs = readPrefs();
  const list = container.querySelector<HTMLElement>("[data-mk-list]");
  if (!list) return;
  clearMarketplaceSwitches();
  list.innerHTML = renderList();
  mountMarketplaceSwitches(container);
  observeSentinel();
  refreshChrome();
}

function refreshMarketplace(): void {
  if (!mounted || !container) return;
  closeCategoryMenu();
  prefs = readPrefs();
  clearMarketplaceSwitches();
  container.innerHTML = render();
  mountMarketplaceSwitches(container);
  observeSentinel();
}

/* ── actions ──────────────────────────────────────────────────────── */

function loadMore(): void {
  if (
    state.view !== "skills" ||
    skillsStatus !== "ready" ||
    loadingMore ||
    !skillsHaveMore ||
    state.searchQuery.trim()
  ) {
    return;
  }
  void loadSkillsPage(skillsPage + 1, false);
}

function installItem(id: string, type: "skill" | "mcp"): void {
  const source = type === "skill" ? [...liveSkills, ...(searchResults ?? [])] : mcpServers;
  const item = source.find((entry) => entry.id === id);
  if (!item) return;

  prefs = readPrefs();
  if (type === "skill") {
    if (!prefs.skills.some((skill) => skill.id === id)) {
      const skill: SkillItem = {
        id: item.id,
        name: item.name,
        description: item.description,
        content:
          item.skillContent ||
          item.description ||
          `Open the original skill at ${item.sourceUrl}`,
        enabled: true,
        isBuiltin: item.isBuiltin || false,
        author: item.author,
        category: item.category,
      };
      prefs.skills = [...(prefs.skills || []), skill];
    }
  } else if (!prefs.mcpServers.some((server) => server.id === id)) {
    const server: McpServerItem = {
      id: item.id,
      name: item.name,
      description: item.description,
      // Only a published connection URL can be saved as a remote server; every
      // other entry keeps its directory page as the reference.
      type: item.mcpUrl ? "sse" : "stdio",
      command: "",
      url: item.mcpUrl ?? item.sourceUrl,
      enabled: true,
      isBuiltin: item.isBuiltin || false,
    };
    prefs.mcpServers = [...(prefs.mcpServers || []), server];
  }
  writePrefs(prefs);
  refreshMarketplace();
}

function toggleItem(type: "skill" | "mcp", id: string, enabled: boolean): void {
  prefs = readPrefs();
  if (type === "skill") {
    prefs.skills = prefs.skills.map((skill) => (skill.id === id ? { ...skill, enabled } : skill));
  } else {
    prefs.mcpServers = prefs.mcpServers.map((server) =>
      server.id === id ? { ...server, enabled } : server,
    );
  }
  writePrefs(prefs);
}

function removeItem(type: "skill" | "mcp", id: string): void {
  prefs = readPrefs();
  if (type === "skill") {
    prefs.skills = prefs.skills.filter((skill) => skill.id !== id);
  } else {
    prefs.mcpServers = prefs.mcpServers.filter((server) => server.id !== id);
  }
  writePrefs(prefs);
  refreshMarketplace();
}

function selectView(view: MarketplaceView): void {
  if (state.view === view) return;
  state.view = view;
  state.searchQuery = "";
  state.selectedCategory = null;
  searchResults = null;
  searchError = "";
  searching = false;
  window.clearTimeout(searchTimer);
  searchRequest++;
  catalogueRequest++;
  skillsStatus = liveSkills.length > 0 ? "ready" : "idle";
  refreshMarketplace();
  if (view === "skills") {
    if (liveSkills.length === 0) void loadSkillsPage(1, true);
    else refreshResults();
    void prefetchSkillTotals();
  } else {
    if (mcpServers.length === 0) void loadMcpServers();
    void loadMcpTotal();
  }
}

function selectSkillsMode(mode: SkillsMode): void {
  if (state.skillsMode === mode) return;
  state.skillsMode = mode;
  state.searchQuery = "";
  searchResults = null;
  searchError = "";
  searching = false;
  liveSkills = [];
  skillsPage = 1;
  skillsHaveMore = false;
  skillsStatus = "idle";
  catalogueRequest++;
  window.clearTimeout(searchTimer);
  refreshMarketplace();
  void loadSkillsPage(1, true);
  void prefetchSkillTotals();
}

function attachListeners(root: HTMLElement): void {
  root.addEventListener("click", (event) => {
    const target = event.target as Element | null;
    if (!target) return;

    const viewButton = target.closest<HTMLElement>("[data-view]");
    if (viewButton) {
      const view = viewButton.dataset.view;
      if (view === "skills" || view === "mcp") selectView(view);
      return;
    }

    const skillsTab = target.closest<HTMLElement>("[data-skills-mode]");
    if (skillsTab) {
      const mode = skillsTab.dataset.skillsMode;
      if (mode === "all-time" || mode === "trending" || mode === "hot") selectSkillsMode(mode);
      return;
    }

    const categoryTrigger = target.closest<HTMLElement>("[data-mk-category] .menu-btn");
    if (categoryTrigger) {
      const wrap = categoryTrigger.closest<HTMLElement>("[data-mk-category]");
      if (wrap) toggleCategoryMenu(wrap);
      return;
    }

    const install = target.closest<HTMLElement>("[data-install]");
    if (install) {
      const type = install.dataset.type;
      if (type === "skill" || type === "mcp") installItem(install.dataset.install ?? "", type);
      return;
    }

    const remove = target.closest<HTMLElement>("[data-remove-id]");
    if (remove) {
      const type = remove.dataset.removeType;
      if (type === "skill" || type === "mcp") removeItem(type, remove.dataset.removeId ?? "");
      return;
    }

    const clear = target.closest<HTMLElement>("[data-mk-clear-search]");
    if (clear) {
      state.searchQuery = "";
      searchResults = null;
      searchError = "";
      searching = false;
      window.clearTimeout(searchTimer);
      searchRequest++;
      const input = root.querySelector<HTMLInputElement>("[data-mk-search]");
      if (input) {
        input.value = "";
        input.focus();
      }
      refreshResults();
      return;
    }

    const retry = target.closest<HTMLElement>("[data-retry]");
    if (retry) {
      if (retry.dataset.retry === "mcp") {
        void loadMcpServers(true);
        void loadMcpTotal(true);
      } else {
        void loadSkillsPage(1, true);
      }
    }
  });

  root.addEventListener("input", (event) => {
    const input = (event.target as Element | null)?.closest<HTMLInputElement>("[data-mk-search]");
    if (!input) return;
    state.searchQuery = input.value;
    if (state.view === "skills") {
      searchResults = null;
      searchError = "";
      scheduleSearch(input.value);
    }
    refreshResults();
  });

  root.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeCategoryMenu();
  });
}

/* ── public API ───────────────────────────────────────────────────── */

/* Live totals only: called on a slow timer and when the window comes back,
   so an open pane keeps matching the registries without rebuilding the list. */
function refreshLiveCounts(): void {
  if (!mounted || document.hidden) return;
  void refreshActiveSkillTotal();
  void prefetchSkillTotals();
  void loadMcpTotal();
}

function onVisibilityChange(): void {
  if (!document.hidden) refreshLiveCounts();
}

export function mountMarketplace(root: HTMLElement): void {
  container = root;
  prefs = readPrefs();
  mounted = true;
  root.innerHTML = render();
  if (!root.dataset.mkBound) {
    root.dataset.mkBound = "1";
    attachListeners(root);
  }

  if (!sentinelObserver) {
    sentinelObserver = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadMore();
      },
      { rootMargin: "320px 0px" },
    );
  }

  mountMarketplaceSwitches(root);
  observeSentinel();
  document.addEventListener("pointerdown", onDocumentPointerDown);
  if (state.view === "skills") {
    // Re-opening the pane refreshes the ranking in the background; showing
    // skeleton bars again would throw away rows we already have.
    void loadSkillsPage(1, true, liveSkills.length > 0);
    void prefetchSkillTotals();
  } else {
    void loadMcpServers();
    void loadMcpTotal();
  }
  window.clearInterval(countTimer);
  countTimer = window.setInterval(refreshLiveCounts, COUNT_REFRESH_MS);
  document.addEventListener("visibilitychange", onVisibilityChange);
}

export function unmountMarketplace(): void {
  mounted = false;
  container = null;
  closeCategoryMenu();
  document.removeEventListener("pointerdown", onDocumentPointerDown);
  catalogueRequest++;
  searchRequest++;
  mcpListRequest++;
  mcpTotalRequest++;
  window.clearInterval(countTimer);
  countTimer = 0;
  document.removeEventListener("visibilitychange", onVisibilityChange);
  window.clearTimeout(searchTimer);
  searchTimer = 0;
  searchResults = null;
  searching = false;
  loadingMore = false;
  skillsStatus = liveSkills.length > 0 ? "ready" : "idle";
  mcpListStatus = mcpServers.length > 0 ? "ready" : "idle";
  mcpTotalStatus = mcpTotal !== null ? "ready" : "idle";
  clearMarketplaceSwitches();
  sentinelObserver?.disconnect();
}
