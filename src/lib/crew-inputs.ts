/**
 * What the plan is fed, from the shapes upstreams answer in. One rule: a value that is not there
 * stays absent. `Number(null)` is 0, an error page parses to an empty list, a list index shifts when
 * a row is missing; each of those once read as cool, calm or clear. Pure, so it is tested.
 */

import { localHour, shiftDay, zonedToUtc } from "./tz";
import type { CrewHour } from "./crew";

const FIRMS_BASE = "https://firms.modaps.eosdis.nasa.gov/data/active_fire";

/**
 * FIRMS publishes one 24 h file per region and satellite, cut at the region's box: [south, north,
 * west, east]. Measured 25 Dec 2026 on a week of NOAA-20: the Europe file stops at 35° E, so Adana
 * and Hatay need the Asian one, and where two regions overlap both hold the same detections. An edge
 * over open ocean is set wide: nothing burns past it.
 */
const FIRMS_REGIONS: [string, number, number, number, number][] = [
  ["USA_contiguous_and_Hawaii", 17.5, 50, -170, -65],
  ["Europe", 34, 72, -40, 35],
  ["Canada", 40, 58, -128, -65],
  ["Central_America", 7, 33, -117.5, -58.5],
  ["Russia_Asia", 28, 71, 26, 60],
];
/** How far the plan looks for a fire. */
const FIRE_LOOK_KM = 200;

/**
 * The fire files for a place, and whether they reach all the way round it. Empty for a place in no
 * region: the wrong region's file would read as "no fire here". Suomi NPP is not among the
 * satellites: its files have been empty since 12 Nov 2026.
 */
export function firmsFiles(lat: number, lon: number): { files: string[]; covers: boolean } {
  const dLat = FIRE_LOOK_KM / 111;
  const dLon = dLat / Math.cos((lat * Math.PI) / 180);
  const holds = (a: number, o: number) => ([, s, n, w, e]: (typeof FIRMS_REGIONS)[number]) =>
    lat - a >= s && lat + a <= n && lon - o >= w && lon + o <= e;
  const whole = FIRMS_REGIONS.find(holds(dLat, dLon));
  const region = (whole ?? FIRMS_REGIONS.find(holds(0, 0)))?.[0];
  if (!region) return { files: [], covers: false };
  return {
    files: [
      `${FIRMS_BASE}/noaa-20-viirs-c2/csv/J1_VIIRS_C2_${region}_24h.csv`,
      `${FIRMS_BASE}/noaa-21-viirs-c2/csv/J2_VIIRS_C2_${region}_24h.csv`,
    ],
    covers: whole !== undefined,
  };
}

