// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  drawCross,
  drawForm,
  drawRim,
  type Form,
  formKey,
  formOf,
  type Pen,
  PIECES,
  type Piece,
  piecesOf,
  reachOf,
} from "@/components/teams/overlay-form";
import { marksOf, type OverlayRound } from "@/lib/team-overlay";

const FORMS: Form[] = (["CT", "T"] as const).flatMap((side) =>
  [true, false].flatMap((full) => [true, false].map((cross) => ({ side, full, cross }))),
);

type Point = [number, number];
type Covers = (x: number, y: number) => boolean;

/** How far a point is from a segment. */
function apart([x, y]: Point, [ax, ay]: Point, [bx, by]: Point): number {
  const [dx, dy] = [bx - ax, by - ay];
  const along = ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1);
  const t = Math.max(0, Math.min(1, along));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}

/** What a pen was asked to do, where, and which points it inked. */
function inked(draw: (pen: Pen) => void) {
  const calls: string[] = [];
  const points: Point[] = [];
  const inks: Covers[] = [];
  let lines: [Point, Point][] = [];
  let arcs: { r: number; from: number; to: number }[] = [];
  let first: Point = [0, 0];
  let last: Point = [0, 0];
  const pen: Pen = {
    lineWidth: 0,
    beginPath: () => {
      calls.push("begin");
      lines = [];
      arcs = [];
    },
    moveTo: (x, y) => {
      points.push([x, y]);
      first = last = [x, y];
    },
    lineTo: (x, y) => {
      points.push([x, y]);
      lines.push([last, [x, y]]);
      last = [x, y];
    },
    closePath: () => void lines.push([last, first]),
    arc: (_x, _y, r, from, to) => {
      calls.push(`arc ${r}`);
      arcs.push({ r, from, to });
    },
    fill: () => {
      calls.push("fill");
      const [path, round] = [lines, arcs];
      // Every form here holds the middle, and is convex.
      inks.push(
        (x, y) =>
          round.some(({ r }) => Math.hypot(x, y) <= r) ||
          (path.length > 0 &&
            path.every(([[ax, ay], [bx, by]]) => (bx - ax) * (y - ay) - (by - ay) * (x - ax) >= 0)),
      );
    },
    stroke: () => {
      calls.push("stroke");
      const [path, round, half] = [lines, arcs, pen.lineWidth / 2];
      inks.push(
        (x, y) =>
          path.some(([a, b]) => apart([x, y], a, b) <= half) ||
          round.some(({ r, from, to }) => {
            const turn = (Math.atan2(y, x) + 2 * Math.PI) % (2 * Math.PI);
            return Math.abs(Math.hypot(x, y) - r) <= half && turn >= from && turn <= to;
          }),
      );
    },
  };
  draw(pen);
  return { calls, points, covers: ((x, y) => inks.some((ink) => ink(x, y))) as Covers };
}

const drawn = (form: Form, radius = 5) => inked((pen) => drawForm(pen, form, radius));

/** What is seen at a point of marks laid over each other as the radar does, piece over piece:
 * nothing, or the last piece there. */
function seen(marks: { form: Form; at: Point }[], radius: number) {
  const pictures = marks.flatMap(({ form, at }) =>
    piecesOf(form).map((piece) => {
      const { covers } =
        piece === "cross"
          ? inked((pen) => drawCross(pen, radius))
          : drawn({ ...form, cross: form.cross && piece === "theirs" }, radius);
      return { piece, covers: ((x, y) => covers(x - at[0], y - at[1])) as Covers };
    }),
  );
  return (x: number, y: number): Piece | null =>
    PIECES.findLast((piece) => pictures.some((p) => p.piece === piece && p.covers(x, y))) ?? null;
}

