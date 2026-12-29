// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The camera's stand: it travels from a shot to the next, and lets the hand turn and zoom around
// the shot. The clock is given, so it is tested without one. Pure.
import { between, ease, type Pose } from "./camera";

export interface Turn {
  /** Degrees. */
  yaw?: number;
  pitch?: number;
  /** A ratio: under 1, closer. */
  zoom?: number;
}

export class Rig {
  private from: Pose;
  private last: Pose;
  private to: () => Pose;
  private started = 0;
  private lasts = 0;
  private hand = { yaw: 0, pitch: 0, zoom: 1 };

  constructor(first: Pose) {
    this.from = first;
    this.last = first;
    this.to = () => first;
  }

  /** Travels to a shot in `ms`; cuts to it with 0. The shot may itself be moving. */
  go(shot: () => Pose, ms: number, now: number) {
    this.from = this.last;
    this.to = shot;
    this.started = now;
    this.lasts = ms;
  }

  /** Whether the camera is on its way to its shot. */
  moving(now: number): boolean {
    return now - this.started < this.lasts;
  }

  /** The shot at an instant, before the hand. */
  private shot(now: number): Pose {
    const t = this.lasts ? (now - this.started) / this.lasts : 1;
    return t >= 1 ? this.to() : between(this.from, this.to(), ease(t));
  }

  /** What the camera shows, the hand included. */
  at(now: number): Pose {
    const shot = this.shot(now);
    this.last = shot;
    const { yaw, pitch, zoom } = this.hand;
    return {
      ...shot,
      yaw: shot.yaw + yaw,
      pitch: Math.min(88.5, Math.max(16, shot.pitch + pitch)),
      wide: shot.wide * zoom,
      tall: shot.tall * zoom,
      pool: shot.pool * Math.max(1, zoom),
    };
  }

  /** Turns and zooms by hand; `null` gives the shot back. */
  turn(by: Turn | null) {
    const { yaw, pitch, zoom } = this.hand;
    this.hand = by
      ? {
          yaw: yaw + (by.yaw ?? 0),
          pitch: Math.min(
            88 - this.last.pitch,
            Math.max(16 - this.last.pitch, pitch + (by.pitch ?? 0)),
          ),
          zoom: Math.min(2.2, Math.max(0.35, zoom * (by.zoom ?? 1))),
        }
      : { yaw: 0, pitch: 0, zoom: 1 };
  }
}
