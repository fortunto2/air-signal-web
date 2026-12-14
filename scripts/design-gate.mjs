// The design gate from superduper-site-kit, over src/. Runs before every build and in .solo-verify.
//
// A ratchet: the site predates the kit gate, and its findings of 2026-12-15 are listed in
// design-gate-baseline.json (file + finding, no line number, so an edit above one does not move it).
// A finding not in the list fails; a listed one that is gone is reported, so the list only shrinks.
// Refresh after a fix: node scripts/design-gate.mjs --write-baseline
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { scan } from 'superduper-site-kit/design-gate';

const BASELINE = new URL('./design-gate-baseline.json', import.meta.url);
const keyOf = (hit) => hit.replace(/:\d+ /, ' ');
const hits = scan('src');

if (process.argv.includes('--write-baseline')) {
  writeFileSync(BASELINE, JSON.stringify([...new Set(hits.map(keyOf))].sort(), null, 1) + '\n');
  console.log(`design gate: baseline written, ${hits.length} finding(s)`);
  process.exit(0);
}

const known = new Set(existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : []);
const fresh = hits.filter((h) => !known.has(keyOf(h)));
const gone = [...known].filter((k) => !hits.some((h) => keyOf(h) === k));
if (gone.length) console.log(`design gate: ${gone.length} baseline finding(s) fixed; run with --write-baseline to drop them`);
if (fresh.length) { console.error(`design gate: ${fresh.length} new finding(s)\n${fresh.join('\n')}`); process.exit(1); }
console.log(`design gate: no new findings (${hits.length} known in the baseline)`);
