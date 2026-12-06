import {
  approximateLocation,
  reverseGeocodeLocation,
  type CityLocation,
} from "../lib/location";

type Place = CityLocation;

type Day = {
  label: string;
  code: number;
  hi: number;
  lo: number;
  date: string;
  rain: number;
  wind: number;
  uv: number;
  sunrise: string;
  sunset: string;
};

type Hour = { label: string; code: number; temp: number; isDay: boolean; rain: number };

type WeatherData = {
  code: number;
  isDay: boolean;
  temp: number;
  feels: number;
  humidity: number;
  wind: number;
  rain: number;
  sunrise: string;
  sunset: string;
  daylight: string;
  days: Day[];
  hours: Hour[];
  alert: string | null;
  aqi: number | null;
  uv: number | null;
  at: number;
};

type GeoResult = {
  name: string;
  admin1?: string;
  country?: string;
  country_code?: string;
  latitude: number;
  longitude: number;
};

const PLACE_KEY = "piko:weather:place";
const CACHE_KEY = "piko:weather:cache";
const UNIT_KEY = "piko:weather:unit";
const SAVED_KEY = "piko:weather:saved";
const RANGE_KEY = "piko:weather:range";
const SAVED_MAX = 5;
const TTL = 2 * 60 * 1000;
const DEFAULT_PLACE: Place = {
  name: "Jakarta",
  region: "Jakarta",
  country: "Indonesia",
  lat: -6.2088,
  lon: 106.8456,
};

let place: Place | null = null;
let saved: Place[] = [];
let data: WeatherData | null = null;
let loading = false;
let errorText = "";
let requestId = 0;
let searchTimer = 0;
let unit: "c" | "f" = "c";
let figureKey = "";
let range: "days" | "hours" = "days";
let selectedDay: number | null = null;

const $ = <T extends HTMLElement>(id: string): T | null =>
  document.getElementById(id) as T | null;

function readJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
  }
}

function condition(code: number): { label: string; kind: string } {
  if (code === 0) return { label: "Clear", kind: "clear" };
  if (code === 1) return { label: "Mostly clear", kind: "clear" };
  if (code === 2) return { label: "Partly cloudy", kind: "partly" };
  if (code === 3) return { label: "Cloudy", kind: "cloud" };
  if (code === 45 || code === 48) return { label: "Foggy", kind: "fog" };
  if (code >= 51 && code <= 57) return { label: "Drizzle", kind: "rain" };
  if (code >= 61 && code <= 67) return { label: "Rain", kind: "rain" };
  if (code >= 71 && code <= 77) return { label: "Snow", kind: "snow" };
  if (code >= 80 && code <= 82) return { label: "Showers", kind: "rain" };
  if (code === 85 || code === 86) return { label: "Snow showers", kind: "snow" };
  if (code >= 95) return { label: "Thunderstorm", kind: "thunder" };
  return { label: "Cloudy", kind: "cloud" };
}

let weatherSvgId = 0;

function cloudBack(id: string): string {
  const shape =
    "M9.8 28.2h17a5.8 5.8 0 0 0 .4-11.6 8.7 8.7 0 0 0-16.6-1.4 6.6 6.6 0 0 0-.8 13z";
  return `<path d="${shape}" fill="#b3d5ef" opacity=".42" filter="url(#${id}-soft)"/><path d="${shape}" fill="url(#${id}-cloud-back)"/>`;
}

function cloudFront(id: string): string {
  const shape =
    "M8.6 29h18a5.6 5.6 0 0 0 .4-11.2 8.2 8.2 0 0 0-15.6-1.4A6.1 6.1 0 0 0 8.6 29z";
  return `<path d="${shape}" fill="#d9edfc" opacity=".4" filter="url(#${id}-soft)"/><path d="${shape}" fill="url(#${id}-cloud-front)"/>`;
}

