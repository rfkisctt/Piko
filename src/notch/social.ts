import { invoke } from "@tauri-apps/api/core";
import { icon } from "../lib/icons";
import {
  onPrefsChange,
  readPrefs,
  writePrefs,
  type SocialAccount,
  type SocialPlatform,
} from "../lib/prefs";

type SocialStats = {
  followers: number | null;
  following: number | null;
  posts: number | null;
  likes: number | null;
};

type SocialProfile = {
  platform: SocialPlatform;
  username: string;
  name: string;
  handle: string;
  avatar: string;
  bio: string;
  verified: boolean;
  stats: SocialStats;
  url: string;
  at: number;
};

type PlatformMeta = {
  label: string;
  glyph: "tiktok" | "instagram" | "x" | "threads" | "bluesky";
  profileUrl: (username: string) => string;
  stats: [keyof SocialStats, string][];
};

const PLATFORMS: Record<SocialPlatform, PlatformMeta> = {
  tiktok: {
    label: "TikTok",
    glyph: "tiktok",
    profileUrl: (username) => `https://www.tiktok.com/@${username}`,
    stats: [
      ["followers", "Followers"],
      ["following", "Following"],
      ["likes", "Likes"],
    ],
  },
  instagram: {
    label: "Instagram",
    glyph: "instagram",
    profileUrl: (username) => `https://www.instagram.com/${username}/`,
    stats: [
      ["followers", "Followers"],
      ["following", "Following"],
      ["posts", "Posts"],
    ],
  },
  x: {
    label: "X",
    glyph: "x",
    profileUrl: (username) => `https://x.com/${username}`,
    stats: [
      ["followers", "Followers"],
      ["following", "Following"],
      ["posts", "Posts"],
    ],
  },
  threads: {
    label: "Threads",
    glyph: "threads",
    profileUrl: (username) => `https://www.threads.com/@${username}`,
    stats: [
      ["followers", "Followers"],
      ["following", "Following"],
      ["posts", "Threads"],
    ],
  },
  bluesky: {
    label: "Bluesky",
    glyph: "bluesky",
    profileUrl: (username) => `https://bsky.app/profile/${username}`,
    stats: [
      ["followers", "Followers"],
      ["following", "Following"],
      ["posts", "Posts"],
    ],
  },
};

const REFRESH_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.4-5.7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M20.4 4.4v4.2h-4.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const OPEN_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.4 15.6 15.6 8.4M9.6 8.4h6v6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const CACHE_KEY = "piko:social:cache";
const TTL = 10 * 60 * 1000;
const isTauri = "__TAURI_INTERNALS__" in window;

let accounts: SocialAccount[] = [];
let profiles = new Map<string, SocialProfile>();
const loading = new Set<string>();
const failures = new Map<string, string>();
let lastIds: Set<string> | null = null;

const keyOf = (account: SocialAccount): string =>
  `${account.platform}:${account.username.trim().toLowerCase()}`;

function railEl(): HTMLElement | null {
  return document.getElementById("social-rail");
}

function readCache(): void {
  profiles = new Map();
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return;
    const saved = JSON.parse(raw) as Record<string, SocialProfile>;
    for (const [key, value] of Object.entries(saved)) {
      if (value && value.stats) profiles.set(key, value);
    }
  } catch {
  }
}

function writeCache(): void {
  try {
    const saved: Record<string, SocialProfile> = {};
    for (const [key, value] of profiles) saved[key] = value;
    localStorage.setItem(CACHE_KEY, JSON.stringify(saved));
  } catch {
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function count(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const n = Math.abs(value);
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1).replace(/\.0$/, "")}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return n.toLocaleString("en-US");
}

