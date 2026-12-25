/**
 * What a sky photo is allowed to say. The vision model answers with probabilities, and an answer that
 * did not come is not a zero: "smoke 0%" is a claim about the sky. Pure, so it is tested.
 */

const SMOKE_YES = 0.6;
const SMOKE_UNSURE = 0.4;

export interface SkyCall {
  /** Null: the model gave no answer about smoke. `call` is then "unsure", which every client already knows. */
  smoke: number | null;
  call: "yes" | "unsure" | "no";
  visible: boolean;
  /** Both questions the verdict rests on were answered. */
  answered: boolean;
}

const probability = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function skyCall(answers: { sky?: { noul?: unknown }; smoke?: { noul?: unknown } }): SkyCall {
  const smoke = probability(answers.smoke?.noul);
  const sky = probability(answers.sky?.noul);
  return {
    answered: smoke !== null && sky !== null,
    smoke,
    call: smoke === null ? "unsure" : smoke >= SMOKE_YES ? "yes" : smoke >= SMOKE_UNSURE ? "unsure" : "no",
    // Low bar on purpose: one clear landscape in the eval scored "no sky"; only indoor shots go near 0.
    visible: sky !== null && sky >= 0.2,
  };
}

/** The sentence for a photo that shows no smoke to speak of; `seen` words the one that does. */
export function skyVerdict(s: SkyCall, seen: string): string {
  if (!s.answered) return "No data: the photo check gave no answer. Trust your eyes, or take another photo.";
  if (!s.visible) return "No open sky in the photo. Point the camera at the horizon.";
  if (s.call === "unsure") return "Not sure. Take another photo with more of the horizon in it.";
  return s.call === "yes" ? seen : "No smoke seen in the sky.";
}

/**
 * Whether the photo looks worse than the forecast; null when there is nothing to compare. Visible smoke
 * under a forecast below "unhealthy for sensitive groups" is the mismatch a crew lead should hear about;
 * a trusted visibility reading two categories worse than the model is too.
 */
export function looksWorse(s: SkyCall, visibilityAqi: number | null, forecast: number | null): boolean | null {
  if (forecast === null || !s.visible || (s.smoke === null && visibilityAqi === null)) return null;
  return (s.call === "yes" && forecast < 101) || (visibilityAqi !== null && visibilityAqi > forecast + 50);
}

/** "smoke 62%", or that there was no answer: for a report made from a photo. */
export const smokeShare = (smoke: number | null) => (smoke === null ? "no answer about smoke" : `smoke ${Math.round(smoke * 100)}%`);