function figureSvg(kind: string, isDay: boolean): string {
  const id = `wx-${++weatherSvgId}`;
  const svg = (content: string) =>
    `<svg viewBox="0 0 40 40" aria-hidden="true"><defs>
      <radialGradient id="${id}-sun-glow"><stop stop-color="#fff3a6" stop-opacity=".74"/><stop offset="1" stop-color="#ffc34c" stop-opacity="0"/></radialGradient>
      <linearGradient id="${id}-sun" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#fff0a0"/><stop offset=".58" stop-color="#ffd45c"/><stop offset="1" stop-color="#ffad45"/></linearGradient>
      <linearGradient id="${id}-cloud-front" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#f4fbff" stop-opacity=".98"/><stop offset=".52" stop-color="#d6eafa" stop-opacity=".94"/><stop offset="1" stop-color="#9dc3e2" stop-opacity=".96"/></linearGradient>
      <linearGradient id="${id}-cloud-back" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#d6eafd" stop-opacity=".88"/><stop offset="1" stop-color="#86afd3" stop-opacity=".9"/></linearGradient>
      <linearGradient id="${id}-rain" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#dcf1ff"/><stop offset="1" stop-color="#83bded"/></linearGradient>
      <linearGradient id="${id}-snow" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#fff"/><stop offset="1" stop-color="#b7ddf8"/></linearGradient>
      <linearGradient id="${id}-bolt" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#fff1a0"/><stop offset="1" stop-color="#ffc33e"/></linearGradient>
      <linearGradient id="${id}-fog" x1="0" y1="0" x2="1" y2="0"><stop stop-color="#eaf6ff" stop-opacity=".45"/><stop offset=".5" stop-color="#fff" stop-opacity=".9"/><stop offset="1" stop-color="#d9edfc" stop-opacity=".48"/></linearGradient>
      <filter id="${id}-soft" x="-25%" y="-30%" width="150%" height="170%"><feGaussianBlur stdDeviation="1.1"/></filter>
    </defs>${content}</svg>`;
  const sun =
    `<circle cx="15.5" cy="14" r="12" fill="url(#${id}-sun-glow)"/>` +
    `<circle cx="15.5" cy="14" r="7" fill="url(#${id}-sun)"/>`;
  const moon =
    `<path d="M24.1 5.2a9.5 9.5 0 1 0 6.3 14.1 10 10 0 0 1-6.3-14.1z" fill="#e8eef9"/>` +
    `<circle cx="10.4" cy="11.2" r="1" fill="#e8eef9"/><path d="m12 20 .7 1.6 1.6.7-1.6.7-.7 1.6-.7-1.6-1.6-.7 1.6-.7z" fill="#e8eef9"/>`;
  const drops = [12, 20, 28]
    .map(
      (x) =>
        `<path d="M${x} 30c-1.6 2.2-2 3.2-2 4.1a2 2 0 1 0 4 0c0-.9-.4-1.9-2-4.1z" fill="url(#${id}-rain)"/>`,
    )
    .join("");
  const flakes = [13, 20, 27]
    .map(
      (x) =>
        `<path d="m${x} 31.2 1 1.7 2 .1-1.4 1.4.5 2-2.1-.9-2.1.9.5-2-1.4-1.4 2-.1z" fill="url(#${id}-snow)"/>`,
    )
    .join("");
  const bolt = `<path d="M21.5 27.5H26l-4.3 6h3.4l-7 5.3 1.8-5h-3.3z" fill="url(#${id}-bolt)"/>`;
  const fog =
    `<rect x="8" y="31" width="24" height="1.8" rx=".9" fill="url(#${id}-fog)"/>` +
    `<rect x="11" y="34.5" width="18" height="1.8" rx=".9" fill="url(#${id}-fog)"/>` +
    `<rect x="14" y="38" width="12" height="1.5" rx=".75" fill="url(#${id}-fog)"/>`;
  const sunRays = [0, 45, 90, 135, 180, 225, 270, 315]
    .map(
      (angle) =>
        `<rect x="19" y="1.5" width="2" height="4" rx="1" fill="url(#${id}-sun)" transform="rotate(${angle} 20 20)"/>`,
    )
    .join("");
  const clear =
    `<circle cx="20" cy="20" r="15" fill="url(#${id}-sun-glow)"/>${sunRays}<circle cx="20" cy="20" r="6.6" fill="url(#${id}-sun)"/>`;
  const clearNight =
    `<path d="M24.1 7a10.2 10.2 0 1 0 6.4 15 10.8 10.8 0 0 1-6.4-15z" fill="#e8eef9"/>` +
    `<circle cx="11" cy="12" r="1.1" fill="#e8eef9"/><circle cx="12.8" cy="24" r=".8" fill="#e8eef9"/><path d="m31.2 9.5 1.1 2.2 2.2 1.1-2.2 1.1-1.1 2.2-1.1-2.2-2.2-1.1 2.2-1.1z" fill="#e8eef9"/>`;

  switch (kind) {
    case "clear":
      return svg(isDay ? clear : clearNight);
    case "partly":
      return svg(`${isDay ? sun : moon}${cloudBack(id)}${cloudFront(id)}`);
    case "rain":
      return svg(`${cloudBack(id)}${cloudFront(id)}${drops}`);
    case "snow":
      return svg(`${cloudBack(id)}${cloudFront(id)}${flakes}`);
    case "thunder":
      return svg(`${cloudBack(id)}${cloudFront(id)}${bolt}`);
    case "fog":
      return svg(`${cloudBack(id)}${cloudFront(id)}${fog}`);
    default:
      return svg(`${cloudBack(id)}${cloudFront(id)}`);
  }
}

