// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The one place that says whether a session's figure is better, worse or in line with its
// reference: the rows of the list, the key figures, the report, the progress page and the formulas
// all ask here, so that one figure is never judged two ways. Pure (tested without a browser).

import type { Comparison, FollowUp, SessionReport } from "./api";
import { compare, TREND_WORD, type Trend, trend, verdict } from "./format";
import { type Position, position, type Zone, zoneTrend } from "./position";

export interface Judgement {
  /** Where the value stands among the reference's usual values; `null` when the reference does not
   * give them, or when the figure rests on too little to be placed. */
  where: Position | null;
  /** "same", without a mark nor a colour, for what is not judged too: `word` then says why. */
  trend: Trend;
  /** The word it is read with, a key of `sessions`. */
  word: `zone.${Zone}` | (typeof TREND_WORD)[Trend] | (typeof NOT_JUDGED)[keyof typeof NOT_JUDGED];
}

/**
 * How a verdict's word leads to what it compares with (keys of `sessions.against`): "worse" *than*
 * FACEIT players, "in line" *with* them, "stable" *against* them. A verdict never goes without it: a
 * player reads "better" and "much worse" of one metric on one page, each against something else.
 * `null` for what is not judged.
 */
export function againstOf(word: Judgement["word"]): "than" | "norm" | "facing" | null {
  if (word === "zone.2") return "norm";
  if (word === "stable") return "facing";
  return word.startsWith("zone.") || word === "better" || word === "worse" ? "than" : null;
}

/** What is judged nowhere, and the word that says why. */
const NOT_JUDGED = {
  few: "few",
  rare: "rare",
  neutral: "neutral",
  none: "noReference",
} as const;

/**
 * How a session of `rounds` rounds compares to its reference: by its place among the usual values
 * (10th percentile, median, 90th) when the comparison carries them, else by its gap to the
 * reference (`verdict()`; `trend()` for a signed figure, which has no share). A figure that rests on
 * too few cases, or that the reference expects too rarely, is not judged: its gap may be written,
 * never called better or worse.
 */
export function judge(comparison: Comparison, rounds: number): Judgement {
  const { session, reference, reference_p10, reference_p90, better } = comparison;
  const { kind } = compare(comparison, rounds);
  if (kind !== "ranked" && kind !== "units") {
    return { where: null, trend: "same", word: NOT_JUDGED[kind] };
  }
  const where = position(session, reference, reference_p10, reference_p90, better);
  if (where) return { where, trend: zoneTrend(where.zone), word: `zone.${where.zone}` };
  const moved = kind === "units" ? trend(comparison) : verdict(comparison);
  return { where, trend: moved, word: TREND_WORD[moved] };
}

/**
 * Where a previous priority's figure stands against the session's reference: the very judgement its
 * metric gets everywhere else in the report, from the same comparison. `null` when nothing places it:
 * not measured, no reference or not enough of one, no better way.
 */
export function standingOf(
  item: FollowUp,
  { metrics, rounds, reference }: Pick<SessionReport, "metrics" | "rounds" | "reference">,
): Judgement | null {
  if (item.now === null || item.reference === null || !reference.enough) return null;
  const found = metrics.find((c) => c.metric_id === item.indicator);
  const judged = judge(found ?? comparedWith(item, item.reference), rounds);
  return judged.word === NOT_JUDGED.none || judged.word === NOT_JUDGED.neutral ? null : judged;
}

/** A previous priority's figure of this session beside another one of the same metric. */
export function comparedWith(item: FollowUp, other: number | null): Comparison {
  return {
    metric_id: item.indicator,
    version: "",
    name: item.name,
    unit: item.unit,
    better: item.better,
    basis: item.basis,
    session: item.now,
    reference: other,
    delta: item.now === null || other === null ? null : item.now - other,
    cases: null,
    signed: false,
  };
}
