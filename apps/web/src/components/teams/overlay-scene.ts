// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Many rounds at one instant on a map's radar, with PixiJS: a mark per player alive and the last
// seconds of their way, fading; or the grenades or the kills up to that instant. What the marks
// look like is in `overlay-form.ts`. Only ever imported lazily.
//
// A hundred rounds are a thousand players and five thousand pieces of way, all moving at each frame.
// Drawn as shapes (`Graphics`) they would be cut into triangles again each time, which a phone does
// not keep up with: they are particles, small pictures only moved, turned and tinted.

import { CanvasSource, Particle, ParticleContainer, Texture } from "pixi.js";
import type { SceneColors } from "@/components/replay/colors";
import { createCanvas, createRadar } from "@/components/replay/radar-layer";
import { drawnAt, type Fit, fitRadar, type Size } from "@/lib/radar-fit";
import { FIRE_RADIUS, type Level, type Side, SMOKE_RADIUS, TWO_LEVELS } from "@/lib/replay";
import { type Events, type Mark, onLevel, type Spot, TRAIL_SECONDS } from "@/lib/team-overlay";
import {
  drawCross,
  drawForm,
  drawRim,
  type Form,
  formKey,
  formOf,
  PIECES,
  type Piece,
  piecesOf,
  reachOf,
} from "./overlay-form";

export interface OverlayFrame {
  /** Everyone at the instant shown, on both levels: only `level` is drawn. */
  spots: readonly Spot[];
  /** Or the `events` up to it, on both levels too. */
  marks: readonly Mark[];
  /** What the marks are; null when the positions are shown. */
  events: Events | null;
  /** The kill or the grenade that stands out in the chosen round, whole: both its marks, whichever
   * side is shown. */
  event: readonly Mark[];
  /** World units per pixel of the radar. */
  unit: number | null;
  level: Level;
  /** The round that stands out, the others fading: its place in the answer. */
  chosen: number | null;
  /** How many rounds may be drawn: the more there are, the smaller the dots. */
  rounds: number;
}

export interface OverlayScene {
  draw: (frame: OverlayFrame) => void;
  resize: (size: Size) => void;
  setColors: (colors: SceneColors) => void;
  destroy: () => void;
  canvas: HTMLCanvasElement;
}

/** How strong the way is, by its age in whole seconds: the oldest is nearly gone. */
const FADE = [0.6, 0.45, 0.32, 0.2, 0.1];
/** How strong a round is when another one is chosen. */
const PALE = 0.22;

/** The dots on a radar `size` pixels wide: the more rounds, the smaller and the clearer, so that
 * a crowded place is stronger than a single dot rather than one flat patch. */
function dotLook(rounds: number, size: number): { radius: number; strength: number } {
  const [radius, strength] = rounds <= 25 ? [5, 0.85] : rounds <= 60 ? [4.25, 0.7] : [3.5, 0.6];
  const wanted = radius * Math.min(1, Math.max(0.72, size / 560));
  // By quarters of a pixel: a window being resized asks for a few pictures of them, not hundreds.
  return { radius: Math.round(wanted * 4) / 4, strength };
}

/** What a layer's picture is: a mark's form, the cross over it, or a smoke's real size, full or its
 * rim only. */
type Picture = Form | "cross" | "disc" | "rim";

/** A white picture of this radius, to be tinted. From a 2D canvas, `resolution` (a whole number)
 * pixels per pixel: PixiJS sends it again by itself when the graphics context is lost and comes
 * back. */
function pictureTexture(picture: Picture, radius: number, resolution: number): Texture {
  const reach = typeof picture === "string" ? radius : reachOf(picture.side, radius);
  const width = Math.ceil(reach) * 2 + 2;
  const canvas = document.createElement("canvas");
  canvas.width = width * resolution;
  canvas.height = canvas.width;
  const pen = canvas.getContext("2d");
  if (pen) {
    pen.scale(resolution, resolution);
    pen.translate(width / 2, width / 2);
    pen.fillStyle = pen.strokeStyle = "#fff";
    if (typeof picture !== "string") drawForm(pen, picture, radius);
    else if (picture === "cross") drawCross(pen, radius);
    else if (picture === "rim") drawRim(pen, radius);
    else {
      pen.beginPath();
      pen.arc(0, 0, radius, 0, 2 * Math.PI);
      pen.fill();
    }
  }
  return new Texture({ source: new CanvasSource({ resource: canvas, resolution }) });
}

/** The pictures drawn so far. All kept until the end: PixiJS may still hold the last ones. */
class Pictures {
  private readonly made = new Map<string, Texture>();

