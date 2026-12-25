import { test } from "node:test";
import assert from "node:assert/strict";
import {
  aqiStep, dispatchFor, heatStep, homeSignal, noAlertsText, forecastAqi, noMonitorNear, noMonitorText, peakBand, peakText, pinBand, precoolText, quietShift, quietShiftTr,
  shiftAirKnown, ventilationText, windowsText,
} from "../src/lib/crew-signals";
import type { CrewPlan } from "../src/lib/crew";

/** A clean, cool 07–17 shift; `air` and `heat` say which hours have a reading. */
function plan(air: (h: number) => boolean = () => true, heat: (h: number) => boolean = () => true): CrewPlan {
  const hours = Array.from({ length: 10 }, (_, i) => {
    const h = 7 + i;
    return {
      time: `2026-10-25T${String(h).padStart(2, "0")}:00`,
      metrics: { ...(air(h) ? { us_aqi_pm25: 40, pm25_ugm3: 8 } : {}), ...(heat(h) ? { temp_f: 70 } : {}) },
    };
  });
  const aqi = hours.some((h) => "us_aqi_pm25" in h.metrics) ? 40 : null;
  return {
    jurisdiction: "US-CA", hours, actions: [], peak_aqi: aqi,
    peak_temp_f: hours.some((h) => "temp_f" in h.metrics) ? 70 : null,
    confidence: { level: "model-only", fire: null, ground: null, notes: [] },
    bms: { threshold_aqi: 101, recirculate_at: null, resume_at: null, peak_aqi: aqi, unknown_hours: 0, unknown_at: [], reason: "" },
  };
}
const none = () => false;
const notAtTen = (h: number) => h !== 10;

test("a day that was read keeps its plain answers", () => {
  const p = plan();
  assert.equal(ventilationText(p), "Outdoor AQI stays under 101 (peak 40). Normal ventilation.");
  assert.equal(windowsText(p), "No smoke hour: windows can stay open until midnight; the hours after it are in the next day’s plan.");
  assert.match(precoolText(homeSignal(p)), /^Under 80 °F: no pre-cooling needed/);
  assert.equal(quietShift(p), "No smoke or heat thresholds crossed. Normal shift.");
  assert.equal(homeSignal(p).reason, "under 80 °F: no pre-cooling needed; no smoke hour");
  assert.equal(pinBand(p), "good");
});

test("no air forecast, whole or in part, is no data and never normal ventilation", () => {
  const night = plan();
  night.bms.unknown_hours = 4;
  for (const p of [plan(none), plan(notAtTen), night]) {
    assert.match(ventilationText(p), /^No data/);
    assert.match(windowsText(p), /^No data/);
    assert.equal(homeSignal(p).smoke_known, false);
    assert.match(homeSignal(p).reason, /no data: hours without an air forecast/);
  }
  assert.match(quietShift(plan(none)), /^No data on smoke/);
});

test("a NowCast carried over an hour that was not read does not make the hour known", () => {
  const p = plan();
  delete p.hours[3]!.metrics.pm25_ugm3;
  assert.equal(shiftAirKnown(p), false);
});

test("no temperature is not a cool day", () => {
  for (const p of [plan(undefined, none), plan(undefined, notAtTen)]) {
    const h = homeSignal(p);
    assert.deepEqual([h.precool, h.heat_known, h.smoke_known], [null, false, true]);
    assert.match(precoolText(h), /^No data/);
    assert.doesNotMatch(h.reason, /under 80/);
  }
  assert.match(quietShift(plan(none, none)), /^No data on smoke and heat/);
  // One hot hour answers the question whatever the others hold.
  const hot = { ...plan(undefined, notAtTen), peak_temp_f: 88 };
  assert.deepEqual([homeSignal(hot).precool, homeSignal(hot).heat_known], [{ start: 13, end: 16 }, true]);
});

test("a day is unread only when no hour of it was read", () => {
  const p = plan(notAtTen);
  p.bms = { ...p.bms, peak_aqi: 20, unknown_hours: 23, unknown_at: [["2026-10-25T01:00", "2026-10-25T23:00"]] };
  assert.match(ventilationText(p), /^No data 01:00–23:00; in the hours forecast/);
  // Last night's average still gives a peak at 00:00, and nothing of today was forecast.
  p.bms = { ...p.bms, unknown_hours: 24, unknown_at: [["2026-10-25T00:00", "2026-10-25T23:00"]] };
  assert.match(ventilationText(p), /^No data: there is no PM2\.5 forecast for this day/);
});

test("a shift inside the hour the clocks skip is no shift, not missing data", () => {
  const p = { ...plan(notAtTen), hours: [], actions: [] };
  p.bms = { ...p.bms, peak_aqi: 20, unknown_hours: 0, unknown_at: [] };
  assert.match(quietShift(p), /^The clocks jump over these hours/);
  assert.match(ventilationText(p), /Normal ventilation\.$/);
});

