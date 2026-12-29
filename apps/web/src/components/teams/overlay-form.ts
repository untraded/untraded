// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The one language of the marks on the radar of a team's rounds. Three things are read without a
// colour, each in its own way, so that they add up: the form is the side (a disc for the
// counter-terrorists, a square on its corner for the terrorists), full or hollow is whose it is
// (ours, theirs), and a cross on it is a death. Without a browser's own types, for its tests.

import { DIAMOND } from "@/components/replay/shapes";
import type { Side } from "@/lib/replay";
import type { Mark } from "@/lib/team-overlay";

export interface Form {
  side: Side;
  full: boolean;
  cross: boolean;
}

/** What a player, a kill, a death or a grenade looks like. */
export const formOf = (one: { side: Side; ours: boolean; shape?: Mark["shape"] }): Form => ({
  side: one.side,
  full: one.ours,
  cross: one.shape === "death",
});

export const formKey = ({ side, full, cross }: Form): string =>
  `${side}${full ? " full" : ""}${cross ? " cross" : ""}`;

/** What a mark is made of, the undermost first. Every piece of a kind is under every piece of the
 * next, whichever mark it is of. The edge, of the background's colour, is under all of ours: over
 * them, the edges of a crowd would hide its colour. The cross of a death of ours, of that colour
 * too, is over all of ours: a hole in the form would show the one under it, and the cross would be
 * lost where two of ours die at the same place. */
export const PIECES = ["edge", "theirs", "ours", "cross"] as const;
export type Piece = (typeof PIECES)[number];

const OURS: readonly Piece[] = ["edge", "ours"];
const OUR_DEATH: readonly Piece[] = ["edge", "ours", "cross"];
/** A hollow form holds its own cross. */
const THEIRS: readonly Piece[] = ["theirs"];

export const piecesOf = ({ full, cross }: Form): readonly Piece[] =>
  full ? (cross ? OUR_DEATH : OURS) : THEIRS;

/** How far a form reaches from its middle. */
export const reachOf = (side: Side, radius: number): number =>
  side === "T" ? radius * DIAMOND : radius;

/** What is used of a 2D canvas. */
export type Pen = Pick<
  CanvasRenderingContext2D,
  "arc" | "beginPath" | "closePath" | "fill" | "lineTo" | "moveTo" | "stroke"
> & { lineWidth: number };

/** Draws a form around the pen's origin, in its colour; the cross of a full one is on its own
 * (`drawCross`). */
export function drawForm(pen: Pen, { side, full, cross }: Form, radius: number) {
  // A small one keeps its inside.
  const line = Math.min(1.5, radius / 2);
  pen.beginPath();
  if (side === "T") {
    // The line is as thick across the sides, which are aslant.
    const r = reachOf(side, radius) - (full ? 0 : (line / 2) * Math.SQRT2);
    pen.moveTo(0, -r);
    pen.lineTo(r, 0);
    pen.lineTo(0, r);
    pen.lineTo(-r, 0);
    pen.closePath();
  } else pen.arc(0, 0, full ? radius : radius - line / 2, 0, 2 * Math.PI);
  pen.lineWidth = line;
  if (full) return pen.fill();
  pen.stroke();
  if (cross) drawCross(pen, radius, line);
}

/** The cross of a death, within its form whichever the side. */
export function drawCross(pen: Pen, radius: number, line = Math.max(1.5, radius * 0.3)) {
  const arm = radius / 2;
  pen.beginPath();
  pen.moveTo(-arm, -arm);
  pen.lineTo(arm, arm);
  pen.moveTo(arm, -arm);
  pen.lineTo(-arm, arm);
  pen.lineWidth = line;
  pen.stroke();
}

/** The real size of a smoke or a fire: a circle in dashes, which no form of a side is, whatever
 * their sizes. */
export function drawRim(pen: Pen, radius: number) {
  const r = radius - 0.75;
  // A dash of 4 pixels and a gap of 3, or as near as they go round a whole number of times.
  const dashes = Math.max(6, Math.round((2 * Math.PI * r) / 7));
  const turn = (2 * Math.PI) / dashes;
  pen.beginPath();
  for (let i = 0; i < dashes; i++) {
    pen.moveTo(r * Math.cos(i * turn), r * Math.sin(i * turn));
    pen.arc(0, 0, r, i * turn, (i + 4 / 7) * turn);
  }
  pen.lineWidth = 1.5;
  pen.stroke();
}
