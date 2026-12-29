// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The round drawn in SVG as the model stands: the same outlines on the same heights, seen by the
// same camera, and the marks where the engine puts them (`stand.ts`). It is there as soon as the
// replay and the model's outlines are, without a graphics card; the model then takes its place and
// nothing moves. No light, no walls: the tops only. Pure.
import { pixelOf, type View } from "./camera";
import type { Lens } from "./flat";
import { HEIGHTS, type ModelData, outlinesOf, WALL } from "./model";
import type { ReliefRound } from "./round";
import { type Ground, MARK, PIECE, type Project, projectOf } from "./stand";

/** How close to the camera the ground is still drawn, in the units of the model. */
const NEAR = 8;

const n = (value: number) => String(Math.round(value * 10) / 10);

/** A slab's colour, as the engine's plaster: from the lowest terrace to the highest, the solids. */
const plaster = (layer: number) =>
  layer === WALL
    ? "var(--rl-wall)"
    : `color-mix(in srgb, var(--rl-high) ${Math.round(((layer - 1) / 3) * 100)}%, var(--rl-low))`;

/** The model's outlines, read once: the camera may then move over them. */
export function sketchOf(model: ModelData) {
  const slabs = outlinesOf(model);
  /** Every slab in the picture, `size` in CSS pixels, the lowest first. Numbers and constants
   * only. */
  return (view: View, [wide, high]: [number, number]): string => {
    const m = view.matrix;
    const project = projectOf(view, [wide, high]);
    /** How far in front of the camera a point is. */
    const far = (x: number, y: number, z: number) =>
      (m[3] ?? 0) * x + (m[7] ?? 0) * y + (m[11] ?? 0) * z + (m[15] ?? 0);
    const outline = (ring: number[], y: number): string => {
      const points: [number, number][] = [];
      const add = (x: number, z: number) => {
        const at = project(x, y, z);
        if (at) points.push(at);
      };
      let [x0, z0] = [ring.at(-2) ?? 0, ring.at(-1) ?? 0];
      let w0 = far(x0, y, z0);
      for (let i = 0; i < ring.length; i += 2) {
        const [x, z] = [ring[i] ?? 0, ring[i + 1] ?? 0];
        const w = far(x, y, z);
        // Cut where it goes behind the camera, and where it comes back.
        if (w0 >= NEAR !== w >= NEAR) {
          const t = (NEAR - w0) / (w - w0);
          add(x0 + (x - x0) * t, z0 + (z - z0) * t);
        }
        if (w >= NEAR) add(x, z);
        [x0, z0, w0] = [x, z, w];
      }
      const out = (side: (at: [number, number]) => boolean) => points.every(side);
      if (
        points.length < 3 ||
        out(([x]) => x < 0) ||
        out(([x]) => x > wide) ||
        out(([, y]) => y < 0) ||
        out(([, y]) => y > high)
      ) {
        return "";
      }
      return `M${points.map(([x, y]) => `${n(x)} ${n(y)}`).join("L")}Z`;
    };
    return slabs
      .map((rings, k) => {
        const layer = k + 1;
        const path = rings.map((ring) => outline(ring, HEIGHTS[layer] ?? 0)).join("");
        return path && `<path d="${path}" fill="${plaster(layer)}" fill-rule="evenodd"/>`;
      })
      .join("");
  };
}

/** The round as the engine's camera sees it: each mark where the engine draws it. */
export function sketchLens(
  round: Pick<ReliefRound, "frame">,
  view: View,
  size: [number, number],
  /** The camera's height over the table, in degrees. */
  pitch: number,
  ground: Ground,
  /** The size of the pieces (`pieceSize`). */
  drawn: number,
): Lens & { project: Project } {
  const project = projectOf(view, size);
  const pixel = pixelOf(view.far, size[1]);
  const at: Lens["at"] = (spot) => project(...ground(spot)) ?? [Number.NaN, Number.NaN];
  const { scale } = round.frame;
  return {
    project,
    at,
    pixel: 1,
    spread: (radius) => [radius / pixel, (radius / pixel) * Math.sin((pitch * Math.PI) / 180)],
    turn: ({ x, y, yaw }) => {
      const angle = (yaw * Math.PI) / 180;
      const step = 4 / scale;
      const [x0, y0] = at({ x, y });
      const [x1, y1] = at({ x: x + Math.cos(angle) * step, y: y + Math.sin(angle) * step });
      return (Math.atan2(y1 - y0, x1 - x0) * 180) / Math.PI;
    },
    piece: (PIECE.base * drawn) / pixel,
    mark: MARK.half,
  };
}
