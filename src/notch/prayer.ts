import { icon, type GlyphName } from "../lib/icons";
import { approximateLocation, reverseGeocodeLocation, type CityLocation } from "../lib/location";
import { onPrefsChange, readPrefs, type Prefs } from "../lib/prefs";
import { isDueInMinute, preReminderTime } from "../lib/prayer-reminder";

type TemporalApi = typeof import("temporal-polyfill").Temporal;
type ZonedDateTime = ReturnType<TemporalApi["Now"]["zonedDateTimeISO"]>;
type PrayerId = "fajr" | "dhuhr" | "asr" | "maghrib" | "isha";
type PrayerTimes = Record<PrayerId, string> & { sunrise: string; sunset: string };
type PrayerEvent = {
  id: string;
  label: string;
  time: string | null;
  when?: string;
  offsetMinutes?: number;
};
type PrayerDay = {
  date: string;
  timeZone: string;
  times: PrayerTimes | null;
  events?: PrayerEvent[];
};
type PrayerSchedule = {
  today: PrayerDay;
  tomorrow: PrayerDay;
  sourceKey: string;
  fetchedAt: number;
};
type GeoPoint = { latitude: number; longitude: number };
type PrayerReminder = { id: string; title: string; body: string; at: number };
type PrayerHandlers = {
  notify: (reminder: PrayerReminder) => void;
  chime: () => void;
  pauseMedia: () => void;
  openSettings: () => void;
};

const PRAYERS: { id: PrayerId; label: string; apiLabel: string }[] = [
  { id: "fajr", label: "Subuh", apiLabel: "Fajr" },
  { id: "dhuhr", label: "Dzuhur", apiLabel: "Dhuhr" },
  { id: "asr", label: "Ashar", apiLabel: "Asr" },
  { id: "maghrib", label: "Maghrib", apiLabel: "Maghrib" },
  { id: "isha", label: "Isya", apiLabel: "Isha" },
];
const RELIGION_GLYPHS: Record<Prefs["prayerReligion"], GlyphName> = {
  islam: "mosque",
  christianity: "cross",
  judaism: "starDavid",
  hinduism: "om",
  buddhism: "dharmachakra",
  sikhism: "khanda",
  confucianism: "yinYang",
};
const REFRESH_AGE = 30 * 60 * 1000;
// Top and bottom of the timeline arc, in px. The curve and its dots derive
// from the same two numbers, so a node always sits exactly on the line.
const ARC_TOP = 4;
const ARC_BOTTOM = 26;

const view = document.getElementById("prayer-view") as HTMLDivElement | null;
const faithIcon = document.getElementById("prayer-faith-icon") as HTMLSpanElement | null;
const refreshButton = document.getElementById("prayer-refresh") as HTMLButtonElement | null;
const settingsButton = document.getElementById("prayer-settings") as HTMLButtonElement | null;
const nextKicker = document.getElementById("prayer-next-kicker") as HTMLSpanElement | null;
const nextName = document.getElementById("prayer-next-name") as HTMLSpanElement | null;
const nextAt = document.getElementById("prayer-next-at") as HTMLSpanElement | null;
const countdown = document.getElementById("prayer-countdown") as HTMLSpanElement | null;
const timesList = document.getElementById("prayer-times") as HTMLDivElement | null;
const locationLabel = document.getElementById("prayer-location") as HTMLSpanElement | null;
const errorLabel = document.getElementById("prayer-error") as HTMLDivElement | null;
const daylightFoot = document.getElementById("prayer-daylight-foot") as HTMLDivElement | null;
const sunriseValue = document.getElementById("prayer-sunrise") as HTMLSpanElement | null;
const sunsetValue = document.getElementById("prayer-sunset") as HTMLSpanElement | null;
const daylightValue = document.getElementById("prayer-daylight") as HTMLSpanElement | null;
const timeline = timesList?.closest<HTMLElement>(".prayer-timeline") ?? null;
const timelinePath = document.querySelector<SVGPathElement>(".prayer-timeline-line path");

