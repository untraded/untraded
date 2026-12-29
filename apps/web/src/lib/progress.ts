// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The progress page, the parts that need no server or browser (tested): which sessions a period
// holds, a key figure's series, how much it moved, and the drawing of its curve.

import type { Comparison, SessionSummary } from "./api";
import { gapTrend, type Trend } from "./format";
import { type Judgement, judge } from "./judge";

/** The key figures every session summary carries (`headlines`), in the order shown. */
export const KEY_FIGURES = [
  "rating.untraded",
  "base.adr",
  "base.kast",
  "trade.untraded_deaths",
] as const;

export const PERIODS = ["last10", "days30", "days90", "all"] as const;
export type Period = (typeof PERIODS)[number];
const DEFAULT_PERIOD: Period = "days30";

export function pickPeriod(value: string | undefined): Period {
  return (PERIODS as readonly string[]).includes(value ?? "") ? (value as Period) : DEFAULT_PERIOD;
}

/** How far back a period reaches, in days; `null` when it counts sessions or takes them all. */
export function periodDays(period: Period): number | null {
  return period === "days30" ? 30 : period === "days90" ? 90 : null;
}

/** The sessions of a period, oldest first, from a list given newest first (as the API does). */
export function inPeriod(
  newestFirst: SessionSummary[],
  period: Period,
  now: number,
): SessionSummary[] {
  const days = periodDays(period);
  const kept =
    period === "last10"
      ? newestFirst.slice(0, 10)
      : days === null
        ? newestFirst
        : newestFirst.filter((s) => now - Date.parse(s.started_at) <= days * 86_400_000);
  return [...kept].reverse();
}

export interface Point {
  sessionId: string;
  startedAt: string;
  value: number | null;
  /** `null` when the session had no reference (not enough history). */
  reference: number | null;
  /** How the session compares to it, judged as everywhere else (`judge`), "same" when it rests on too
   * little to be judged; `null` without both, or
   * for a figure with no better way. */
  trend: Trend | null;
}

export interface Series {
  metricId: string;
  unit: string;
  basis: Comparison["basis"];
  better: Comparison["better"];
  points: Point[];
  /** How the newest of them stands against its reference; `null` when nothing places it. */
  standing: Judgement | null;
}

/** One key figure across sessions (oldest first); `null` when no session carries it. */
export function series(oldestFirst: SessionSummary[], metricId: string): Series | null {
  let shape: Comparison | undefined;
  const points = oldestFirst.map((session) => {
    const found = session.headlines.find((h) => h.metric_id === metricId);
    shape ??= found;
    const value = found?.session ?? null;
    const reference = session.enough ? (found?.reference ?? null) : null;
    const compared = found && value !== null && reference !== null && found.better !== "neutral";
    return {
      sessionId: session.id,
      startedAt: session.started_at,
      value,
      reference,
      trend: compared ? judge(found, session.rounds).trend : null,
    };
  });
  if (!shape) return null;
  const newest = oldestFirst.at(-1);
  const last = newest?.headlines.find((h) => h.metric_id === metricId);
  const placed = points.at(-1)?.trend !== null;
  const standing = newest && last && placed ? judge(last, newest.rounds) : null;
  return { metricId, unit: shape.unit, basis: shape.basis, better: shape.better, points, standing };
}

/** Whether the figure has a curve: one value draws none. */
export const hasCurve = ({ points }: Pick<Series, "points">): boolean =>
  points.filter((p) => p.value !== null).length > 1;

/** The id of a key figure's panel, for the priorities under it that follow the same figure. */
export const placeOf = (id: string): string => `figure-${id.replaceAll(".", "-")}`;

/** The panels whose curve a followed priority can lead to, by metric (`FollowUpList`). */
export const curvesAbove = (lines: Series[]): Record<string, string> =>
  Object.fromEntries(lines.filter(hasCurve).map(({ metricId }) => [metricId, placeOf(metricId)]));

/**
 * How much a figure moved over the period, oriented (positive = better) in % of its first value:
 * from its first measured session to its last. `null` with fewer than two values.
 */
export function change(points: Point[], better: Comparison["better"]): number | null {
  const measured = points.filter((p) => p.value !== null) as (Point & { value: number })[];
  const first = measured[0];
  const last = measured.at(-1);
  if (!first || !last || measured.length < 2 || first.value === 0 || better === "neutral") {
    return null;
  }
  const moved = ((last.value - first.value) / Math.abs(first.value)) * 100;
  return better === "lower" ? -moved : moved;
}

/**
 * How that change is said, a key of `progress.since`. It names the first day and compares with that
 * one alone: nothing of the days between, which the curve shows. Under the stable band, "same" only
 * for the same figure as written.
 */
export function changeWord(moved: number): Trend | "close" {
  const trend = gapTrend(moved);
  return trend === "same" && moved !== 0 ? "close" : trend;
}

