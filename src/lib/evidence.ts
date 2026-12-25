/**
 * What the plan said for one hour: the evidence a report or an observation carries, so "it was smoky"
 * arrives with the NowCast, the nearest satellite fire, the ground monitor and the wind. Pure, so the
 * hour-matching is tested without the engine.
 */

import type { CrewAnswer } from "./crew";
import type { Checked } from "./crew-signals";

export function evidenceAt(answer: CrewAnswer, at: string) {
  const hour = answer.plan.hours.find((h) => h.time === at) ?? null;
  const wind = answer.wind.find((w) => w.time === at) ?? null;
  return {
    place: answer.place,
    hour: at,
    /** Absent when the plan has no row for that hour (outside the day the plan covers), never zero. */
    metrics: hour?.metrics ?? null,
    /** 10 m wind that hour, °from and km/h: which way the smoke someone smelled was coming from. */
    wind: wind ? { dir_deg: wind.dir_deg, kmh: wind.kmh } : null,
    confidence: answer.plan.confidence.level,
    fire: answer.plan.confidence.fire,
    ground: answer.plan.confidence.ground,
    /** What was looked up, and where the air came from: a report read later must not take "not listed" for "none". */
    checked: answer.checked,
    air: answer.fallback?.air ?? "open-meteo",
  };
}

/** What a report's evidence could not check, in words. Reports filed before it was recorded say nothing. */
export function uncheckedText(e: { checked?: Partial<Checked>; air?: string; ground?: unknown } | null | undefined): string[] {
  const out: string[] = [];
  if (e?.checked?.fires === false) out.push("the satellite fire list was missing or incomplete");
  if (e?.checked?.monitors === false && !e.ground) out.push("no ground monitor could be checked");
  if (e?.air === "monitor") out.push("the forecast service was down and the plan held a monitor's last reading");
  return out;
}
