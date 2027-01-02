import assert from "node:assert/strict";
import { test } from "node:test";
import { isSeoCrawler, pickStored, townAt } from "../src/lib/stored-comfort";

const NOW = Date.parse("2027-01-02T12:00:00Z");
const row = (name: string, hoursAgo: number, over = {}) => ({
  name,
  comfort: 70,
  worst_signal: "air" as const,
  signals_json: '{"air":40}',
  readings_json: '{"pm25":12.5}',
  updated_at: new Date(NOW - hoursAgo * 3_600_000).toISOString(),
  ...over,
});

test("the nearest town with numbers from the last 48 hours answers, with its name and age", () => {
  const got = pickStored([row("Old", 49), row("Near", 5), row("Far", 1)], NOW);
  assert.deepEqual(got, {
    total: 70, worst: "air", scores: { air: 40 }, readings: { pm25: 12.5 }, stale_hours: 5, place: "Near",
  });
});

test("48 hours is the limit, and stored numbers never pass for live ones", () => {
  assert.equal(pickStored([row("Edge", 48)], NOW)?.stale_hours, 48);
  assert.equal(pickStored([row("Just now", 0)], NOW)?.stale_hours, 1);
});

test("a row without a score, a date or readable numbers is passed over, and none at all is null", () => {
  const bad = [
    row("a", 1, { comfort: null }),
    row("b", 1, { updated_at: null }),
    row("c", 1, { readings_json: null }),
    row("d", 1, { signals_json: "{" }),
  ];
  assert.equal(pickStored(bad, NOW), null);
  assert.equal(pickStored([...bad, row("ok", 2, { comfort: 0 })], NOW)?.total, 0);
  assert.equal(pickStored([], NOW), null);
});

test("a point is a town only within the rounding of its coordinates, and only the nearest one", () => {
  const sofia = { lat: 42.6975, lon: 23.3242 };
  assert.equal(townAt([sofia], 42.7, 23.32), sofia);
  assert.equal(townAt([sofia], 42.73, 23.32), null);
  assert.equal(townAt([sofia], 42.7, 23.35), null);
  assert.equal(townAt([{ lat: 42.75, lon: 23.3 }, sofia], 42.7, 23.32), null);
  assert.equal(townAt([], 42.7, 23.32), null);
});

test("SEO crawlers are told from search engines and people", () => {
  assert.equal(isSeoCrawler("Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)"), true);
  assert.equal(isSeoCrawler("Mozilla/5.0 (compatible; SemrushBot/7~bl; +http://www.semrush.com/bot.html)"), true);
  assert.equal(isSeoCrawler("Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"), false);
  assert.equal(isSeoCrawler("Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X)"), false);
  assert.equal(isSeoCrawler(null), false);
});
