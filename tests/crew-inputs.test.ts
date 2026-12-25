import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { clockChanges, engineHours, firmsFiles, hourKeys, joinHours, nwsReading, parseAirNow, parseFirms, wallHours, windFor } from "../src/lib/crew-inputs";
import { homeSignal, quietShift, ventilationText, windowsText } from "../src/lib/crew-signals";
import { planEvents } from "../src/lib/ics";
import type { CrewAnswer, CrewPlan } from "../src/lib/crew";

test("an error page is not an empty fire list, and a cut-short one is incomplete", () => {
  assert.deepEqual(
    parseFirms("latitude,longitude,bright_ti4,confidence\n36.7,-119.7,330,nominal\n36.8,-119.8,300,low\n"),
    { list: [[36.7, -119.7]], complete: true },
  );
  assert.deepEqual(parseFirms("latitude,longitude,confidence\n"), { list: [], complete: false });
  assert.deepEqual(parseFirms("latitude,longitude,confidence\n36.7,-119.7,low\n"), { list: [], complete: true });
  assert.throws(() => parseFirms("<html><body>Service unavailable</body></html>"), /not a FIRMS file/);
  for (const row of ["bad,bad,nominal", ",,nominal", "36.8"])
    assert.deepEqual(parseFirms(`latitude,longitude,confidence\n36.7,-119.7,high\n${row}\n`), { list: [[36.7, -119.7]], complete: false });
});

test("a place outside both fire regions has no list", () => {
  const region = (lat: number, lon: number) => {
    const { files, covers } = firmsFiles(lat, lon);
    return [/VIIRS_C2_(.*)_24h/.exec(files[0] ?? "")?.[1], covers];
  };
  assert.deepEqual(region(36.7, -119.7), ["USA_contiguous_and_Hawaii", true]);
  assert.deepEqual(region(19.43, -99.13), ["USA_contiguous_and_Hawaii", true]);
  assert.deepEqual(region(36.9, 30.7), ["Europe", true]);
  // Mersin is inside the European file and its eastern neighbours are not; Adana is outside it.
  assert.deepEqual(region(36.8, 34.6), ["Russia_Asia", true]);
  assert.deepEqual(region(37.0, 35.3), ["Russia_Asia", true]);
  // Bellingham looks 200 km into Canada. Crete's circle leaves every file: fires in it still show.
  assert.deepEqual(region(48.75, -122.5), ["Canada", true]);
  assert.deepEqual(region(35.0, 25.0), ["Europe", false]);
  assert.deepEqual(firmsFiles(28.6, 77.2), { files: [], covers: false });
});

test("an NWS hour without a temperature or wind is not 0 °F and calm", () => {
  assert.deepEqual(nwsReading({ temperature: 50, temperatureUnit: "F", windSpeed: "5 to 10 mph", windDirection: "E" }), { c: 10, dir: 90, kmh: 8 });
  assert.deepEqual(nwsReading({ temperature: null, temperatureUnit: "F", windSpeed: null, windDirection: "N" }), { c: null, dir: 0, kmh: null });
  assert.equal(nwsReading({ temperature: 0, temperatureUnit: "F" }).c, -17.8);
});

test("an hour only one source has keeps what it has, and a repeated hour keeps its own weather", () => {
  const weather = new Map([["T01:00", { c: 40, rh: 10 }], ["T01:00#1", { c: 20, rh: 50 }], ["T02:00", { c: 19, rh: 50 }]]);
  assert.deepEqual(hourKeys(["T01:00", "T01:00", "T02:00"]), ["T01:00", "T01:00#1", "T02:00"]);
  const got = joinHours({ time: ["T01:00", "T01:00", "T03:00"], pm2_5: [5, 6, null], pm10: [9] }, weather);
  assert.deepEqual(got.map((h) => [h.time, h.pm25, h.pm10, h.temp_c]), [
    ["T01:00", 5, 9, 40], ["T01:00", 6, null, 20], ["T02:00", null, null, 19], ["T03:00", null, null, null],
  ]);
});

test("the hours the clock jumps over and goes back over are known by the zone", () => {
  const la = "America/Los_Angeles";
  assert.deepEqual(clockChanges("2026-03-08", la), { skipped: ["2026-03-08T02:00"], repeated: [] });
  assert.deepEqual(clockChanges("2026-03-09", la), { skipped: ["2026-03-08T02:00"], repeated: [] });
  assert.deepEqual(clockChanges("2026-11-01", la), { skipped: [], repeated: ["2026-11-01T01:00"] });
  assert.deepEqual(clockChanges("2026-03-29", "Europe/Istanbul"), { skipped: [], repeated: [] });
});

test("labels written in one offset are read as the wall clock past a clock change", () => {
  const la = "America/Los_Angeles";
  const from = (day: string) => ["00", "01", "02", "03"].map((h) => `${day}T${h}:00`);
  const hours = (ts: string[]) => ts.map((t) => t.slice(11, 13)).join(" ");
  // Asked in winter (UTC-8) about the spring change, and in summer (UTC-7) about the autumn one.
  assert.equal(hours(wallHours(from("2026-03-08"), -28_800, la)), "00 01 03 04");
  assert.equal(hours(wallHours(from("2026-11-01"), -25_200, la)), "00 01 01 02");
  assert.deepEqual(wallHours(from("2026-07-01"), -25_200, la), from("2026-07-01"));
  assert.deepEqual(wallHours(["x"], undefined, la), ["x"]);
});