let prefs = readPrefs();
let handlers: PrayerHandlers | null = null;
let temporal: TemporalApi | null = null;
let temporalLoad: Promise<TemporalApi> | null = null;
let schedule: PrayerSchedule | null = null;
let loading = false;
let errorMessage = "";
let requestId = 0;
let controller: AbortController | null = null;
let refreshTimer = 0;
let lastReminderCheck = "";
let renderedRowsSignature = "";
let detectedPlace: CityLocation | null = null;
const sentReminders = new Set<string>();

function getTemporal(): Promise<TemporalApi> {
  if (temporal) return Promise.resolve(temporal);
  if (!temporalLoad) {
    // Keep prayer-event math timezone-aware on WebView2 versions without native Temporal.
    const native = (globalThis as typeof globalThis & { Temporal?: TemporalApi }).Temporal;
    temporalLoad = native
      ? Promise.resolve(native)
      : import("temporal-polyfill").then((module) => module.Temporal);
    temporalLoad = temporalLoad
      .then((api) => {
        temporal = api;
        return api;
      })
      .catch((error: unknown) => {
        temporalLoad = null;
        throw error;
      });
  }
  return temporalLoad;
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function isoDateFromApi(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{1,2})-(\d{1,2})-(\d{4})$/.exec(value);
  if (!match) return null;
  return `${match[3]}-${match[2].padStart(2, "0")}-${match[1].padStart(2, "0")}`;
}

function apiDateFromIso(value: string): string {
  const [year, month, day] = value.split("-");
  return `${day}-${month}-${year}`;
}

function dateInTimeZone(api: TemporalApi, timeZone: string): string {
  return api.Now.zonedDateTimeISO(timeZone).toPlainDate().toString();
}

function addDays(api: TemporalApi, date: string, days: number): string {
  return api.PlainDate.from(date).add({ days }).toString();
}

function isClockTime(value: unknown): value is string {
  return typeof value === "string" && /^([01]?\d|2[0-3]):[0-5]\d/.test(value);
}

function parsePrayerResponse(
  payload: unknown,
): Omit<PrayerDay, "date" | "events"> & { date: string | null } {
  const root = record(payload);
  const data = record(root?.data);
  const meta = record(data?.meta);
  const timings = record(data?.timings);
  if (root?.code !== 200 || !data || !timings) {
    throw new Error("The schedule service could not calculate times for this location.");
  }

  const timeZone = typeof meta?.timezone === "string" ? meta.timezone : "";
  try {
    new Intl.DateTimeFormat("en", { timeZone });
  } catch {
    throw new Error("The schedule service returned an invalid time zone.");
  }

  const times = {} as PrayerTimes;
  for (const prayer of PRAYERS) {
    const value = timings[prayer.apiLabel];
    if (!isClockTime(value)) {
      throw new Error("The schedule service returned incomplete prayer times.");
    }
    times[prayer.id] = value.slice(0, 5);
  }
  const sunrise = timings.Sunrise;
  const sunset = timings.Sunset;
  if (!isClockTime(sunrise) || !isClockTime(sunset)) {
    throw new Error("The schedule service returned incomplete daylight times.");
  }
  times.sunrise = sunrise.slice(0, 5);
  times.sunset = sunset.slice(0, 5);
  const date = record(record(data.date)?.gregorian)?.date;
  return { date: isoDateFromApi(date), timeZone, times };
}

async function fetchDay(
  location: GeoPoint | null,
  city: string,
  country: string,
  method: Prefs["prayerMethod"],
  date: string | null,
  signal: AbortSignal,
): Promise<PrayerDay> {
  const endpoint = location ? "timings" : "timingsByCity";
  const datePath = date ? `/${apiDateFromIso(date)}` : "";
  const url = new URL(`https://api.aladhan.com/v1/${endpoint}${datePath}`);
  if (location) {
    url.searchParams.set("latitude", String(location.latitude));
    url.searchParams.set("longitude", String(location.longitude));
  } else {
    url.searchParams.set("city", city);
    url.searchParams.set("country", country);
  }
  url.searchParams.set("method", method);

  const response = await fetch(url, { signal });
  if (!response.ok) {
    if (response.status >= 500) {
      throw new Error("Prayer service is temporarily unavailable. Try again.");
    }
    throw new Error(`Prayer service rejected the request (${response.status}). Check the city and method.`);
  }
  const parsed = parsePrayerResponse(await response.json());
  const resolvedDate = date ?? parsed.date;
  if (!resolvedDate) throw new Error("The schedule service returned no date.");
  if (date && parsed.date && parsed.date !== date) {
    throw new Error("The schedule service returned times for a different date.");
  }
  return { ...parsed, date: resolvedDate };
}

