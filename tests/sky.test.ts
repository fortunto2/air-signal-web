import { test } from "node:test";
import assert from "node:assert/strict";
import { looksWorse, skyCall, skyVerdict, smokeShare } from "../src/lib/sky";

test("a photo check without an answer about smoke does not say the sky is clear", () => {
  const none = skyCall({ sky: { noul: 0.9 } });
  assert.deepEqual(none, { answered: false, smoke: null, call: "unsure", visible: true });
  assert.match(skyVerdict(none, "seen"), /^No data/);
  assert.equal(smokeShare(null), "no answer about smoke");
});

test("the answers that did come keep their thresholds", () => {
  const call = (smoke: number, sky = 0.9) => skyCall({ sky: { noul: sky }, smoke: { noul: smoke } });
  assert.deepEqual([call(0.6).call, call(0.59).call, call(0.4).call, call(0.39).call, call(0).call], ["yes", "unsure", "unsure", "no", "no"]);
  assert.equal(skyVerdict(call(0.8), "Smoke plume visible."), "Smoke plume visible.");
  assert.equal(skyVerdict(call(0.1), ""), "No smoke seen in the sky.");
  assert.match(skyVerdict(call(0.1, 0.1), ""), /^No open sky/);
  assert.match(skyVerdict(skyCall({}), ""), /^No data/);
  assert.equal(smokeShare(0.62), "smoke 62%");
});

test("a photo is compared with the forecast only when both said something", () => {
  const call = (smoke?: number, sky = 0.9) => skyCall({ sky: { noul: sky }, smoke: { noul: smoke } });
  assert.equal(looksWorse(call(), null, 40), null);
  assert.equal(looksWorse(call(0.9), null, null), null);
  assert.equal(looksWorse(call(0.9, 0), null, 40), null);
  assert.deepEqual([looksWorse(call(0.9), null, 40), looksWorse(call(0.9), null, 120), looksWorse(call(0.1), null, 40)], [true, false, false]);
  assert.deepEqual([looksWorse(call(), 151, 40), looksWorse(call(0.5), 101, 60)], [true, false]);
  assert.match(skyVerdict(skyCall({ smoke: { noul: 0.1 } }), ""), /^No data/);
});
