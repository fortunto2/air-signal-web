import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { networkHourKey, tokenOf, verifyTurnstile } from "superduper-site-kit/turnstile";
import { MAX_CITIES_PER_ADDRESS, PER_NETWORK_HOUR, TURNSTILE_HOSTS, confirmMail, isToken, parseAlertSignup } from "../../lib/alerts";
import { addHit, citiesOf, confirmSub, hitsFor, unsubscribe, upsertSub } from "../../lib/alerts-db";
import { getCityById } from "../../lib/db";
import { jsonReply } from "../../lib/http";
import { addContact, dropContact, sendMail } from "../../lib/mailroom";
import { SITE, abs, paths } from "../../lib/site";

/**
 * City air alerts (src/lib/alerts.ts has the flow).
 *
 *   POST {email, city, turnstile, website?}  → a confirmation mail; JSON {ok} or, for a plain form
 *     post, a redirect back to the city page (#alerts-sent / #alerts-retry)
 *   GET ?confirm=<token>                      → confirmed, and the address joins Mailroom's list
 *   GET|POST ?unsubscribe=<token>             → deleted (POST is the mail client's one-click, RFC 8058)
 *
 * Every answer to a sign-up is the same whether or not the address was already there, so the form
 * cannot tell anyone who follows what.
 */

type Secrets = { TURNSTILE_SECRET?: string; ALERT_SALT?: string };

function page(title: string, text: string, status = 200): Response {
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="robots" content="noindex">` +
      `<title>${title} · ${SITE.name}</title><p style="font:17px/1.5 system-ui;max-width:32em;margin:15vh auto;padding:0 20px">${text}</p>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );
}

const confirmUrl = (token: string) => abs(`/api/alerts?confirm=${token}`);
export const unsubscribeUrl = (token: string) => abs(`/api/alerts?unsubscribe=${token}`);

async function leave(token: string): Promise<Response> {
  if (!isToken(token)) return page("Link incomplete", "This link is not complete.", 400);
  const gone = await unsubscribe(token);
  if (gone && gone.left === 0) await dropContact(gone.email);
  return page("Unsubscribed", "Done: no more air alerts for that city will be sent to this address.");
}

export const GET: APIRoute = async ({ url }) => {
  const stop = url.searchParams.get("unsubscribe");
  if (stop !== null) return leave(stop);

  const token = url.searchParams.get("confirm") ?? "";
  if (!isToken(token)) return page("Link incomplete", "This link is not complete.", 400);
  const sub = await confirmSub(token);
  if (!sub) return page("Link expired", "This link has expired. Sign up again on the city's page.", 404);
  const city = await getCityById(sub.city_id);
  if (city) await addContact(sub.email, `${city.country_slug}/${city.slug}`, city.name);
  const where = city ? `<a href="${paths.city(city.country_slug, city.slug)}">${city.name}</a>` : "that city";
  return page(
    "Confirmed",
    `Confirmed. You will get an email when the air in ${where} turns unhealthy, at most once a day. Every alert has a link to stop them.`,
  );
};

export const POST: APIRoute = async ({ request, url, clientAddress }) => {
  const stop = url.searchParams.get("unsubscribe");
  if (stop !== null) return leave(stop);

  const isJson = (request.headers.get("content-type") ?? "").includes("application/json");
  let body: Record<string, unknown>;
  try {
    body = isJson ? await request.json() : Object.fromEntries((await request.formData()).entries());
  } catch {
    return jsonReply({ ok: false, error: "body" }, 400, "no-store", false);
  }

  const parsed = parseAlertSignup(body);
  const city = "error" in parsed ? null : await getCityById(parsed.cityId);
  const back = (hash: string) =>
    Response.redirect(new URL(`${city ? paths.city(city.country_slug, city.slug) : "/"}#${hash}`, request.url), 303);
  const refuse = (error: string, status: number) =>
    isJson ? jsonReply({ ok: false, error }, status, "no-store", false) : back("alerts-retry");

  if ("error" in parsed) return parsed.error === "spam" ? (isJson ? jsonReply({ ok: true }) : back("alerts-sent")) : refuse(parsed.error, 400);
  if (!city) return refuse("city", 400);

  const secrets = env as unknown as Secrets;
  const ip = request.headers.get("cf-connecting-ip") ?? clientAddress ?? "";
  const check = await verifyTurnstile({
    secret: secrets.TURNSTILE_SECRET,
    token: tokenOf(body),
    ip,
    action: "air-alert",
    hosts: TURNSTILE_HOSTS,
  });
  if (!check.ok) return refuse("captcha", 400);

  const key = await networkHourKey("alert", secrets.ALERT_SALT ?? "", ip, new Date());
  if ((await hitsFor(key)) >= PER_NETWORK_HOUR) return refuse("rate", 429);
  await addHit(key);

  // An address at its limit gets the same answer as any other: nothing to learn from the form.
  if ((await citiesOf(parsed.email)) >= MAX_CITIES_PER_ADDRESS) return isJson ? jsonReply({ ok: true }) : back("alerts-sent");

  const { sub, mail } = await upsertSub(parsed.email, city.id);
  if (mail) {
    try {
      await sendMail(sub.email, confirmMail(city.name, confirmUrl(sub.token)), "confirm");
    } catch (e) {
      console.error(`alerts: confirmation not sent: ${String(e)}`);
      return refuse("mail", 502);
    }
  }
  return isJson ? jsonReply({ ok: true }) : back("alerts-sent");
};
