// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Where the two teams' names stand on the curve of the chance (`chance-border.tsx`): each on its own
// ground, as far left as it can be without the border or a mark over it. Pure, in pixels.

/** A name's place at the edge of the figure: from its left and from its edge, then its height. */
export const NAME = { left: 8, edge: 6, tall: 12 };
/** What is left clear around a name, and half of the largest mark with its outline. */
const GAP = 3;
const MARK = 9;

/** Along the figure, then how far from the name's own edge. */
type Point = readonly [x: number, room: number];

/**
 * How far from the left a name `wide` pixels wide starts, on the ground between its edge and the
 * border (`line`, from left to right); null where the ground is too thin for it all along.
 */
export function nameAt(
  line: readonly Point[],
  marks: readonly Point[],
  wide: number,
  width: number,
): number | null {
  const reach = NAME.edge + NAME.tall;
  const clear = (from: number, to: number) =>
    line.every(([x1, room1], i) => {
      const [x0, room0] = line[i - 1] ?? [x1, room1];
      if (x1 <= from || x0 >= to) return true;
      const at = (x: number) =>
        x1 === x0 ? room1 : room0 + ((room1 - room0) * (x - x0)) / (x1 - x0);
      const ends = x1 === x0 ? [room0, room1] : [at(Math.max(from, x0)), at(Math.min(to, x1))];
      return Math.min(...ends) >= reach + GAP;
    }) && marks.every(([x, room]) => x + MARK <= from || x - MARK >= to || room >= reach + MARK);
  const starts = [
    NAME.left,
    ...line.map(([x]) => x + GAP),
    ...marks.map(([x]) => x + MARK + GAP),
  ].sort((a, b) => a - b);
  const found = starts.find(
    (from) =>
      from >= NAME.left && from + wide + NAME.left <= width && clear(from - GAP, from + wide + GAP),
  );
  return found ?? null;
}
