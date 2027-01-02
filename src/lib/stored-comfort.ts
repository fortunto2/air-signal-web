/**
 * The last numbers we hold for a place, for when the live ones cannot be had, and who may ask for
 * live ones at all.
 *
 * Open-Meteo's free tier is 10 000 calls a day per source address, and a Worker shares its address.
 * On 28 Dec 2026 it refused from 17:00 UTC until midnight and /api/comfort answered 503 616 times,
 * while D1 held numbers a few hours old for the same towns. Three rules follow: a point that is a
 * town we hold is answered from its row while that is fresh, and refreshes the row when it is not, so
 * every colo shares one cache; when the upstream refuses, the nearest town's last numbers are given
 * with their age; and a crawler that only sells SEO reports reads what is stored instead of spending
 * the day's calls (about 14 000 towns were re-read on 1 Jan 2027).
 *
 * Pure on purpose: no D1, no WASM, so the tests run it as it is.
 */
import type { CityRow } from "./db";

/** About 28 km north to south. Further away is another town's weather, not an older answer. */
export const STORED_REACH_DEG = 0.25;
/** About 2 km, the error of a point rounded to two decimals: the same place as the town's own row. */
const SAME_PLACE_DEG = 0.02;
const MAX_AGE_MS = 48 * 3_600_000;

export interface ComfortNumbers {
  total: number;
  worst: string | null;
  scores: Record<string, number>;
  readings: Record<string, number>;
}

export interface StoredComfort extends ComfortNumbers {
  /** Whole hours since these numbers were read, never 0: 0 would say they are live. */
  stale_hours: number;
  /** The town they belong to, which is near the point asked about and not the point itself. */
  place: string;
}

type Row = Pick<CityRow, "name" | "comfort" | "worst_signal" | "signals_json" | "readings_json" | "updated_at">;

/** The nearest row when it is the point asked about, give or take the rounding. */
export function townAt<T extends Pick<CityRow, "lat" | "lon">>(rows: T[], lat: number, lon: number): T | null {
  const near = rows[0];
  if (!near || Math.abs(near.lat - lat) > SAME_PLACE_DEG || Math.abs(near.lon - lon) > SAME_PLACE_DEG) return null;
  return near;
}

/** What a row holds, or null when it was never scored or does not parse. */
export function numbersOf(row: Row): ComfortNumbers | null {
  if (row.comfort === null || !row.signals_json || !row.readings_json) return null;
  try {
    return {
      total: row.comfort,
      worst: row.worst_signal,
      scores: JSON.parse(row.signals_json),
      readings: JSON.parse(row.readings_json),
    };
  } catch {
    return null;
  }
}

/** The first row, nearest first as the query orders them, with numbers from the last 48 hours. */
export function pickStored(rows: Row[], now: number): StoredComfort | null {
  for (const row of rows) {
    const age = now - Date.parse(row.updated_at ?? "");
    const numbers = age <= MAX_AGE_MS ? numbersOf(row) : null;
    if (numbers) return { ...numbers, stale_hours: Math.max(1, Math.round(age / 3_600_000)), place: row.name };
  }
  return null;
}

/** SEO-report crawlers. Search and answer engines are absent on purpose: readers see what they read. */
const SEO_CRAWLER = /AhrefsBot|SemrushBot|MJ12bot|DotBot|DataForSeoBot|BLEXBot|Barkrowler|serpstatbot/i;

export function isSeoCrawler(userAgent: string | null): boolean {
  return SEO_CRAWLER.test(userAgent ?? "");
}