function requestDeviceLocation(): Promise<GeoPoint> {
  if (!navigator.geolocation) {
    return Promise.reject(new Error("Location access is unavailable in this app."));
  }
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ latitude: coords.latitude, longitude: coords.longitude }),
      (error) => {
        const message =
          error.code === error.PERMISSION_DENIED
            ? "Location permission was denied. Allow access or choose a city."
            : error.code === error.TIMEOUT
              ? "Finding your location timed out. Try again."
              : "Could not determine your location. Try again.";
        reject(new Error(message));
      },
      { enableHighAccuracy: false, maximumAge: 15 * 60 * 1000, timeout: 12_000 },
    );
  });
}

async function getLocation(signal: AbortSignal): Promise<GeoPoint> {
  try {
    const fix = await requestDeviceLocation();
    const place = await reverseGeocodeLocation(
      { lat: fix.latitude, lon: fix.longitude },
      signal,
    );
    detectedPlace = place ?? await approximateLocation(signal);
    return fix;
  } catch (error) {
    if (signal.aborted) throw error;
    const approximate = await approximateLocation(signal);
    if (approximate) {
      detectedPlace = approximate;
      return { latitude: approximate.lat, longitude: approximate.lon };
    }
    throw error;
  }
}

function savedCityLocation(current: Prefs): GeoPoint | null {
  if (current.prayerLatitude === null || current.prayerLongitude === null) return null;
  return { latitude: current.prayerLatitude, longitude: current.prayerLongitude };
}

function sourceKeyFor(current: Prefs): string {
  const locationKey =
    current.prayerLocation === "city"
      ? `city:${current.prayerCity.trim().toLowerCase()}:${current.prayerCountry.trim().toLowerCase()}:${current.prayerLatitude}:${current.prayerLongitude}`
      : "device-location";
  return `${locationKey}:${current.prayerReligion}:${current.prayerReligion === "islam" ? current.prayerMethod : ""}`;
}

function offsetFor(id: PrayerId, current: Prefs): number {
  return current.prayerFineTune === "all" || current.prayerFineTune === id
    ? current.prayerShift
    : 0;
}

function eventsFor(day: PrayerDay): PrayerEvent[] {
  if (prefs.prayerReligion === "confucianism") return [];
  if (prefs.prayerReligion === "judaism") return day.events ?? [];
  const times = day.times;
  if (!times) return [];

  switch (prefs.prayerReligion) {
    case "islam":
      return PRAYERS.map(({ id, label }) => ({ id, label, time: times[id] }));
    case "christianity":
      return [
        { id: "lauds", label: "Morning prayer", time: times.sunrise },
        { id: "daytime", label: "Daytime prayer", time: times.dhuhr },
        { id: "vespers", label: "Evening prayer", time: times.sunset },
        { id: "compline", label: "Night prayer", time: null, when: "Before bed" },
      ];
    case "hinduism":
      return [
        { id: "pratah", label: "Morning Sandhya", time: times.sunrise },
        { id: "madhyahna", label: "Midday Sandhya", time: times.dhuhr },
        { id: "sayam", label: "Evening Sandhya", time: times.sunset },
      ];
    case "buddhism":
      return [
        { id: "morning", label: "Morning practice", time: times.sunrise },
        { id: "evening", label: "Evening practice", time: times.sunset },
      ];
    case "sikhism":
      return [
        { id: "amrit-vela", label: "Amrit Vela", time: null, when: "Before dawn" },
        { id: "rehras", label: "Rehras", time: times.sunset },
        { id: "sohila", label: "Kirtan Sohila", time: null, when: "Before bed" },
      ];
  }
}

