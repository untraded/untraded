// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The win-probability curve of a round replay (`winprob`, format 2), the parts that need no
// browser (tested): the curve over the whole round, the chance at a tick, and the actions that
// moved it.

import { signed } from "./format";
import type { Replay, ReplaySwing, ReplayWinProb, Side } from "./replay";

/** The counter-terrorists' chance at a tick. */
export interface Point {
  tick: number;
  p: number;
}

/** An action that moved the curve: a kill, a plant or a defuse. */
export interface WinProbEvent {
  tick: number;
  event: ReplaySwing["event"];
  /** How much it moved the counter-terrorists' chance, after minus before (-1 to 1). */
  ct: number;
  /** The side it helped. */
  gainer: Side;
  /** Each player's share, the largest first: the credited ones, then the debited victim. */
  credits: ReplaySwing[];
}

/** Below this move (in chance, 0 to 1), a kill is not marked on the curve. */
export const MARKED = 0.1;

/** How many key moments the viewer lists under the curve. */
const MOMENTS = 3;

/** The curve over the whole round: flat from the round's start to the first point (the freeze
 * time), then the model's points. */
export function curve(replay: Replay, winprob: ReplayWinProb): Point[] {
  const points = winprob.ticks.map((tick, i) => ({ tick, p: winprob.p_ct[i] ?? 0.5 }));
  const first = points[0];
  return first && first.tick > replay.start_tick
    ? [{ tick: replay.start_tick, p: first.p }, ...points]
    : points;
}

/** The counter-terrorists' chance at a tick: the last point at or before it. */
export function chanceAt(winprob: ReplayWinProb, tick: number): number {
  let found = winprob.p_ct[0] ?? 0.5;
  for (let i = 0; i < winprob.ticks.length; i++) {
    if ((winprob.ticks[i] ?? 0) > tick) break;
    found = winprob.p_ct[i] ?? found;
  }
  return found;
}

/** The steps of the curve on a tick: two points, before and after, for each kind of action the
 * swings have there, in their order. Each is counted from the state before the tick, whatever else
 * happens on it. Two other points can share the tick: a once-a-second sample, first (read from the
 * players' state at that tick, it already sees the victim dead: it is not the "before"), and the
 * round's result, last, when the action decided it (`result`). Null without a step. */
function stepsOn(
  { ticks, p_ct, swings }: ReplayWinProb,
  tick: number,
): { steps: { before: number; after: number }[]; result: number | null } | null {
  const last = ticks.lastIndexOf(tick);
  if (last < 0) return null;
  const count = last - ticks.indexOf(tick) + 1;
  const kinds = new Set(swings.filter((s) => s.tick === tick).map((s) => s.event)).size || 1;
  const end = p_ct[last] ?? 0.5;
  const closed = last === ticks.length - 1 && count > 2 * kinds && (end === 0 || end === 1);
  const from = last + 1 - 2 * kinds - (closed ? 1 : 0);
  if (from <= last - count) return null;
  const steps = Array.from({ length: kinds }, (_, i) => ({
    before: p_ct[from + 2 * i] ?? 0.5,
    after: p_ct[from + 2 * i + 1] ?? 0.5,
  }));
  return { steps, result: closed ? end : null };
}

/** The counter-terrorists' chance just before and just after everything that happens at a tick.
 * `kills`: how many share it, since the curve has one step for them all, the first one's.
 * `decided`: they ended the round, whose result is then theirs. */
export function stepAt(
  winprob: ReplayWinProb,
  tick: number,
  kills = 1,
  decided = false,
): { before: number; after: number } {
  const here = stepsOn(winprob, tick);
  const [first] = here?.steps ?? [];
  if (!here || !first) {
    return { before: chanceAt(winprob, tick - 1), after: chanceAt(winprob, tick) };
  }
  if (here.result !== null) return { before: first.before, after: here.result };
  const alone = here.steps.length === 1 && kills <= 1;
  if (alone) return first;
  // Several actions, and no step has them all: the curve does a moment later, at its next point.
  const next = winprob.ticks.lastIndexOf(tick) + 1;
  const later = winprob.ticks[next];
  const end = winprob.p_ct[next];
  // The next point may be the result alone: the clock's or the bomb's, unless they decided it.
  const theirs = decided || next < winprob.ticks.length - 1 || (end !== 0 && end !== 1);
  const after =
    later === undefined || !theirs
      ? here.steps.at(-1)?.after
      : (stepsOn(winprob, later)?.steps[0]?.before ?? winprob.p_ct[next]);
  return { before: first.before, after: after ?? first.after };
}

