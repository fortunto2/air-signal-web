/**
 * What a plan says to a house, a building and a reader's eye, and what it says when a reading is
 * missing. One rule for all of it: a missing number is "no data", in words and in the quiet colour,
 * never the good side of a threshold. Pure, so each sentence is tested without the engine.
 */

import type { CrewHour, CrewPlan, Dispatch, HomeSignal } from "./crew";
import type { Band } from "./site";

const clock = (t: string) => t.slice(11, 16);

/** An hour whose air was read: the NowCast alone can be carried over a missing hour. */
const airRead = (h: CrewHour) => h.metrics.us_aqi_pm25 !== undefined && h.metrics.pm25_ugm3 !== undefined;
const heatRead = (h: CrewHour) => h.metrics.temp_f !== undefined;

/** Whether every hour of the shift has the reading. A plan with no hours has read nothing. */
export const shiftAirKnown = (plan: CrewPlan) => plan.hours.length > 0 && plan.hours.every(airRead);
export const shiftHeatKnown = (plan: CrewPlan) => plan.hours.length > 0 && plan.hours.every(heatRead);

/** Whether the whole day's air is forecast: what "no smoke today" needs, the shift alone does not reach the night. */
const dayAirKnown = (plan: CrewPlan) => plan.bms.peak_aqi !== null && !plan.bms.unknown_hours && shiftAirKnown(plan);

const GOOD: readonly string[] = ["excellent", "good"];

/** A band for a peak: a bad one stands on what was read, a good one only when every hour was. */
export function peakBand<B extends Band>(value: number | null, known: boolean, band: (v: number) => B | "quiet"): B | "quiet" {
  if (value === null) return "quiet";
  const b = band(value);
  return known || !GOOD.includes(b) ? b : "quiet";
}

export const aqiStep = (aqi: number) => (aqi >= 151 ? "bad" : aqi >= 101 ? "fair" : "good");
export const heatStep = (f: number) => (f >= 95 ? "bad" : f >= 80 ? "fair" : "good");

/** The worse of the two peaks for a map pin; `quiet` when neither is over a line and something is missing. */
export function pinBand(plan: CrewPlan): "good" | "fair" | "bad" | "quiet" {
  const bands = [
    peakBand(plan.peak_aqi, shiftAirKnown(plan), aqiStep),
    peakBand(plan.peak_temp_f, shiftHeatKnown(plan), heatStep),
  ];
  return (["bad", "fair", "quiet"] as const).find((b) => bands.includes(b)) ?? "good";
}

/** A peak in words: the number, "no data", or the number and that hours are missing beside it. */
export const peakText = (value: number | null, known: boolean, unit = "") =>
  value === null ? "no data" : `${Math.floor(value)}${unit}${known ? "" : ", some hours no data"}`;

/** The line where a plan has no actions: nothing crossed, or nothing to check it with. */
export function quietShift(plan: CrewPlan): string {
  const missing = [shiftAirKnown(plan) ? "" : "smoke", shiftHeatKnown(plan) ? "" : "heat"].filter(Boolean).join(" and ");
  return missing
    ? `No data on ${missing} for some or all of the shift: unknown, not clear. Measure on site.`
    : "No smoke or heat thresholds crossed. Normal shift.";
}

const TOU_PEAK = { start: 16, end: 21, tariff: "PG&E E-TOU-C" };

export function homeSignal(plan: CrewPlan): HomeSignal {
  const hot = (plan.peak_temp_f ?? 0) >= 80;
  const smoke = plan.bms.recirculate_at;
  const heat_known = hot || shiftHeatKnown(plan);
  const smoke_known = !!smoke || dayAirKnown(plan);
  return {
    peak_price: TOU_PEAK,
    precool: hot ? { start: 13, end: TOU_PEAK.start } : null,
    heat_known,
    close_windows_at: smoke,
    open_windows_at: plan.bms.resume_at,
    smoke_known,
    reason: [
      hot
        ? `peak ${Math.floor(plan.peak_temp_f!)} °F: cool the house 13:00–16:00, before the ${TOU_PEAK.start}:00–${TOU_PEAK.end}:00 peak price`
        : heat_known
          ? "under 80 °F: no pre-cooling needed"
          : "no data: hours without a temperature forecast, so whether to pre-cool is unknown",
      smoke
        ? `smoke: windows shut and HVAC on recirculate from ${clock(smoke)}`
        : smoke_known
          ? "no smoke hour"
          : "no data: hours without an air forecast, so a smoke hour is unknown",
    ].join("; "),
  };
}

const until = (t: string | null) => (t ? ` to ${clock(t)}` : " for the rest of the day");

/** The windows sentence, the same for a home with a tariff and one without. */
export function windowsText(plan: CrewPlan, after = ""): string {
  const { recirculate_at, resume_at } = plan.bms;
  if (recirculate_at) return `Smoke: windows shut and HVAC on recirculate from ${clock(recirculate_at)}${until(resume_at)}${after}.`;
  return dayAirKnown(plan)
    ? "No smoke hour: windows can stay open overnight."
    : "No data: part of the day has no air forecast. Check the air outside before leaving windows open overnight.";
}

