// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// What a stage draws a round on: the model (`engine/relief.ts`), or the flat drawing
// (`flat-surface.ts`) where there is none, or until it is there. The stage tells either the same things.
import type { Pose } from "@/lib/relief/camera";
import type { Palette } from "@/lib/relief/palette";
import type { Turn } from "@/lib/relief/rig";
import type { ReliefRound } from "@/lib/relief/round";
import type { Box } from "@/lib/relief/shots";
import type { Anchors } from "@/lib/relief/stand";
import type { Level } from "@/lib/replay";

export interface Surface {
  /** `sketch`: the flat drawing as the model stands, until the model is there. */
  readonly kind: "model" | "sketch" | "flat";
  /** What the shots frame: the model's box in the radar's frame. */
  readonly box: Box;
  readonly width: number;
  readonly height: number;
  /** Puts a round on it, in the place of the one before. */
  show: (round: ReliefRound) => void;
  /** Draws a tick of it, at the next frame. */
  seek: (tick: number) => void;
  setStorey: (storey: Level) => void;
  /** Travels to a shot in `ms`; cuts to it with 0. The shot may itself be moving. */
  go: (shot: () => Pose, ms: number) => void;
  turn: (by: Turn | null) => void;
  paint: (palette: Palette) => void;
  resize: () => void;
  /** Whether the pieces are drawn for a picture of the whole map: smaller, the names lighter. */
  setWide: (wide: boolean) => void;
  /** Called after each frame drawn. */
  after: ((anchors: Anchors, travelling: boolean) => void) | null;
  destroy: () => void;
}
