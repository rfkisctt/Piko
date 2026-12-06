import { invoke } from "@tauri-apps/api/core";
import { icon } from "../lib/icons";

type GhDay = { d: string; c: number };

type GhData = {
  login: string;
  name: string;
  avatar: string;
  total: number;
  days: GhDay[];
  at: number;
  mode: "public" | "token";
  year?: number;
};

const TOKEN_KEY = "piko:github:token";
const USER_KEY = "piko:github:user";
const CACHE_KEY = "piko:github:cache";
const PERSON_KEY = "piko:github:person";
const TTL = 30 * 1000;
const TOKEN_URL = "https://github.com/settings/tokens/new?scopes=read:user&description=Piko";

const isTauri = "__TAURI_INTERNALS__" in window;

let token = "";
let username = "";
let data: GhData | null = null;
let loading = false;
let failure = "";

const $ = <T extends HTMLElement>(id: string): T | null =>
  document.getElementById(id) as T | null;

function openExternal(url: string): void {
  if (isTauri) {
    void invoke("open_url", { url }).catch(() => {});
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

function readJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function headings(): void {
  const mark = $("gh-mark");
  if (mark && !mark.childElementCount) mark.innerHTML = icon("github", "gh-mark-svg");
}

function looksLikeToken(value: string): boolean {
  const text = value.trim();
  return /^(gh[pousr]_|github_pat_)/.test(text) || /^[0-9a-f]{40}$/i.test(text);
}

function cleanUsername(value: string): string {
  return value
    .trim()
    .replace(/^https?:\/\/(www\.)?github\.com\//i, "")
    .replace(/^@/, "")
    .replace(/\/.*$/, "");
}

function level(count: number): number {
  if (count <= 0) return 0;
  if (count <= 2) return 1;
  if (count <= 5) return 2;
  if (count <= 9) return 3;
  return 4;
}

function streaks(days: GhDay[]): { current: number; longest: number } {
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const past = days.filter((day) => day.d <= today);

  let longest = 0;
  let run = 0;
  for (const day of past) {
    run = day.c > 0 ? run + 1 : 0;
    if (run > longest) longest = run;
  }
  let index = past.length - 1;
  if (index >= 0 && past[index].c === 0) index -= 1;
  let current = 0;
  while (index >= 0 && past[index].c > 0) {
    current += 1;
    index -= 1;
  }
  return { current, longest };
}

function monthLabel(iso: string): string {
  return new Date(`${iso}T12:00:00`).toLocaleDateString("en-GB", { month: "short" });
}

function renderGraph(days: GhDay[]): string {
  const cells: (GhDay | null)[] = [];
  const firstDay = days[0];
  if (firstDay) {
    const lead = new Date(`${firstDay.d}T12:00:00`).getDay();
    for (let i = 0; i < lead; i += 1) cells.push(null);
  }
  cells.push(...days);
  while (cells.length % 7 !== 0) cells.push(null);

  const weeks: (GhDay | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));

  const labels = weeks.map((week, index) => {
    const monthStart = week.find((day): day is GhDay => Boolean(day && day.d.endsWith("-01")));
    if (monthStart) return monthLabel(monthStart.d);
    if (index !== 0) return "";
    const firstReal = week.find((day): day is GhDay => Boolean(day));
    return firstReal ? monthLabel(firstReal.d) : "";
  });

  const months = labels.map((label) => `<span class="gh-month">${label}</span>`).join("");
  const columns = weeks
    .map(
      (week) =>
        `<span class="gh-week">${week
          .map((day) =>
            day
              ? `<i class="gh-cell l${level(day.c)}" title="${day.c} contribution${day.c === 1 ? "" : "s"} on ${day.d}"></i>`
              : `<i class="gh-cell is-blank"></i>`,
          )
          .join("")}</span>`,
    )
    .join("");
  return `<div class="gh-months" style="--weeks:${weeks.length}">${months}</div><div class="gh-weeks">${columns}</div>`;
}

function render(): void {
  const top = $("gh-top");
  const graph = $("gh-graph");
  const foot = $("gh-foot");
  const signin = $("gh-signin");
  const errorLine = $("gh-error-line");
  if (!top || !graph || !foot || !signin || !errorLine) return;

  const signedIn = Boolean(token || username);
  signin.hidden = signedIn;
  top.hidden = !signedIn;
  graph.hidden = !signedIn;
  foot.hidden = !signedIn;
  errorLine.hidden = !failure;
  errorLine.textContent = failure;
  const refresh = $("gh-refresh");
  if (refresh) refresh.classList.toggle("is-spinning", loading);
  if (!signedIn) return;

  const avatar = $("gh-avatar");
  if (avatar) avatar.style.backgroundImage = data?.avatar ? `url("${data.avatar}")` : "";
  const name = $("gh-name");
  const login = $("gh-login");
  const total = $("gh-total");
  if (name) name.textContent = data?.name || data?.login || "GitHub";
  if (login) login.textContent = data?.login ? `@${data.login}` : "";
  if (total) {
    const year = data?.year ?? new Date().getFullYear();
    total.textContent = data
      ? `${data.total.toLocaleString("en-US")} contribution${data.total === 1 ? "" : "s"} in ${year}`
      : loading
        ? "Loading contributions…"
        : "";
  }

  const streak = $("gh-streak");
  if (data) {
    graph.innerHTML = renderGraph(data.days);
    const { current, longest } = streaks(data.days);
    if (streak) {
      streak.textContent = `Current streak ${current} day${current === 1 ? "" : "s"} · Longest ${longest} day${longest === 1 ? "" : "s"}`;
    }
  } else {
    const year = new Date().getFullYear();
    const start = Date.UTC(year, 0, 1);
    const length = Math.round((Date.UTC(year + 1, 0, 1) - start) / 86400000);
    graph.innerHTML = renderGraph(
      Array.from({ length }, (_, index) => ({
        d: new Date(start + index * 86400000).toISOString().slice(0, 10),
        c: 0,
      })),
    );
    if (streak) streak.textContent = "Current streak — · Longest —";
  }
}

function signInError(message: string): void {
  const error = $("gh-error");
  if (!error) return;
  error.hidden = !message;
  error.textContent = message;
}

function cacheData(): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(data));
  } catch {
  }
}