export function precoolText(home: HomeSignal): string {
  const price = `${home.peak_price.start}:00–${home.peak_price.end}:00`;
  if (home.precool) return `Cool the house ${home.precool.start}:00–${home.precool.end}:00, before the ${price} peak price, then hold.`;
  return home.heat_known
    ? `Under 80 °F: no pre-cooling needed; the peak price runs ${price}.`
    : `No data: hours of the shift have no temperature forecast, so whether to pre-cool is unknown; the peak price runs ${price}.`;
}

/** What a building does with outside air. */
export function ventilationText(plan: CrewPlan): string {
  const { recirculate_at, resume_at, peak_aqi, threshold_aqi } = plan.bms;
  if (recirculate_at)
    return `Close outside-air dampers at ${clock(recirculate_at)} and recirculate through MERV 13 or better${
      resume_at ? `; open them again at ${clock(resume_at)}` : " for the rest of the day"
    }. Outdoor AQI peaks at ${peak_aqi}.`;
  if (peak_aqi === null) return "No data: there is no PM2.5 forecast for this day. Measure outdoor air before ventilating.";
  if (!dayAirKnown(plan))
    return `No data for part of the day; in the hours forecast outdoor AQI stays under ${threshold_aqi} (peak ${peak_aqi}). Measure outdoor air before ventilating in the others.`;
  return `Outdoor AQI stays under ${threshold_aqi} (peak ${peak_aqi}). Normal ventilation.`;
}

/** The engine's own warning radius: one threshold on the page, in the JSON and in the task. */
const DISPATCH_KM = 50;

/** `firesChecked`: both satellites' lists loaded and cover the place. Without them, no fire in the plan means nothing. */
export function dispatchFor(plan: CrewPlan, firesChecked: boolean): Dispatch {
  const f = plan.confidence.fire;
  const go = !!f && f.nearest_km <= DISPATCH_KM;
  return {
    reading_advised: go,
    sensor: go ? "launch" : "standby",
    bearing_deg: f ? (f.bearing_deg ?? null) : null,
    distance_km: f ? Math.round(f.nearest_km * 10) / 10 : null,
    detections_50km: f?.within_50km ?? 0,
    reason: go
      ? `VIIRS fire ${f!.nearest_km.toFixed(1)} km ${f!.direction}: the smoke model reads lowest this close to a fire, so take a PM2.5 reading at the worksite and report it`
      : !firesChecked
        ? "no data: the satellite fire list is missing or incomplete for this place, so a nearby fire is unknown; check the sky"
        : f
          ? `nearest VIIRS fire ${f.nearest_km.toFixed(1)} km ${f.direction}, beyond ${DISPATCH_KM} km`
          : "no VIIRS fire within about 200 km in the last 24 h",
  };
}

const FIRMS_BASE = "https://firms.modaps.eosdis.nasa.gov/data/active_fire";

/**
 * FIRMS publishes one 24 h file per region and satellite. The Europe file reaches past 35° E, so it
 * covers the whole Turkish south coast (measured 3 Nov 2026: 54 detections inside Turkey's box).
 * Empty for a place in neither region: the wrong region's file would read as "no fire here".
 */
export function firmsFiles(lat: number, lon: number): string[] {
  const region =
    lon > -30 && lon < 45 && lat > 30 && lat < 72 ? "Europe"
    : lon > -161 && lon < -66 && lat > 18 && lat < 50 ? "USA_contiguous_and_Hawaii"
    : null;
  if (!region) return [];
  return [
    `${FIRMS_BASE}/noaa-20-viirs-c2/csv/J1_VIIRS_C2_${region}_24h.csv`,
    `${FIRMS_BASE}/suomi-npp-viirs-c2/csv/SUOMI_VIIRS_C2_${region}_24h.csv`,
  ];
}

/**
 * Detections in one FIRMS file. Low-confidence pixels are dropped. Throws on a body that is not the
 * file (an error page served with 200), which would otherwise parse to an empty list: "no fires".
 */
export function parseFirms(text: string): [number, number][] {
  const [head, ...rows] = text.trim().split("\n");
  const cols = (head ?? "").trim().split(",");
  const [la, lo, cf] = ["latitude", "longitude", "confidence"].map((c) => cols.indexOf(c)) as [number, number, number];
  if (la < 0 || lo < 0 || cf < 0) throw new Error("not a FIRMS file");
  const out: [number, number][] = [];
  for (const row of rows) {
    const p = row.trim().split(",");
    if (p[cf] === "low" || p[cf] === "l") continue;
    const lat = Number(p[la]);
    const lon = Number(p[lo]);
    if (Number.isFinite(lat) && Number.isFinite(lon)) out.push([lat, lon]);
  }
  return out;
}