  get(picture: Picture, radius: number, resolution: number): Texture {
    const name = typeof picture === "string" ? picture : formKey(picture);
    const key = `${name} ${radius} ${resolution}`;
    let texture = this.made.get(key);
    if (!texture) {
      texture = pictureTexture(picture, radius, resolution);
      this.made.set(key, texture);
    }
    return texture;
  }

  destroy() {
    for (const texture of this.made.values()) texture.destroy(true);
  }
}

/** Copies of one picture, set anew at each frame: the particles are kept from one to the next. */
class Layer {
  readonly view: ParticleContainer<Particle>;
  private readonly pool: Particle[] = [];
  private used = 0;

  constructor(private texture: Texture) {
    this.view = new ParticleContainer<Particle>({
      texture,
      dynamicProperties: { vertex: true, position: true, rotation: true, color: true },
    });
  }

  setTexture(texture: Texture) {
    this.texture = texture;
    this.view.texture = texture;
  }

  /** `color`: from `packed`. */
  add(x: number, y: number, color: number, scaleX = 1, scaleY = 1, rotation = 0) {
    let one = this.pool[this.used];
    if (!one) {
      one = new Particle({ texture: this.texture, anchorX: 0.5, anchorY: 0.5 });
      this.pool.push(one);
    }
    this.used++;
    one.texture = this.texture;
    one.x = x;
    one.y = y;
    one.color = color;
    one.scaleX = scaleX;
    one.scaleY = scaleY;
    one.rotation = rotation;
  }

  /** A line from one point to the other, `thick`: the picture stretched and turned. */
  line(x0: number, y0: number, x1: number, y1: number, color: number, thick: number) {
    const [dx, dy] = [x1 - x0, y1 - y0];
    if (dx === 0 && dy === 0) return;
    this.add((x0 + x1) / 2, (y0 + y1) / 2, color, Math.hypot(dx, dy), thick, Math.atan2(dy, dx));
  }

  /** Shows what was added since the last time, and nothing else. */
  finish() {
    const shown = this.view.particleChildren;
    if (shown.length > this.used) shown.length = this.used;
    for (let i = shown.length; i < this.used; i++) {
      const one = this.pool[i];
      if (one) shown.push(one);
    }
    this.used = 0;
    this.view.update();
  }
}

/** A colour and a strength as a particle holds them: worked out once, not for each of them. */
const packed = (tint: string, alpha: number): number =>
  new Particle({ texture: Texture.WHITE, tint, alpha }).color;

const SIDES = ["CT", "T"] as const;
const perSide = <V>(make: (side: Side) => V): Record<Side, V> => ({ CT: make("CT"), T: make("T") });

const newLayers = () => perSide(() => new Layer(Texture.WHITE));

/** Marks of one kind and one size, piece over piece (`PIECES`). One layer a side: a container of
 * particles takes one picture. */
class Marks {
  private readonly pieces: Record<Piece, Record<Side, Layer>> = {
    edge: newLayers(),
    theirs: newLayers(),
    ours: newLayers(),
    cross: newLayers(),
  };
  readonly layers = PIECES.flatMap((piece) => SIDES.map((side) => this.pieces[piece][side]));
  private wider = 1;

  /** `cross`: they are deaths. `resolution`: whole, as PixiJS works the picture's size out again
   * from it, and clears one that is a hair off. */
  look(pictures: Pictures, radius: number, resolution: number, cross = false) {
    this.wider = (radius + 1) / radius;
    for (const side of SIDES) {
      const full = pictures.get({ side, full: true, cross: false }, radius, resolution);
      this.pieces.edge[side].setTexture(full);
      this.pieces.ours[side].setTexture(full);
      this.pieces.theirs[side].setTexture(
        pictures.get({ side, full: false, cross }, radius, resolution),
      );
      if (cross) {
        this.pieces.cross[side].setTexture(pictures.get("cross", radius, resolution));
      }
    }
  }

  add(
    form: Form,
    x: number,
    y: number,
    colors: { full: Record<Side, number>; hollow: Record<Side, number>; edge: number },
  ) {
    const { side } = form;
    for (const piece of piecesOf(form)) {
      const layer = this.pieces[piece][side];
      if (piece === "edge") layer.add(x, y, colors.edge, this.wider, this.wider);
      else if (piece === "cross") layer.add(x, y, colors.edge);
      else layer.add(x, y, (piece === "ours" ? colors.full : colors.hollow)[side]);
    }
  }
}

/** Some rounds: their ways, then the dots over them. */
class Crowd {
  private readonly ways = new Layer(Texture.WHITE);
  private readonly dots = new Marks();
  private readonly layers = [this.ways, ...this.dots.layers];
  readonly views = this.layers.map((layer) => layer.view);