function tempText(celsius: number): string {
  const value = unit === "f" ? celsius * 9 / 5 + 32 : celsius;
  return `${Math.round(value)}°`;
}

function setFigure(kind: string, isDay: boolean): void {
  const host = $("wx-figure");
  if (!host) return;
  const key = `${kind}:${isDay ? "day" : "night"}`;
  if (key === figureKey) return;
  figureKey = key;

  const next = document.createElement("span");
  next.className = "wx-mark";
  next.innerHTML = figureSvg(kind, isDay);
  const previous = host.lastElementChild as HTMLElement | null;
  host.append(next);
  if (!previous) return;

  const reduce =
    document.body.classList.contains("reduce-motion") ||
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduce || typeof next.animate !== "function") {
    previous.remove();
    return;
  }
  const out = previous.animate(
    [
      { opacity: 1, filter: "blur(0px)" },
      { opacity: 0, filter: "blur(2px)" },
    ],
    { duration: 240, easing: "cubic-bezier(.4, 0, 1, 1)", fill: "forwards" },
  );
  next.animate(
    [
      { opacity: 0, filter: "blur(2px)" },
      { opacity: 1, filter: "blur(0px)" },
    ],
    { duration: 360, easing: "cubic-bezier(.22, 1, .36, 1)", fill: "forwards" },
  );
  out.onfinish = () => previous.remove();
}

function clearFigure(): void {
  figureKey = "";
  $("wx-figure")?.replaceChildren();
}

function ago(at: number): string {
  const minutes = Math.max(0, Math.round((Date.now() - at) / 60000));
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  return `${hours}h ago`;
}

function clockTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "--";
  return date
    .toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", hour12: true })
    .toLowerCase();
}

