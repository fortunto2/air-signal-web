/**
 * The Worker's entry: the adapter's `fetch` for every request, plus the one thing Astro has no
 * place for, a cron. `wrangler.jsonc` points `main` here and sets the schedule.
 */
import server from "@astrojs/cloudflare/entrypoints/server";
import { reportError, withErrorReporting } from "superduper-site-kit/errors";
import { runAirAlerts } from "./lib/alert-run";
import { refreshGridCo2 } from "./lib/grid-co2";
import { SITE } from "./lib/site";

/** superduper-analytics: a throw or a 5xx from any page or API, and a failed cron, land at
 * analytics.superduperai.co/dashboard/errors. The cron swallows its error, so it reports it itself. */
const ERRORS = { source: "airsignal", origin: SITE.origin };

const handler = {
  fetch: server.fetch,
  /**
   * Every 30 minutes: CAISO's carbon intensity for today into `grid_co2` (src/lib/grid-co2.ts), and
   * the city air alerts that are due (src/lib/alert-run.ts).
   */
  scheduled(_controller: ScheduledController, _env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(
      refreshGridCo2()
        .then((r) =>
          console.log(
            `grid_co2: ${r.today} ${r.hours} hours written` +
              (r.backfilled.length ? `, backfilled ${r.backfilled.join(" ")}` : "") +
              (r.failed.length ? `, failed ${r.failed.join(" ")}` : "") +
              (r.pruned ? ", pruned" : ""),
          ),
        )
        .catch((e: Error) => {
          console.error(`grid_co2: ${e.message}`);
          reportError(ctx, e, { ...ERRORS, route: "cron grid_co2" });
        }),
    );
    ctx.waitUntil(
      runAirAlerts()
        .then((r) => r.cities && console.log(`alerts: ${r.cities} cities, ${r.sent} sent, ${r.failed} failed`))
        .catch((e: Error) => {
          console.error(`alerts: ${e.message}`);
          reportError(ctx, e, { ...ERRORS, route: "cron alerts" });
        }),
    );
  },
} satisfies ExportedHandler<Env>;

export default withErrorReporting(handler, ERRORS);
