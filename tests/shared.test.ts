import assert from "node:assert/strict";
import { test } from "node:test";
import { inRequest, Shared } from "../src/lib/shared";

const minute = () => 60_000;

test("a load whose request ended does not hold up the next request", async () => {
  const s = new Shared<string>();
  // The first request answers without waiting, and its fetch never settles.
  inRequest(() => void s.get("file", () => new Promise<string>(() => {}), minute));
  const late = new Promise<string>((_, no) => setTimeout(() => no(new Error("hung")), 200).unref());
  assert.equal(await Promise.race([inRequest(() => s.get("file", async () => "fresh", minute)), late]), "fresh");
});

test("one request shares its own pending load, and the isolate keeps the value", async () => {
  const s = new Shared<number>();
  let loads = 0;
  const load = async () => { await new Promise((r) => setTimeout(r, 5)); return ++loads; };
  assert.deepEqual(await inRequest(() => Promise.all([s.get("a", load, minute), s.get("a", load, minute)])), [1, 1]);
  assert.equal(await inRequest(() => s.get("a", load, minute)), 1);
  assert.equal(await s.get("a", load, minute), 1);
});

test("an expired value and a failed load are asked for again, and the oldest value leaves first", async () => {
  const s = new Shared<number>(1);
  await s.get("a", async () => 1, () => 0);
  assert.equal(await s.get("a", async () => 2, minute), 2);
  await inRequest(async () => {
    await assert.rejects(s.get("b", async () => { throw new Error("down"); }, minute), /down/);
    assert.equal(await s.get("b", async () => 3, minute), 3);
  });
  assert.equal(await s.get("a", async () => 4, minute), 4);
});
