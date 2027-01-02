import assert from "node:assert/strict";
import { test } from "node:test";
import { eachBatch, isQuotaSpent, QuotaSpent } from "../cli/pace";
import { withinCalls } from "../cli/upstreams";

const batches = [[1], [2], [3], [4], [5]];
const run = async (fail: (n: number) => Error | null) => {
  const seen: number[] = [];
  const gaps: number[] = [];
  const res = await eachBatch(
    batches,
    async ([n]) => {
      const err = fail(n!);
      if (err) throw err;
      seen.push(n!);
    },
    { gapMs: 7, sleep: async (ms) => void gaps.push(ms) },
  );
  return { ...res, seen, gaps: gaps.length };
};

test("one refused batch is skipped and the rest are done", async () => {
  assert.deepEqual(await run((n) => (n === 2 ? new Error("x") : null)), { done: 4, failed: 1, left: 0, seen: [1, 3, 4, 5], gaps: 4 });
});

test("failures that are not in a row do not end the pass", async () => {
  assert.deepEqual(await run((n) => (n % 2 === 0 ? new Error("x") : null)), { done: 3, failed: 2, left: 0, seen: [1, 3, 5], gaps: 4 });
});

test("two refusals in a row end the pass, and what was done stays done", async () => {
  assert.deepEqual(await run((n) => (n >= 2 ? new Error("x") : null)), { done: 1, failed: 2, left: 2, seen: [1], gaps: 2 });
});

test("a spent quota ends the pass at once", async () => {
  assert.deepEqual(await run((n) => (n === 3 ? new QuotaSpent("day") : null)), { done: 2, failed: 1, left: 2, seen: [1, 2], gaps: 2 });
});

test("a spent hour or day is told from a busy minute", () => {
  assert.equal(isQuotaSpent('{"reason":"Daily API request limit exceeded. Please try again tomorrow."}'), true);
  assert.equal(isQuotaSpent('{"reason":"Hourly API request limit exceeded. Please try again in the next hour."}'), true);
  assert.equal(isQuotaSpent('{"reason":"Minutely API request limit exceeded. Please try again in one minute."}'), false);
  assert.equal(isQuotaSpent(""), false);
});

test("a night takes the towns its calls pay for, from the front", () => {
  const cost = (n: number) => n;
  assert.deepEqual(withinCalls([2, 2, 2, 2], cost, 5), [2, 2]);
  assert.deepEqual(withinCalls([2, 2], cost, 4), [2, 2]);
  assert.deepEqual(withinCalls([9], cost, 5), []);
  assert.deepEqual(withinCalls([], cost, 5), []);
});
