// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Many rounds at one instant on a map's radar, with PixiJS: a dot per player alive, ours full and
// theirs hollow, and the last seconds of their way, fading. Only ever imported lazily.
//
// A hundred rounds are a thousand players and five thousand pieces of way, all moving at each frame.
// Drawn as shapes (`Graphics`) they would be cut into triangles again each time, which a phone does
// not keep up with: they are particles, small pictures only moved, turned and tinted.

import { CanvasSource, Particle, ParticleContainer, Texture } from "pixi.js";
import type { SceneColors } from "@/components/replay/colors";
import { createCanvas, createRadar } from "@/components/replay/radar-layer";
import { type Level, TWO_LEVELS } from "@/lib/replay";
import { onLevel, type Spot, TRAIL_SECONDS } from "@/lib/team-overlay";

export interface OverlayFrame {
  /** Everyone at the instant shown, on both levels: only `level` is drawn. */
  spots: readonly Spot[];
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

/** A white disc of this radius, or a ring 1.5 pixels thick within it, to be tinted. From a 2D
 * canvas, `resolution` (a whole number) pixels per pixel: PixiJS sends it again by itself when the graphics context is lost and comes back. */
function dotTexture(radius: number, ring: boolean, resolution: number): Texture {
  const side = Math.ceil(radius) * 2 + 2;
  const canvas = document.createElement("canvas");
  canvas.width = side * resolution;
  canvas.height = canvas.width;
  const pen = canvas.getContext("2d");
  if (pen) {
    pen.scale(resolution, resolution);
    pen.beginPath();
    pen.arc(side / 2, side / 2, ring ? radius - 0.75 : radius, 0, 2 * Math.PI);
    pen.lineWidth = 1.5;
    pen.fillStyle = pen.strokeStyle = "#fff";
    if (ring) pen.stroke();
    else pen.fill();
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

/** Some rounds: their ways, then the dots over them. */
class Crowd {
  private readonly ways = new Layer(Texture.WHITE);
  // An edge of the background's colour, under all of ours: over them, the edges of a crowd would
  // hide its colour.
  private readonly edges = new Layer(Texture.WHITE);
  private readonly theirs = new Layer(Texture.WHITE);
  private readonly ours = new Layer(Texture.WHITE);
  readonly views = [this.ways, this.edges, this.theirs, this.ours].map((layer) => layer.view);
  /** The dots' pictures by radius. All kept until the end: PixiJS may still hold the last ones. */
  private readonly pictures = new Map<number, { disc: Texture; ring: Texture }>();

  private shape(radius: number, resolution: number) {
    let made = this.pictures.get(radius);
    if (!made) {
      made = {
        disc: dotTexture(radius, false, resolution),
        ring: dotTexture(radius, true, resolution),
      };
      this.pictures.set(radius, made);
    }
    this.edges.setTexture(made.disc);
    this.ours.setTexture(made.disc);
    this.theirs.setTexture(made.ring);
  }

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
    this.shape(radius, Math.ceil(look.resolution) * 2);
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

  destroy() {
    for (const { disc, ring } of this.pictures.values()) {
      disc.destroy(true);
      ring.destroy(true);
    }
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
  const crowd = new Crowd();
  // The chosen round, over all the others.
  const front = new Crowd();
  app.stage.addChild(radar.view, ...crowd.views, ...front.views);
  let colors = initial;
  let width = size;

  return {
    draw({ spots, level, chosen, rounds }) {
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
      crowd.destroy();
      front.destroy();
    },
  };
}
