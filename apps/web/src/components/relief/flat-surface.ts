// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The round drawn flat (`lib/relief/flat.ts`) where there is no model, or for
// who asks to see it flat: the same shots seen from straight above, the same signature, and the same anchors for the names. Or, given the model's
// outlines, drawn as it stands (`lib/relief/sketch.ts`) until the engine is there. Nothing is drawn
// while nothing moves.
import { type Pose, pixelOf, viewOf } from "@/lib/relief/camera";
import { flatLens, flatMap, flatRound, viewBoxOf } from "@/lib/relief/flat";
import { floorFor, type ModelData } from "@/lib/relief/model";
import { lineAt } from "@/lib/relief/pace";
import { Rig, type Turn } from "@/lib/relief/rig";
import { type PlayerNow, playersAt, type ReliefRound, storeyOf } from "@/lib/relief/round";
import { type Box, WHOLE } from "@/lib/relief/shots";
import { sketchLens, sketchOf } from "@/lib/relief/sketch";
import {
  type Anchors,
  anchorsOf,
  beamOf,
  type Floor,
  groundOf,
  type PlayerAnchor,
  pieceSize,
} from "@/lib/relief/stand";
import type { Level } from "@/lib/replay";
import type { Surface } from "./surface";

const SVG = "http://www.w3.org/2000/svg";
/** Tells the masks of two drawings of the same page apart. */
let made = 0;
/** How long it stays under the model that takes its place, in ms: the model comes over it, then
 * what sticks out goes. */
const LEAVE = 500;

/** A storey of the model, as it is drawn. */
interface Storey {
  floor: Floor;
  outlines: ReturnType<typeof sketchOf>;
}

export class FlatSurface implements Surface {
  readonly kind: "flat" | "sketch";
  readonly box: Box;
  width = 1;
  height = 1;
  after: Surface["after"] = null;
  private readonly svg = document.createElementNS(SVG, "svg");
  private readonly map = document.createElementNS(SVG, "g");
  private readonly pieces = document.createElementNS(SVG, "g");
  private readonly id = `relief-flat-${++made}`;
  private readonly rig: Rig;
  private round: ReliefRound | null = null;
  private storey: Level | null = null;
  private tick = 0;
  private frame = 0;
  private wide = false;
  private readonly storeys = new Map<ModelData, Storey>();
  /** What the outlines in the page were drawn for. */
  private seen = "";

  /** `models`: draws the round as the model stands. `drawn`: what the radar holds of its frame. */
  constructor(
    private readonly host: HTMLElement,
    first: Pose,
    private readonly models: Partial<Record<Level, ModelData>> | null = null,
    drawn: Box = WHOLE,
  ) {
    this.kind = models ? "sketch" : "flat";
    this.box = models?.upper?.box ?? drawn;
    this.rig = new Rig(first);
    this.svg.setAttribute("aria-hidden", "true");
    this.svg.setAttribute("class", "absolute inset-0 size-full");
    this.pieces.setAttribute("fill", "none");
    // Without its shadows, the plaster would be brighter than the model that comes over it.
    if (models) this.map.setAttribute("opacity", "0.8");
    this.svg.append(this.map, this.pieces);
    // Under the model's canvas, if it is there already.
    host.prepend(this.svg);
    this.resize();
  }

  show(round: ReliefRound) {
    this.round = round;
    this.tick = round.moment.shown;
    this.storey = null;
    this.setStorey(round.moment.storey);
  }

  setStorey(storey: Level) {
    if (storey === this.storey || !this.round) return;
    this.storey = storey;
    if (!this.models) {
      // Numbers and constants only: see `flatMap`.
      this.map.innerHTML = this.round.mapped ? flatMap(this.round.map, storey, this.id) : "";
    }
    this.ask();
  }

  seek(tick: number) {
    this.tick = tick;
    this.ask();
  }

  go(shot: () => Pose, ms: number) {
    this.rig.go(shot, ms, performance.now());
    this.ask();
  }

  /** Seen from above there is nothing to turn around: only the zoom counts. */
  turn(by: Turn | null) {
    if (by && by.zoom === undefined && !this.models) return;
    this.rig.turn(this.models || !by ? by : { zoom: by.zoom });
    this.ask();
  }

  /** Its colours are the page's own properties: nothing to do. */
  paint() {}

  setWide(wide: boolean) {
    this.wide = wide;
    this.ask();
  }

