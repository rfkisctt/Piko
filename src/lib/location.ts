type LocationFix = { lat: number; lon: number };

export type CityLocation = LocationFix & {
  name: string;
  region: string;
  country: string;
};

export async function reverseGeocodeLocation(
  fix: LocationFix,
  signal?: AbortSignal,
): Promise<CityLocation | null> {
  const url = new URL("https://api.bigdatacloud.net/data/reverse-geocode-client");
  url.searchParams.set("latitude", String(fix.lat));
  url.searchParams.set("longitude", String(fix.lon));
  url.searchParams.set("localityLanguage", "en");

  try {
    const response = await fetch(url, signal ? { signal } : undefined);
    if (!response.ok) return null;
    const body = (await response.json()) as {
      city?: string;
      locality?: string;
      principalSubdivision?: string;
      countryName?: string;
    };
    const name = body.city || body.locality || body.principalSubdivision;
    if (!name) return null;
    return {
      name,
      region: body.principalSubdivision || name,
      country: body.countryName || "",
      ...fix,
    };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    return null;
  }
}

export async function approximateLocation(signal?: AbortSignal): Promise<CityLocation | null> {
  try {
    const response = await fetch("https://ipwho.is/", signal ? { signal } : undefined);
    if (!response.ok) return null;
    const body = (await response.json()) as {
      success?: boolean;
      city?: string;
      region?: string;
      country?: string;
      latitude?: number;
      longitude?: number;
    };
    if (
      !body.success ||
      typeof body.city !== "string" ||
      !body.city.trim() ||
      typeof body.latitude !== "number" ||
      !Number.isFinite(body.latitude) ||
      Math.abs(body.latitude) > 90 ||
      typeof body.longitude !== "number" ||
      !Number.isFinite(body.longitude) ||
      Math.abs(body.longitude) > 180
    ) {
      return null;
    }
    return {
      name: body.city,
      region: body.region || body.city,
      country: body.country || "",
      lat: body.latitude,
      lon: body.longitude,
    };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    return null;
  }
}