test("an hour that comes twice under one name has no wind, so nobody is told to spray in it", () => {
  const rows = ["T00:00", "T01:00", "T01:00", "T02:00", "T03:00"].map((time) => ({ time }));
  const wind = new Map<string, { dir: number; kmh: number | null }>(["T00:00", "T01:00", "T01:00#1", "T02:00"].map((t) => [t, { dir: 90, kmh: 5 }]));
  wind.set("T03:00", { dir: 10, kmh: null });
  assert.deepEqual(windFor(rows, wind).map((w) => w.time), ["T00:00", "T02:00"]);
});

test("a monitor without a value is listed as silent, and an error page is not an empty network", () => {
  const head = '"SiteName","Latitude","Longitude","ValidDate","ValidTime","PM25","PM25_Measured"';
  const row = (pm: string, measured = "1") => `"Fresno","36.78","-119.77","10/25/2026","06:00","${pm}","${measured}"`;
  const got = parseAirNow([head, row("9.5"), row(""), row("-999"), row("3", "0")].join("\n"));
  assert.deepEqual(got.map((m) => m.pm25), [9.5, null, null]);
  assert.equal(got[0]!.utc, "2026-10-25T06:00:00Z");
  // A monitor with no coordinates may stand next door: it is kept, so "none nearby" is not claimed.
  assert.ok(Number.isNaN(parseAirNow([head, row("9.5").replace("36.78", "")].join("\n"))[0]!.lat));
  assert.throws(() => parseAirNow("<html>Service unavailable</html>"), /not an AirNow file/);
});

// The engine the site ships, fed the way the page feeds it, so the page's sentences and its plan are tested together.
const core = createRequire(import.meta.url)("../src/wasm/node/airq_core.js") as { wasm_crew_plan(json: string): string };
const LA = "America/Los_Angeles";
interface Ask { date?: string; tz?: string; start?: number; end?: number; offset?: number; held?: number; ground?: object; now?: string }
/** `pm25` by hour label over the day before, the day and the next, labelled in one offset as Open-Meteo does; null = the service is down. */
function engine(pm25: ((t: string) => number | null) | null, o: Ask = {}): CrewPlan {
  const { date = "2026-10-25", tz = LA, start = 7, end = 17, offset = -25_200, held, ground = null } = o;
  const time = [-1, 0, 1].map((d) => new Date(Date.parse(date) + d * 86_400_000).toISOString().slice(0, 10)).flatMap((d) =>
    Array.from({ length: 24 }, (_, h) => `${d}T${String(h).padStart(2, "0")}:00`),
  );
  const weather = new Map(hourKeys(wallHours(time, offset, tz)).map((k) => [k, { c: 20, rh: 50 }]));
  const air = pm25 && { time, pm2_5: time.map(pm25), pm10: time.map(() => 20), utc_offset_seconds: offset };
  const input = engineHours(air, weather, held ?? null, date, tz, Date.parse(`${date}T12:00:00Z`));
  return JSON.parse(core.wasm_crew_plan(JSON.stringify({ ...input, date, start, end, ground })));
}
const said = (p: CrewPlan) => p.actions.map((a) => [a.time.slice(11, 13), a.rule]);

test("engine and page together: a gap in the shift, a gap at night, a held reading", () => {
  const clean = engine(() => 5);
  assert.deepEqual([clean.actions.length, quietShift(clean)], [0, "No smoke or heat thresholds crossed. Normal shift."]);
  assert.match(ventilationText(clean), /Normal ventilation/);

  const gap = engine((t) => (t.endsWith("T10:00") ? null : 5));
  assert.deepEqual(said(gap), [["07", "plan"], ["10", "no-data"], ["11", "plan"]]);
  // The calendar reads the hours out of the engine's own sentence.
  const events = planEvents({ plan: gap, home: null, shift: { start: 7, end: 17 } } as unknown as CrewAnswer);
  assert.deepEqual(events.map((e) => [e.summary.split(":")[0], e.start, e.end]), [["Heavy work window 07–10", 7, 10], ["No data 10–11", 10, 11], ["Heavy work window 11–17", 11, 17]]);

  const night = engine((t) => (t.endsWith("T22:00") ? null : 5));
  assert.equal(night.actions.length, 0);
  assert.match(ventilationText(night), /^No data 22:00; in the hours forecast/);
  assert.match(windowsText(night), /^No data: no air forecast 22:00\./);

  const held = engine(null, { held: 5, ground: { time: "2026-10-25T06:00", pm25: 5, stations: 1, nearest: "X", nearest_km: 3 } });
  assert.equal(held.confidence.level, "model-only");
  assert.deepEqual(said(held), [["07", "no-data"]]);
  assert.equal(homeSignal(held).smoke_known, false);
  assert.match(ventilationText(held), /^No data: there is no PM2\.5 forecast/);
  assert.ok(said(engine(null, { held: 80 })).some(([, rule]) => rule === "smoke-n95"));
});

test("engine and page together: the nights the clock changes", () => {
  const spring = engine(() => 5, { date: "2026-03-08", start: 0, end: 6, offset: -28_800 });
  assert.deepEqual([spring.hours.length, spring.bms.unknown_hours, spring.actions.length], [5, 0, 0]);
  const autumn = engine(() => 5, { date: "2026-11-01", start: 0, end: 4 });
  assert.deepEqual([autumn.hours.length, autumn.bms.unknown_hours], [5, 2]);
  assert.deepEqual(said(autumn), [["00", "plan"], ["01", "no-data"], ["02", "plan"]]);
  assert.match(ventilationText(autumn), /^No data 01:00; in/);
});