async function fetchWithToken(active: string): Promise<boolean> {
  const year = new Date().getFullYear();
  const query = `query($from: DateTime!, $to: DateTime!) {
    viewer {
      login
      name
      avatarUrl(size: 64)
      contributionsCollection(from: $from, to: $to) {
        contributionCalendar {
          totalContributions
          weeks { contributionDays { date contributionCount } }
        }
      }
    }
  }`;
  const response = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${active}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      query,
      variables: {
        from: `${year}-01-01T00:00:00Z`,
        to: `${year}-12-31T23:59:59Z`,
      },
    }),
  });
  if (response.status === 401) {
    failure = "That token is not valid. Check it and try again.";
    return false;
  }
  if (response.status === 403) {
    failure = "GitHub is rate limiting this token. Try again in a minute.";
    return false;
  }
  if (!response.ok) {
    failure = `GitHub said ${response.status}. Try again.`;
    return false;
  }
  const body = (await response.json()) as {
    data?: {
      viewer?: {
        login?: string;
        name?: string | null;
        avatarUrl?: string;
        contributionsCollection?: {
          contributionCalendar?: {
            totalContributions?: number;
            weeks?: { contributionDays?: { date: string; contributionCount: number }[] }[];
          };
        };
      };
    };
    errors?: { message?: string }[];
  };
  const viewer = body.data?.viewer;
  if (!viewer?.login) {
    failure = body.errors?.[0]?.message || "GitHub returned nothing for this token";
    return false;
  }
  const calendar = viewer.contributionsCollection?.contributionCalendar;
  const days: GhDay[] = (calendar?.weeks ?? [])
    .flatMap((week) => week.contributionDays ?? [])
    .map((day) => ({ d: day.date, c: day.contributionCount }));
  data = {
    login: viewer.login,
    name: viewer.name?.trim() || viewer.login,
    avatar: viewer.avatarUrl || "",
    total: calendar?.totalContributions ?? days.reduce((sum, day) => sum + day.c, 0),
    days,
    at: Date.now(),
    mode: "token",
    year,
  };
  token = active;
  username = "";
  try {
    localStorage.setItem(TOKEN_KEY, active);
    localStorage.removeItem(USER_KEY);
  } catch {
  }
  cacheData();
  return true;
}