function formatClockInZone(value: unknown, timeZone: string): string {
  if (typeof value !== "string") throw new Error("The Jewish times service returned incomplete data.");
  const instant = new Date(value);
  if (!Number.isFinite(instant.getTime())) {
    throw new Error("The Jewish times service returned an invalid time.");
  }
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);
  const hour = parts.find((part) => part.type === "hour")?.value;
  const minute = parts.find((part) => part.type === "minute")?.value;
  if (!hour || !minute) throw new Error("The Jewish times service returned an invalid time.");
  return `${hour}:${minute}`;
}

function parseGeoResult(value: unknown): (GeoPoint & { name: string; country: string }) | null {
  const result = record(value);
  if (
    typeof result?.name !== "string" ||
    typeof result.country !== "string" ||
    typeof result.latitude !== "number" ||
    !Number.isFinite(result.latitude) ||
    typeof result.longitude !== "number" ||
    !Number.isFinite(result.longitude)
  ) {
    return null;
  }
  return {
    name: result.name,
    country: result.country,
    latitude: result.latitude,
    longitude: result.longitude,
  };
}

async function resolveCityLocation(
  city: string,
  country: string,
  signal: AbortSignal,
): Promise<GeoPoint> {
  const url = new URL("https://geocoding-api.open-meteo.com/v1/search");
  url.searchParams.set("name", city);
  url.searchParams.set("count", "30");
  url.searchParams.set("language", "en");
  url.searchParams.set("format", "json");
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`Could not resolve ${city}, ${country} for the Jewish schedule.`);
  const body = record(await response.json());
  const results = Array.isArray(body?.results)
    ? body.results.map(parseGeoResult).filter((result) => result !== null)
    : [];
  const matchingCountry = results.filter(
    (result) => result.country.toLowerCase() === country.toLowerCase(),
  );
  const match =
    matchingCountry.find((result) => result.name.toLowerCase() === city.toLowerCase()) ??
    matchingCountry[0];
  if (!match) throw new Error(`Could not resolve ${city}, ${country} for the Jewish schedule.`);
  return { latitude: match.latitude, longitude: match.longitude };
}

async function fetchJewishEvents(
  location: GeoPoint,
  date: string,
  timeZone: string,
  signal: AbortSignal,
): Promise<PrayerEvent[]> {
  const url = new URL("https://www.hebcal.com/zmanim");
  url.searchParams.set("cfg", "json");
  url.searchParams.set("latitude", String(location.latitude));
  url.searchParams.set("longitude", String(location.longitude));
  url.searchParams.set("tzid", timeZone);
  url.searchParams.set("date", date);
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error("Jewish times are temporarily unavailable. Try again.");
  }
  const payload = record(await response.json());
  if (payload?.date !== date) {
    throw new Error("The Jewish times service returned data for a different date.");
  }
  const times = record(payload.times);
  if (!times) throw new Error("The Jewish times service returned incomplete data.");
  return [
    { id: "shacharit", label: "Shacharit", time: formatClockInZone(times.sunrise, timeZone) },
    { id: "mincha", label: "Mincha", time: formatClockInZone(times.minchaGedola, timeZone) },
    { id: "maariv", label: "Maariv", time: formatClockInZone(times.tzeit7083deg, timeZone) },
  ];
}

function eventMoment(
  api: TemporalApi,
  day: PrayerDay,
  event: PrayerEvent,
): ZonedDateTime | null {
  if (!event.time) return null;
  const base = api.PlainDate.from(day.date).toPlainDateTime(api.PlainTime.from(event.time));
  const islamPrayerId = PRAYERS.find(({ id }) => id === event.id)?.id;
  const offset =
    prefs.prayerReligion === "islam" && islamPrayerId
      ? offsetFor(islamPrayerId, prefs)
      : event.offsetMinutes ?? 0;
  return base
    .add({ minutes: offset })
    .toZonedDateTime(day.timeZone, { disambiguation: "compatible" });
}

type UpcomingEvent = { event: PrayerEvent; day: PrayerDay; moment: ZonedDateTime };

