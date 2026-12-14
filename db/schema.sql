-- Air Signal — D1 schema.
--
-- Two rules govern everything here, and both come from a failure this project has already seen:
--
-- 1. The ETL only ever upserts. A bad minute at an upstream must age a row, never delete it —
--    otherwise one flaky fetch quietly takes a few thousand pages off the site, and nobody
--    notices until the traffic does. `last_seen` is how a station goes quiet; there is no DELETE.
--
-- 2. Absent is not zero. A signal we could not read is NULL, not 0. Zero is a measurement, and a
--    renderer that cannot tell them apart draws a full-height red bar for a sensor that does not
--    exist.

-- ---------------------------------------------------------------------------
-- countries — the place list's top level. Seeded with the cities.
-- ---------------------------------------------------------------------------
--
-- A country is an entity, not a string repeated ten thousand times. It exists because the country
-- page needs aggregates that are far cheaper stored than recomputed per request, and because
-- having one country record kills the two-vocabulary problem outright: there is nowhere for a
-- second spelling to live.

CREATE TABLE IF NOT EXISTS countries (
  id            INTEGER PRIMARY KEY,
  slug          TEXT    NOT NULL,          -- 'turkey' — the URL segment
  name          TEXT    NOT NULL,          -- 'Turkey'
  iso           TEXT,                      -- 'TR', when known. Unused today; here so it never
                                           -- becomes a join table later
  city_count    INTEGER NOT NULL DEFAULT 0,
  scored_cities INTEGER NOT NULL DEFAULT 0,  -- the sample the median was taken from
  station_count INTEGER NOT NULL DEFAULT 0,
  comfort       INTEGER,
  pm25_median   REAL,
  best_city_id  INTEGER,
  worst_city_id INTEGER,
  updated_at    TEXT,
  indexable     INTEGER NOT NULL DEFAULT 1
);

CREATE UNIQUE INDEX IF NOT EXISTS countries_slug ON countries (slug);
CREATE INDEX IF NOT EXISTS countries_size ON countries (station_count DESC);

-- ---------------------------------------------------------------------------
-- cities — the place list. Seeded once from airq-core's embedded database.
-- ---------------------------------------------------------------------------
--
-- Two sources, merged. The embedded crate in airq-core gives 10 596 cities across 156 countries and
-- caps at ~100 per country, which was the ceiling on the whole site: Germany has thousands of towns
-- worth a page and we listed a hundred. GeoNames `cities5000` adds every settlement above five
-- thousand people on top of that.
--
-- The merge is additive. A city from the crate keeps its id and its slug — a slug is a URL, and
-- GeoNames spells places differently (Munchen against Muenchen), so replacing the source outright
-- would have 404'd indexed pages to gain new ones. `rank` is now derived from real population
-- rather than being a position with no number behind it.

CREATE TABLE IF NOT EXISTS cities (
  id            INTEGER PRIMARY KEY,
  country_id    INTEGER NOT NULL REFERENCES countries (id),
  slug          TEXT    NOT NULL,          -- 'alanya'
  name          TEXT    NOT NULL,          -- 'Alanya'
  lat           REAL    NOT NULL,
  lon           REAL    NOT NULL,
  rank          INTEGER NOT NULL,          -- 0 = largest city in its country
  population    INTEGER,                   -- from GeoNames; NULL for a city it does not carry
  geoname_id    INTEGER,                   -- the GeoNames row this was matched to, if any

  -- Filled by the comfort pass. NULL until the first ingest touches this city.
  station_count INTEGER NOT NULL DEFAULT 0,
  pm25_median   REAL,
  comfort       INTEGER,
  worst_signal  TEXT,                      -- the signal costing the most points, for the verdict
  signals_json  TEXT,                      -- {"air":22,"sea":90,...} — absent signals are absent
  -- The readings the scores were derived from, in their own units. A page has to say "9, high"
  -- and "26.4 °C", not "UV scored 26" — the score is the site's opinion, the reading is the fact,
  -- and only one of those belongs in a sentence Google will show.
  readings_json TEXT,
  divergence    REAL,                      -- how far the sensors sit from the model here
  -- 0-100, position against every other city that has sensors. The absolute score compresses —
  -- a European summer puts nearly everything in one band — and a rank does not.
  percentile    INTEGER,
  updated_at    TEXT,

  indexable     INTEGER NOT NULL DEFAULT 1
);

CREATE UNIQUE INDEX IF NOT EXISTS cities_path ON cities (country_id, slug);
CREATE INDEX IF NOT EXISTS cities_geo         ON cities (lat, lon);
CREATE INDEX IF NOT EXISTS cities_sitemap     ON cities (indexable, rank);
CREATE INDEX IF NOT EXISTS cities_ranked      ON cities (comfort);
CREATE INDEX IF NOT EXISTS cities_pop         ON cities (population DESC);
-- The search box fires per keystroke. NOCASE because a reader types "sofia" and the row says
-- "Sofia"; without the collation LIKE cannot use this index and it is decoration.
CREATE INDEX IF NOT EXISTS cities_name        ON cities (name COLLATE NOCASE);

