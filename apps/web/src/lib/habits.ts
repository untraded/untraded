// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The habits page (`GET /me/habits`): how its values read, what it says when it has none, and the
// ruler of a placed habit. Pure (tested without a browser).

import type { Locale } from "@/i18n/locale";
import type { Habit, HabitFamily, HabitsReport } from "./api";
import { number } from "./format";
import type { Position } from "./position";

/** The families in the page's order: duels and trades, economy and end of round, positions. */
export const HABIT_FAMILIES: readonly HabitFamily[] = ["duels", "economy", "positions"];

/** The width of a Premier band, as the API cuts them (`habit_rules.BAND`). */
export const HABIT_BAND = 2500;

/** The bands a player may choose by hand in the settings (their low ends). The API refuses one it
 * does not publish (`band_invalid`), which the settings say. */
export const HABIT_BAND_CHOICES: readonly number[] = Array.from(
  { length: 14 },
  (_, i) => i * HABIT_BAND,
);

/** A habit's value (or its band's median) as its unit reads: a share in whole %, a sum in $. */
export function habitValue(value: number | null, unit: Habit["unit"], locale: Locale): string {
  if (value === null || !Number.isFinite(value)) return number(null, locale);
  switch (unit) {
    case "share":
      return `${number(value * 100, locale, 0)} %`;
    case "per_round":
      return number(value, locale, 2);
    case "count":
      return number(value, locale, 1);
    case "seconds":
      return `${number(value, locale, 1)} s`;
    case "dollars":
      return `${number(value, locale, 0)} $`;
    default:
      return number(value, locale, 0);
  }
}

/**
 * What the page says above its habits, if anything, the first that applies: too few matches in
 * the window (no habit at all); no band (no Premier rating and none chosen by hand: positions
 * only); a band this instance does not publish (positions only); too few matches compared with the
 * level (Premier, served by Valve: positions only, the API leaves the rest `too_few_cases`).
 */
export type HabitsNotice = "too_few" | "no_band" | "unpublished" | "too_few_compared";

export function habitsNotice(report: HabitsReport): HabitsNotice | null {
  if (report.matches < report.min_matches) return "too_few";
  if (report.band.low === null) return "no_band";
  if (report.band.used_low === null) return "unpublished";
  if (report.compared_matches < report.min_matches) return "too_few_compared";
  return null;
}

/** The habits of each family, in the order the API gives them (costliest first). A family the
 * site does not know is left out. */
export function byFamily(habits: readonly Habit[]): Record<HabitFamily, Habit[]> {
  const found: Record<HabitFamily, Habit[]> = { duels: [], economy: [], positions: [] };
  for (const habit of habits) found[habit.family]?.push(habit);
  return found;
}

/**
 * A placed habit on the graduated ruler, on the axis of the band's players: its percentile (low
 * on the bad side, so the axis runs towards better on the right as everywhere), the median player
 * at 50 and the common players (10th to 90th percentile) as the band. `null` without a percentile.
 */
export function percentileRuler(percentile: number | null): Position | null {
  if (percentile === null || !Number.isFinite(percentile)) return null;
  const p = Math.min(100, Math.max(0, percentile));
  return {
    percentile: Math.round(p),
    zone: p < 10 ? 0 : p < 30 ? 1 : p < 70 ? 2 : p < 90 ? 3 : 4,
    at: Math.min(99, Math.max(1, p)),
    median: 50,
    bandFrom: 10,
    bandTo: 90,
  };
}

/**
 * Whether "the level above" fell back on the player's own band: the API compares with their own
 * band when none above it is published, and says `above` all the same. Told by the reference it
 * pools, which is then the same as for `level`.
 */
export function aboveFellBack(above: HabitsReport, level: HabitsReport | null): boolean {
  if (above.reference !== "above" || level === null) return false;
  const a = above.band;
  const b = level.band;
  return a.used_low !== null && a.used_low === b.used_low && a.used_high === b.used_high;
}

/** A percentile as the sentences write it: "< 1" rather than a bottom 0 %. */
export function percentileText(percentile: number): string {
  return percentile < 1 ? "< 1" : String(percentile);
}

/** A habit's rounds of proof, grouped by match in the order given (most recent first). */
export function evidenceByMatch(
  evidence: Habit["evidence"],
): { matchId: string; rounds: number[] }[] {
  const groups = new Map<string, number[]>();
  for (const { match_id, round } of evidence) {
    const rounds = groups.get(match_id);
    if (rounds) {
      if (!rounds.includes(round)) rounds.push(round);
    } else groups.set(match_id, [round]);
  }
  return [...groups].map(([matchId, rounds]) => ({ matchId, rounds }));
}

/** The address of the habits page for a reference (always explicit: the player's setting may
 * name the other one). */
export function habitsHref(reference: "level" | "above"): string {
  return `/habits?reference=${reference}`;
}

/** The `reference` asked for in the page's address, if it is one the API knows. */
export function pickReference(value: string | undefined): "level" | "above" | undefined {
  return value === "level" || value === "above" ? value : undefined;
}
