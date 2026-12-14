/**
 * The cron half of city air alerts: every 30 minutes (worker.ts), each followed city is brought up
 * to date (warmCity, the same path a page view takes) and its confirmed followers who are due get
 * one mail. A failed mail is logged and retried next run: the row is marked only once Mailroom took it.
 */
import { alertMail, shouldAlert } from "./alerts";
import { confirmedFor, followedCities, markAlerted, pruneAlerts } from "./alerts-db";
import { warmCity } from "./comfort-server";
import { getCityById } from "./db";
import { sendMail } from "./mailroom";
import { abs, overallAqi, paths } from "./site";

/** Cities looked at per run; each may cost four upstream calls when stale. */
const CITIES_PER_RUN = 40;

export async function runAirAlerts(now = new Date()): Promise<{ cities: number; sent: number; failed: number }> {
  await pruneAlerts();
  let sent = 0;
  let failed = 0;
  const ids = await followedCities(CITIES_PER_RUN);
  for (const id of ids) {
    const row = await getCityById(id);
    if (!row) continue;
    await warmCity(row);
    const r = JSON.parse(row.readings_json ?? "{}") as { pm25?: number | null; pm10?: number | null };
    const aqi = overallAqi(r.pm25 ?? null, r.pm10 ?? null);
    const due = (await confirmedFor(id)).filter((s) => shouldAlert(aqi, s.last_alert_at, now));
    if (!due.length || aqi === null) continue;

    const page = abs(paths.city(row.country_slug, row.slug));
    for (const s of due) {
      const stop = abs(`/api/alerts?unsubscribe=${s.token}`);
      try {
        await sendMail(s.email, alertMail(row.name, aqi, page, stop), "alert", {
          "List-Unsubscribe": `<${stop}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        });
        await markAlerted(s.id, aqi);
        sent++;
      } catch (e) {
        failed++;
        console.error(`alerts: ${row.slug} #${s.id}: ${String(e)}`);
      }
    }
  }
  return { cities: ids.length, sent, failed };
}
