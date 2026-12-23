// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// What the 2D viewer and a team's overlay of rounds draw on: the canvas, and the map's radar under
// everything. PixiJS comes with it: only ever imported from a scene, itself imported lazily.

import { Application, Assets, Container, Sprite, type Texture } from "pixi.js";
import { type Level, RADAR_MAPS, radarSrc, TWO_LEVELS } from "@/lib/replay";

const LEVELS: readonly Level[] = ["upper", "lower"];

/** A square canvas in `host`, `size` pixels wide, drawn on demand only (no ticker). Rejects when
 * WebGL is not available. */
export async function createCanvas(host: HTMLElement, size: number): Promise<Application> {
  const app = new Application();
  await app.init({
    width: size,
    height: size,
    backgroundAlpha: 0,
    antialias: true,
    autoDensity: true,
    resolution: window.devicePixelRatio || 1,
    preference: "webgl",
  });
  app.ticker.stop();
  app.canvas.setAttribute("aria-hidden", "true");
  app.canvas.style.display = "block";
  app.canvas.style.width = "100%";
  app.canvas.style.height = "100%";
  host.appendChild(app.canvas);
  return app;
}

export interface Radar {
  view: Container;
  /** `scale`: pixels of the canvas per pixel of the 1024-pixel radar. */
  show: (state: { scale: number; level: Level; tint: string }) => void;
}

/** A map's radars: ours, white shapes tinted to the theme, one per level when it has `two`.
 * Nothing to see without a map, or for one without a radar. */
export async function createRadar(map: string | null, two: boolean): Promise<Radar> {
  const radars: Partial<Record<Level, Sprite>> = {};
  if (map !== null && RADAR_MAPS.has(map)) {
    const load = async (level: Level) => {
      try {
        const texture: Texture = await Assets.load({
          src: radarSrc(map, level),
          data: { resolution: 2 },
        });
        const sprite = new Sprite(texture);
        sprite.width = 1024;
        sprite.height = 1024;
        radars[level] = sprite;
      } catch {
        // No radar: what is over it is drawn on the plain background.
      }
    };
    await Promise.all([load("upper"), ...(two && TWO_LEVELS.has(map) ? [load("lower")] : [])]);
  }
  const view = new Container();
  for (const sprite of Object.values(radars)) if (sprite) view.addChild(sprite);
  return {
    view,
    show({ scale, level, tint }) {
      view.scale.set(scale);
      for (const key of LEVELS) {
        const sprite = radars[key];
        if (!sprite) continue;
        // Only the level shown: when its radar is missing, no radar rather than the other level's.
        sprite.visible = !two || key === level;
        sprite.tint = tint;
      }
    },
  };
}
