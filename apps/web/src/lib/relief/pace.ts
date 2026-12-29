// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// How time goes around the player's death. Pure.
import type { ReliefRound } from "./round";

/** Time nearly stops just after the player's death, so that the teammate is still where they were
 * when the line reaches them: between these two moments (seconds after it), at this speed. */
export const HOLD = { from: 0.5, to: 0.86, speed: 0.07 };

/** Until when the line stays, in seconds after the death: the numbers shown are the death's. */
export const LINE_END = 2.4;

/** The still picture of a death: the line drawn, everyone where they stood. */
export const ANSWER = HOLD.to - 0.02;

type Paced = Pick<ReliefRound, "tickrate" | "death">;

const since = ({ tickrate, death }: Paced, tick: number) =>
  death ? (tick - death.tick) / tickrate : Number.NEGATIVE_INFINITY;

/** The speed of the playback at a tick. */
export function paceAt(round: Paced, tick: number): number {
  const after = since(round, tick);
  return after > HOLD.from && after < HOLD.to ? HOLD.speed : 1;
}

/** The time the living move by: it stops at the player's death while the line is drawn, so that
 * everyone stands where they stood, then catches up within two seconds. */
export function walkTick(round: Paced, tick: number): number {
  const after = since(round, tick);
  if (!round.death || after < 0 || after > HOLD.to + 1) return tick;
  if (after < HOLD.to) return round.death.tick;
  return round.death.tick + (after - HOLD.to) * (HOLD.to + 1) * round.tickrate;
}

/** The tick the numbers of the page (clock, chance of winning) are read at: the death's while the
 * line is on the model. */
export function readTick(round: Paced, tick: number): number {
  const after = since(round, tick);
  return round.death && after > 0 && after <= LINE_END ? round.death.tick : tick;
}

/** The line to the closest teammate at a tick: how far it has grown and how strong it is, both 0
 * to 1. Null when there is none. */
export function lineAt(round: Paced, tick: number): { reach: number; ink: number } | null {
  const after = since(round, tick);
  if (after < HOLD.from || after > LINE_END) return null;
  const out = Math.min(1, (after - HOLD.from) / 0.06);
  return { reach: 1 - (1 - out) ** 3, ink: Math.min(1, (LINE_END - after) / 0.6) };
}