type GhPerson = { login: string; name: string | null; avatar: string; etag?: string };

function readPerson(login: string): GhPerson | null {
  const cached = readJson<GhPerson>(PERSON_KEY);
  if (!cached?.login) return null;
  return cached.login.toLowerCase() === login.toLowerCase() ? cached : null;
}

async function fetchPerson(login: string): Promise<GhPerson> {
  try {
    const mirror = await fetch(`https://ungh.cc/users/${encodeURIComponent(login)}`);
    if (mirror.ok) {
      const body = (await mirror.json()) as {
        user?: { username?: string; name?: string | null; avatar?: string };
      };
      const user = body.user;
      if (user?.username) {
        return {
          login: user.username,
          name: user.name?.trim() || null,
          avatar: user.avatar || "",
        };
      }
    }
  } catch {
  }

  const cached = readPerson(login);
  const headers: Record<string, string> = { Accept: "application/vnd.github+json" };
  if (cached?.etag) headers["If-None-Match"] = cached.etag;
  const profile = await fetch(`https://api.github.com/users/${encodeURIComponent(login)}`, {
    headers,
  });
  if (profile.status === 304 && cached) return cached;
  if (profile.status === 404) throw new Error(`No GitHub user named “${login}”.`);
  if (profile.status === 403 || profile.status === 429) {
    if (cached) return cached;
    throw new Error(
      "GitHub is throttling anonymous reads right now. Try again in a minute, or paste a token.",
    );
  }
  if (!profile.ok) throw new Error(`GitHub said ${profile.status}. Try again.`);
  const body = (await profile.json()) as {
    login?: string;
    name?: string | null;
    avatar_url?: string;
  };
  if (!body.login) throw new Error("GitHub returned an empty profile.");
  const person: GhPerson = {
    login: body.login,
    name: body.name?.trim() || null,
    avatar: body.avatar_url || "",
    etag: profile.headers.get("etag") ?? undefined,
  };
  try {
    localStorage.setItem(PERSON_KEY, JSON.stringify(person));
  } catch {
  }
  return person;
}

async function fetchPublic(login: string): Promise<boolean> {
  const person = await fetchPerson(login);
  const year = new Date().getFullYear();
  const sameAsBefore = data?.login?.toLowerCase() === person.login.toLowerCase();
  let days: GhDay[] = sameAsBefore && data ? data.days : [];
  let total = sameAsBefore && data ? data.total : 0;
  try {
    const contributions = await fetch(
      `https://github-contributions-api.jogruber.de/v4/${encodeURIComponent(person.login)}?y=${year}`,
    );
    if (contributions.ok) {
      const calendar = (await contributions.json()) as {
        total?: Record<string, number | undefined>;
        contributions?: { date: string; count: number }[];
      };
      const fresh = (calendar.contributions ?? []).map((day) => ({ d: day.date, c: day.count }));
      if (fresh.length) {
        days = fresh;
        total = calendar.total?.[String(year)] ?? fresh.reduce((sum, day) => sum + day.c, 0);
      }
    }
  } catch {
  }
  data = {
    login: person.login,
    name: person.name || person.login,
    avatar: person.avatar,
    total,
    days,
    at: Date.now(),
    mode: "public",
    year,
  };
  username = person.login;
  token = "";
  try {
    localStorage.setItem(USER_KEY, person.login);
    localStorage.removeItem(TOKEN_KEY);
  } catch {
  }
  cacheData();
  return true;
}