  constructor(private readonly pictures: Pictures) {}

  draw(
    spots: readonly Spot[],
    look: {
      colors: SceneColors;
      level: Level;
      /** Where the radar stands in the canvas, and how large that is. */
      fit: Fit;
      size: Size;
      /** Pixels of the screen per pixel of the canvas. */
      resolution: number;
      radius: number;
      /** How thick the ways are. */
      line: number;
      /** How strong our dots, the ways and everything are. */
      strength: number;
      ways: number;
      all: number;
    },
  ) {
    const { colors, level, radius } = look;
    const at = drawnAt(look.fit, look.size);
    this.dots.look(this.pictures, radius, Math.ceil(look.resolution) * 2);
    const of = (alpha: number) => ({
      CT: packed(colors.ct, alpha * look.all),
      T: packed(colors.t, alpha * look.all),
    });
    const ages = FADE.map((strength) => of(Math.min(1, strength * look.ways)));
    const inks = { full: of(look.strength), hollow: of(1), edge: packed(colors.card, look.all) };
    for (const spot of spots) {
      for (let i = spot.trail.length - 1; i > 0; i--) {
        const to = spot.trail[i];
        const from = spot.trail[i - 1];
        if (!to || !from || !onLevel(to, level) || !onLevel(from, level)) continue;
        const color = ages[Math.min(TRAIL_SECONDS - 1, Math.floor(to.age))]?.[spot.side];
        // Someone who holds an angle leaves no way.
        if (color === undefined) continue;
        this.ways.line(at.x(from.x), at.y(from.y), at.x(to.x), at.y(to.y), color, look.line);
      }
      if (!onLevel(spot, level)) continue;
      this.dots.add(formOf(spot), at.x(spot.x), at.y(spot.y), inks);
    }
    for (const layer of this.layers) layer.finish();
  }
}

/** How the kills and the grenades are drawn: the more of them, the clearer. Smokes thrown at the
 * same place add up: each one is pale, so that the radar still shows under twenty of them. */
function markLook(marks: number): { strength: number; area: number; way: number } {
  if (marks <= 60) return { strength: 0.9, area: 0.1, way: 0.4 };
  if (marks <= 200) return { strength: 0.8, area: 0.05, way: 0.22 };
  return { strength: 0.7, area: 0.03, way: 0.12 };
}

/** Kills (the killer's form, and the victim's with a cross on it) or grenades (their flight, their
 * side's form where they go off, a small one at the throw, a smoke and a fire at their real
 * size). */
class Traces {
  private readonly areas = new Layer(Texture.WHITE);
  private readonly rims = new Layer(Texture.WHITE);
  private readonly ways = new Layer(Texture.WHITE);
  private readonly throws = new Marks();
  private readonly dots = new Marks();
  private readonly deaths = new Marks();
  private readonly layers = [
    this.areas,
    this.rims,
    this.ways,
    ...[this.throws, this.dots, this.deaths].flatMap(({ layers }) => layers),
  ];
  readonly views = this.layers.map((layer) => layer.view);

  constructor(private readonly pictures: Pictures) {}

