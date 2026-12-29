// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The round drawn before the engine is there: its marks have to be where the engine puts them.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { pixelOf, pose, viewOf } from "../src/lib/relief/camera";
import { flatRound } from "../src/lib/relief/flat";
import { floorOf, type ModelData, modelMesh } from "../src/lib/relief/model";
import { playersAt, type ReliefRound } from "../src/lib/relief/round";
import { shotsOf } from "../src/lib/relief/shots";
import { sketchLens, sketchOf } from "../src/lib/relief/sketch";
import { anchorsOf, beamOf, groundOf, MARK, pieceSize, spanOf } from "../src/lib/relief/stand";
import { DEATH, kill, player, roundOf } from "./relief-fixture";

const model: ModelData = JSON.parse(
  readFileSync(fileURLToPath(new URL("../public/relief/de_mirage.json", import.meta.url)), "utf8"),
);
const [x0, y0, x1, y1] = model.box;
const centre: [number, number] = [(x0 + x1) / 2, (y0 + y1) / 2];
const floor = floorOf(modelMesh(model), [x1 - x0, y1 - y0]);

/** A round at the moment's shot, on a phone and on a computer. */
function seen(round: ReliefRound, size: [number, number]) {
  const shot = shotsOf(round, model.box).of("moment", round.moment, round.moment.shown, true);
  const view = viewOf(shot, size[0] / size[1], centre);
  const pixel = pixelOf(view.far, size[1]);
  const ground = groundOf(round, centre, floor);
  const drawn = pieceSize(false, pixel);
  const lens = sketchLens(round, view, size, shot.pitch, ground, drawn);
  const tick = round.moment.shown;
  const svg = flatRound(round, tick, playersAt(round, tick), round.moment.storey, lens);
  /** Where a point of the model falls, by the engine's own arithmetic: clip space to CSS pixels. */
  const clip = (point: readonly number[]): [number, number] => {
    const p = [...point, 1];
    const row = (r: number) => p.reduce((sum, v, i) => sum + v * (view.matrix[4 * i + r] ?? 0), 0);
    return [((row(0) / row(3) + 1) / 2) * size[0], ((1 - row(1) / row(3)) / 2) * size[1]];
  };
  return { view, pixel, ground, drawn, lens, svg, tick, clip };
}

describe("the sketch of a round", () => {
  const round = roundOf({
    players: [
      player("me", "CT", [0, 0, 0], DEATH),
      player("far", "CT", [700, -400, 0]),
      player("t1", "T", [500, 0, 0]),
    ],
  });
  const { death } = round;
  if (!death?.mate) throw new Error("no mate");
  const mate = death.mate;

  it.each([[[375, 420]], [[780, 560]]] as [[number, number]][])(
    "puts the marks and the line where the engine projects them, at %j",
    (size) => {
      const { pixel, ground, lens, svg, clip } = seen(round, size);
      for (const spot of [death.at, mate.at]) {
        const [x, y] = clip(ground(spot));
        const [sx, sy] = lens.at(spot);
        expect(Math.hypot(x - sx, y - sy)).toBeLessThan(0.01);
        // In view, whatever the shape of the picture.
        expect(x > 0 && x < size[0] && y > 0 && y < size[1]).toBe(true);
      }
      expect(svg.match(/<rect /g)?.length).toBe(2);
      expect(lens.mark).toBe(MARK.half);
      expect(lens.pixel).toBe(1);
      const beam = beamOf(round, ground);
      if (!beam) throw new Error("no line");
      const [from, to] = spanOf(beam, 1, pixel);
      expect(from).toBeCloseTo(MARK.half * 1.1 * pixel);
      expect(to).toBeCloseTo(beam.length - from);
    },
  );

  it("puts the names at half the height of the pieces, the distance along the line", () => {
    const { pixel, ground, drawn, lens, tick, clip } = seen(round, [375, 420]);
    const anchors = anchorsOf(round, tick, playersAt(round, tick), {
      ground,
      beam: beamOf(round, ground),
      pixel,
      drawn,
      storey: round.moment.storey,
      project: lens.project,
    });
    // The places given to the players above; a piece is 16 units high, before its size.
    for (const [id, x, y] of [
      ["me", 0, 0],
      ["far", 700, -400],
      ["t1", 500, 0],
    ] as const) {
      const [px, floor, pz] = ground({ x, y });
      const [left, top] = clip([px, floor + 8 * drawn, pz]);
      expect(anchors.players.get(id)?.x).toBeCloseTo(left);
      expect(anchors.players.get(id)?.y).toBeCloseTo(top);
    }
    // From the death to the teammate, just over the ground, in twelve equal steps on the model.
    const [from, to] = [ground({ x: 0, y: 0 }), ground({ x: 700, y: -400 })];
    expect(anchors.line).toHaveLength(13);
    anchors.line?.forEach(([x, y], i) => {
      const lift = [0, 0.5, 0];
      const [left, top] = clip(
        from.map((v, k) => v + ((to[k] ?? 0) - v) * (i / 12) + (lift[k] ?? 0)),
      );
      expect(x).toBeCloseTo(left);
      expect(y).toBeCloseTo(top);
    });
  });

  it("draws the model's outlines in the picture, and only numbers", () => {
    const size: [number, number] = [375, 420];
    const svg = sketchOf(model)(seen(round, size).view, size);
    expect(svg).toMatch(/^<path d="M-?[\d.]+ /);
    expect(svg).toContain("var(--rl-wall)");
    expect(svg).not.toMatch(/NaN|Infinity|undefined/);
  });

  it("cuts what goes behind the camera, and leaves out a mark that is there", () => {
    const size: [number, number] = [400, 400];
    // From close to the ground, half of the map is behind.
    const low = pose({ x: centre[0], y: centre[1], yaw: 0, pitch: 12, wide: 60, tall: 60 });
    const view = viewOf(low, 1, centre);
    const svg = sketchOf(model)(view, size);
    expect(svg).not.toMatch(/NaN|Infinity/);
    const ground = groundOf(round, centre, floor);
    const lens = sketchLens(round, view, size, low.pitch, ground, 1);
    const behind = [0, 1, 2, 3].map((i) => {
      const angle = (i * Math.PI) / 2;
      return lens.at({ x: Math.cos(angle) * 9000, y: Math.sin(angle) * 9000 });
    });
    expect(behind.some(([x]) => Number.isNaN(x))).toBe(true);
    const far = roundOf({
      kills: [kill(DEATH, "t1", "me", [0, 0, 0])],
      players: [0, 1, 2, 3].map((i) =>
        player(`p${i}`, "CT", [
          Math.cos((i * Math.PI) / 2) * 9000,
          Math.sin((i * Math.PI) / 2) * 9000,
          0,
        ]),
      ),
    });
    const marks = flatRound(far, 900, playersAt(far, 900), "upper", lens);
    expect(marks).not.toContain("NaN");
  });
});
