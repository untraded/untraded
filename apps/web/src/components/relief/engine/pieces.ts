// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// What stands on the model: the players' pieces (a round pawn for the counter-terrorists, a square
// spike for the terrorists), the balls, the bomb. Turned on a lathe, in code. Units: radar pixels.
import { unit, type Vec3 } from "@/lib/relief/math";

type Profile = [radius: number, height: number][];

/** Position, normal, part (0 body, 1 base, 2 facing mark). */
class Shape {
  readonly data: number[] = [];

  face(points: Vec3[], normals: Vec3[], part: number) {
    for (const i of [0, 1, 2, 0, 2, 3]) {
      const p = points[i];
      const n = normals[i];
      if (p && n) this.data.push(...p, ...n, part);
    }
  }

  /** `flat` keeps the edges of a few-sided piece sharp; the front (+z) is a corner. */
  lathe(profile: Profile, sides: number, flat: boolean, part: (y: number) => number) {
    for (let s = 0; s < sides; s++) {
      const [a, b] = [s, s + 1].map((v) => (v / sides) * Math.PI * 2) as [number, number];
      for (let i = 0; i + 1 < profile.length; i++) {
        const [r0, y0] = profile[i] as [number, number];
        const [r1, y1] = profile[i + 1] as [number, number];
        const at = (r: number, y: number, t: number): Vec3 => [r * Math.sin(t), y, r * Math.cos(t)];
        const out = (t: number): Vec3 =>
          unit([(y1 - y0) * Math.sin(t), r0 - r1, (y1 - y0) * Math.cos(t)]);
        const [na, nb] = flat ? [out((a + b) / 2), out((a + b) / 2)] : [out(a), out(b)];
        this.face(
          [at(r0, y0, a), at(r0, y0, b), at(r1, y1, b), at(r1, y1, a)],
          [na, nb, nb, na],
          part((y0 + y1) / 2),
        );
      }
    }
  }

  /** A wedge on the ground, pointing where the piece looks. */
  beak(from: number, to: number, half: number, h: number) {
    const [l, r, tip]: Vec3[] = [
      [-half, h, from],
      [half, h, from],
      [0, h * 0.6, to],
    ] as [Vec3, Vec3, Vec3];
    const up: Vec3 = [0, 1, 0];
    const low = (p: Vec3): Vec3 => [p[0], 0, p[2]];
    if (!l || !r || !tip) return;
    this.face([l, r, tip, tip], [up, up, up, up], 2);
    for (const [p, q, x] of [
      [r, tip, 1],
      [tip, l, -1],
    ] as const) {
      const n = unit([x * (to - from), 0, half]);
      this.face([low(p), low(q), q, p], [n, n, n, n], 2);
    }
  }
}

const arc = (r: number, y: number, from: number, steps: number): Profile =>
  Array.from({ length: steps + 1 }, (_, i) => {
    const t = from + ((Math.PI / 2 - from) * i) / steps;
    return [r * Math.cos(t), y + r * Math.sin(t)];
  });

export function pawn(): Float32Array<ArrayBuffer> {
  const s = new Shape();
  s.lathe(
    [
      [5.4, 0],
      [5.4, 1.2],
      [4.7, 1.9],
      [0, 1.9],
    ],
    24,
    false,
    () => 1,
  );
  s.lathe(
    [
      [4, 1.9],
      [3.1, 3.4],
      [2.5, 6],
      [2.3, 8.4],
      [3.1, 9],
      [3.1, 9.5],
      [1.8, 9.9],
      ...arc(3.3, 12.4, -0.9, 9),
    ],
    24,
    false,
    () => 0,
  );
  s.beak(4.6, 9.6, 2.9, 1.5);
  return new Float32Array(s.data);
}

export function spike(): Float32Array<ArrayBuffer> {
  const s = new Shape();
  s.lathe(
    [
      [6.6, 0],
      [6.6, 1.3],
      [0, 1.3],
    ],
    4,
    true,
    () => 1,
  );
  s.lathe(
    [
      [4.7, 1.3],
      [2.9, 8.8],
      [4.4, 10.2],
      [0, 17],
    ],
    4,
    true,
    () => 0,
  );
  s.beak(4.6, 10, 2.2, 1.5);
  return new Float32Array(s.data);
}

/** A ball of radius 1. A smoke is some forty of them: each is drawn with few faces. */
export function ball(sides = 14, steps = 8): Float32Array<ArrayBuffer> {
  const s = new Shape();
  s.lathe(arc(1, 0, -Math.PI / 2, steps), sides, false, () => 0);
  return new Float32Array(s.data);
}

export function satchel(): Float32Array<ArrayBuffer> {
  const s = new Shape();
  s.lathe(
    [
      [5, 0],
      [5, 3],
      [4.2, 3.6],
      [0, 3.6],
    ],
    4,
    true,
    () => 0,
  );
  s.lathe(
    [
      [1.4, 3.6],
      [1.4, 4.8],
      [0, 4.8],
    ],
    10,
    false,
    () => 2,
  );
  return new Float32Array(s.data);
}
