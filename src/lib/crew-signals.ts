/**
 * What a plan says to a house, a building and a reader's eye, and what it says when a reading is
 * missing. One rule for all of it: a missing number is "no data", in words and in the quiet colour,
 * never the good side of a threshold. Pure, so each sentence is tested without the engine.
 */

import type { CrewHour, CrewPlan, Dispatch, HomeSignal } from "./crew";
import type { Band } from "./site";

const clock = (t: string) => t.slice(11, 16);

/** An hour whose air was read: the NowCast alone can be carried over a missing hour. */
export const airRead = (h: CrewHour) => h.metrics.us_aqi_pm25 !== undefined && h.metrics.pm25_ugm3 !== undefined;
/** The AQI forecast for an hour, for text that says "forecast for that hour": null when it was carried or held. */
export const forecastAqi = (m: CrewHour["metrics"]): number | null => (m.pm25_ugm3 === undefined ? null : (m.us_aqi_pm25 ?? null));
const heatRead = (h: CrewHour) => h.metrics.temp_f !== undefined;

/** Whether every hour of the shift has the reading. A plan with no hours has read nothing. */
export const shiftAirKnown = (plan: CrewPlan) => plan.hours.length > 0 && plan.hours.every(airRead);
export const shiftHeatKnown = (plan: CrewPlan) => plan.hours.length > 0 && plan.hours.every(heatRead);

/** Whether every hour was checked: the engine names the gaps of the rulebook it applied, the rest is asked here. */
export const shiftChecked = (plan: CrewPlan) =>
  plan.jurisdiction !== null && shiftAirKnown(plan) && shiftHeatKnown(plan) && !plan.actions.some((a) => a.rule === "no-data");

/** Whether the whole day's air is forecast: what "no smoke today" needs, the shift alone does not reach the night. */
const dayAirKnown = (plan: CrewPlan) =>
  plan.bms.peak_aqi !== null && plan.bms.unknown_hours === 0 && (skippedShift(plan) || shiftAirKnown(plan));
/** A shift made only of the hour the clocks jump over in spring: there is nothing in it to know. */
const skippedShift = (plan: CrewPlan) => plan.hours.length === 0 && plan.bms.unknown_hours === 0;
/** Not one hour of the day has an air forecast; a peak carried over from last night does not change that. */
const dayUnread = (plan: CrewPlan) =>
  plan.bms.peak_aqi === null || plan.bms.unknown_at.some(([a, b]) => clock(a) === "00:00" && clock(b) === "23:00");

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
  const rules = plan.actions.map((a) => a.rule);
  // A rulebook has rules these two peaks do not show: dust in Turkey.
  if (rules.some((r) => r !== "plan" && r !== "no-data")) bands.push("fair");
  if (rules.includes("no-data")) bands.push("quiet");
  return (["bad", "fair", "quiet"] as const).find((b) => bands.includes(b)) ?? "good";
}

/** A peak in words: the number, "no data", or the number and that hours are missing beside it. */
export const peakText = (value: number | null, known: boolean, unit = "") =>
  value === null ? "no data" : `${Math.floor(value)}${unit}${known ? "" : ", forecast incomplete"}`;

/** The line where a plan has no actions: nothing crossed, nothing to check it with, or no rules to check. */
export function quietShift(plan: CrewPlan): string {
  if (skippedShift(plan)) return "The clocks jump over these hours tonight, so there is no shift to check. Pick other hours.";
  const missing = [shiftAirKnown(plan) ? "" : "smoke", shiftHeatKnown(plan) ? "" : "heat"].filter(Boolean).join(" and ");
  if (plan.jurisdiction === null)
    return `No workplace rules to check here, so this is not a clearance: read the hours below${missing ? `. No data on ${missing} for some or all of them` : ""}.`;
  return shiftChecked(plan)
    ? "No smoke or heat thresholds crossed. Normal shift."
    : `No data on ${missing || "smoke or heat"} for some or all of the shift: unknown, not clear. Measure on site.`;
}