export interface Geometry {
  width: number;
  height: number;
  /** The player's line, and the reference's (broken where a session had none). */
  line: string;
  referenceLine: string;
  dots: { x: number; y: number }[];
  /** Horizontal guides with their value, and dates under the axis. */
  ticks: { y: number; value: number }[];
  dates: { x: number; index: number }[];
  /** The band of each session, for pointing at it. */
  bands: { x: number; width: number }[];
  plot: { top: number; bottom: number };
}

/** The drawing widths: a wide card, and a narrow one (a phone), so text keeps its size. */
export const WIDE = 520;
export const NARROW = 340;
const H = 196;
/** Beside the plot: the guides' values at its left, half a point at its right. */
export const LEFT = 60;
export const RIGHT = 12;
const TOP = 14;
const BOTTOM = 28;

/** Between two dates under the axis: half of one, the whole last one, which ends at the edge. */
const DATES_APART = 84;

/** Where to draw a series: one point per session, three value guides, about six dates. */
export function geometry(points: Point[], W: number = WIDE): Geometry {
  const values = points.flatMap((p) => [p.value, p.reference]).filter((v) => v !== null);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const pad = (max - min) * 0.12 || Math.abs(max) * 0.05 || 1;
  const low = min - pad;
  const high = max + pad;
  const n = points.length;
  const x = (i: number) =>
    n === 1 ? (LEFT + W - RIGHT) / 2 : LEFT + (i * (W - LEFT - RIGHT)) / (n - 1);
  const y = (v: number) => TOP + (H - TOP - BOTTOM) * (1 - (v - low) / (high - low));
  const path = (pick: (p: Point) => number | null) => {
    let out = "";
    let drawing = false;
    points.forEach((p, i) => {
      const v = pick(p);
      if (v === null) {
        drawing = false;
        return;
      }
      out += `${drawing ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)} `;
      drawing = true;
    });
    return out.trim();
  };
  const every = Math.max(1, Math.ceil(n / (W < WIDE ? 4 : 6)));
  const dates: Geometry["dates"] = [];
  points.forEach((_, i) => {
    const last = i === n - 1;
    // Every few sessions, and the last one: a date too close to it gives way.
    if ((i % every === 0 && x(n - 1) - x(i) >= DATES_APART) || last) {
      dates.push({ x: x(i), index: i });
    }
  });
  const band = n === 1 ? W - LEFT - RIGHT : (W - LEFT - RIGHT) / (n - 1);
  return {
    width: W,
    height: H,
    line: path((p) => p.value),
    referenceLine: path((p) => p.reference),
    dots: points.flatMap((p, i) => (p.value === null ? [] : [{ x: x(i), y: y(p.value) }])),
    ticks: [min, (min + max) / 2, max].map((value) => ({ y: y(value), value })),
    dates,
    bands: points.map((_, i) => ({ x: x(i) - band / 2, width: band })),
    plot: { top: TOP, bottom: H - BOTTOM },
  };
}

/** The session a chart tells about above its curve, and the one a finger chose, if any. */
export interface Pointed {
  active: number | null;
  tapped: number | null;
}

export const NOT_POINTED: Pointed = { active: null, tapped: null };

/** What happens to a chart's session. A finger's passing over it counts for nothing: it scrolls. */
export type Pointing =
  | { kind: "over"; index: number; touch: boolean }
  | { kind: "out"; touch: boolean }
  | { kind: "focus"; index: number }
  | { kind: "blur" }
  | { kind: "tap"; index: number };

/** The chart after it. What a finger chose stays shown once the finger is lifted. */
export function pointed(now: Pointed, on: Pointing): Pointed {
  switch (on.kind) {
    case "over":
      return on.touch ? now : { active: on.index, tapped: null };
    case "out":
      return on.touch ? now : NOT_POINTED;
    case "focus":
      return { active: on.index, tapped: now.tapped === on.index ? on.index : null };
    case "blur":
      return NOT_POINTED;
    case "tap":
      return { active: on.index, tapped: on.index };
  }
}

/** Whether a click on a session opens its report: always with a mouse or a key; with a finger, only
 * on the session it already chose, so that its value can be read first. */
export function opensReport(now: Pointed, index: number, touch: boolean): boolean {
  return !touch || now.tapped === index;
}

/** What a tap that only chose a session says aloud: its day, value and reference, then `tapAgain`.
 * Empty otherwise: the link itself is read with a key or by moving onto it. */
export function said(
  { tapped }: Pointed,
  points: { date: string; value: string; reference: string | null }[],
  tapAgain: string,
): string {
  const point = tapped === null ? undefined : points[tapped];
  if (!point) return "";
  const { date, value, reference } = point;
  return `${[date, value, reference].filter(Boolean).join(", ")}. ${tapAgain}`;
}
