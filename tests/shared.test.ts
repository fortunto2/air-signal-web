import assert from "node:assert/strict";
import { test } from "node:test";
import { Shared } from "../src/lib/shared";

const minute = () => 60_000;

test("when the loading request is gone, a burst of others makes one load", async (t) => {
  const s = new Shared<string>();
  // Its fetch never settles, and an ended request has no timers: nothing marks the load as alive.
  const timer = t.mock.method(globalThis, "setInterval", () => 0 as never);
  void s.get("file", () => new Promise<string>(() => {}), minute);
  timer.mock.restore();
  let loads = 0;
  const load = async () => { loads++; return "fresh"; };
  const got = await Promise.all(Array.from({ length: 20 }, () => s.get("file", load, minute)));
  assert.deepEqual([new Set(got), loads], [new Set(["fresh"]), 1]);
});

test("callers together share one load, and the value is kept", async () => {
  const s = new Shared<number>();
  let loads = 0;
  const load = async () => { await new Promise((r) => setTimeout(r, 5)); return ++loads; };
  assert.deepEqual(await Promise.all([s.get("a", load, minute), s.get("a", load, minute)]), [1, 1]);
  assert.equal(await s.get("a", load, minute), 1);
  assert.equal(await s.get("a", load, minute), 1);
});

test("an expired value and a failed load are asked for again, and the oldest value leaves first", async () => {
  const s = new Shared<number>(1);
  await s.get("a", async () => 1, () => 0);
  assert.equal(await s.get("a", async () => 2, minute), 2);
  await assert.rejects(s.get("b", async () => { throw new Error("down"); }, minute), /down/);
  assert.equal(await s.get("b", async () => 3, minute), 3);
  assert.equal(await s.get("a", async () => 4, minute), 4);
});

test("a burst of requests waits for one slow load as long as it is alive", async () => {
  const s = new Shared<string>();
  let loads = 0;
  const load = async () => { loads++; await new Promise((r) => setTimeout(r, 900)); return "v"; };
  const got = await Promise.all(Array.from({ length: 20 }, () => s.get("k", load, minute)));
  assert.deepEqual([new Set(got), loads], [new Set(["v"]), 1]);
});

test("a load taken for gone that fails late does not replace the good value", async (t) => {
  const s = new Shared<string | null>();
  const ttl = (v: string | null) => (v === null ? 1_000 : 60_000);
  const timer = t.mock.method(globalThis, "setInterval", () => 0 as never);
  const slow = s.get("k", () => new Promise((r) => setTimeout(() => r(null), 900)), ttl);
  timer.mock.restore();
  assert.equal(await s.get("k", async () => "good", ttl), "good");
  assert.equal(await slow, null);
  assert.equal(await s.get("k", async () => "again", ttl), "good");
});
