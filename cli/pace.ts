/**
 * Working through batches against an upstream that may stop answering.
 *
 * The comfort pass used to let one refused request end the whole ingest: from late August to 8 Oct
 * 2026 nearly every night died that way, and nothing after the request ran. A refused batch is now
 * skipped, and two in a row, or the upstream saying its quota is spent, ends the pass early with
 * everything before it kept.
 */

/** The upstream said the hour's or the day's calls are gone: asking again only spends time. */
export class QuotaSpent extends Error {}

/** True for "Hourly/Daily API request limit exceeded", false for the per-minute one worth waiting out. */
export const isQuotaSpent = (body: string): boolean => /\b(hourly|daily|monthly)\b[^"]*limit/i.test(body);

export interface Passed {
  done: number;
  failed: number;
  /** Batches never asked for, because the pass ended early. */
  left: number;
}

export async function eachBatch<T>(
  batches: T[][],
  work: (batch: T[], index: number) => Promise<void>,
  opts: { gapMs: number; sleep: (ms: number) => Promise<unknown>; log?: (line: string) => void },
): Promise<Passed> {
  const out: Passed = { done: 0, failed: 0, left: 0 };
  let inARow = 0;
  for (const [i, batch] of batches.entries()) {
    if (i > 0) await opts.sleep(opts.gapMs);
    try {
      await work(batch, i);
      out.done++;
      inARow = 0;
    } catch (err) {
      out.failed++;
      inARow++;
      opts.log?.(`  batch ${i + 1}/${batches.length} skipped: ${err instanceof Error ? err.message : String(err)}`);
      if (err instanceof QuotaSpent || inARow >= 2) {
        out.left = batches.length - i - 1;
        return out;
      }
    }
  }
  return out;
}