-- ---------------------------------------------------------------------------
-- stations — one Sensor.Community device. Upsert only.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS stations (
  id            INTEGER PRIMARY KEY,       -- the sensor id upstream, so it is stable across runs
  lat           REAL    NOT NULL,
  lon           REAL    NOT NULL,
  -- No `country` column. A station's country is its city's country; carrying Sensor.Community's
  -- ISO code here as well meant two authorities for one fact and no way to join them.
  city_id       INTEGER REFERENCES cities (id),
  distance_km   REAL,                      -- to that city; part of the indexing gate
  sensor_type   TEXT,                      -- 'sds011' — from the archive filename, not guessed

  first_seen    TEXT,
  last_seen     TEXT,

  pm25          REAL,
  pm10          REAL,
  pm25_24h      REAL,                      -- from data.24h.json, for the 24h-vs-city-median block

  -- From airq-core's merge(): how far this device sits from the model, and how much the model was
  -- trusted as a result. The page no other air map has.
  divergence    REAL,
  model_weight  REAL,
  merged_pm25   REAL,

  history_days  INTEGER NOT NULL DEFAULT 0,
  indexable     INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS stations_city    ON stations (city_id, indexable);
CREATE INDEX IF NOT EXISTS stations_geo     ON stations (lat, lon);
CREATE INDEX IF NOT EXISTS stations_sitemap ON stations (indexable, id);

-- ---------------------------------------------------------------------------
-- history — a rolling window, aggregated to the day.
-- ---------------------------------------------------------------------------
--
-- Deliberately daily, not hourly. Hourly rows for 9 000 stations is 216 000 writes a day, which is
-- over the D1 free write quota before it is over anything else, and a thirty-day chart cannot show
-- an hour anyway.

CREATE TABLE IF NOT EXISTS readings_daily (
  station_id INTEGER NOT NULL REFERENCES stations (id),
  day        TEXT    NOT NULL,             -- 'YYYY-MM-DD', UTC
  pm25       REAL,
  pm10       REAL,
  PRIMARY KEY (station_id, day)
);

CREATE TABLE IF NOT EXISTS city_daily (
  city_id INTEGER NOT NULL REFERENCES cities (id),
  day     TEXT    NOT NULL,
  comfort INTEGER,
  pm25    REAL,
  temp    REAL,
  uv      REAL,
  PRIMARY KEY (city_id, day)
);

-- ---------------------------------------------------------------------------
-- sources — where the pollution plausibly comes from, from OpenStreetMap
-- ---------------------------------------------------------------------------

-- Pollution sources from OpenStreetMap.
--
-- The Rust CLI has discovered these since early on and the site never had them: the Overpass call
-- lives in the `airq` binary crate, on reqwest and a filesystem cache, so it was never part of the
-- WASM that the worker and the browser share. Only the shape of the answer, `PollutionSource`, made
-- it into airq-core.
--
-- Attached to a city rather than to a coordinate because that is how the pages are organised, and
-- because a query per page view against a public Overpass instance would be both slow and rude.
CREATE TABLE IF NOT EXISTS sources (
  id          INTEGER PRIMARY KEY,
  city_id     INTEGER NOT NULL REFERENCES cities (id),
  osm_id      TEXT    NOT NULL,          -- 'way/12345', so a re-run updates rather than duplicates
  name        TEXT    NOT NULL,
  kind        TEXT    NOT NULL,          -- power_plant | works | industrial | motorway | trunk
  lat         REAL    NOT NULL,
  lon         REAL    NOT NULL,
  distance_km REAL    NOT NULL,
  bearing_deg REAL,                      -- from the city centre, so the map can draw the sector
  updated_at  TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS sources_osm  ON sources (city_id, osm_id);
CREATE INDEX        IF NOT EXISTS sources_city ON sources (city_id, distance_km);

-- ---------------------------------------------------------------------------
-- meta — what the last ingest did, so a stale site can say so out loud.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- crew_reports — worker reports on /crew. See db/migrations/0009_crew_reports.sql for the why.
CREATE TABLE IF NOT EXISTS crew_reports (
  id            INTEGER PRIMARY KEY,
  site          TEXT    NOT NULL,          -- slug of the geocoded place, 'fresno-california'
  date          TEXT    NOT NULL,          -- the shift's day, local, '2026-10-24'
  created_at    TEXT    NOT NULL,          -- ISO UTC
  kind          TEXT    NOT NULL,          -- smoke | ash | symptoms | no_n95 | no_shade | no_water | other
  note          TEXT,                      -- up to 280 characters, free text
  evidence_json TEXT,                      -- the plan's facts for the hour the report was made
  sender        TEXT    NOT NULL,          -- sha-256(ip + day + salt), first 16 hex
  status        TEXT    NOT NULL DEFAULT 'open',  -- open | handled
  handled_at    TEXT,
  handled_note  TEXT,
  app           TEXT    NOT NULL DEFAULT 'crewair',  -- crewair | airsignal; /crew boards show only crewair
  observation_json TEXT                      -- Air Signal's observation: kind, intensity 1–5, observed_at, snapshot
);

CREATE INDEX IF NOT EXISTS crew_reports_site ON crew_reports (site, date, created_at);
CREATE INDEX IF NOT EXISTS crew_reports_sender ON crew_reports (sender, created_at);

CREATE INDEX IF NOT EXISTS crew_reports_created ON crew_reports (created_at);

-- grid_co2 — CAISO hourly carbon intensity, written by the Worker's cron. See db/migrations/0011_grid_co2.sql.
CREATE TABLE IF NOT EXISTS grid_co2 (
  day        TEXT    NOT NULL,   -- CAISO's day, Pacific, '2026-10-24'
  hour       INTEGER NOT NULL,   -- 0–23, Pacific; -1 marks a day whose history file failed (samples 0)
  g_per_kwh  REAL    NOT NULL,   -- mean of the hour's 5-minute intensities, g CO2 / kWh
  samples    INTEGER NOT NULL,   -- 5-minute rows behind the mean (12 when complete)
  updated_at TEXT    NOT NULL,   -- ISO UTC
  PRIMARY KEY (day, hour)
);

-- observations — Air Signal citizen observations, POST /api/report. See db/migrations/0013_observations.sql.
CREATE TABLE IF NOT EXISTS observations (
  id            INTEGER PRIMARY KEY,
  created_at    TEXT    NOT NULL,          -- ISO UTC, when the server received it
  observed_at   TEXT    NOT NULL,          -- ISO UTC to the minute, when the person observed it
  date          TEXT    NOT NULL,          -- the local day at the place, '2026-10-25'
  hour          TEXT    NOT NULL,          -- the local hour the evidence is for, '2026-10-25T06:00'
  tz            TEXT    NOT NULL,          -- IANA zone of `date` and `hour`
  lat           REAL    NOT NULL,          -- two decimals
  lon           REAL    NOT NULL,
  site          TEXT    NOT NULL,          -- the nearest place's key (lib/crew.ts siteKey), for grouping
  kind          TEXT    NOT NULL,          -- smoke_smell | haze | ash | dust | chemical_odour | clear
  intensity     INTEGER NOT NULL,          -- 1–5
  sky_smoke     REAL,                      -- the sky check's smoke probability 0–1, if attached
  snapshot_json TEXT,                      -- the phone's own evidence, kept for comparison only
  evidence_json TEXT    NOT NULL,          -- the server's evidence for `hour`
  sender        TEXT    NOT NULL           -- sha-256(ip + day + salt), first 16 hex; erased after 2 days
);

CREATE INDEX IF NOT EXISTS observations_created ON observations (created_at);
CREATE INDEX IF NOT EXISTS observations_sender ON observations (sender, created_at);
CREATE INDEX IF NOT EXISTS observations_site_date ON observations (site, date);

-- ---------------------------------------------------------------------------
-- alert_subs — "email me when the air in this city turns unhealthy" (src/lib/alerts.ts).
-- Double opt-in: a row is inert until confirmed_at is set by the link in the confirmation mail.
-- The cron mails a confirmed row at most once a day, when the city's US AQI passes ALERT_AQI.
-- Mirrored to Mailroom (brand Air Signal, segment Air alerts) on confirm; deleted there on unsubscribe.
-- Added 2026-12-15.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS alert_subs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  email         TEXT    NOT NULL,
  city_id       INTEGER NOT NULL REFERENCES cities (id),
  token         TEXT    NOT NULL UNIQUE,   -- 128 bits; confirm and unsubscribe links carry it
  confirmed_at  TEXT,
  last_alert_at TEXT,
  last_aqi      INTEGER,
  UNIQUE (email, city_id)
);
CREATE INDEX IF NOT EXISTS alert_subs_city ON alert_subs (city_id, confirmed_at);

-- One row per sign-up that passed Turnstile, keyed by a salted hash of the IP with the day and hour
-- (superduper-site-kit networkHourKey), never the IP. The cron deletes rows older than a day.
CREATE TABLE IF NOT EXISTS alert_hits (
  key TEXT NOT NULL,
  at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
CREATE INDEX IF NOT EXISTS alert_hits_key ON alert_hits (key);