function nextPrayer(api: TemporalApi): UpcomingEvent | null {
  if (!schedule) return null;
  const now = api.Now.zonedDateTimeISO(schedule.today.timeZone);
  const upcoming = [schedule.today, schedule.tomorrow]
    .flatMap((day) =>
      eventsFor(day).flatMap((event) => {
        const moment = eventMoment(api, day, event);
        return moment ? [{ event, day, moment }] : [];
      }),
    )
    .filter(({ moment }) => moment.epochMilliseconds > now.epochMilliseconds)
    .sort((a, b) => a.moment.epochMilliseconds - b.moment.epochMilliseconds);
  return upcoming[0] ?? null;
}

function displayTime(event: ZonedDateTime): string {
  return event.toLocaleString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: prefs.clock24 ? "h23" : "h12",
  });
}

function durationText(api: TemporalApi, event: ZonedDateTime): string {
  const now = api.Now.zonedDateTimeISO(event.timeZoneId);
  const minutesUntil = Math.max(0, Math.ceil((event.epochMilliseconds - now.epochMilliseconds) / 60_000));
  const hours = Math.floor(minutesUntil / 60);
  const minutes = minutesUntil % 60;
  return hours ? `${hours}h ${String(minutes).padStart(2, "0")}m` : `${minutes}m`;
}

function locationText(): string {
  if (prefs.prayerLocation !== "my-location") {
    return [prefs.prayerCity, prefs.prayerCountry].filter(Boolean).join(", ");
  }
  if (detectedPlace) {
    return [detectedPlace.name, detectedPlace.country].filter(Boolean).join(", ");
  }
  return loading ? "Finding location" : "Location unavailable";
}

function renderFaithIcon(): void {
  if (!faithIcon) return;
  const glyph = RELIGION_GLYPHS[prefs.prayerReligion];
  if (faithIcon.dataset.glyph === glyph) return;
  faithIcon.innerHTML = icon(glyph, "prayer-faith-icon-glyph");
  faithIcon.dataset.glyph = glyph;
}

function renderRows(api: TemporalApi): void {
  if (!timesList || !schedule) return;
  const today = schedule.today;
  const events = eventsFor(today);
  if (!events.length) {
    const empty = document.createElement("div");
    empty.className = "prayer-times-empty";
    empty.textContent = "No universal daily schedule";
    timesList.replaceChildren(empty);
    timesList.classList.add("is-empty");
    timeline?.classList.add("is-empty");
    timelinePath?.removeAttribute("d");
    return;
  }

  timesList.classList.remove("is-empty");
  timeline?.classList.remove("is-empty");
  timesList.style.gridTemplateColumns = `repeat(${events.length}, minmax(0, 1fr))`;
  // One smooth quadratic from the first to the last node. The control point
  // makes the midpoint sit on ARC_TOP, so it meets the middle dot exactly.
  const inset = 50 / events.length;
  if (events.length > 1) {
    timelinePath?.setAttribute(
      "d",
      `M ${inset} ${ARC_BOTTOM} Q 50 ${2 * ARC_TOP - ARC_BOTTOM} ${100 - inset} ${ARC_BOTTOM}`,
    );
  } else {
    timelinePath?.removeAttribute("d");
  }
  const rows = events.map((event, index) => {
    const item = document.createElement("div");
    item.className = "prayer-time";
    item.dataset.prayer = event.id;
    item.setAttribute("role", "listitem");
    const position = events.length === 1 ? 0.5 : index / (events.length - 1);
    const curve = Math.abs(position * 2 - 1);
    item.style.setProperty("--node-y", `${ARC_TOP + (ARC_BOTTOM - ARC_TOP) * curve * curve}px`);

    const dot = document.createElement("span");
    dot.className = "prayer-time-dot";
    dot.setAttribute("aria-hidden", "true");
    const name = document.createElement("span");
    name.className = "prayer-time-name";
    name.textContent = event.label;
    const time = document.createElement("span");
    time.className = "prayer-time-value";
    const moment = eventMoment(api, today, event);
    time.textContent = moment ? displayTime(moment) : event.when ?? "Flexible";
    item.append(dot, name, time);
    return item;
  });
  timesList.replaceChildren(...rows);
}