function daylightLabel(sunrise: string, sunset: string): string {
  const start = new Date(sunrise).getTime();
  const end = new Date(sunset).getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return "--";
  const minutes = Math.round((end - start) / 60000);
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function shortDate(iso: string): string {
  const date = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
}

function hourLabel(iso: string, first: boolean): string {
  if (first) return "Now";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "--";
  return `${String(date.getHours()).padStart(2, "0")}:00`;
}

function aqiText(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "";
  return `AQI ${Math.round(value)}`;
}

function renderAir(): void {
  const host = $("wx-air");
  if (!host) return;
  const aqi = data?.aqi ?? null;
  const uv = data?.uv ?? null;
  const parts = [aqiText(aqi), uv !== null && Number.isFinite(uv) ? `UV ${Math.round(uv)}` : ""]
    .filter(Boolean);
  host.textContent = parts.join(" · ");
  host.hidden = parts.length === 0;
  host.classList.toggle("is-bad", aqi !== null && aqi > 100);
}

function renderStrip(): void {
  const strip = $("wx-days");
  if (!strip || !data) return;
  strip.classList.toggle("is-hours", range === "hours");
  if (range === "hours") {
    strip.innerHTML = data.hours
      .map(
        (hour, index) => `<div class="wx-day${index === 0 ? " is-today" : ""}" role="listitem">
          <span class="wx-day-name">${hour.label}</span>
          <span class="wx-day-icon" aria-hidden="true">${figureSvg(condition(hour.code).kind, hour.isDay)}</span>
          <span class="wx-day-v"><b>${tempText(hour.temp)}</b></span>
        </div>`,
      )
      .join("");
    return;
  }
  strip.innerHTML = data.days
    .map(
      (day, index) => `<div class="wx-day${day.label === "Today" ? " is-today" : ""}${
        selectedDay === index ? " is-on" : ""
      }" role="listitem" data-day="${index}" tabindex="0">
        <span class="wx-day-name">${day.label}</span>
        <span class="wx-day-icon" aria-hidden="true">${figureSvg(condition(day.code).kind, true)}</span>
        <span class="wx-day-v"><b>${tempText(day.hi)}</b><i>${tempText(day.lo)}</i></span>
      </div>`,
    )
    .join("");
}

function render(): void {
  const temp = $("wx-temp");
  const cond = $("wx-cond");
  const placeLine = $("wx-place-line");
  const placeName = $("wx-place-name");
  const days = $("wx-days");
  const updated = $("wx-updated");
  const dateLine = $("wx-date");
  if (!temp || !cond || !placeLine || !placeName || !days || !updated || !dateLine) return;

  placeName.textContent = place ? place.name : "Locating…";
  dateLine.textContent = new Date().toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "short",
  });
  renderAir();

  if (errorText && !data) {
    cond.textContent = errorText;
    temp.textContent = "--°";
    clearFigure();
    days.innerHTML = "";
    updated.textContent = "";
    return;
  }
  if (!data) {
    cond.textContent = loading ? "Looking outside…" : "No forecast yet";
    temp.textContent = "--°";
    clearFigure();
    days.innerHTML = "";
    updated.textContent = "";
    return;
  }

  const day = selectedDay !== null ? data.days[selectedDay] ?? null : null;
  const info = condition(day ? day.code : data.code);
  temp.textContent = tempText(day ? day.hi : data.temp);
  temp.dataset.tip = unit === "c" ? "Show Fahrenheit" : "Show Celsius";
  cond.textContent = info.label;
  setFigure(info.kind, day ? true : data.isDay);
  updated.textContent = ago(data.at);

  placeLine.textContent = day
    ? `${shortDate(day.date)} · Low ${tempText(day.lo)} · Rain ${Math.round(day.rain)}%`
    : data.alert ?? (place ? `${place.name}, ${place.country}`.replace(/, $/, "") : "");

  const sunrise = $("wx-sunrise");
  const sunset = $("wx-sunset");
  const daylight = $("wx-daylight");
  const daySunrise = day ? day.sunrise : data.sunrise;
  const daySunset = day ? day.sunset : data.sunset;
  if (sunrise) sunrise.textContent = clockTime(daySunrise);
  if (sunset) sunset.textContent = clockTime(daySunset);
  if (daylight) daylight.textContent = daylightLabel(daySunrise, daySunset);

  const rain = $("wx-rain");
  const humidity = $("wx-humidity");
  const wind = $("wx-wind");
  const feels = $("wx-feels");
  const feelsLabel = $("wx-feels-k");
  const humidityStat = $("wx-stat-humidity");
  if (rain) rain.textContent = `${Math.round(day ? day.rain : data.rain)}%`;
  if (humidity) humidity.textContent = `${Math.round(data.humidity)}%`;
  if (humidityStat) humidityStat.hidden = Boolean(day);
  if (wind) wind.textContent = `${Math.round(day ? day.wind : data.wind)} km/h`;
  if (feels) {
    feels.textContent = day
      ? Number.isFinite(day.uv)
        ? String(Math.round(day.uv))
        : "—"
      : tempText(data.feels);
  }
  if (feelsLabel) feelsLabel.textContent = day ? "UV" : "Feels";

  renderStrip();
}