  draw(
    marks: readonly Mark[],
    look: {
      colors: SceneColors;
      events: Events | null;
      unit: number | null;
      level: Level;
      fit: Fit;
      size: Size;
      resolution: number;
      radius: number;
      line: number;
      strength: number;
      area: number;
      /** How strong the ways are: none at 0. */
      way: number;
      all: number;
    },
  ) {
    const { colors, events, unit, level } = look;
    const { scale } = look.fit;
    const at = drawnAt(look.fit, look.size);
    const sharp = Math.ceil(look.resolution) * 2;
    const real = events === "smoke" ? SMOKE_RADIUS : events === "fire" ? FIRE_RADIUS : 0;
    const wide = unit ? (real / unit) * scale : 0;
    // Where a smoke lands is the middle of its circle: a smaller dot is enough. Never as small as
    // the one at the throw.
    const dot = Math.max(3, wide > 0 ? look.radius - 1 : look.radius);
    this.dots.look(this.pictures, dot, sharp);
    this.throws.look(this.pictures, Math.max(2, dot / 2), sharp);
    // Larger, for the cross to be read.
    this.deaths.look(this.pictures, look.radius + 2, sharp, true);
    const drawn = Math.max(1, Math.round(wide));
    this.areas.setTexture(this.pictures.get("disc", drawn, sharp));
    this.rims.setTexture(this.pictures.get("rim", drawn, sharp));
    const of = (alpha: number) => ({
      CT: packed(colors.ct, Math.min(1, alpha) * look.all),
      T: packed(colors.t, Math.min(1, alpha) * look.all),
    });
    const inks = { full: of(look.strength), hollow: of(1), edge: packed(colors.card, look.all) };
    const area = of(look.area);
    const rim = of(look.area * 3);
    const way = of(look.way);
    // A kill has two marks, and one line.
    const lined = new Set<string>();
    for (const mark of marks) {
      const { side, ours } = mark;
      const form = formOf(mark);
      if (look.way > 0 && !lined.has(mark.event)) {
        lined.add(mark.event);
        for (let i = 1; i < mark.way.length; i++) {
          const from = mark.way[i - 1];
          const to = mark.way[i];
          // It leads from one level to the other: drawn on both.
          if (!from || !to || !(onLevel(from, level) || onLevel(to, level))) continue;
          this.ways.line(at.x(from.x), at.y(from.y), at.x(to.x), at.y(to.y), way[side], look.line);
        }
      }
      const thrown = mark.shape === "landing" ? mark.way[0] : undefined;
      if (thrown && onLevel(thrown, level)) {
        this.throws.add(form, at.x(thrown.x), at.y(thrown.y), inks);
      }
      if (!onLevel(mark, level)) continue;
      const x = at.x(mark.x);
      const y = at.y(mark.y);
      if (wide > 0) {
        const size = wide / drawn;
        if (ours) this.areas.add(x, y, area[side], size, size);
        this.rims.add(x, y, rim[side], size, size);
      }
      (form.cross ? this.deaths : this.dots).add(form, x, y, inks);
    }
    for (const layer of this.layers) layer.finish();
  }
}

/** Draws rounds over a map's radar in `host`, of this size. Rejects when WebGL is not available. */
export async function createOverlayScene(
  host: HTMLElement,
  map: string,
  size: Size,
  initial: SceneColors,
): Promise<OverlayScene> {
  const app = await createCanvas(host, size);
  const radar = await createRadar(map, TWO_LEVELS.has(map));
  const pictures = new Pictures();
  const crowd = new Crowd(pictures);
  // The chosen round, over all the others.
  const front = new Crowd(pictures);
  // The same for the kills and the grenades, then the one chosen in its round.
  const traces = new Traces(pictures);
  const frontTraces = new Traces(pictures);
  const single = new Traces(pictures);
  app.stage.addChild(
    radar.view,
    ...[crowd, front, traces, frontTraces, single].flatMap((drawn) => drawn.views),
  );
  let colors = initial;
  let shown = size;
  let fit = fitRadar(map, ...shown);

  return {
    draw({ spots, marks, events, event, unit, level, chosen, rounds }) {
      const { resolution } = app.renderer;
      radar.show({ fit, level, tint: colors.radar });
      const { radius, strength } = dotLook(rounds, fit.scale * 1024);
      const same = { colors, level, fit, size: shown, resolution };
      crowd.draw(chosen === null ? spots : spots.filter((spot) => spot.round !== chosen), {
        ...same,
        radius,
        strength,
        line: 1.25,
        ways: 1,
        all: chosen === null ? 1 : PALE,
      });
      front.draw(chosen === null ? [] : spots.filter((spot) => spot.round === chosen), {
        ...same,
        radius: radius + 2,
        strength: 1,
        line: 3,
        ways: 1.5,
        all: 1,
      });
      const seen = { ...same, events, unit };
      const look = markLook(marks.length);
      const kills = events === "kills";
      const [first] = event;
      const others = chosen === null ? marks : marks.filter((mark) => mark.round !== chosen);
      traces.draw(others, {
        ...seen,
        ...look,
        radius,
        line: 1,
        way: kills ? 0 : look.way,
        all: chosen === null ? 1 : PALE,
      });
      const round = marks.filter((mark) => mark.round === chosen && mark.event !== first?.event);
      frontTraces.draw(chosen === null ? [] : round, {
        ...seen,
        radius: radius + 1,
        line: 1.5,
        strength: 1,
        area: 0.24,
        way: kills ? 0 : 0.6,
        // One of them is chosen: the rest of its round stands behind it.
        all: first ? 0.6 : 1,
      });
      single.draw(event, {
        ...seen,
        radius: radius + 3,
        line: 2.5,
        strength: 1,
        area: 0.34,
        way: 0.9,
        all: 1,
      });
      app.render();
    },
    resize(next) {
      shown = next;
      fit = fitRadar(map, ...next);
      app.renderer.resize(...next);
    },
    setColors(next) {
      colors = next;
    },
    destroy() {
      app.destroy({ removeView: true }, { children: true });
      pictures.destroy();
    },
    canvas: app.canvas,
  };
}