const number = (v: unknown): number | null => {
  if (typeof v !== "number" && (typeof v !== "string" || v.trim() === "")) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * Detections in one FIRMS file. Low-confidence pixels are dropped. Throws on a body that is not the
 * file (an error page served with 200); a row without coordinates (a download cut short) keeps the
 * detections that were read and makes the list incomplete, so it can warn but not reassure. So does a
 * file with no rows: a whole region without one hot pixel in a day is a satellite that fell silent.
 */
export function parseFirms(text: string): { list: [number, number][]; complete: boolean } {
  const [head, ...rows] = text.trim().split("\n");
  const cols = (head ?? "").trim().split(",");
  const [la, lo, cf] = ["latitude", "longitude", "confidence"].map((c) => cols.indexOf(c)) as [number, number, number];
  if (la < 0 || lo < 0 || cf < 0) throw new Error("not a FIRMS file");
  const list: [number, number][] = [];
  let complete = rows.length > 0;
  for (const row of rows) {
    const p = row.trim().split(",");
    if (p[cf] === "low" || p[cf] === "l") continue;
    const lat = number(p[la]);
    const lon = number(p[lo]);
    if (lat === null || lon === null) complete = false;
    else list.push([lat, lon]);
  }
  return { list, complete };
}

const COMPASS16 = ["N","NNE","NE","ENE","E","ESE","SE","SSE","S","SSW","SW","WSW","W","WNW","NW","NNW"];

/** One hour of the National Weather Service's hourly forecast: °C, °from, km/h. "5 to 10 mph" counts as 5. */
export function nwsReading(p: { temperature?: unknown; temperatureUnit?: unknown; windSpeed?: unknown; windDirection?: unknown }) {
  const t = number(p.temperature);
  const c = t === null ? null : p.temperatureUnit === "F" ? ((t - 32) * 5) / 9 : t;
  const mph = number(String(p.windSpeed ?? "").split(" ")[0]);
  const di = COMPASS16.indexOf(String(p.windDirection ?? ""));
  return {
    c: c === null ? null : Math.round(c * 10) / 10,
    dir: di >= 0 ? di * 22.5 : null,
    kmh: mph === null ? null : Math.round(mph * 1.609),
  };
}

export interface Weather { c: number | null; rh: number | null }
export interface RawHour { time: string; pm25: number | null; pm10: number | null; temp_c: number | null; rh: number | null; held?: boolean }

/** A key per row: on an autumn night 01:00 comes twice, and the second must not read the first one's weather. */
export function hourKeys(times: string[]): string[] {
  const seen = new Map<string, number>();
  return times.map((t) => {
    const n = seen.get(t) ?? 0;
    seen.set(t, n + 1);
    return n ? `${t}#${n}` : t;
  });
}

/** Air and weather joined by hour: an hour only one of them has keeps what it has. */
export function joinHours(
  air: { time: string[]; pm2_5?: unknown[]; pm10?: unknown[] },
  weather: Map<string, Weather>,
): RawHour[] {
  const byKey = new Map(hourKeys(air.time).map((k, i) => [k, { pm25: number(air.pm2_5?.[i]), pm10: number(air.pm10?.[i]) }]));
  return [...new Set([...byKey.keys(), ...weather.keys()])].sort().map((k) => ({
    time: k.split("#")[0]!,
    pm25: byKey.get(k)?.pm25 ?? null,
    pm10: byKey.get(k)?.pm10 ?? null,
    temp_c: weather.get(k)?.c ?? null,
    rh: weather.get(k)?.rh ?? null,
  }));
}

/** A wind reading for each of the plan's rows. An hour that comes twice under one name has none: nobody could tell whose it was. */
export function windFor(hours: Pick<CrewHour, "time">[], wind: Map<string, { dir: number | null; kmh: number | null }>) {
  const names = hours.map((h) => h.time);
  return names.flatMap((time) => {
    const w = names.indexOf(time) === names.lastIndexOf(time) ? wind.get(time) : undefined;
    return w && w.dir !== null && w.kmh !== null ? [{ time, dir_deg: w.dir, kmh: w.kmh }] : [];
  });
}

/** Hours with no air forecast, holding a monitor's last reading: `held` tells the engine it is not one. */
export const heldHours = (times: string[], weather: Map<string, Weather>, pm25: number | null): RawHour[] =>
  joinHours({ time: times }, weather).map((h) => ({ ...h, pm25, held: true }));

/**
 * Open-Meteo's hour labels as the clock on the wall shows them. It writes a whole answer in one offset
 * (the one in force now), so past a clock change every label is an hour off and no hour is missing or
 * double. The offset it states turns each label back into the instant it means.
 */
export function wallHours(times: string[], offsetSeconds: number | undefined, tz: string): string[] {
  if (offsetSeconds === undefined) return times;
  return times.map((t) => localHour(new Date(Date.parse(`${t}:00Z`) - offsetSeconds * 1000), tz));
}

/** The hours of `date` and the day before that the clock jumped over, and those it went back over and so come twice. */
export function clockChanges(date: string, tz: string): { skipped: string[]; repeated: string[] } {
  const days = [shiftDay(date, -1), date];
  const from = zonedToUtc(shiftDay(date, -2), 12, tz).getTime();
  const count = new Map<string, number>();
  for (let h = 0; h < 72; h++) {
    const t = localHour(new Date(from + h * 3_600_000), tz);
    count.set(t, (count.get(t) ?? 0) + 1);
  }
  const all = days.flatMap((day) => Array.from({ length: 24 }, (_, h) => `${day}T${String(h).padStart(2, "0")}:00`));
  return { skipped: all.filter((t) => !count.has(t)), repeated: all.filter((t) => (count.get(t) ?? 0) > 1) };
}

/**
 * What the engine is given: the joined hours and what the clock did. With no air forecast the hours
 * around `now` hold a monitor's last reading, or nothing.
 */
export function engineHours(
  air: { time: string[]; pm2_5?: unknown[]; pm10?: unknown[]; utc_offset_seconds?: number } | null,
  weather: Map<string, Weather>,
  held: number | null,
  date: string,
  tz: string,
  now = Date.now(),
): { hours: RawHour[]; skipped: string[]; repeated: string[] } {
  const from = Math.floor(now / 3_600_000) - 36;
  const hours = air
    ? joinHours({ ...air, time: wallHours(air.time, air.utc_offset_seconds, tz) }, weather)
    : heldHours(Array.from({ length: 36 + 80 }, (_, k) => localHour(new Date((from + k) * 3_600_000), tz)), weather, held);
  return { hours, ...clockChanges(date, tz) };
}

export interface Monitor {
  name: string;
  /** NaN: the row came without coordinates, so the monitor may stand anywhere. */
  lat: number;
  lon: number;
  /** Null: the monitor is listed, its value has not arrived. */
  pm25: number | null;
  utc: string;
}

/** `"a","b",""` → `["a","b",""]`. AirNow's files quote every field and never embed a quote. */
const fields = (line: string) => line.slice(1, -1).split('","');

/** One hour of every AirNow monitor that measures PM2.5. Throws on a body that is not the file. */
export function parseAirNow(text: string): Monitor[] {
  const [head, ...rows] = text.trim().split("\n");
  const cols = fields((head ?? "").trim());
  const [name, la, lo, pm, measured, date, time] = [
    "SiteName", "Latitude", "Longitude", "PM25", "PM25_Measured", "ValidDate", "ValidTime",
  ].map((c) => cols.indexOf(c)) as [number, number, number, number, number, number, number];
  if ([name, la, lo, pm, measured, date, time].some((i) => i < 0)) throw new Error("not an AirNow file");
  const out: Monitor[] = [];
  for (const row of rows) {
    const p = fields(row.trim());
    const lat = number(p[la]);
    const lon = number(p[lo]);
    if (p[measured] !== "1") continue;
    const v = number(p[pm]);
    const [mm, dd, yyyy] = (p[date] ?? "").split("/");
    out.push({ name: p[name] ?? "", lat: lat ?? NaN, lon: lon ?? NaN, pm25: v !== null && v >= 0 ? v : null, utc: `${yyyy}-${mm}-${dd}T${p[time]}:00Z` });
  }
  return out;
}