function rainAlert(
  minutely: { time?: string[]; precipitation?: number[] } | undefined,
  nowIso: string,
): string | null {
  const times = minutely?.time ?? [];
  const values = minutely?.precipitation ?? [];
  if (!times.length || times.length !== values.length) return null;
  const start = new Date(nowIso).getTime();
  if (!Number.isFinite(start)) return null;
  const wet = 0.12;
  const minsAt = (index: number) => Math.round((new Date(times[index]).getTime() - start) / 60000);

  if (values[0] >= wet) {
    const stop = values.findIndex((value) => value < wet);
    if (stop < 0) return "Raining now";
    const minutes = minsAt(stop);
    if (minutes > 0 && minutes <= 120) return `Rain stops in ~${minutes} min`;
    return "Raining now";
  }
  const next = values.findIndex((value) => value >= wet);
  if (next < 0) return null;
  const minutes = minsAt(next);
  if (minutes <= 0 || minutes > 120) return null;
  return `Rain in ~${minutes} min`;
}

async function fetchAir(target: Place): Promise<{ aqi: number | null; uv: number | null }> {
  try {
    const response = await fetch(
      "https://air-quality-api.open-meteo.com/v1/air-quality?latitude=" +
        encodeURIComponent(String(target.lat)) +
        "&longitude=" +
        encodeURIComponent(String(target.lon)) +
        "&current=us_aqi,uv_index&timezone=auto",
    );
    if (!response.ok) return { aqi: null, uv: null };
    const body = (await response.json()) as {
      current?: { us_aqi?: number; uv_index?: number };
    };
    return {
      aqi: typeof body.current?.us_aqi === "number" ? body.current.us_aqi : null,
      uv: typeof body.current?.uv_index === "number" ? body.current.uv_index : null,
    };
  } catch {
    return { aqi: null, uv: null };
  }
}

async function fetchForecast(target: Place): Promise<void> {
  const mine = ++requestId;
  loading = true;
  errorText = "";
  render();
  const url =
    "https://api.open-meteo.com/v1/forecast?latitude=" +
    encodeURIComponent(String(target.lat)) +
    "&longitude=" +
    encodeURIComponent(String(target.lon)) +
    "&current=temperature_2m,relative_humidity_2m,apparent_temperature,is_day,weather_code,wind_speed_10m" +
    "&hourly=temperature_2m,weather_code,is_day,precipitation_probability" +
    "&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,precipitation_probability_max,wind_speed_10m_max,uv_index_max" +
    "&minutely_15=precipitation&forecast_minutely_15=8" +
    "&timezone=auto&forecast_days=7&forecast_hours=14&wind_speed_unit=kmh";
  try {
    const [response, air] = await Promise.all([fetch(url), fetchAir(target)]);
    if (!response.ok) throw new Error(`Weather service said ${response.status}`);
    const body = (await response.json()) as {
      current?: Record<string, number> & { time?: string };
      hourly?: {
        time?: string[];
        temperature_2m?: number[];
        weather_code?: number[];
        is_day?: number[];
        precipitation_probability?: number[];
      };
      daily?: {
        time?: string[];
        weather_code?: number[];
        temperature_2m_max?: number[];
        temperature_2m_min?: number[];
        sunrise?: string[];
        sunset?: string[];
        precipitation_probability_max?: number[];
        wind_speed_10m_max?: number[];
        uv_index_max?: number[];
      };
      minutely_15?: { time?: string[]; precipitation?: number[] };
    };
    if (mine !== requestId) return;
    const current = body.current;
    const daily = body.daily;
    if (!current || !daily?.time?.length) throw new Error("The forecast came back empty");

    const days: Day[] = daily.time.slice(0, 7).map((iso, index) => ({
      date: iso,
      label:
        index === 0
          ? "Today"
          : new Date(`${iso}T12:00:00`).toLocaleDateString("en-GB", { weekday: "short" }),
      code: daily.weather_code?.[index] ?? 0,
      hi: daily.temperature_2m_max?.[index] ?? 0,
      lo: daily.temperature_2m_min?.[index] ?? 0,
      rain: daily.precipitation_probability_max?.[index] ?? 0,
      wind: daily.wind_speed_10m_max?.[index] ?? 0,
      uv: daily.uv_index_max?.[index] ?? Number.NaN,
      sunrise: daily.sunrise?.[index] ?? "",
      sunset: daily.sunset?.[index] ?? "",
    }));

    const hourly = body.hourly;
    const nowKey = (current.time ?? "").slice(0, 13);
    let hourStart = hourly?.time?.findIndex((t) => t.slice(0, 13) >= nowKey) ?? -1;
    if (hourStart < 0) hourStart = 0;
    const hours: Hour[] = (hourly?.time ?? [])
      .slice(hourStart, hourStart + 12)
      .map((iso, index) => ({
        label: hourLabel(iso, index === 0),
        code: hourly?.weather_code?.[hourStart + index] ?? 0,
        temp: hourly?.temperature_2m?.[hourStart + index] ?? 0,
        isDay: (hourly?.is_day?.[hourStart + index] ?? 1) === 1,
        rain: hourly?.precipitation_probability?.[hourStart + index] ?? 0,
      }));

    const sunrise = daily.sunrise?.[0] ?? "";
    const sunset = daily.sunset?.[0] ?? "";

    data = {
      code: current.weather_code ?? 0,
      isDay: (current.is_day ?? 1) === 1,
      temp: current.temperature_2m ?? 0,
      feels: current.apparent_temperature ?? current.temperature_2m ?? 0,
      humidity: current.relative_humidity_2m ?? 0,
      wind: current.wind_speed_10m ?? 0,
      rain: hours[0]?.rain ?? daily.precipitation_probability_max?.[0] ?? 0,
      sunrise,
      sunset,
      daylight: daylightLabel(sunrise, sunset),
      days,
      hours,
      alert: rainAlert(body.minutely_15, current.time ?? ""),
      aqi: air.aqi,
      uv: air.uv,
      at: Date.now(),
    };
    selectedDay = null;
    writeJson(CACHE_KEY, { place: target, data });
  } catch (error) {
    if (mine !== requestId) return;
    errorText = error instanceof Error ? error.message : "Weather is unavailable";
  } finally {
    if (mine === requestId) {
      loading = false;
      render();
    }
  }
}

