// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The camera as a photographer would set it: what to show, from where, and where the subject sits
// in the picture. Pure.
import { lookAt, type Mat4, multiply, perspective, type Vec3 } from "./math";

export interface Shot {
  /** The subject, in the radar's frame, and its height. */
  x: number;
  y: number;
  up?: number;
  /** Degrees: from the south at 0, from the east at 90. */
  yaw: number;
  /** Degrees above the table. */
  pitch: number;
  /** Radar pixels to keep in the picture, across and in depth. */
  wide: number;
  tall: number;
  /** Where the subject sits, in half-frames from the centre (right and up are positive). */
  shift?: [number, number];
  /** Radius of the lamp's pool, in radar pixels, around `lamp` (else the subject). */
  pool?: number;
  lamp?: [number, number];
}

export type Pose = Required<Shot>;

export const pose = (shot: Shot): Pose => ({
  up: 6,
  shift: [0, 0],
  pool: 420,
  lamp: [shot.x, shot.y],
  ...shot,
});

const FOV = (24 * Math.PI) / 180;

export const ease = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * t * (t * (6 * t - 15) + 10));

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
/** Sizes travel by ratio, so a long zoom keeps a steady pace. */
const zoom = (a: number, b: number, t: number) => a * (b / a) ** t;

export function between(a: Pose, b: Pose, t: number): Pose {
  const turn = ((((b.yaw - a.yaw) % 360) + 540) % 360) - 180;
  return {
    x: mix(a.x, b.x, t),
    y: mix(a.y, b.y, t),
    up: mix(a.up, b.up, t),
    yaw: a.yaw + turn * t,
    pitch: mix(a.pitch, b.pitch, t),
    wide: zoom(a.wide, b.wide, t),
    tall: zoom(a.tall, b.tall, t),
    shift: [mix(a.shift[0], b.shift[0], t), mix(a.shift[1], b.shift[1], t)],
    pool: zoom(a.pool, b.pool, t),
    lamp: [mix(a.lamp[0], b.lamp[0], t), mix(a.lamp[1], b.lamp[1], t)],
  };
}

export interface View {
  matrix: Mat4;
  eye: Vec3;
  /** Distance from the eye to the subject. */
  far: number;
}

/** World units in a pixel of a picture `height` pixels high, at `far` from the eye. */
export const pixelOf = (far: number, height: number) =>
  (2 * far * Math.tan(FOV / 2)) / Math.max(1, height);

/** `centre` is the model's centre in the radar's frame: the world's origin. */
export function viewOf(shot: Pose, aspect: number, centre: [number, number]): View {
  const half = Math.tan(FOV / 2);
  const pitch = (shot.pitch * Math.PI) / 180;
  const yaw = (shot.yaw * Math.PI) / 180;
  const far = Math.max(shot.wide / 2 / (half * aspect), ((shot.tall / 2) * Math.sin(pitch)) / half);
  const target: Vec3 = [shot.x - centre[0], shot.up, shot.y - centre[1]];
  const eye: Vec3 = [
    target[0] + far * Math.sin(yaw) * Math.cos(pitch),
    target[1] + far * Math.sin(pitch),
    target[2] + far * Math.cos(yaw) * Math.cos(pitch),
  ];
  return { matrix: multiply(perspective(FOV, aspect, shot.shift), lookAt(eye, target)), eye, far };
}