describe("the marks on a team's radar, without their colours", () => {
  it("say the side by the form, whose by full or hollow, a death by the cross", () => {
    expect(formOf({ side: "CT", ours: true })).toEqual({ side: "CT", full: true, cross: false });
    // We are not always the same side: the form does not say who we are.
    expect(formOf({ side: "T", ours: true })).toEqual({ side: "T", full: true, cross: false });
    expect(formOf({ side: "T", ours: false, shape: "death" })).toEqual({
      side: "T",
      full: false,
      cross: true,
    });
    for (const shape of ["kill", "landing"] as const) {
      expect(formOf({ side: "CT", ours: false, shape }).cross).toBe(false);
    }
  });

  it("tell both ends of a kill apart, and a teammate's death from an enemy's", () => {
    const round = {
      match_id: "m",
      round: 1,
      side: "CT",
      plant: null,
      grenades: [],
      kills: [
        { t: 10, killer: "CT", victim: "T", from: [1, 1], at: [2, 2] },
        { t: 20, killer: "T", victim: "CT", from: [2, 2], at: [1, 1] },
      ],
    } as unknown as OverlayRound;
    const marks = marksOf([round], "kills", { anchor: "start", camp: "both" });
    expect(marks.map((mark) => formKey(formOf(mark)))).toEqual([
      "CT full",
      "T cross",
      "T",
      "CT full cross",
    ]);
  });

  it("are eight different pictures", () => {
    expect(new Set(FORMS.map(formKey)).size).toBe(8);
    const look = (form: Form) => {
      const at = seen([{ form, at: [0, 0] }], 8);
      const row = Array.from({ length: 41 }, (_, i) => (i - 20) / 2);
      return row.map((y) => row.map((x) => at(x, y) ?? "-").join()).join("|");
    };
    expect(new Set(FORMS.map(look)).size).toBe(8);
  });

  it("are a disc for the CT, a square on its corner for the T", () => {
    for (const form of FORMS) {
      const { calls, points } = drawn({ ...form, cross: false });
      expect(calls.some((call) => call.startsWith("arc"))).toBe(form.side === "CT");
      if (form.side === "CT") continue;
      // Its corners are on the axes: never the upright square, which is a player of the round.
      expect(points).toHaveLength(4);
      expect(points.every(([x, y]) => x === 0 || y === 0)).toBe(true);
    }
  });

  it("are filled when ours only, the cross then laid over them", () => {
    for (const form of FORMS) {
      expect(drawn(form).calls.includes("fill")).toBe(form.full);
      expect(piecesOf(form).includes("cross")).toBe(form.full && form.cross);
    }
  });

  it("keep both crosses of two deaths of ours at nearly the same place", () => {
    const radius = 7;
    for (const side of ["CT", "T"] as const) {
      const form: Form = { side, full: true, cross: true };
      // From next to each other to nearly one on the other, in every direction.
      for (const far of [2, 4, 7, 10]) {
        for (let turn = 0; turn < 8; turn++) {
          const angle = (turn * Math.PI) / 4;
          const other: Point = [far * Math.cos(angle), far * Math.sin(angle)];
          const at = seen(
            [
              { form, at: [0, 0] },
              { form, at: other },
            ],
            radius,
          );
          // Whichever is drawn last: the middle and the four ends of each cross.
          for (const [x, y] of [[0, 0] as Point, other]) {
            expect(at(x, y)).toBe("cross");
            for (const [i, j] of [
              [-1, -1],
              [1, -1],
              [-1, 1],
              [1, 1],
            ] as const) {
              expect(at(x + (i * radius) / 2, y + (j * radius) / 2)).toBe("cross");
            }
          }
        }
      }
    }
  });

  it("keep the cross of a death of ours over one of our own next to it", () => {
    const death: Form = { side: "T", full: true, cross: true };
    const at = seen(
      [
        { form: death, at: [0, 0] },
        { form: { ...death, cross: false }, at: [2, 1] },
      ],
      7,
    );
    expect(at(0, 0)).toBe("cross");
  });

  it("are never the real size of a smoke, which is in dashes at every size", () => {
    for (const radius of [4, 7, 12, 33, 60]) {
      const { covers, calls } = inked((pen) => drawRim(pen, radius));
      expect(calls).not.toContain("fill");
      const around = Array.from({ length: 720 }, (_, i) => {
        const angle = (i * Math.PI) / 360;
        const r = radius - 0.75;
        return covers(r * Math.cos(angle), r * Math.sin(angle));
      });
      const gaps = around.filter((on, i) => on && !around[(i + 1) % 720]).length;
      expect(gaps).toBeGreaterThanOrEqual(6);
      expect(around.filter((on) => !on).length / 720).toBeGreaterThan(0.35);
      // Theirs, a hollow disc, is whole at the same size.
      const disc = drawn({ side: "CT", full: false, cross: false }, radius);
      expect(
        around.every((_, i) => {
          const angle = (i * Math.PI) / 360;
          const r = radius - 0.75;
          return disc.covers(r * Math.cos(angle), r * Math.sin(angle));
        }),
      ).toBe(true);
    }
  });

  it("keep the cross within the form, at every size drawn", () => {
    for (const radius of [4.5, 5, 7, 10]) {
      for (const form of FORMS.filter(({ cross }) => cross)) {
        const { points } = form.full ? inked((pen) => drawCross(pen, radius)) : drawn(form, radius);
        const arms = points.slice(-4);
        expect(arms).toHaveLength(4);
        const reach = reachOf(form.side, radius);
        for (const [x, y] of arms) {
          const far = form.side === "CT" ? Math.hypot(x, y) : Math.abs(x) + Math.abs(y);
          expect(far).toBeLessThan(reach * 0.85);
        }
      }
    }
  });
});
