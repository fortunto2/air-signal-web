/**
 * The D1 half of city air alerts (src/lib/alerts.ts has the rules, db/schema.sql the tables).
 *
 * Its own module because db.ts passed 1 000 lines; it is the only other module that touches D1, and
 * only the two alert tables.
 */
import { env } from "cloudflare:workers";
import { newToken } from "./alerts";

const db = () => env.DB;

export interface AlertSub {
  id: number;
  email: string;
  city_id: number;
  token: string;
  confirmed_at: string | null;
  last_alert_at: string | null;
  created_at: string;
}

/** Sign-ups from this network key in the current hour. */
export async function hitsFor(key: string): Promise<number> {
  const r = await db().prepare("SELECT COUNT(*) AS n FROM alert_hits WHERE key = ?1").bind(key).first<{ n: number }>();
  return r?.n ?? 0;
}

export async function addHit(key: string): Promise<void> {
  await db().prepare("INSERT INTO alert_hits (key) VALUES (?1)").bind(key).run();
}

/** Cities this address already follows or has asked to. */
export async function citiesOf(email: string): Promise<number> {
  const r = await db().prepare("SELECT COUNT(*) AS n FROM alert_subs WHERE email = ?1").bind(email).first<{ n: number }>();
  return r?.n ?? 0;
}

/**
 * The row for this address and city, created if new. `mail` says whether a confirmation should go
 * out: for a new row, or an unconfirmed one whose last confirmation is a day old (a lost mail).
 * A confirmed row sends nothing, so the form cannot be used to mail someone twice.
 */
export async function upsertSub(email: string, cityId: number): Promise<{ sub: AlertSub; mail: boolean }> {
  const created = await db()
    .prepare(
      `INSERT INTO alert_subs (email, city_id, token) VALUES (?1, ?2, ?3)
       ON CONFLICT (email, city_id) DO NOTHING RETURNING *`,
    )
    .bind(email, cityId, newToken())
    .first<AlertSub>();
  if (created) return { sub: created, mail: true };

  const old = await db()
    .prepare("SELECT * FROM alert_subs WHERE email = ?1 AND city_id = ?2")
    .bind(email, cityId)
    .first<AlertSub>();
  if (!old) throw new Error("alert_subs: row vanished between insert and select");
  if (old.confirmed_at || Date.now() - Date.parse(old.created_at) < 86_400_000) return { sub: old, mail: false };
  await db()
    .prepare("UPDATE alert_subs SET created_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') WHERE id = ?1")
    .bind(old.id)
    .run();
  return { sub: old, mail: true };
}

/** Confirms by token; the row, or null for an unknown token. Confirming twice is not an error. */
export async function confirmSub(token: string): Promise<AlertSub | null> {
  return db()
    .prepare(
      `UPDATE alert_subs SET confirmed_at = COALESCE(confirmed_at, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
       WHERE token = ?1 RETURNING *`,
    )
    .bind(token)
    .first<AlertSub>();
}

/** Deletes by token; the address and how many cities it still follows, or null for an unknown token. */
export async function unsubscribe(token: string): Promise<{ email: string; left: number } | null> {
  const gone = await db().prepare("DELETE FROM alert_subs WHERE token = ?1 RETURNING email").bind(token).first<{ email: string }>();
  if (!gone) return null;
  return { email: gone.email, left: await citiesOf(gone.email) };
}

/** Cities with at least one confirmed follower, most followed first. */
export async function followedCities(limit: number): Promise<number[]> {
  const { results } = await db()
    .prepare(
      `SELECT city_id FROM alert_subs WHERE confirmed_at IS NOT NULL
       GROUP BY city_id ORDER BY COUNT(*) DESC LIMIT ?1`,
    )
    .bind(limit)
    .all<{ city_id: number }>();
  return results.map((r) => r.city_id);
}

export async function confirmedFor(cityId: number): Promise<AlertSub[]> {
  const { results } = await db()
    .prepare("SELECT * FROM alert_subs WHERE city_id = ?1 AND confirmed_at IS NOT NULL")
    .bind(cityId)
    .all<AlertSub>();
  return results;
}

export async function markAlerted(id: number, aqi: number): Promise<void> {
  await db()
    .prepare("UPDATE alert_subs SET last_alert_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), last_aqi = ?1 WHERE id = ?2")
    .bind(aqi, id)
    .run();
}

/** Housekeeping: network keys older than a day, sign-ups never confirmed within a week. */
export async function pruneAlerts(): Promise<void> {
  await db().prepare("DELETE FROM alert_hits WHERE at < strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-1 day')").run();
  await db()
    .prepare("DELETE FROM alert_subs WHERE confirmed_at IS NULL AND created_at < strftime('%Y-%m-%dT%H:%M:%SZ', 'now', '-7 days')")
    .run();
}
