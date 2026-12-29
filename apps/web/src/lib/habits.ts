// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The habits page (`GET /me/habits`): how its values read, what it says when it has none, and the
// ruler of a placed habit. Pure (tested without a browser).

import type { Locale } from "@/i18n/locale";
import type {
  Habit,
  HabitFamily,
  HabitMode,
  HabitReference,
  HabitSettings,
  HabitsReport,
} from "./api";
import { number, percent } from "./format";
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

/** The width of a FACEIT band, in ELO, as the API cuts them. */
export const HABIT_ELO_BAND = 250;

/** The FACEIT bands a player may choose by hand (their low ends): from 500 to 3,999 ELO, 250 at a
 * time (a manual band is for a player without a known ELO). The API refuses one it does not
 * publish, which the settings say. */
export const HABIT_ELO_BAND_CHOICES: readonly number[] = Array.from(
  { length: 14 },
  (_, i) => 500 + i * HABIT_ELO_BAND,
);

/** The modes, in the order the page and the settings offer them. */
export const HABIT_MODES: readonly HabitMode[] = ["premier", "faceit"];

/** The mode the report compares in: an API that predates FACEIT only compared in Premier. */
export function comparedMode(report: HabitsReport): HabitMode | null {
  return report.mode === undefined ? "premier" : report.mode;
}

/** What the report's bands count: a FACEIT ELO or a Premier rating. */
export function bandUnit(report: HabitsReport): "rating" | "elo" {
  if (report.band.unit) return report.band.unit;
  return comparedMode(report) === "faceit" ? "elo" : "rating";
}

/** The modes the player could switch between on the page: both only when each has comparable
 * matches in the window. */
export function switchableModes(report: HabitsReport): HabitMode[] {
  const modes = report.modes;
  if (!modes) return [];
  return HABIT_MODES.filter((mode) => (modes[mode] ?? 0) > 0).length === HABIT_MODES.length
    ? [...HABIT_MODES]
    : [];
}

/** This instance cannot check FACEIT matches nor read ELOs (no FACEIT key): the API's flag, or
 * (an API without it) the reason it gives while FACEIT is compared. */
export function faceitOff(report: HabitsReport): boolean {
  return report.faceit_available === false || faceitUnavailable(report);
}

/** FACEIT is compared, but this instance cannot check FACEIT matches (no FACEIT key): the API says
 * so in the reasons of what it could not measure (only when FACEIT is the compared mode). */
export function faceitUnavailable(report: HabitsReport): boolean {
  return report.not_enough.some((item) => item.reason === "faceit_unavailable");
}

/**
 * The player's stored setting, for the settings to show and send back whole. An API that predates
 * FACEIT does not give it: the reference of the report (read without asking one), `auto`, and the
 * band chosen by hand when the report says so.
 */
export function storedHabitSettings(
  report: HabitsReport,
): Required<Pick<HabitSettings, "reference">> & HabitSettings {
  const manual = report.band.source === "manual" ? report.band.low : null;
  const elo = bandUnit(report) === "elo";
  const stored = report.settings;
  return {
    reference: stored?.reference ?? report.reference,
    mode: stored?.mode ?? "auto",
    band: stored ? stored.band : elo ? null : manual,
    faceit_band: stored ? stored.faceit_band : elo ? manual : null,
  };
}

/** A band's ends as the page writes them, the upper one included (the API's is excluded):
 * 20,000 to 22,499, or 2,250 to 2,499 ELO. */
export function bandEnds(low: number, high: number, locale: Locale): { low: string; high: string } {
  return { low: number(low, locale, 0), high: number(Math.max(low, high - 1), locale, 0) };
}

/** A unit of the game is an inch. */
const METRES_PER_UNIT = 0.0254;

/** A habit's value (or its band's median) as its unit reads: a share in whole %, a sum in $, a
 * distance in metres. */
export function habitValue(value: number | null, unit: Habit["unit"], locale: Locale): string {
  if (value === null || !Number.isFinite(value)) return number(null, locale);
  switch (unit) {
    case "share":
      return percent(value * 100, locale);
    case "per_round":
      return number(value, locale, 2);
    case "count":
      return number(value, locale, 1);
    case "seconds":
      return `${number(value, locale, 1)}\u00a0s`;
    case "dollars":
      return `${number(value, locale, 0)}\u00a0$`;
    case "units":
      return `${number(value * METRES_PER_UNIT, locale, 1)}\u00a0m`;
    default:
      return number(value, locale, 0);
  }
}

/**
 * What the page says above its habits, if anything, the first that applies: too few matches in
 * the window (no habit at all); FACEIT compared but this instance cannot check FACEIT matches
 * (positions only); no band (no rating or ELO and none chosen by hand: positions only); a band
 * this instance does not publish (positions only); too few matches compared with the level
 * (Premier served by Valve, or checked FACEIT: positions only, the API leaves the rest
 * `too_few_cases`).
 */
export type HabitsNotice =
  | "too_few"
  | "faceit_unavailable"
  | "no_band"
  | "unpublished"
  | "too_few_compared";

export function habitsNotice(report: HabitsReport): HabitsNotice | null {
  if (report.matches < report.min_matches) return "too_few";
  if (report.band.low === null) {
    // No band because the instance cannot read FACEIT ELOs: choosing one by hand would not help.
    return faceitUnavailable(report) && comparedMode(report) !== "premier"
      ? "faceit_unavailable"
      : "no_band";
  }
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

/** The address of the habits page for a reference and a mode (always explicit: the player's
 * setting may name others). Without a mode, the API picks it. */
export function habitsHref(reference: HabitReference, mode?: HabitMode | null): string {
  return mode ? `/habits?reference=${reference}&mode=${mode}` : `/habits?reference=${reference}`;
}

/** The `mode` asked for in the page's address, if it is one the API knows. */
export function pickMode(value: string | undefined): HabitMode | undefined {
  return value === "premier" || value === "faceit" ? value : undefined;
}

/** The `reference` asked for in the page's address, if it is one the API knows. */
export function pickReference(value: string | undefined): HabitReference | undefined {
  return value === "level" || value === "above" ? value : undefined;
}