/** The curve as the page reads it, one step for all that happens at a tick: the sentence, the big
 * figure and the marks then say the same. `kills`: all those of the round. */
export function settled(
  points: Point[],
  winprob: ReplayWinProb,
  kills: readonly { tick: number }[],
  /** The round ended with its last kill. */
  eliminated: boolean,
): Point[] {
  const last = Math.max(...kills.map((k) => k.tick));
  const ticks = new Set([...winprob.swings, ...kills].map((one) => one.tick));
  let out = points;
  for (const tick of ticks) {
    if (!stepsOn(winprob, tick)) continue;
    const together = kills.filter((k) => k.tick === tick).length;
    const { before, after } = stepAt(winprob, tick, together, eliminated && tick === last);
    const from = out.findIndex((p) => p.tick === tick);
    out = [
      ...out.slice(0, from),
      { tick, p: before },
      { tick, p: after },
      ...out.slice(out.findLastIndex((p) => p.tick === tick) + 1),
    ];
  }
  return out;
}

/** The chance just before and just after a tick on a settled curve; half without a point. */
export function readAt(points: Point[], tick: number): { before: number; after: number } {
  const last = points.findLastIndex((p) => p.tick <= tick);
  const after = points[last]?.p ?? points[0]?.p ?? 0.5;
  const first = points.findIndex((p) => p.tick === tick);
  if (first < 0) return { before: after, after };
  // Alone on its tick, a point does not say what was before it.
  const before = first < last ? points[first] : points[first - 1];
  return { before: before?.p ?? after, after };
}

/** How far the curve's step and the credits may be apart and still tell the same move: both are
 * rounded to three decimals. */
const SAME = 0.005;

/** What the credits say the counter-terrorists' chance moved by. Those of an action tell it twice,
 * gained by one side and lost by the other: the losses are read, a suicide having nothing else,
 * then the gains when nobody is debited (a plant, a defuse). */
function credited(credits: ReplaySwing[]): number {
  const debits = credits.filter((c) => c.swing < 0);
  return (debits.length > 0 ? debits : credits).reduce(
    (sum, c) => sum + (c.side === "CT" ? c.swing : -c.swing),
    0,
  );
}

/** The actions of the round, in order: one per tick and kind, the swings grouped under it. The
 * move is read on the curve, which steps on the event's tick (`stepsOn`), unless the credits say
 * otherwise: of several kills on one tick, the curve steps for the first alone. */
export function events(winprob: ReplayWinProb): WinProbEvent[] {
  const grouped = new Map<string, WinProbEvent>();
  for (const swing of winprob.swings) {
    const key = `${swing.tick}-${swing.event}`;
    const found = grouped.get(key);
    if (found) found.credits.push(swing);
    else
      grouped.set(key, {
        tick: swing.tick,
        event: swing.event,
        ct: 0,
        gainer: "CT",
        credits: [swing],
      });
  }
  const list = [...grouped.values()];
  return list
    .map((event) => {
      const place = list.filter((e) => e.tick === event.tick).indexOf(event);
      const step = stepsOn(winprob, event.tick)?.steps[place];
      const said = credited(event.credits);
      const read = step ? step.after - step.before : null;
      const ct = read !== null && Math.abs(read - said) <= SAME ? read : said;
      return {
        ...event,
        ct,
        gainer: (ct >= 0 ? "CT" : "T") as Side,
        credits: [...event.credits].sort((a, b) => b.swing - a.swing),
      };
    })
    .sort((a, b) => a.tick - b.tick);
}

/** The actions that weighed most on the round, the heaviest first. */
export function keyMoments(list: WinProbEvent[], count = MOMENTS): WinProbEvent[] {
  return [...list].sort((a, b) => Math.abs(b.ct) - Math.abs(a.ct)).slice(0, count);
}

/** A share of the chance as points, signed: `+35`, `−8`. */
export function points(value: number): string {
  // Whole points below 100: written the same in every language.
  return signed(value * 100, "en");
}