/** The same line for the Turkish page. */
export function quietShiftTr(plan: CrewPlan): string {
  if (skippedShift(plan)) return "Saatler bu gece ileri alındığı için bu saatler yok: kontrol edilecek bir vardiya yok. Başka saatler seçin.";
  if (plan.jurisdiction === null) return "Burada uygulanacak bir iş kuralı seti yok: bu, vardiyanın güvenli olduğu anlamına gelmez. Aşağıdaki saatlere bakın.";
  return shiftChecked(plan)
    ? "Vardiyada hiçbir eşik aşılmıyor. Normal çalışma."
    : "Vardiyanın bazı saatleri için veri yok: bilinmiyor, temiz sayılmaz. Sahada ölçün.";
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
        ? `smoke: windows shut and HVAC on recirculate from ${clock(smoke)}${plan.bms.unknown_at.length ? `; no data ${unknownText(plan)}` : ""}`
        : smoke_known
          ? "no smoke hour"
          : "no data: hours without an air forecast, so a smoke hour is unknown",
    ].join("; "),
  };
}

/** The hours with no air forecast, first and last as the engine's own lines name them: "03:00, 10:00–13:00". */
export const unknownText = (plan: CrewPlan) =>
  dayUnread(plan) ? "for this day" : plan.bms.unknown_at.map(([a, b]) => (a === b ? clock(a) : `${clock(a)}–${clock(b)}`)).join(", ");
/** Smoke at 11:00 does not say the night before it was clear. */
export const gapBeside = (plan: CrewPlan) =>
  plan.bms.unknown_at.length ? ` No air forecast ${unknownText(plan)}: check the air outside then.` : "";

const until = (t: string | null) => (t ? ` to ${clock(t)}` : " for the rest of the day");

/** The windows sentence, the same for a home with a tariff and one without. */
export function windowsText(plan: CrewPlan, after = ""): string {
  const { recirculate_at, resume_at } = plan.bms;
  if (recirculate_at) return `Smoke: windows shut and HVAC on recirculate from ${clock(recirculate_at)}${until(resume_at)}${after}.${gapBeside(plan)}`;
  return dayAirKnown(plan)
    ? "No smoke hour: windows can stay open until midnight; the hours after it are in the next day’s plan."
    : `No data: no air forecast ${unknownText(plan) || "for this day"}. Check the air outside before leaving windows open overnight.`;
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
    }. Outdoor AQI peaks at ${peak_aqi}.${gapBeside(plan)}`;
  if (dayUnread(plan)) return "No data: there is no PM2.5 forecast for this day. Measure outdoor air before ventilating.";
  if (!dayAirKnown(plan))
    return `No data${plan.bms.unknown_at.length ? ` ${unknownText(plan)}` : " for part of the day"}; in the hours forecast outdoor AQI stays under ${threshold_aqi} (peak ${peak_aqi}). Measure outdoor air before ventilating in the others.`;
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
    known: go || firesChecked,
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

/** Said beside any fire distance or count that comes from a list we could not read whole. */
export const FIRES_INCOMPLETE = "The satellite fire list is incomplete: there may be more fires, or a closer one.";

/** What was looked up beside the forecast. False means unknown, not none: a source that failed, or does not cover the place. */
export interface Checked {
  fires: boolean;
  alerts: boolean;
  monitors: boolean;
}

const abroad = (country: string | null) => !!country && country !== "US";

/** The line about weather alerts when there are none to list. */
export const noAlertsText = (checked: Checked, country: string | null) =>
  checked.alerts
    ? "No National Weather Service alerts for this place right now (Red Flag Warning, Heat Advisory, Air Quality Alert)."
    : abroad(country)
      ? "Weather alerts are not checked here: the National Weather Service covers the United States only."
      : "No data on weather alerts: the National Weather Service did not answer.";

const NO_MONITOR = "No ground monitor within 25 km to check the model against.";
/** Whether we know there is none, as opposed to not having been able to compare. */
export const noMonitorNear = (plan: CrewPlan) => plan.confidence.notes.includes(NO_MONITOR);

/** Why no ground monitor stands beside the forecast. */
export const noMonitorText = (checked: Checked, country: string | null) =>
  checked.monitors
    ? NO_MONITOR
    : abroad(country)
      ? "The model is not checked against a ground monitor here: AirNow covers the United States only."
      : "No data from ground monitors: AirNow did not answer, or a monitor nearby has sent no value, so the model is unchecked.";