function clockMinutes(value: string): number | null {
  const [hours, minutes] = value.split(":").map(Number);
  return Number.isFinite(hours) && Number.isFinite(minutes) ? hours * 60 + minutes : null;
}

function renderDaylight(): void {
  const times = schedule?.today.times;
  if (!times?.sunrise || !times.sunset) {
    if (daylightFoot) daylightFoot.hidden = true;
    return;
  }
  if (daylightFoot) daylightFoot.hidden = false;
  if (sunriseValue && sunriseValue.textContent !== times.sunrise) {
    sunriseValue.textContent = times.sunrise;
  }
  if (sunsetValue && sunsetValue.textContent !== times.sunset) {
    sunsetValue.textContent = times.sunset;
  }
  const from = clockMinutes(times.sunrise);
  const to = clockMinutes(times.sunset);
  const minutes = from !== null && to !== null ? (to - from + 1440) % 1440 : null;
  const label =
    minutes === null
      ? ""
      : `Daylight ${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
  if (daylightValue && daylightValue.textContent !== label) {
    daylightValue.textContent = label;
  }
}

function render(api: TemporalApi): void {
  if (!view) return;
  renderFaithIcon();
  view.classList.toggle("is-loading", loading && !schedule);
  view.setAttribute("aria-busy", String(loading));
  refreshButton?.classList.toggle("is-loading", loading);
  if (locationLabel) {
    const label = locationText();
    locationLabel.textContent = label;
    locationLabel.title = label;
    locationLabel.setAttribute("aria-label", `Location: ${label}`);
  }
  timesList?.setAttribute(
    "aria-label",
    prefs.prayerReligion === "islam" ? "Today's prayer times" : "Today's observances",
  );
  if (errorLabel) {
    errorLabel.textContent = errorMessage;
    errorLabel.hidden = !errorMessage;
  }
  renderDaylight();
  if (!schedule) {
    nextKicker && (nextKicker.textContent = loading ? "Getting schedule" : "Next prayer");
    nextName && (nextName.textContent = loading ? "Loading" : "Unavailable");
    nextAt && (nextAt.textContent = "--:--");
    countdown && (countdown.textContent = "--h --m");
    const countdownContainer = countdown?.closest<HTMLElement>(".prayer-countdown");
    if (countdownContainer) countdownContainer.hidden = false;
    return;
  }

  const rowsSignature = JSON.stringify([
    schedule.today.date,
    schedule.today.times,
    schedule.today.events,
    prefs.prayerReligion,
    prefs.prayerFineTune,
    prefs.prayerShift,
  ]);
  if (rowsSignature !== renderedRowsSignature) {
    renderRows(api);
    renderedRowsSignature = rowsSignature;
  }
  const next = nextPrayer(api);
  if (next) {
    const countdownContainer = countdown?.closest<HTMLElement>(".prayer-countdown");
    if (countdownContainer) countdownContainer.hidden = false;
    if (nextKicker) nextKicker.textContent = prefs.prayerReligion === "islam" ? "Next prayer" : "Next observance";
    if (nextName) nextName.textContent = next.event.label;
    if (nextAt) nextAt.textContent = displayTime(next.moment);
    if (countdown) countdown.textContent = durationText(api, next.moment);
  } else if (prefs.prayerReligion === "confucianism") {
    if (nextKicker) nextKicker.textContent = "Daily observances";
    if (nextName) nextName.textContent = "No fixed times";
    if (nextAt) nextAt.textContent = "Varies";
    if (countdown) countdown.textContent = "";
    const countdownContainer = countdown?.closest<HTMLElement>(".prayer-countdown");
    if (countdownContainer) countdownContainer.hidden = true;
  } else {
    if (nextKicker) nextKicker.textContent = "Daily observances";
    if (nextName) nextName.textContent = "No upcoming event";
    if (nextAt) nextAt.textContent = "--:--";
    if (countdown) countdown.textContent = "";
    const countdownContainer = countdown?.closest<HTMLElement>(".prayer-countdown");
    if (countdownContainer) countdownContainer.hidden = true;
  }
  timesList?.querySelectorAll<HTMLElement>(".prayer-time").forEach((item) => {
    const active =
      next !== null &&
      next.event.id === item.dataset.prayer &&
      next.day.date === schedule?.today.date;
    if (active) item.setAttribute("aria-current", "true");
    else item.removeAttribute("aria-current");
  });
}

function updateView(): void {
  if (!temporal) return;
  if (schedule) {
    const nextDate = dateInTimeZone(temporal, schedule.today.timeZone);
    if (nextDate !== schedule.today.date && !loading) void refreshPrayer(true);
  }
  render(temporal);
}

function rememberReminder(id: string): boolean {
  if (sentReminders.has(id)) return false;
  sentReminders.add(id);
  if (sentReminders.size > 40) {
    const oldest = sentReminders.values().next().value;
    if (oldest) sentReminders.delete(oldest);
  }
  return true;
}

function checkReminders(): void {
  if (!temporal || !schedule || !handlers) return;
  const now = temporal.Now.zonedDateTimeISO(schedule.today.timeZone);
  const nowMinute = now.with({ second: 0, millisecond: 0, microsecond: 0, nanosecond: 0 });
  const checkKey = nowMinute.toString();
  if (checkKey === lastReminderCheck) return;
  lastReminderCheck = checkKey;

  for (const day of [schedule.today, schedule.tomorrow]) {
    for (const event of eventsFor(day)) {
      const moment = eventMoment(temporal, day, event);
      if (!moment) continue;
      const eventKey = `${moment.toString()}:${event.id}`;
      const eventMs = moment.epochMilliseconds;
      const preMs = preReminderTime(eventMs);
      if (
        prefs.prayerPreReminder &&
        isDueInMinute(nowMinute.epochMilliseconds, preMs) &&
        rememberReminder(`${eventKey}:before`)
      ) {
        if (prefs.prayerSound) handlers.chime();
        handlers.notify({
          id: `prayer:${eventKey}:before`,
          title: `${event.label} in 10 minutes`,
          body: `${displayTime(moment)} · ${locationText()}`,
          at: Date.now(),
        });
      }
      if (
        prefs.prayerReminder &&
        isDueInMinute(nowMinute.epochMilliseconds, eventMs) &&
        rememberReminder(`${eventKey}:now`)
      ) {
        if (prefs.prayerSound) handlers.chime();
        if (prefs.prayerPauseMedia) handlers.pauseMedia();
        handlers.notify({
          id: `prayer:${eventKey}:now`,
          title: `${event.label} time`,
          body: `It is ${displayTime(moment)} · ${locationText()}`,
          at: Date.now(),
        });
      }
    }
  }
}

export function refreshPrayer(force = false): void {
  if (!view) return;
  const run = async () => {
    const api = await getTemporal();
    const sourceKey = sourceKeyFor(prefs);
    const currentDate = schedule
      ? dateInTimeZone(api, schedule.today.timeZone)
      : "";
    if (
      !force &&
      schedule?.sourceKey === sourceKey &&
      schedule.today.date === currentDate &&
      Date.now() - schedule.fetchedAt < REFRESH_AGE
    ) {
      updateView();
      return;
    }

    controller?.abort();
    const activeController = new AbortController();
    controller = activeController;
    const thisRequest = ++requestId;
    if (schedule && schedule.sourceKey !== sourceKey) {
      schedule = null;
      renderedRowsSignature = "";
      timesList?.replaceChildren();
    }
    loading = true;
    errorMessage = "";
    render(api);
    const timeout = window.setTimeout(() => activeController.abort(), 18_000);
    try {
      const location =
        prefs.prayerLocation === "my-location"
          ? await getLocation(activeController.signal)
          : savedCityLocation(prefs);
      if (prefs.prayerReligion === "confucianism") {
        const timeZone = api.Now.zonedDateTimeISO().timeZoneId;
        const todayDate = dateInTimeZone(api, timeZone);
        schedule = {
          today: { date: todayDate, timeZone, times: null, events: [] },
          tomorrow: { date: addDays(api, todayDate, 1), timeZone, times: null, events: [] },
          sourceKey,
          fetchedAt: Date.now(),
        };
        renderedRowsSignature = "";
        return;
      }

      const city = prefs.prayerCity.trim();
      const country = prefs.prayerCountry.trim();
      if (!location && (!city || !country)) {
        throw new Error("Choose a city and country in Prayer settings.");
      }
      const bootstrap = await fetchDay(
        location,
        city,
        country,
        prefs.prayerMethod,
        null,
        activeController.signal,
      );
      const todayDate = dateInTimeZone(api, bootstrap.timeZone);
      const tomorrowDate = addDays(api, todayDate, 1);
      const today =
        bootstrap.date === todayDate
          ? bootstrap
          : await fetchDay(
              location,
              city,
              country,
              prefs.prayerMethod,
              todayDate,
              activeController.signal,
            );
      const tomorrow = await fetchDay(
        location,
        city,
        country,
        prefs.prayerMethod,
        tomorrowDate,
        activeController.signal,
      );
      if (thisRequest !== requestId) return;

      if (prefs.prayerReligion === "judaism") {
        const jewishLocation = location ?? (await resolveCityLocation(city, country, activeController.signal));
        today.events = await fetchJewishEvents(
          jewishLocation,
          todayDate,
          today.timeZone,
          activeController.signal,
        );
        tomorrow.events = await fetchJewishEvents(
          jewishLocation,
          tomorrowDate,
          tomorrow.timeZone,
          activeController.signal,
        );
      }
      if (thisRequest !== requestId) return;
      schedule = {
        today: { ...today, date: todayDate },
        tomorrow: { ...tomorrow, date: tomorrowDate },
        sourceKey,
        fetchedAt: Date.now(),
      };
      errorMessage = "";
    } catch (error) {
      if (thisRequest !== requestId) return;
      errorMessage =
        error instanceof Error && error.name === "AbortError"
          ? "Schedule request timed out. Try again."
          : error instanceof TypeError
            ? "Could not reach a schedule service. Check your internet connection and try again."
            : error instanceof Error
              ? error.message
              : "Could not load the schedule.";
    } finally {
      window.clearTimeout(timeout);
      if (thisRequest === requestId) {
        loading = false;
        render(api);
      }
    }
  };
  void run().catch((error: unknown) => {
    loading = false;
    errorMessage = error instanceof Error ? error.message : "Time-zone support could not load.";
    if (temporal) render(temporal);
    else {
      view?.setAttribute("aria-busy", "false");
      if (errorLabel) {
        errorLabel.textContent = errorMessage;
        errorLabel.hidden = false;
      }
      if (nextName) nextName.textContent = "Unavailable";
      if (countdown) countdown.textContent = "--:--:--";
    }
  });
}

export function bindPrayer(reminderHandlers: PrayerHandlers): void {
  if (!view || !refreshButton) return;
  renderFaithIcon();
  handlers = reminderHandlers;
  refreshButton.addEventListener("click", () => refreshPrayer(true));
  settingsButton?.addEventListener("click", reminderHandlers.openSettings);
  onPrefsChange((next) => {
    const refreshNeeded =
      next.prayerLocation !== prefs.prayerLocation ||
      next.prayerCity !== prefs.prayerCity ||
      next.prayerCountry !== prefs.prayerCountry ||
      next.prayerLatitude !== prefs.prayerLatitude ||
      next.prayerLongitude !== prefs.prayerLongitude ||
      next.prayerReligion !== prefs.prayerReligion ||
      next.prayerMethod !== prefs.prayerMethod;
    prefs = next;
    if (refreshNeeded) {
      window.clearTimeout(refreshTimer);
      if (prefs.prayerLocation === "my-location") {
        refreshPrayer(true);
      } else {
        refreshTimer = window.setTimeout(() => refreshPrayer(true), 450);
      }
    } else if (temporal) {
      render(temporal);
    }
  });
  window.setInterval(updateView, 1000);
  // A minute has 12 chances here: schedules can load a few seconds after boot,
  // and a 15s tick could otherwise miss a reminder that landed just before it.
  window.setInterval(checkReminders, 5_000);
  refreshPrayer();
}