function preciseFix(): Promise<{ lat: number; lon: number } | null> {
  if (!navigator.geolocation) return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const done = (value: { lat: number; lon: number } | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    window.setTimeout(() => done(null), 9000);
    navigator.geolocation.getCurrentPosition(
      (position) => done({ lat: position.coords.latitude, lon: position.coords.longitude }),
      () => done(null),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 5 * 60 * 1000 },
    );
  });
}

async function reverseGeocode(fix: { lat: number; lon: number }): Promise<Place> {
  return (
    (await reverseGeocodeLocation(fix)) ?? {
      name: "My location",
      region: "",
      country: "",
      ...fix,
    }
  );
}

async function relocate(): Promise<void> {
  const fix = await preciseFix();
  if (!fix) {
    if (!place) await locate();
    return;
  }
  place = await reverseGeocode(fix);
  writeJson(PLACE_KEY, place);
  selectedDay = null;
  render();
  await fetchForecast(place);
}

async function locate(): Promise<void> {
  const fix = await preciseFix();
  if (fix) {
    place = await reverseGeocode(fix);
    writeJson(PLACE_KEY, place);
    render();
    await fetchForecast(place);
    return;
  }
  const approximate = await approximateLocation();
  if (approximate) {
    place = approximate;
    writeJson(PLACE_KEY, place);
    render();
    await fetchForecast(place);
    return;
  }
  place = place ?? { ...DEFAULT_PLACE };
  render();
  await fetchForecast(place);
}

function openSearch(open: boolean): void {
  const form = $<HTMLFormElement>("wx-search");
  const input = $<HTMLInputElement>("wx-search-input");
  const results = $("wx-results");
  if (!form || !input || !results) return;
  form.hidden = !open;
  form.closest(".wx-view")?.classList.toggle("is-searching", open);
  if (!open) {
    results.innerHTML = "";
    return;
  }
  input.value = "";
  renderSavedList();
  window.setTimeout(() => input.focus(), 40);
}

function samePlace(a: Place, b: Place): boolean {
  return Math.abs(a.lat - b.lat) < 0.02 && Math.abs(a.lon - b.lon) < 0.02;
}