  resize() {
    this.width = Math.max(1, this.host.clientWidth);
    this.height = Math.max(1, this.host.clientHeight);
    this.ask();
  }

  private ask() {
    if (!this.frame) this.frame = requestAnimationFrame(() => this.draw());
  }

  private draw() {
    this.frame = 0;
    const { round, storey } = this;
    if (!round || !storey) return;
    const now = performance.now();
    const players = playersAt(round, this.tick);
    const pose = this.rig.at(now);
    const model = this.models && (this.models[storey] ?? this.models.upper);
    const anchors = model
      ? this.standing(round, players, storey, pose, model)
      : this.above(round, players, storey, pose);
    const travelling = this.rig.moving(now);
    this.after?.(anchors, travelling);
    if (travelling) this.ask();
  }

  /** As the model stands: the same camera, and the same places as the engine's. */
  private standing(
    round: ReliefRound,
    players: readonly PlayerNow[],
    storey: Level,
    pose: Pose,
    model: ModelData,
  ): Anchors {
    let known = this.storeys.get(model);
    if (!known) {
      known = { floor: floorFor(model), outlines: sketchOf(model) };
      this.storeys.set(model, known);
    }
    const [x0, y0, x1, y1] = model.box;
    const centre: [number, number] = [(x0 + x1) / 2, (y0 + y1) / 2];
    const size: [number, number] = [this.width, this.height];
    const view = viewOf(pose, this.width / this.height, centre);
    const pixel = pixelOf(view.far, this.height);
    const ground = groundOf(round, centre, known.floor);
    const drawn = pieceSize(this.wide, pixel);
    // The camera is still most of the time: only the marks are then drawn again.
    const seen = `${storey} ${size} ${view.matrix}`;
    if (seen !== this.seen) {
      this.seen = seen;
      this.svg.setAttribute("viewBox", `0 0 ${this.width} ${this.height}`);
      this.map.innerHTML = known.outlines(view, size);
    }
    const lens = sketchLens(round, view, size, pose.pitch, ground, drawn);
    this.pieces.innerHTML = flatRound(round, this.tick, players, storey, lens);
    return anchorsOf(round, this.tick, players, {
      ground,
      project: lens.project,
      beam: beamOf(round, ground),
      pixel,
      drawn,
      storey,
    });
  }

  /** From straight above. */
  private above(
    round: ReliefRound,
    players: readonly PlayerNow[],
    storey: Level,
    pose: Pose,
  ): Anchors {
    const [x, y, wide, high] = viewBoxOf(pose, [this.width, this.height]);
    const pixel = high / this.height;
    this.svg.setAttribute("viewBox", `${x} ${y} ${wide} ${high}`);
    this.pieces.innerHTML = flatRound(round, this.tick, players, storey, flatLens(round, pixel));

    const at = (spot: { x: number; y: number }): [number, number] => {
      const [px, py] = round.frame.toPixel(spot.x, spot.y);
      return [(px - x) / pixel, (py - y) / pixel];
    };
    const spots = new Map<string, PlayerAnchor | null>();
    for (const one of players) {
      const [sx, sy] = at(one);
      const away = round.storeys && storeyOf(round, one.z) !== storey;
      const { down, hp } = one;
      const anchor = { x: sx, y: sy, room: 11, away, down, hp };
      spots.set(one.player.id, one.state === "away" ? null : anchor);
    }
    const signature = lineAt(round, this.tick);
    const { death } = round;
    let line: Anchors["line"] = null;
    if (death?.mate && signature && signature.reach === 1 && signature.ink > 0.5) {
      const [a, b] = [at(death.at), at(death.mate.at)];
      line = Array.from({ length: 13 }, (_, i): [number, number] => [
        a[0] + ((b[0] - a[0]) * i) / 12,
        a[1] + ((b[1] - a[1]) * i) / 12,
      ]);
    }
    return { players: spots, line };
  }

  /** Goes once the model over it is drawn. `calm`: without fading. */
  leave(calm: boolean) {
    cancelAnimationFrame(this.frame);
    this.after = null;
    this.svg.animate([{ opacity: 1 }, { opacity: 1, offset: 0.6 }, { opacity: calm ? 1 : 0 }], {
      duration: calm ? LEAVE / 5 : LEAVE,
    }).onfinish = () => this.svg.remove();
  }

  destroy() {
    cancelAnimationFrame(this.frame);
    this.after = null;
    this.svg.remove();
  }
}
