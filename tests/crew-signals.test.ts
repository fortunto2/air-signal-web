import { test } from "node:test";
import assert from "node:assert/strict";
import {
  aqiStep, dispatchFor, firmsFiles, heatStep, homeSignal, parseFirms, peakBand, peakText, pinBand, precoolText, quietShift,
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
    bms: { threshold_aqi: 101, recirculate_at: null, resume_at: null, peak_aqi: aqi, reason: "" },
  };
}
const none = () => false;
const notAtTen = (h: number) => h !== 10;

test("a day that was read keeps its plain answers", () => {
  const p = plan();
  assert.equal(ventilationText(p), "Outdoor AQI stays under 101 (peak 40). Normal ventilation.");
  assert.equal(windowsText(p), "No smoke hour: windows can stay open overnight.");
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

test("smoke that was forecast is reported whatever is missing beside it", () => {
  const p = plan(notAtTen);
  p.bms = { ...p.bms, recirculate_at: "2026-10-25T11:00", resume_at: null, peak_aqi: 160, unknown_hours: 1 };
  assert.match(ventilationText(p), /^Close outside-air dampers at 11:00 .* for the rest of the day\. Outdoor AQI peaks at 160\.$/);
  assert.equal(windowsText(p, "; and so on"), "Smoke: windows shut and HVAC on recirculate from 11:00 for the rest of the day; and so on.");
  assert.equal(homeSignal(p).smoke_known, true);
});

test("a missing peak is quiet, a good peak with holes is quiet, a bad one stands", () => {
  assert.equal(peakBand(null, false, aqiStep), "quiet");
  assert.equal(peakBand(40, false, aqiStep), "quiet");
  assert.equal(peakBand(40, true, aqiStep), "good");
  assert.equal(peakBand(160, false, aqiStep), "bad");
  assert.equal(peakBand(84, false, heatStep), "fair");
  assert.equal(peakText(null, false), "no data");
  assert.equal(peakText(84.6, false, "°F"), "84°F, some hours no data");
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

test("an error page is not an empty fire list, and a place outside both regions has no list", () => {
  assert.deepEqual(
    parseFirms("latitude,longitude,bright_ti4,confidence\n36.7,-119.7,330,nominal\n36.8,-119.8,300,low\n"),
    [[36.7, -119.7]],
  );
  assert.deepEqual(parseFirms("latitude,longitude,confidence\n"), []);
  assert.throws(() => parseFirms("<html><body>Service unavailable</body></html>"), /not a FIRMS file/);
  assert.match(firmsFiles(36.7, -119.7)[0]!, /USA_contiguous/);
  assert.match(firmsFiles(36.9, 30.7)[0]!, /Europe/);
  assert.deepEqual(firmsFiles(28.6, 77.2), []);
});
