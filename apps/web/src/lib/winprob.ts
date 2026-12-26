// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The win-probability curve of a round replay (`winprob`, format 2), the parts that need no
// browser (tested): the curve over the whole round, the chance at a tick, and the actions that
// moved it.

import { signed } from "./format";
import type { Replay, ReplaySwing, ReplayWinProb, Side } from "./replay";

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
export const MOMENTS = 3;

/** The curve over the whole round: flat from the round's start to the first point (the freeze
 * time), then the model's points. */
export function curve(replay: Replay, winprob: ReplayWinProb): { tick: number; p: number }[] {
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
 * move is read on the curve, which steps on the event's tick: its last two points there are the
 * point before and the point after. (A once-a-second sample can fall on that tick too, first:
 * read from the players' state at that tick, it already sees the victim dead, so it is not the
 * "before".) Unless the credits say otherwise: the round's result follows the action that ends it,
 * on the same tick, and two actions can share one. The last two points are then not this action's,
 * and the credits give its move. */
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
  return [...grouped.values()]
    .map((event) => {
      const last = winprob.ticks.lastIndexOf(event.tick);
      const said = credited(event.credits);
      const step =
        last > 0 && winprob.ticks[last - 1] === event.tick
          ? (winprob.p_ct[last] ?? 0) - (winprob.p_ct[last - 1] ?? 0)
          : null;
      const ct = step !== null && Math.abs(step - said) <= SAME ? step : said;
      return {
        ...event,
        ct,
        gainer: (ct >= 0 ? "CT" : "T") as Side,
        credits: [...event.credits].sort((a, b) => b.swing - a.swing),
      };
    })
    .sort((a, b) => a.tick - b.tick);
}

/** The actions marked on the curve: every plant and defuse, and the kills that moved it enough. */
export function marked(list: WinProbEvent[]): WinProbEvent[] {
  return list.filter((e) => e.event !== "kill" || Math.abs(e.ct) >= MARKED);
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