function isSaved(target: Place): boolean {
  return saved.some((entry) => samePlace(entry, target));
}

function toggleSaved(target: Place): boolean {
  if (isSaved(target)) {
    saved = saved.filter((entry) => !samePlace(entry, target));
  } else {
    saved = [target, ...saved].slice(0, SAVED_MAX);
  }
  writeJson(SAVED_KEY, saved);
  return isSaved(target);
}

const STAR =
  `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3.8 2.5 5.1 5.6.8-4 3.9.9 5.6-5-2.6-5 2.6.9-5.6-4-3.9 5.6-.8z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>`;

function renderSavedList(): void {
  const results = $("wx-results");
  if (!results) return;
  results.dataset.results = "";
  const locateRow = `<button class="wx-result is-locate" type="button" data-locate="1">
      <svg class="wx-result-pin" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3.2" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M12 2.6v2.6M12 18.8v2.6M2.6 12h2.6M18.8 12h2.6" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>
      <span class="wx-result-name">Use my location</span>
      <span class="wx-result-where">Exact GPS position</span>
    </button>`;
  if (!saved.length) {
    results.innerHTML = `${locateRow}<div class="wx-result is-dim">Type a city to search, or star one to keep it here.</div>`;
    return;
  }
  results.innerHTML =
    locateRow +
    saved
      .map(
        (entry, index) => `<button class="wx-result is-saved${
          place && samePlace(entry, place) ? " is-current" : ""
        }" type="button" role="option" data-saved="${index}">
          <span class="wx-result-name">${escapeText(entry.name)}</span>
          <span class="wx-result-where">${escapeText([entry.region, entry.country].filter(Boolean).join(", "))}</span>
          ${place && samePlace(entry, place) ? `<span class="wx-result-now">Now</span>` : ""}
        </button>`,
      )
      .join("");
}

function escapeText(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch] || ch));
}