function ago(at: number): string {
  const minutes = Math.max(0, Math.round((Date.now() - at) / 60000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

const AVATAR_FALLBACK =
  '<svg class="social-avatar-fallback" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="9" r="3.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M4.9 20.3c.75-3.8 3.6-5.9 7.1-5.9s6.35 2.1 7.1 5.9" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';

function avatarHtml(profile: SocialProfile | null): string {
  const url = profile?.avatar || "";
  return `<span class="social-avatar">${AVATAR_FALLBACK}${
    url ? `<img src="${escapeHtml(url)}" alt="" loading="lazy" onerror="this.remove()" />` : ""
  }</span>`;
}

function headHtml(account: SocialAccount, meta: PlatformMeta): string {
  return `<div class="social-head">
    <span class="social-mark">${icon(meta.glyph)}</span>
    <span class="social-platform">${meta.label}</span>
    <span class="social-head-actions">
      ${
        account.username.trim()
          ? `<button class="social-refresh${loading.has(account.id) ? " is-spinning" : ""}" type="button" data-social-action="refresh" data-id="${escapeHtml(account.id)}" aria-label="Refresh ${meta.label}" title="Refresh">${REFRESH_SVG}</button>`
          : ""
      }
      <button class="social-exit" type="button" data-social-action="remove" data-id="${escapeHtml(account.id)}" aria-label="Remove ${meta.label}" title="Remove">${icon("close")}</button>
    </span>
  </div>`;
}

function connectHtml(account: SocialAccount, meta: PlatformMeta): string {
  return `${headHtml(account, meta)}
  <div class="social-connect">
    <div class="social-ident">
      ${avatarHtml(null)}
      <div class="social-ident-copy">
        <span class="social-name">Add your ${meta.label}</span>
        <span class="social-handle">Just the username — the rest loads itself.</span>
      </div>
    </div>
    <form class="social-connect-row" data-social-form="${escapeHtml(account.id)}" autocomplete="off">
      <label class="social-field">
        <span>@</span>
        <input type="text" data-social-input="${escapeHtml(account.id)}" placeholder="username" autocomplete="off" spellcheck="false" maxlength="30" />
      </label>
      <button class="social-save" type="submit">Connect</button>
    </form>
  </div>`;
}

function profileHtml(account: SocialAccount, meta: PlatformMeta): string {
  const profile = profiles.get(keyOf(account)) ?? null;
  const fetching = loading.has(account.id);
  const failure = failures.get(account.id) ?? "";
  const handle = profile?.handle || account.username;
  const name = profile?.name || account.username;

  const stats = meta.stats
    .map(
      ([field, label]) =>
        `<span class="social-stat"><b>${profile ? count(profile.stats?.[field]) : "—"}</b><i>${label}</i></span>`,
    )
    .join("");

  const note = failure
    ? `<span class="social-note is-bad">${escapeHtml(failure)}</span>`
    : profile?.bio
      ? `<span class="social-bio">${escapeHtml(profile.bio)}</span>`
      : `<span class="social-note">${fetching ? "Loading profile…" : "No public bio."}</span>`;

  const foot = [
    `<span class="social-updated">${
      profile ? `Updated ${ago(profile.at)}` : fetching ? "Loading…" : "Not loaded"
    }</span>`,
    `<button class="social-open" type="button" data-social-action="open" data-id="${escapeHtml(account.id)}" title="Open profile">Open ${OPEN_SVG}</button>`,
  ].join("");

  return `${headHtml(account, meta)}
  <div class="social-ident">
    ${avatarHtml(profile)}
    <div class="social-ident-copy">
      <span class="social-name">${escapeHtml(name)}${
        profile?.verified ? `<span class="social-verified" title="Verified">${icon("check")}</span>` : ""
      }</span>
      <span class="social-handle">@${escapeHtml(handle)}</span>
    </div>
  </div>
  <div class="social-stats">${stats}</div>
  ${note}
  <div class="social-foot">${foot}</div>`;
}

function render(force = false): void {
  const rail = railEl();
  if (!rail) return;
  const active = document.activeElement;
  if (!force && active instanceof HTMLElement && rail.contains(active) && active.tagName === "INPUT") {
    return;
  }
  const scroll = rail.scrollLeft;
  const nextCount = String(accounts.length);
  if (rail.dataset.count !== nextCount) {
    rail.dataset.count = nextCount;
    window.dispatchEvent(new CustomEvent("piko:social-count"));
  }
  if (!accounts.length) {
    rail.innerHTML = `<div class="social-empty">
      <span class="social-empty-glyph">${icon("social")}</span>
      <span class="social-empty-title">No social accounts yet</span>
      <span class="social-empty-sub">Add TikTok, Instagram, X, Threads or Bluesky from Settings → Social.</span>
    </div>`;
    lastIds = new Set();
    return;
  }
  const cards = accounts
    .map((account) => {
      const meta = PLATFORMS[account.platform];
      if (!meta) return "";
      return `<article class="social-card is-${account.platform}" role="listitem" data-id="${escapeHtml(account.id)}">${
        account.username.trim() ? profileHtml(account, meta) : connectHtml(account, meta)
      }</article>`;
    })
    .join("");
  rail.innerHTML = cards;
  if (lastIds) {
    const known = lastIds;
    rail.querySelectorAll<HTMLElement>(".social-card").forEach((card) => {
      if (!known.has(card.dataset.id || "")) card.classList.add("is-new");
    });
  }
  lastIds = new Set(accounts.map((account) => account.id));
  rail.scrollLeft = scroll;
}

function saveAccounts(next: SocialAccount[]): void {
  const prefs = readPrefs();
  prefs.socialAccounts = next;
  writePrefs(prefs);
  accounts = next.map((account) => ({ ...account }));
  render(true);
}

/* fetching */

function fromFxTwitter(payload: any): SocialProfile {
  const user = payload?.user ?? {};
  const handle = String(user.screen_name ?? "");
  if (!handle) throw new Error("X returned no profile for that username.");
  return {
    platform: "x",
    username: handle,
    name: String(user.name ?? handle),
    handle,
    avatar: String(user.avatar_url ?? user.profile_image_url ?? ""),
    bio: String(user.description ?? ""),
    verified: Boolean(user.verification?.verified ?? user.verified ?? false),
    stats: {
      followers: Number.isFinite(user.followers) ? Number(user.followers) : null,
      following: Number.isFinite(user.following) ? Number(user.following) : null,
      posts: Number.isFinite(user.tweets) ? Number(user.tweets) : null,
      likes: Number.isFinite(user.likes) ? Number(user.likes) : null,
    },
    url: `https://x.com/${handle}`,
    at: Date.now(),
  };
}

async function fetchProfile(account: SocialAccount): Promise<SocialProfile> {
  const username = account.username.trim().replace(/^@/, "");
  if (!username) throw new Error("Type a username first.");
  if (isTauri) {
    const profile = await invoke<SocialProfile>("social_stats", {
      platform: account.platform,
      username,
    });
    return { ...profile, at: Date.now() };
  }
  if (account.platform === "x") {
    const response = await fetch(`https://api.fxtwitter.com/${encodeURIComponent(username)}`);
    if (!response.ok) throw new Error(`X answered ${response.status}.`);
    return fromFxTwitter(await response.json());
  }
  throw new Error("Open Piko's desktop app to read this network.");
}

async function load(account: SocialAccount, force: boolean): Promise<void> {
  const username = account.username.trim();
  if (!username) return;
  const key = keyOf(account);
  const cached = profiles.get(key);
  if (!force && cached && Date.now() - cached.at < TTL) return;
  if (loading.has(account.id)) return;
  loading.add(account.id);
  failures.delete(account.id);
  render();

  try {
    const profile = await fetchProfile(account);
    profiles.set(key, profile);
    writeCache();
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : typeof error === "string"
          ? error
          : "Could not reach that profile.";
    if (profiles.has(key)) failures.delete(account.id);
    else failures.set(account.id, message);
  } finally {
    loading.delete(account.id);
    render();
  }
}

export function refreshSocial(force = false): void {
  accounts = readPrefs().socialAccounts;
  render();
  for (const account of accounts) void load(account, force);
}

/*  binding */

export function bindSocial(): void {
  readCache();
  accounts = readPrefs().socialAccounts;
  render(true);

  const rail = railEl();
  if (!rail) return;

  rail.addEventListener("click", (event) => {
    event.stopPropagation();
    const target = (event.target as Element | null)?.closest<HTMLElement>("[data-social-action]");
    if (!target) return;
    const account = accounts.find((entry) => entry.id === target.dataset.id);
    if (!account) return;
    if (target.dataset.socialAction === "open") {
      const meta = PLATFORMS[account.platform];
      const url = profiles.get(keyOf(account))?.url || meta.profileUrl(account.username.trim());
      if (isTauri) void invoke("open_url", { url }).catch(() => {});
      else window.open(url, "_blank", "noopener,noreferrer");
      return;
    }
    if (target.dataset.socialAction === "refresh") void load(account, true);
    if (target.dataset.socialAction === "remove") {
      const card = target.closest<HTMLElement>(".social-card");
      if (!card || card.classList.contains("is-leaving")) return;
      card.classList.add("is-leaving");
      window.setTimeout(() => {
        saveAccounts(accounts.filter((entry) => entry.id !== account.id));
      }, 190);
    }
  });

  const manage = document.getElementById("social-manage");
  if (manage) {
    manage.innerHTML = icon("gear");
    manage.addEventListener("click", (event) => {
      event.stopPropagation();
      try {
        localStorage.setItem("piko:settings-goto", "social");
      } catch {
      }
      if (isTauri) void invoke("open_settings_window").catch(() => {});
      else window.open("settings.html", "piko-settings", "popup,width=1000,height=720");
    });
  }

  rail.addEventListener("submit", (event) => {
    event.preventDefault();
    event.stopPropagation();
    const form = (event.target as Element | null)?.closest<HTMLFormElement>("[data-social-form]");
    if (!form) return;
    const id = form.dataset.socialForm || "";
    const input = form.querySelector<HTMLInputElement>("[data-social-input]");
    const username = (input?.value || "").trim().replace(/^@/, "").replace(/\/.*$/, "");
    if (!username) {
      input?.focus();
      return;
    }
    const next = accounts.map((account) =>
      account.id === id ? { ...account, username } : account,
    );
    saveAccounts(next);
    const account = next.find((entry) => entry.id === id);
    if (account) void load(account, true);
  });

  rail.addEventListener(
    "wheel",
    (event) => {
      const delta = Math.abs(event.deltaX) >= Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (!delta) return;
      event.preventDefault();
      event.stopPropagation();
      rail.scrollLeft += delta;
    },
    { passive: false },
  );

  rail.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      (event.target as HTMLElement | null)?.blur();
    }
  });

  onPrefsChange((prefs) => {
    accounts = prefs.socialAccounts;
    render(true);
    if (document.getElementById("notch")?.dataset.page === "social") {
      for (const account of accounts) void load(account, false);
    }
  });

  window.setInterval(() => {
    const notch = document.getElementById("notch");
    if (notch?.dataset.page !== "social" || notch.dataset.mode !== "open") return;
    for (const account of accounts) void load(account, true);
  }, 60 * 1000);
}
