// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Where a round stands on the model, and where that falls in the picture. Worked out here once, for
// the engine (`components/relief/engine`) and for the drawing that holds its place until it is
// there (`sketch.ts`): nothing moves when the one takes the place of the other. Pure.
import type { Level } from "@/lib/replay";
import type { View } from "./camera";
import type { Anchor } from "./labels";
import type { Vec3 } from "./math";
import { lineAt } from "./pace";
import { type PlayerNow, type ReliefRound, storeyOf } from "./round";

/** The size of the pieces, and the smallest radius of one on screen, in CSS pixels: from far, it
 * stops shrinking. */
export const PIECE = { size: 1.3, wide: 0.1, pixels: 9, base: 5.4, tall: 16 };
/** The mark of the brand, on the ground: the player's empty square, the teammate's full one, and
 * the line between them. Half a square in pixels, the share of it left empty, the line in pixels. */
export const MARK = { half: 17, hole: 0.62, line: 5.5 };

/** The floor's height under a point around the model's centre. */
export type Floor = (x: number, z: number) => number;
/** A world point on the model: its place around the centre, on the floor under it. */
export type Ground = (spot: { x: number; y: number }) => Vec3;
/** Where a point of the model falls in the picture, in CSS pixels; null behind the camera. */
export type Project = (x: number, y: number, z: number) => [number, number] | null;

export function groundOf(
  { frame }: Pick<ReliefRound, "frame">,
  [cx, cy]: [number, number],
  floor: Floor,
): Ground {
  return ({ x, y }) => {
    const [px, py] = frame.toPixel(x, y);
    return [px - cx, floor(px - cx, py - cy), py - cy];
  };
}

/** The picture is `wide` by `high` CSS pixels. */
export function projectOf({ matrix: m }: View, [wide, high]: [number, number]): Project {
  return (x, y, z) => {
    const row = (r: number) =>
      (m[r] ?? 0) * x + (m[4 + r] ?? 0) * y + (m[8 + r] ?? 0) * z + (m[12 + r] ?? 0);
    const w = row(3);
    if (w <= 0) return null;
    return [((row(0) / w + 1) / 2) * wide, ((1 - row(1) / w) / 2) * high];
  };
}

/** The size the pieces are drawn at. `pixel`: world units in a CSS pixel; `wide`: a picture of the
 * whole map. */
export const pieceSize = (wide: boolean, pixel: number): number =>
  Math.max(wide ? PIECE.wide : PIECE.size, (PIECE.pixels * pixel) / PIECE.base);

export interface Beam {
  from: Vec3;
  to: Vec3;
  length: number;
  /** The line laid from the one to the other, with how far along it each point is. */
  points: [x: number, y: number, z: number, along: number][];
}

/** The line from the player's death to the closest teammate; null without one. */
export function beamOf({ death }: Pick<ReliefRound, "death">, ground: Ground): Beam | null {
  if (!death?.mate) return null;
  const [from, to] = [ground(death.at), ground(death.mate.at)];
  const length = Math.hypot(to[0] - from[0], to[2] - from[2]);
  const points = Array.from({ length: 13 }, (_, i): Beam["points"][number] => {
    const t = i / 12;
    return [
      from[0] + (to[0] - from[0]) * t,
      from[1] + (to[1] - from[1]) * t + 0.5,
      from[2] + (to[2] - from[2]) * t,
      t * length,
    ];
  });
  return { from, to, length, points };
}

/** The part of the line drawn, from one square's edge to the other's, as lengths along it. */
export function spanOf({ length }: Beam, reach: number, pixel: number): [number, number] {
  const gap = MARK.half * 1.1 * pixel;
  const end = Math.max(gap, length - gap);
  return [gap, gap + reach * (end - gap)];
}

/** Where a player's piece is. */
export interface PlayerAnchor extends Anchor {
  /** On the storey that is not shown. */
  away: boolean;
  /** Seconds since they fell; negative while they stand. */
  down: number;
  hp: number;
}

/** Where the labels stand in the frame just drawn, in CSS pixels. */
export interface Anchors {
  /** By player: null for who is out of the picture or off the model. */
  players: ReadonlyMap<string, PlayerAnchor | null>;
  /** The line to the teammate, once it is drawn whole; null else. */
  line: [number, number][] | null;
}

/** The names beside the pieces, at half their height, and the distance on its line. */
export function anchorsOf(
  round: ReliefRound,
  tick: number,
  players: readonly PlayerNow[],
  on: {
    ground: Ground;
    project: Project;
    beam: Beam | null;
    pixel: number;
    /** The size of the pieces (`pieceSize`). */
    drawn: number;
    storey: Level;
  },
): Anchors {
  const half = PIECE.tall * on.drawn * 0.5;
  const spots = new Map<string, PlayerAnchor | null>();
  for (const one of players) {
    const [x, y, z] = on.ground(one);
    const spot = one.state === "away" ? null : on.project(x, y + half, z);
    const away = round.storeys && storeyOf(round, one.z) !== on.storey;
    const { down, hp } = one;
    spots.set(
      one.player.id,
      spot && { x: spot[0], y: spot[1], room: half / on.pixel, away, down, hp },
    );
  }
  const signature = lineAt(round, tick);
  const whole = on.beam && signature && signature.reach === 1 && signature.ink > 0.5;
  const line = whole
    ? (on.beam?.points ?? []).flatMap(([x, y, z]) => {
        const at = on.project(x, y, z);
        return at ? [at] : [];
      })
    : null;
  return { players: spots, line };
}
