#!/bin/bash
# How old the device data is on airsignal.app. Exits 1 past 36 h. The nightly ingest stood still from
# 8 Oct 2026 to 2 Jan 2027 and nothing said so; harness check `airsignal-data-age` runs this daily.
cd "$(dirname "$0")/.." || exit 2
env -u CF_API_TOKEN -u CF_ACCOUNT_ID node_modules/.bin/wrangler d1 execute air-signal --remote --json --command \
  "SELECT CAST((julianday('now') - julianday(max(last_seen))) * 24 AS INTEGER) h, (SELECT CAST((julianday('now') - julianday(value)) * 24 AS INTEGER) FROM meta WHERE key = 'last_ingest_at') ingest_h FROM stations" 2>/dev/null |
  python3 -c '
import json, sys
t = sys.stdin.read()
try:
    r = json.loads(t[t.index("["):])[0]["results"][0]
except (ValueError, IndexError, KeyError):
    print("no answer from D1"); sys.exit(1)
ok = r["h"] is not None and r["ingest_h"] is not None and max(r["h"], r["ingest_h"]) <= 36
print("newest device reading %s h old, last finished ingest %s h ago" % (r["h"], r["ingest_h"])); sys.exit(0 if ok else 1)'
