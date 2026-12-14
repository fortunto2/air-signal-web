/**
 * Mailroom (mailroom.life2film.com, our SES-based fork of RVP97/mailroom): Air Signal's outgoing mail
 * and its list. Brand "Air Signal", sending domain news.airsignal.app, segment "Air alerts" (contact
 * properties city, city_name). D1 (`alert_subs`) is the ledger the cron works from; Mailroom holds
 * the confirmed people so they can be seen and counted there (the Director's Mail tab reads it).
 *
 * mail-gate: allow mail goes only to an address that signed up through api/alerts.ts, which verifies Turnstile
 *
 * AI-NOTE: Mailroom has no key held to one brand: MAILROOM_KEY is an organization key, and the
 * Mailroom-Brand header on every call is what keeps it inside Air Signal.
 * AI-TODO: the same client lives in visa_photo workers/leads/src/mailroom.ts; one kit piece (run-loop#58).
 */
import { env } from "cloudflare:workers";

const API = "https://mailroom.life2film.com/api";
const BRAND = "db5105e80144448e85011f312559e36f";
const SEGMENT = "0d635a09-2472-4e9e-8832-fd66d54ccfad";
const FROM = "Air Signal <alerts@news.airsignal.app>";

function key(): string {
  const k = (env as unknown as { MAILROOM_KEY?: string }).MAILROOM_KEY;
  if (!k) throw new Error("MAILROOM_KEY is not set");
  return k;
}

async function call(method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(`${API}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${key()}`,
      "mailroom-brand": BRAND,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** One mail to one person. Throws on any refusal: the callers decide what a failure means. */
export async function sendMail(
  to: string,
  mail: { subject: string; text: string },
  kind: "confirm" | "alert",
  headers?: Record<string, string>,
): Promise<void> {
  const r = await call("POST", "/emails", {
    from: FROM,
    to,
    subject: mail.subject,
    text: mail.text,
    ...(headers ? { headers } : {}),
    tags: [
      { name: "source", value: "airsignal" },
      { name: "kind", value: kind },
    ],
  });
  if (!r.ok) throw new Error(`mailroom /emails ${r.status}: ${(await r.text()).slice(0, 200)}`);
}

/** Adds a confirmed person to the Air alerts segment. Logged, never thrown: D1 already has them. */
export async function addContact(email: string, city: string, cityName: string): Promise<void> {
  try {
    const r = await call("POST", "/contacts", {
      email,
      segments: [SEGMENT],
      properties: { city, city_name: cityName },
    });
    if (!r.ok) console.error(`mailroom: add contact ${r.status}`);
  } catch (e) {
    console.error(`mailroom: add contact failed: ${String(e)}`);
  }
}

/** Deletes the person from the Air Signal brand. A missing contact is not an error. */
export async function dropContact(email: string): Promise<void> {
  try {
    const r = await call("DELETE", `/contacts/${encodeURIComponent(email)}`);
    if (!r.ok && r.status !== 404) console.error(`mailroom: delete contact ${r.status}`);
  } catch (e) {
    console.error(`mailroom: delete contact failed: ${String(e)}`);
  }
}