async function load(force = false): Promise<void> {
  if (loading) return;
  if (!force && data && Date.now() - data.at < TTL) return;
  if (username) {
    loading = true;
    failure = "";
    render();
    try {
      await fetchPublic(username);
    } catch (error) {
      failure = data
        ? ""
        : error instanceof Error
          ? error.message
          : "Could not reach GitHub. Check the connection and try again.";
    } finally {
      loading = false;
      render();
    }
    return;
  }
  if (!token) return;
  loading = true;
  failure = "";
  render();
  try {
    await fetchWithToken(token);
  } catch (error) {
    failure = data
      ? ""
      : error instanceof Error
        ? error.message
        : "Could not reach GitHub. Check the connection and try again.";
  } finally {
    loading = false;
    render();
  }
}

function signOut(message = ""): void {
  token = "";
  username = "";
  data = null;
  failure = "";
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    localStorage.removeItem(CACHE_KEY);
  } catch {
  }
  signInError(message);
  const input = $<HTMLInputElement>("gh-value");
  if (input) input.value = "";
  paintModeHint("");
  render();
}

function paintModeHint(value: string): void {
  const hint = $("gh-mode");
  if (!hint) return;
  const text = value.trim();
  hint.textContent = !text
    ? "Public · no token needed"
    : looksLikeToken(text)
      ? "Token · your own stats"
      : "Public profile · no token needed";
}

export function refreshGithub(force = false): void {
  if (!token && !username) {
    render();
    return;
  }
  render();
  void load(force);
}

export function bindGithub(): void {
  headings();
  try {
    token = localStorage.getItem(TOKEN_KEY) || "";
    username = token ? "" : localStorage.getItem(USER_KEY) || "";
  } catch {
    token = "";
    username = "";
  }
  const cached = readJson<GhData>(CACHE_KEY);
  data = cached && cached.login ? cached : null;
  render();

  $("gh-token-link")?.addEventListener("click", (event) => {
    event.stopPropagation();
    openExternal(TOKEN_URL);
  });
  const input = $<HTMLInputElement>("gh-value");
  input?.addEventListener("input", () => paintModeHint(input.value));
  $("gh-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const value = input?.value.trim() || "";
    const button = $<HTMLButtonElement>("gh-go");
    if (!value) {
      signInError("Type a username or paste a token first.");
      input?.focus();
      return;
    }
    const asToken = looksLikeToken(value);
    const login = cleanUsername(value);
    signInError("");
    failure = "";
    const run = async () => {
      if (button) {
        button.disabled = true;
        button.classList.add("is-loading");
        button.setAttribute("aria-label", "Checking GitHub");
        button.replaceChildren();
      }
      loading = true;
      render();
      let ok = false;
      try {
        ok = asToken
          ? await fetchWithToken(value)
          : login
            ? await fetchPublic(login)
            : false;
      } catch {
        failure = "Could not reach GitHub. Check the connection and try again.";
      } finally {
        loading = false;
        render();
        if (button) {
          button.disabled = false;
          button.classList.remove("is-loading");
          button.removeAttribute("aria-label");
          button.textContent = "Connect";
        }
      }
      if (ok) {
        signInError("");
        if (input) input.value = "";
        paintModeHint("");
        return;
      }
      const message = failure || "Could not connect that account.";
      failure = "";
      render();
      signInError(message);
      input?.focus();
    };
    void run();
  });
  $("gh-refresh")?.addEventListener("click", (event) => {
    event.stopPropagation();
    refreshGithub(true);
  });
  window.setInterval(() => {
    const notch = document.getElementById("notch");
    if (notch?.dataset.page !== "github" || notch.dataset.mode !== "open") return;
    refreshGithub(true);
  }, 60 * 1000);
  $("gh-signout")?.addEventListener("click", (event) => {
    event.stopPropagation();
    signOut();
  });
  input?.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      input.blur();
    }
  });
}