async function searchCities(query: string): Promise<void> {
  const results = $("wx-results");
  if (!results) return;
  const text = query.trim();
  if (text.length < 2) {
    renderSavedList();
    return;
  }
  results.innerHTML = `<div class="wx-result is-dim">Searching…</div>`;
  try {
    const response = await fetch(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(text)}&count=6&language=en&format=json`,
    );
    if (!response.ok) throw new Error("lookup failed");
    const body = (await response.json()) as { results?: GeoResult[] };
    const found = body.results ?? [];
    if (!found.length) {
      results.innerHTML = `<div class="wx-result is-dim">No city matches “${escapeText(text)}”</div>`;
      return;
    }
    results.innerHTML = found
      .map((item, index) => {
        const where = [item.admin1, item.country].filter(Boolean).join(", ");
        const entry: Place = {
          name: item.name,
          region: item.admin1 || item.name,
          country: item.country || "",
          lat: item.latitude,
          lon: item.longitude,
        };
        return `<div class="wx-result-row">
          <button class="wx-result" type="button" role="option" data-index="${index}">
            <span class="wx-result-name">${escapeText(item.name)}</span>
            <span class="wx-result-where">${escapeText(where)}</span>
          </button>
          <button class="wx-result-star${isSaved(entry) ? " is-on" : ""}" type="button" data-star="${index}"
            aria-pressed="${isSaved(entry)}" aria-label="Save ${escapeText(item.name)}" title="Save city">${STAR}</button>
        </div>`;
      })
      .join("");
    results.dataset.results = JSON.stringify(found);
  } catch {
    results.innerHTML = `<div class="wx-result is-dim">Could not search right now</div>`;
  }
}

function showPlace(target: Place): void {
  place = target;
  writeJson(PLACE_KEY, target);
  data = null;
  selectedDay = null;
  openSearch(false);
  render();
  void fetchForecast(target);
}

export function closeWeatherSearch(): void {
  openSearch(false);
}

export function refreshWeather(force = false): void {
  if (!place) {
    void locate();
    return;
  }
  render();
  if (loading) return;
  if (!force && data && Date.now() - data.at < TTL) return;
  void fetchForecast(place);
}

export function bindWeather(): void {
  const cached = readJson<{ place: Place; data: WeatherData }>(CACHE_KEY);
  const savedPlace = readJson<Place>(PLACE_KEY);
  place = savedPlace ?? cached?.place ?? null;
  data = cached && place && samePlace(place, cached.place) ? cached.data : null;
  unit = readJson<"c" | "f">(UNIT_KEY) === "f" ? "f" : "c";
  range = readJson<"days" | "hours">(RANGE_KEY) === "hours" ? "hours" : "days";
  saved = readJson<Place[]>(SAVED_KEY) ?? [];
  document
    .querySelectorAll<HTMLElement>("[data-range]")
    .forEach((button) => button.classList.toggle("is-on", button.dataset.range === range));
  render();

  $("wx-temp")?.addEventListener("click", (event) => {
    event.stopPropagation();
    unit = unit === "c" ? "f" : "c";
    writeJson(UNIT_KEY, unit);
    render();
  });
  $("wx-refresh")?.addEventListener("click", (event) => {
    event.stopPropagation();
    refreshWeather(true);
  });
  document.querySelectorAll<HTMLElement>("[data-range]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      const next = button.dataset.range === "hours" ? "hours" : "days";
      if (next === range) return;
      range = next;
      writeJson(RANGE_KEY, range);
      selectedDay = null;
      document
        .querySelectorAll<HTMLElement>("[data-range]")
        .forEach((item) => item.classList.toggle("is-on", item.dataset.range === range));
      render();
    });
  });
  window.setInterval(() => {
    if (document.getElementById("notch")?.dataset.page === "weather") refreshWeather(true);
  }, 5 * 60 * 1000);
  $("wx-place")?.addEventListener("click", (event) => {
    event.stopPropagation();
    openSearch(true);
  });
  $("wx-search-close")?.addEventListener("click", (event) => {
    event.stopPropagation();
    openSearch(false);
  });
  const input = $<HTMLInputElement>("wx-search-input");
  input?.addEventListener("input", () => {
    window.clearTimeout(searchTimer);
    const value = input.value;
    searchTimer = window.setTimeout(() => void searchCities(value), 280);
  });
  input?.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      openSearch(false);
    }
  });
  $("wx-search")?.addEventListener("submit", (event) => event.preventDefault());
  $("wx-days")?.addEventListener("click", (event) => {
    if (range !== "days") return;
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>(".wx-day[data-day]");
    if (!target) return;
    const index = Number(target.dataset.day);
    selectedDay = selectedDay === index ? null : index;
    render();
  });
  $("wx-days")?.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>(".wx-day[data-day]");
    if (!target) return;
    event.preventDefault();
    const index = Number(target.dataset.day);
    selectedDay = selectedDay === index ? null : index;
    render();
  });
  $("wx-results")?.addEventListener("click", (event) => {
    const node = event.target as HTMLElement | null;
    const list = $("wx-results");
    if (!list) return;

    const star = node?.closest<HTMLElement>("[data-star]");
    if (star && list.dataset.results) {
      const found = JSON.parse(list.dataset.results) as GeoResult[];
      const picked = found[Number(star.dataset.star)];
      if (!picked) return;
      const entry: Place = {
        name: picked.name,
        region: picked.admin1 || picked.name,
        country: picked.country || "",
        lat: picked.latitude,
        lon: picked.longitude,
      };
      const on = toggleSaved(entry);
      star.classList.toggle("is-on", on);
      star.setAttribute("aria-pressed", String(on));
      return;
    }

    if (node?.closest("[data-locate]")) {
      openSearch(false);
      void relocate();
      return;
    }

    const savedRow = node?.closest<HTMLElement>("[data-saved]");
    if (savedRow) {
      const entry = saved[Number(savedRow.dataset.saved)];
      if (entry) showPlace(entry);
      return;
    }

    const row = node?.closest<HTMLElement>(".wx-result[data-index]");
    if (!row || !list.dataset.results) return;
    const found = JSON.parse(list.dataset.results) as GeoResult[];
    const picked = found[Number(row.dataset.index)];
    if (!picked) return;
    showPlace({
      name: picked.name,
      region: picked.admin1 || picked.name,
      country: picked.country || "",
      lat: picked.latitude,
      lon: picked.longitude,
    });
  });
}
