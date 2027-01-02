import type { APIRoute } from "astro";
import { computeComfort, isStale, warmCity } from "../../lib/comfort-server";
import { getNearbyCities, type CityRow } from "../../lib/db";
import { aqiBand, aqiLabel, overallAqi } from "../../lib/site";
import { numbersOf, pickStored, STORED_REACH_DEG, townAt, type ComfortNumbers } from "../../lib/stored-comfort";

/**
 * Live comfort for a coordinate.
 *
 * The browser used to do this itself: load 91 KB of WebAssembly, call four upstreams, and score
 * the result. That worked, but it made the visitor pay for a calculation the Worker was already
 * set up to do — and it forced the binary to be imported two different ways, which is what broke
 * WASM in the Worker entirely (see comfort-server.ts).
 *
 * So there is one place that computes comfort now, and this is the door to it. The island asks
 * here; the answer is cached at the edge, and a town's numbers are shared through its D1 row for 90
 * minutes, so the second visitor gets them without touching an upstream, whatever colo they reach.
 */
export const GET: APIRoute = async ({ url, locals }) => {
  // `Number(null)` is 0, so a missing parameter would silently become a valid coordinate in the
  // Gulf of Guinea rather than a 400. Read them as strings first.
  const latRaw = url.searchParams.get("lat");
  const lonRaw = url.searchParams.get("lon");
  const lat = latRaw === null ? NaN : Number(latRaw);
  const lon = lonRaw === null ? NaN : Number(lonRaw);

  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return json({ error: "lat and lon required" }, 400, "no-store");
  }

  // Rounded to the cache key we actually want. Two visitors half a kilometre apart are asking the
  // same question, and giving them separate cache entries would multiply the upstream calls for a
  // difference no model resolves.
  const at = { lat: Math.round(lat * 100) / 100, lon: Math.round(lon * 100) / 100 };

  const rows = await nearby(at.lat, at.lon);
  const live = await current(rows, at.lat, at.lon, locals.cfContext?.waitUntil.bind(locals.cfContext));
  // The upstreams said no: the nearest town's last numbers, marked with their age and its name.
  const stored = live ? null : pickStored(rows, Date.now());
  const result = live ?? stored;
  if (!result) {
    // Nothing stored nearby either. Say so plainly and briefly — the page keeps the numbers it has,
    // and a short cache means the next visitor tries again rather than inheriting the outage.
    return json({ error: "upstreams unavailable" }, 503, "public, max-age=0, s-maxage=60");
  }

  return json(
    {
      total: result.total,
      worst: result.worst,
      scores: result.scores,
      readings: result.readings,
      // The headline, in the shape `cityView` produces so the island patches what the server
      // rendered rather than deriving a second opinion about it.
      aqi: liveAqi(result.readings.pm25 ?? null, result.readings.pm10 ?? null),
      ...(stored && { stale_hours: stored.stale_hours, place: stored.place }),
    },
    200,
    stored ? "public, max-age=0, s-maxage=300" : "public, max-age=0, s-maxage=1800, stale-while-revalidate=3600",
  );
};

/** A town's numbers come from its row, refreshed there when stale; any other point is computed. */
async function current(
  rows: CityRow[],
  lat: number,
  lon: number,
  waitUntil?: (promise: Promise<unknown>) => void,
): Promise<ComfortNumbers | null> {
  const town = townAt(rows, lat, lon);
  if (!town) return computeComfort(lat, lon);
  await warmCity(town, waitUntil);
  return isStale(town.updated_at) ? null : numbersOf(town);
}

async function nearby(lat: number, lon: number): Promise<CityRow[]> {
  try {
    return await getNearbyCities(lat, lon, STORED_REACH_DEG, 5);
  } catch (err) {
    console.error(`[comfort] ${lat},${lon}: stored numbers unavailable: ${String(err)}`);
    return []; // D1 is busy: the live answer does not need it.
  }
}

function liveAqi(pm25: number | null, pm10: number | null) {
  const value = overallAqi(pm25, pm10);
  if (value === null) return null;
  const band = aqiBand(value);
  return { value, label: aqiLabel(value), band: band === "quiet" ? "excellent" : band };
}

function json(body: unknown, status: number, cacheControl: string): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": cacheControl,
    },
  });
}
