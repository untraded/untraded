// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Many rounds at one instant on a map's radar, with PixiJS: a dot per player alive, ours full and
// theirs hollow, and the last seconds of their way, fading; or the grenades or the kills up to that
// instant. Only ever imported lazily.
//
// A hundred rounds are a thousand players and five thousand pieces of way, all moving at each frame.
// Drawn as shapes (`Graphics`) they would be cut into triangles again each time, which a phone does
// not keep up with: they are particles, small pictures only moved, turned and tinted.

import { CanvasSource, Particle, ParticleContainer, Texture } from "pixi.js";
import type { SceneColors } from "@/components/replay/colors";
import { createCanvas, createRadar } from "@/components/replay/radar-layer";
import { FIRE_RADIUS, type Level, SMOKE_RADIUS, TWO_LEVELS } from "@/lib/replay";
import { type Events, type Mark, onLevel, type Spot, TRAIL_SECONDS } from "@/lib/team-overlay";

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
  resize: (size: number) => void;
  setColors: (colors: SceneColors) => void;
  destroy: () => void;
  canvas: HTMLCanvasElement;
}

/** How strong the way is, by its age in whole seconds: the oldest is nearly gone. */
const FADE = [0.6, 0.45, 0.32, 0.2, 0.1];
/** How strong a round is when another one is chosen. */
const PALE = 0.22;

/** The dots on a canvas `size` pixels wide: the more rounds, the smaller and the clearer, so that
 * a crowded place is stronger than a single dot rather than one flat patch. */
function dotLook(rounds: number, size: number): { radius: number; strength: number } {
  const [radius, strength] = rounds <= 25 ? [5, 0.85] : rounds <= 60 ? [4.25, 0.7] : [3.5, 0.6];
  const wanted = radius * Math.min(1, Math.max(0.72, size / 560));
  // By quarters of a pixel: a window being resized asks for a few pictures of them, not hundreds.
  return { radius: Math.round(wanted * 4) / 4, strength };
}

type Shape = "disc" | "ring" | "cross" | "hollowCross";

/** A white shape of this radius to be tinted: a disc, a ring 1.5 pixels thick within it, a cross or
 * the outline of one. From a 2D canvas, `resolution` (a whole number) pixels per pixel: PixiJS sends
 * it again by itself when the graphics context is lost and comes back. */
