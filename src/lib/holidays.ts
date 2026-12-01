// Public holidays, by country, fetched from date.nager.at and cached per
// country + year. The list is intentionally a curated set of the countries
// people actually pick in Settings; Nager covers more if we widen it later.

export type Holiday = { date: string; name: string };

export const HOLIDAY_COUNTRIES: { code: string; name: string }[] = [
  { code: "ID", name: "Indonesia" },
  { code: "SG", name: "Singapore" },
  { code: "VN", name: "Vietnam" },
  { code: "PH", name: "Philippines" },
  { code: "KH", name: "Cambodia" },
  { code: "BD", name: "Bangladesh" },
  { code: "CN", name: "China" },
  { code: "HK", name: "Hong Kong" },
  { code: "JP", name: "Japan" },
  { code: "KR", name: "South Korea" },
  { code: "AU", name: "Australia" },
  { code: "NZ", name: "New Zealand" },
  { code: "US", name: "United States" },
  { code: "CA", name: "Canada" },
  { code: "MX", name: "Mexico" },
  { code: "BR", name: "Brazil" },
  { code: "AR", name: "Argentina" },
  { code: "CL", name: "Chile" },
  { code: "CO", name: "Colombia" },
  { code: "PE", name: "Peru" },
  { code: "GB", name: "United Kingdom" },
  { code: "IE", name: "Ireland" },
  { code: "FR", name: "France" },
  { code: "DE", name: "Germany" },
  { code: "NL", name: "Netherlands" },
  { code: "BE", name: "Belgium" },
  { code: "LU", name: "Luxembourg" },
  { code: "CH", name: "Switzerland" },
  { code: "AT", name: "Austria" },
  { code: "IT", name: "Italy" },
  { code: "ES", name: "Spain" },
  { code: "PT", name: "Portugal" },
  { code: "PL", name: "Poland" },
  { code: "CZ", name: "Czechia" },
  { code: "SK", name: "Slovakia" },
  { code: "HU", name: "Hungary" },
  { code: "RO", name: "Romania" },
  { code: "GR", name: "Greece" },
  { code: "HR", name: "Croatia" },
  { code: "SI", name: "Slovenia" },
  { code: "RS", name: "Serbia" },
  { code: "BG", name: "Bulgaria" },
  { code: "SE", name: "Sweden" },
  { code: "NO", name: "Norway" },
  { code: "DK", name: "Denmark" },
  { code: "FI", name: "Finland" },
  { code: "IS", name: "Iceland" },
  { code: "EE", name: "Estonia" },
  { code: "LV", name: "Latvia" },
  { code: "LT", name: "Lithuania" },
  { code: "UA", name: "Ukraine" },
  { code: "RU", name: "Russia" },
  { code: "TR", name: "Türkiye" },
  { code: "BH", name: "Bahrain" },
  { code: "EG", name: "Egypt" },
  { code: "ZA", name: "South Africa" },
  { code: "NG", name: "Nigeria" },
  { code: "KE", name: "Kenya" },
  { code: "MA", name: "Morocco" },
  { code: "TN", name: "Tunisia" },
  { code: "ET", name: "Ethiopia" },
];

export function holidayCountryName(code: string): string {
  return HOLIDAY_COUNTRIES.find((entry) => entry.code === code)?.name ?? code;
}

const STORE_KEY = "piko:holidays";

type HolidayStore = Record<string, Holiday[]>;

function readStore(): HolidayStore {
  try {
    const raw = window.localStorage.getItem(STORE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as HolidayStore;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeStore(store: HolidayStore): void {
  try {
    window.localStorage.setItem(STORE_KEY, JSON.stringify(store));
  } catch {
    /* a full store only costs a refetch next launch */
  }
}

const inflight = new Map<string, Promise<Holiday[]>>();

export async function loadHolidays(country: string, year: number): Promise<Holiday[]> {
  const code = (country || "ID").toUpperCase();
  const key = `${code}-${year}`;
  const cached = readStore()[key];
  if (cached) return cached;
  const running = inflight.get(key);
  if (running) return running;

  const request = (async () => {
    try {
      const response = await fetch(
        `https://date.nager.at/api/v3/PublicHolidays/${year}/${encodeURIComponent(code)}`,
      );
      if (!response.ok) return [];
      const rows = (await response.json()) as { date?: string; name?: string; localName?: string }[];
      const list: Holiday[] = rows
        .filter((row) => row.date)
        .map((row) => ({
          date: String(row.date),
          name: String(row.localName || row.name || "Holiday"),
        }));
      if (list.length) {
        const store = readStore();
        store[key] = list;
        writeStore(store);
      }
      return list;
    } catch {
      return [];
    } finally {
      inflight.delete(key);
    }
  })();

  inflight.set(key, request);
  return request;
}