test("smoke that was forecast is reported whatever is missing beside it", () => {
  const p = plan(notAtTen);
  p.bms = { ...p.bms, recirculate_at: "2026-10-25T11:00", resume_at: null, peak_aqi: 160, unknown_hours: 1, unknown_at: [["2026-10-25T10:00", "2026-10-25T10:00"]] };
  assert.match(ventilationText(p), /^Close outside-air dampers at 11:00 .* for the rest of the day\. Outdoor AQI peaks at 160\. No air forecast 10:00: check the air outside then\.$/);
  assert.equal(windowsText(p, "; and so on"), "Smoke: windows shut and HVAC on recirculate from 11:00 for the rest of the day; and so on. No air forecast 10:00: check the air outside then.");
  assert.match(homeSignal(p).reason, /from 11:00; no data 10:00$/);
  p.bms = { ...p.bms, unknown_hours: 0, unknown_at: [] };
  assert.equal(windowsText(p), "Smoke: windows shut and HVAC on recirculate from 11:00 for the rest of the day.");
  assert.equal(homeSignal(p).smoke_known, true);
});

test("a missing peak is quiet, a good peak with holes is quiet, a bad one stands", () => {
  assert.equal(peakBand(null, false, aqiStep), "quiet");
  assert.equal(peakBand(40, false, aqiStep), "quiet");
  assert.equal(peakBand(40, true, aqiStep), "good");
  assert.equal(peakBand(160, false, aqiStep), "bad");
  assert.equal(peakBand(84, false, heatStep), "fair");
  assert.equal(peakText(null, false), "no data");
  assert.equal(peakText(84.6, false, "°F"), "84°F, forecast incomplete");
  assert.equal(pinBand(plan(none)), "quiet");
  assert.equal(pinBand({ ...plan(none), peak_temp_f: 96 }), "bad");
  assert.equal(pinBand({ ...plan(), hours: [] }), "quiet");
});

test("no fire in the plan means none only when both lists were read", () => {
  assert.equal(dispatchFor(plan(), true).reason, "no VIIRS fire within about 200 km in the last 24 h");
  assert.match(dispatchFor(plan(), false).reason, /^no data/);
  const far = plan();
  far.confidence.fire = { nearest_km: 120, direction: "N", within_50km: 0 };
  assert.match(dispatchFor(far, false).reason, /^no data/);
  far.confidence.fire = { nearest_km: 9.4, direction: "NW", within_50km: 4 };
  assert.equal(dispatchFor(far, false).reading_advised, true);
});

test("a place without rules is never told its shift is normal", () => {
  const p = { ...plan(), jurisdiction: null };
  assert.match(quietShift(p), /^No workplace rules to check here, so this is not a clearance/);
  assert.doesNotMatch(quietShift(p), /[Nn]ormal|No data/);
  assert.match(quietShift({ ...plan(none), jurisdiction: null }), /No data on smoke/);
});

test("a lookup that failed or does not reach the place is not an empty answer", () => {
  const all = { fires: true, alerts: true, monitors: true };
  const none = { fires: false, alerts: false, monitors: false };
  assert.match(noAlertsText(all, "US"), /^No National Weather Service alerts/);
  assert.match(noAlertsText(none, "US"), /^No data/);
  assert.match(noAlertsText(none, "TR"), /United States only/);
  assert.match(noMonitorText(all, "US"), /^No ground monitor within 25 km/);
  assert.match(noMonitorText(none, null), /^No data/);
  assert.match(noMonitorText(none, "TR"), /United States only/);
  assert.deepEqual([dispatchFor(plan(), false).known, dispatchFor(plan(), true).known], [false, true]);
});

test("the Turkish page calls a shift normal only where rules were checked", () => {
  assert.match(quietShiftTr(plan()), /Normal çalışma/);
  for (const p of [{ ...plan(), jurisdiction: null }, plan(notAtTen), plan(undefined, none)]) assert.doesNotMatch(quietShiftTr(p), /Normal/);
});

test("a gap the rulebook names keeps the pin and the sentence from saying clear", () => {
  const p = plan();
  p.actions = [{ time: "2026-10-25T07:00", rule: "no-data", cite: "", text: "" }];
  assert.equal(pinBand(p), "quiet");
  assert.doesNotMatch(quietShift(p), /Normal/);
  // Dust over the Turkish limit shows in neither the PM2.5 nor the temperature peak.
  p.actions = [{ time: "2026-10-25T07:00", rule: "pm10-limit", cite: "", text: "" }];
  assert.equal(pinBand(p), "fair");
});

test("an AQI carried from earlier hours is not quoted as that hour's forecast", () => {
  assert.equal(forecastAqi({ us_aqi_pm25: 40, pm25_ugm3: 9 }), 40);
  assert.equal(forecastAqi({ us_aqi_pm25: 40 }), null);
  assert.equal(forecastAqi({}), null);
});

test("no monitor nearby is told apart from one that could not be compared", () => {
  const p = plan();
  p.confidence.notes = ["AirNow monitor X, 3 km away, read 9.0 µg/m³ at 06:00, but the forecast has no value for that hour: the two were not compared."];
  assert.equal(noMonitorNear(p), false);
  p.confidence.notes = [noMonitorText({ fires: true, alerts: true, monitors: true }, "US")];
  assert.equal(noMonitorNear(p), true);
});