function shapeTexture(radius: number, shape: Shape, resolution: number): Texture {
  const side = Math.ceil(radius) * 2 + 2;
  const canvas = document.createElement("canvas");
  canvas.width = side * resolution;
  canvas.height = canvas.width;
  const pen = canvas.getContext("2d");
  if (pen) {
    pen.scale(resolution, resolution);
    pen.fillStyle = pen.strokeStyle = "#fff";
    pen.beginPath();
    if (shape === "disc" || shape === "ring") {
      pen.arc(side / 2, side / 2, shape === "ring" ? radius - 0.75 : radius, 0, 2 * Math.PI);
      pen.lineWidth = 1.5;
      if (shape === "ring") pen.stroke();
      else pen.fill();
    } else {
      const thick = Math.max(1.75, radius * 0.4);
      const near = side / 2 - radius * 0.72;
      const far = side - near;
      pen.moveTo(near, near);
      pen.lineTo(far, far);
      pen.moveTo(far, near);
      pen.lineTo(near, far);
      pen.lineWidth = shape === "cross" ? thick : thick + 1.5;
      pen.stroke();
      if (shape === "hollowCross") {
        // Its inside is taken away: the radar shows through.
        pen.globalCompositeOperation = "destination-out";
        pen.lineWidth = thick - 0.5;
        pen.stroke();
      }
    }
  }
  return new Texture({ source: new CanvasSource({ resource: canvas, resolution }) });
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

/** The shapes drawn so far by radius. All kept until the end: PixiJS may still hold the last ones. */
class Shapes {
  private readonly made = new Map<string, Texture>();

  get(shape: Shape, radius: number, resolution: number): Texture {
    const key = `${shape} ${radius} ${resolution}`;
    let texture = this.made.get(key);
    if (!texture) {
      texture = shapeTexture(radius, shape, resolution);
      this.made.set(key, texture);
    }
    return texture;
  }

  destroy() {
    for (const texture of this.made.values()) texture.destroy(true);
  }
}

/** Some rounds: their ways, then the dots over them. */
class Crowd {
  private readonly ways = new Layer(Texture.WHITE);
  // An edge of the background's colour, under all of ours: over them, the edges of a crowd would
  // hide its colour.
  private readonly edges = new Layer(Texture.WHITE);
  private readonly theirs = new Layer(Texture.WHITE);
  private readonly ours = new Layer(Texture.WHITE);
  readonly views = [this.ways, this.edges, this.theirs, this.ours].map((layer) => layer.view);

  constructor(private readonly shapes: Shapes) {}

  draw(
    spots: readonly Spot[],
    look: {
      colors: SceneColors;
      level: Level;
      /** Pixels of the canvas per pixel of the radar, and of the screen per pixel of the canvas. */
      scale: number;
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
    const { colors, level, scale, radius } = look;
    // Whole: PixiJS works the picture's size out again from it, and clears one that is a hair off.
    const sharp = Math.ceil(look.resolution) * 2;
    this.edges.setTexture(this.shapes.get("disc", radius, sharp));
    this.ours.setTexture(this.shapes.get("disc", radius, sharp));
    this.theirs.setTexture(this.shapes.get("ring", radius, sharp));
    const of = (alpha: number) => ({
      CT: packed(colors.ct, alpha * look.all),
      T: packed(colors.t, alpha * look.all),
    });
    const ages = FADE.map((strength) => of(Math.min(1, strength * look.ways)));
    const full = of(look.strength);
    const hollow = of(1);
    const edge = packed(colors.card, look.all);
    for (const spot of spots) {
      for (let i = spot.trail.length - 1; i > 0; i--) {
        const to = spot.trail[i];
        const from = spot.trail[i - 1];
        if (!to || !from || !onLevel(to, level) || !onLevel(from, level)) continue;
        const color = ages[Math.min(TRAIL_SECONDS - 1, Math.floor(to.age))]?.[spot.side];
        const dx = (to.x - from.x) * scale;
        const dy = (to.y - from.y) * scale;
        // Someone who holds an angle leaves no way.
        if (color === undefined || (dx === 0 && dy === 0)) continue;
        const x = ((to.x + from.x) / 2) * scale;
        const y = ((to.y + from.y) / 2) * scale;
        this.ways.add(x, y, color, Math.hypot(dx, dy), look.line, Math.atan2(dy, dx));
      }
      if (!onLevel(spot, level)) continue;
      const x = spot.x * scale;
      const y = spot.y * scale;
      if (spot.ours) {
        const wider = (radius + 1) / radius;
        this.edges.add(x, y, edge, wider, wider);
        this.ours.add(x, y, full[spot.side]);
      } else this.theirs.add(x, y, hollow[spot.side]);
    }
    for (const layer of [this.ways, this.edges, this.theirs, this.ours]) layer.finish();
  }
}

/** How the kills and the grenades are drawn: the more of them, the clearer. Smokes thrown at the
 * same place add up: each one is pale, so that the radar still shows under twenty of them. */
function markLook(marks: number): { strength: number; area: number; way: number } {
  if (marks <= 60) return { strength: 0.9, area: 0.1, way: 0.4 };
  if (marks <= 200) return { strength: 0.8, area: 0.05, way: 0.22 };
  return { strength: 0.7, area: 0.03, way: 0.12 };
}

/** Kills (a disc where one of a side kills, a cross where one dies) or grenades (their flight, a
 * small dot at the throw, one where they go off, a smoke and a fire at their real size). */
class Traces {
  private readonly areas = new Layer(Texture.WHITE);
  private readonly rims = new Layer(Texture.WHITE);
  private readonly ways = new Layer(Texture.WHITE);
  private readonly edges = new Layer(Texture.WHITE);
  private readonly rings = new Layer(Texture.WHITE);
  private readonly discs = new Layer(Texture.WHITE);
  private readonly crossEdges = new Layer(Texture.WHITE);
  private readonly hollows = new Layer(Texture.WHITE);
  private readonly crosses = new Layer(Texture.WHITE);
  private readonly layers = [
    this.areas,
    this.rims,
    this.ways,
    this.edges,
    this.rings,
    this.discs,
    this.crossEdges,
    this.hollows,
    this.crosses,
  ];
  readonly views = this.layers.map((layer) => layer.view);

  constructor(private readonly shapes: Shapes) {}

  draw(
    marks: readonly Mark[],
    look: {
      colors: SceneColors;
      events: Events | null;
      unit: number | null;
      level: Level;
      scale: number;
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
    const { colors, events, unit, level, scale } = look;
    const sharp = Math.ceil(look.resolution) * 2;
    const real = events === "smoke" ? SMOKE_RADIUS : events === "fire" ? FIRE_RADIUS : 0;
    const wide = unit ? (real / unit) * scale : 0;
    // Where a smoke lands is the middle of its circle: a smaller dot is enough.
    const dot = wide > 0 ? Math.max(2.5, look.radius - 1) : look.radius;
    // A cross has less ink than a disc: it is larger.
    const cross = look.radius + 1.5;
    this.edges.setTexture(this.shapes.get("disc", dot, sharp));
    this.discs.setTexture(this.shapes.get("disc", dot, sharp));
    this.rings.setTexture(this.shapes.get("ring", dot, sharp));
    this.crossEdges.setTexture(this.shapes.get("cross", cross + 1, sharp));
    this.crosses.setTexture(this.shapes.get("cross", cross, sharp));
    this.hollows.setTexture(this.shapes.get("hollowCross", cross, sharp));
    const drawn = Math.max(1, Math.round(wide));
    this.areas.setTexture(this.shapes.get("disc", drawn, sharp));
    this.rims.setTexture(this.shapes.get("ring", drawn, sharp));
    const of = (alpha: number) => ({
      CT: packed(colors.ct, Math.min(1, alpha) * look.all),
      T: packed(colors.t, Math.min(1, alpha) * look.all),
    });
    const full = of(look.strength);
    const hollow = of(1);
    const area = of(look.area);
    const rim = of(look.area * 3);
    const way = of(look.way);
    const edge = packed(colors.card, look.all);
    // A kill has two marks, and one line.
    const lined = new Set<string>();
    for (const mark of marks) {
      const { side, ours } = mark;
      if (look.way > 0 && !lined.has(mark.event)) {
        lined.add(mark.event);
        for (let i = 1; i < mark.way.length; i++) {
          const from = mark.way[i - 1];
          const to = mark.way[i];
          // It leads from one level to the other: drawn on both.
          if (!from || !to || !(onLevel(from, level) || onLevel(to, level))) continue;
          const dx = (to.x - from.x) * scale;
          const dy = (to.y - from.y) * scale;
          if (dx === 0 && dy === 0) continue;
          const x = ((to.x + from.x) / 2) * scale;
          const y = ((to.y + from.y) / 2) * scale;
          this.ways.add(x, y, way[side], Math.hypot(dx, dy), look.line, Math.atan2(dy, dx));
        }
      }
      const thrown = mark.shape === "landing" ? mark.way[0] : undefined;
      if (thrown && onLevel(thrown, level)) {
        this.discs.add(thrown.x * scale, thrown.y * scale, full[side], 0.5, 0.5);
      }
      if (!onLevel(mark, level)) continue;
      const x = mark.x * scale;
      const y = mark.y * scale;
      if (mark.shape === "death") {
        if (ours) {
          this.crossEdges.add(x, y, edge);
          this.crosses.add(x, y, full[side]);
        } else this.hollows.add(x, y, hollow[side]);
        continue;
      }
      if (wide > 0) {
        const size = wide / drawn;
        if (ours) this.areas.add(x, y, area[side], size, size);
        this.rims.add(x, y, rim[side], size, size);
      }
      if (ours) {
        const wider = (dot + 1) / dot;
        this.edges.add(x, y, edge, wider, wider);
        this.discs.add(x, y, full[side]);
      } else this.rings.add(x, y, hollow[side]);
    }
    for (const layer of this.layers) layer.finish();
  }
}

/** Draws rounds over a map's radar in `host`, a square `size` pixels wide. Rejects when WebGL is
 * not available. */
export async function createOverlayScene(
  host: HTMLElement,
  map: string,
  size: number,
  initial: SceneColors,
): Promise<OverlayScene> {
  const app = await createCanvas(host, size);
  const radar = await createRadar(map, TWO_LEVELS.has(map));
  const shapes = new Shapes();
  const crowd = new Crowd(shapes);
  // The chosen round, over all the others.
  const front = new Crowd(shapes);
  // The same for the kills and the grenades, then the one chosen in its round.
  const traces = new Traces(shapes);
  const frontTraces = new Traces(shapes);
  const single = new Traces(shapes);
  app.stage.addChild(
    radar.view,
    ...[crowd, front, traces, frontTraces, single].flatMap((drawn) => drawn.views),
  );
  let colors = initial;
  let width = size;

  return {
    draw({ spots, marks, events, event, unit, level, chosen, rounds }) {
      const scale = width / 1024;
      const { resolution } = app.renderer;
      radar.show({ scale, level, tint: colors.radar });
      const { radius, strength } = dotLook(rounds, width);
      const same = { colors, level, scale, resolution };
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
      width = next;
      app.renderer.resize(next, next);
    },
    setColors(next) {
      colors = next;
    },
    destroy() {
      app.destroy({ removeView: true }, { children: true });
      shapes.destroy();
    },
    canvas: app.canvas,
  };
}
