// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Where the names go: beside their piece, off each other, inside the picture. The places are
// chosen now and then (`settle`); between two choices a name only follows its piece (`follow`),
// which costs nothing and keeps it from jumping about. Pure.

/** What a label stands beside, in pixels of the picture. */
export interface Anchor {
  x: number;
  y: number;
  /** Half the room its piece takes, across and up. */
  room: number;
}

export interface Label {
  anchor: Anchor | null;
  size: [width: number, height: number];
  /** Kept when it can only cover the line (the player, the teammate, the distance); else it leaves
   * when there is no room. None ever covers another label. */
  hard: boolean;
  /** The side it was on: kept as long as it works. */
  side: number | null;
  /** The player of the page: another's name over their piece would say that someone else is there. */
  mine?: boolean;
}

type Rect = [left: number, top: number, right: number, bottom: number];

/** The gap between a label and what it names, and the picture's margin. */
const GAP = 5;
const EDGE = 6;

/** The sides of a piece, the best first: above right, above left, under, above, right, left;
 * then a row further, for two pieces side by side. */
const SIDES: ((a: Anchor, w: number, h: number) => [number, number])[] = [
  (a, _w, h) => [a.x + a.room * 0.6 + GAP, a.y - a.room - h * 0.75],
  (a, w, h) => [a.x - a.room * 0.6 - GAP - w, a.y - a.room - h * 0.75],
  (a, w) => [a.x - w / 2, a.y + a.room + GAP],
  (a, w, h) => [a.x - w / 2, a.y - a.room - GAP - h],
  (a, _w, h) => [a.x + a.room + GAP, a.y - h / 2],
  (a, w, h) => [a.x - a.room - GAP - w, a.y - h / 2],
  (a, w, h) => [a.x - w / 2, a.y - a.room - 2 * GAP - 2 * h],
  (a, w, h) => [a.x - w / 2, a.y + a.room + 2 * GAP + h],
];

/** The place on one side, pushed back into the picture. */
function placeOn(label: Label, side: number, [wide, high]: [number, number]): Rect | null {
  const { anchor } = label;
  const [w, h] = label.size;
  const at = SIDES[side];
  if (!anchor || !at) return null;
  const [x, y] = at(anchor, w, h);
  const left = Math.min(Math.max(x, EDGE), Math.max(EDGE, wide - w - EDGE));
  const top = Math.min(Math.max(y, EDGE), Math.max(EDGE, high - h - EDGE));
  return [left, top, left + w, top + h];
}

const overlap = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) *
  Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));

const inside = ({ x, y }: Anchor, [wide, high]: [number, number]) =>
  x >= 0 && y >= 0 && x <= wide && y <= high;

/**
 * Chooses a side for each label, in the order given, the most important first. A label never
 * covers one placed before it, nor the line between the player and the teammate, unless it is a
 * hard one with nowhere better to go than the line. Covering a piece is allowed, and avoided; not
 * that of the player of the page, which only a hard label may cover, with nowhere else to go.
 * `null`: hidden.
 */
export function settle(
  labels: readonly Label[],
  frame: [number, number],
  line: readonly [number, number][] = [],
): (number | null)[] {
  const drawn: Rect[] = line.map(([x, y]) => [x - 5, y - 5, x + 5, y + 5]);
  const taken: Rect[] = [];
  const pieces = labels.flatMap(({ anchor }): Rect[] =>
    anchor
      ? [
          [
            anchor.x - anchor.room,
            anchor.y - anchor.room,
            anchor.x + anchor.room,
            anchor.y + anchor.room,
          ],
        ]
      : [],
  );
  const own = labels.flatMap(({ anchor, mine }): Rect[] =>
    mine && anchor
      ? [
          [
            anchor.x - anchor.room - GAP,
            anchor.y - anchor.room - GAP,
            anchor.x + anchor.room + GAP,
            anchor.y + anchor.room + GAP,
          ],
        ]
      : [],
  );
  return labels.map((label) => {
    if (!label.anchor || !inside(label.anchor, frame)) return null;
    let best: { side: number; cost: number; rect: Rect } | null = null;
    for (let side = 0; side < SIDES.length; side++) {
      const rect = placeOn(label, side, frame);
      if (!rect) continue;
      if (taken.some((other) => overlap(rect, other) > 0)) continue;
      const over = drawn.reduce((sum, other) => sum + overlap(rect, other), 0);
      const usurped = label.mine ? 0 : own.reduce((sum, other) => sum + overlap(rect, other), 0);
      if (over + usurped > 0 && !label.hard) continue;
      const pieced = pieces.reduce((sum, other) => sum + overlap(rect, other), 0);
      // In order of preference, the side it is on already before the others.
      const cost = (over + usurped) * 10 + pieced + (side === label.side ? -40 : side * 12);
      if (!best || cost < best.cost) best = { side, cost, rect };
    }
    if (!best) return null;
    taken.push(best.rect);
    return best.side;
  });
}

/** Where a label's corner is on the side it was given, its piece having moved since. */
export function follow(label: Label, frame: [number, number]): [number, number] | null {
  if (label.side === null || !label.anchor || !inside(label.anchor, frame)) return null;
  const rect = placeOn(label, label.side, frame);
  return rect && [rect[0], rect[1]];
}

/** Whether two labels cover each other where `follow` puts them: their pieces crossed since their
 * sides were chosen, which is then done again at once. */
export function collide(
  labels: readonly Label[],
  places: readonly ([number, number] | null)[],
): boolean {
  const rects = labels.flatMap(({ size }, i): Rect[] => {
    const at = places[i];
    return at ? [[at[0], at[1], at[0] + size[0], at[1] + size[1]]] : [];
  });
  return rects.some((a, i) => rects.slice(i + 1).some((b) => overlap(a, b) > 0));
}
