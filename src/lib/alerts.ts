/**
 * City air alerts: "email me when the air in <city> turns unhealthy".
 *
 * The rules and the mail text, with no I/O, so Node tests can load them (alerts-db.ts holds the D1
 * half, api/alerts.ts the doors, worker.ts the cron). The flow:
 *
 *   sign-up (Turnstile, honeypot, per-network cap) → a row + one confirmation mail
 *   confirm link → confirmed_at, and the address joins Mailroom's "Air alerts" segment
 *   cron, every 30 min → a confirmed row whose city is at ALERT_AQI or worse, and that has had no
 *     alert for a day, gets one mail
 *   unsubscribe link (in every mail, and as List-Unsubscribe) → the row is deleted, and the
 *     Mailroom contact with it once the address follows no city
 */
import { aqiLabel } from "./site";

/** US AQI 101: "Unhealthy for sensitive groups", the first band the EPA tells anyone to act on. */
export const ALERT_AQI = 101;
/** At most one alert per address and city a day. */
export const ALERT_EVERY_HOURS = 24;
/** Cities one address may follow; a list bomb is capped per network as well. */
export const MAX_CITIES_PER_ADDRESS = 5;
/** Sign-ups per network per hour that pass Turnstile. */
export const PER_NETWORK_HOUR = 3;
/** Our hostnames for the Turnstile hostname check. */
export const TURNSTILE_HOSTS = ["airsignal.app", "www.airsignal.app"];

const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]{2,}$/;

export interface AlertSignup {
  email: string;
  cityId: number;
}

/** The body as a sign-up, or the first field that is wrong; "spam" when the trap field is filled. */
export function parseAlertSignup(body: Record<string, unknown>): AlertSignup | { error: string } {
  if (typeof body.website === "string" && body.website.trim() !== "") return { error: "spam" };
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (email.length > 200 || !EMAIL_RE.test(email)) return { error: "email" };
  const cityId = Number(body.city);
  if (!Number.isInteger(cityId) || cityId <= 0) return { error: "city" };
  return { email, cityId };
}

/** Whether a confirmed row is due an alert now. */
export function shouldAlert(aqi: number | null, lastAlertAt: string | null, now: Date): boolean {
  if (aqi === null || aqi < ALERT_AQI) return false;
  if (!lastAlertAt) return true;
  const last = Date.parse(lastAlertAt);
  return !Number.isFinite(last) || now.getTime() - last >= ALERT_EVERY_HOURS * 3_600_000;
}

export function newToken(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const isToken = (t: string) => /^[0-9a-f]{32}$/.test(t);

export interface Mail {
  subject: string;
  text: string;
}

export function confirmMail(city: string, confirmUrl: string): Mail {
  return {
    subject: `Confirm air alerts for ${city}`,
    text: `Someone, hopefully you, asked Air Signal to email this address when the air in ${city} turns unhealthy (US AQI ${ALERT_AQI} or worse), at most once a day.

Confirm: ${confirmUrl}

If it wasn't you, ignore this mail: nothing more will come.`,
  };
}

export function alertMail(city: string, aqi: number, pageUrl: string, unsubscribeUrl: string): Mail {
  const label = aqiLabel(aqi);
  return {
    subject: `Air in ${city}: ${label} (AQI ${aqi})`,
    text: `The air in ${city} is now ${label.toLowerCase()}: US AQI ${aqi}.

${aqi <= 150 ? "People with asthma, heart or lung conditions, children and older adults should cut long or heavy effort outdoors." : "Everyone should cut long or heavy effort outdoors; sensitive groups should stay in where they can."}

Live readings, the sensors behind them and what is driving it: ${pageUrl}

You get at most one of these a day per city. Stop: ${unsubscribeUrl}`,
  };
}
