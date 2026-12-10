import { test } from "node:test";
import assert from "node:assert/strict";
import { lookupSlug } from "../src/lib/site.ts";

// Paths secret scanners sent to airsignal.app on 6-10 Dec 2026, each answered 500 under the burst.
const probes = ["user-config.json", ".env", ".env.php.bak", "config.js", "dev_env.tfvars", ".env-dist", "config.json.php"];

test("a segment with a dot never becomes a lookup", () => {
  for (const p of probes) assert.equal(lookupSlug(p), null, p);
});

test("real slugs and typed names still resolve", () => {
  assert.equal(lookupSlug("germany"), "germany");
  assert.equal(lookupSlug("united-states"), "united-states");
  assert.equal(lookupSlug("Zürich"), "zurich");
  assert.equal(lookupSlug("---"), null);
});

