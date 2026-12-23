// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The geometry of a sparkline, in % of its box: the line is drawn in a stretched picture, the dot
// outside it (a stretched circle is an ellipse), both at the same place. Pure, tested.

/** A point of the line, in % of the box from its top left corner. */
export interface SparkPoint {
  x: number;
  y: number;
}

/** The room kept at each edge, for the line's width and the dot. */
const EDGE_X = 3;
const EDGE_Y = 12.5;

const round = (value: number) => Math.round(value * 100) / 100;

/** The known values as points, the highest at the top; a flat series runs in the middle. Empty
 * under two known values: one point is not a line. */
export function sparkPoints(values: (number | null)[]): SparkPoint[] {
  const known = values.flatMap((v, i) => (v === null || !Number.isFinite(v) ? [] : [{ i, v }]));
  if (known.length < 2) return [];
  const low = Math.min(...known.map((p) => p.v));
  const high = Math.max(...known.map((p) => p.v));
  return known.map(({ i, v }) => ({
    x: round(EDGE_X + (i / (values.length - 1)) * (100 - 2 * EDGE_X)),
    y: round(high === low ? 50 : 100 - EDGE_Y - ((v - low) / (high - low)) * (100 - 2 * EDGE_Y)),
  }));
}
