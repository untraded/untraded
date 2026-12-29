// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// What a team's overlay of rounds draws on: the canvas, and the map's radar under
// everything. PixiJS comes with it: only ever imported from its scene, itself imported lazily.

import { Application, Assets, Color, Container, Sprite, type Texture } from "pixi.js";
import type { Fit, Size } from "@/lib/radar-fit";
import { type Level, RADAR_MAPS, radarSrc, TWO_LEVELS } from "@/lib/replay";

const LEVELS: readonly Level[] = ["upper", "lower"];

/** A canvas over `host` (a positioned box), as large as it, drawn on demand only (no ticker). Rejects
 * when WebGL is not available. */
export async function createCanvas(host: HTMLElement, [width, height]: Size): Promise<Application> {
  const app = new Application();
  await app.init({
    width,
    height,
    backgroundAlpha: 0,
    antialias: true,
    autoDensity: true,
    resolution: window.devicePixelRatio || 1,
    preference: "webgl",
  });
  app.ticker.stop();
  app.canvas.setAttribute("aria-hidden", "true");
  // Out of the flow: the one before may still be in `host` while this one is made, and would hold it a
  // whole picture lower until it goes.
  app.canvas.style.position = "absolute";
  app.canvas.style.inset = "0";
  app.canvas.style.width = "100%";
  app.canvas.style.height = "100%";
  host.appendChild(app.canvas);
  return app;
}

export interface Radar {
  view: Container;
  show: (state: { fit: Fit; level: Level; tint: string }) => void;
}

/** Whether a tint is dark ink, on a pale ground. */
function isInk(tint: string): boolean {
  const [r = 1, g = 1, b = 1] = new Color(tint).toArray();
  return 0.3 * r + 0.6 * g + 0.1 * b < 0.5;
}

/** A map's radars: ours, white shapes tinted to the theme, one per level when it has `two`.
 * The shapes are faint, for light over a dark ground: dark ink on a pale one is laid twice.
 * Nothing to see without a map, or for one without a radar. */
export async function createRadar(map: string | null, two: boolean): Promise<Radar> {
  const radars: Partial<Record<Level, { view: Container; sheets: Sprite[] }>> = {};
  if (map !== null && RADAR_MAPS.has(map)) {
    const load = async (level: Level) => {
      try {
        const texture: Texture = await Assets.load({
          src: radarSrc(map, level),
          data: { resolution: 2 },
        });
        const sheets = [new Sprite(texture), new Sprite(texture)];
        for (const sheet of sheets) sheet.setSize(1024);
        const view = new Container();
        view.addChild(...sheets);
        radars[level] = { view, sheets };
      } catch {
        // No radar: what is over it is drawn on the plain background.
      }
    };
    await Promise.all([load("upper"), ...(two && TWO_LEVELS.has(map) ? [load("lower")] : [])]);
  }
  const view = new Container();
  for (const radar of Object.values(radars)) if (radar) view.addChild(radar.view);
  let tinted: string | null = null;
  return {
    view,
    show({ fit, level, tint }) {
      view.scale.set(fit.scale);
      view.position.set(fit.left, fit.top);
      for (const key of LEVELS) {
        const radar = radars[key];
        if (!radar) continue;
        // Only the level shown: when its radar is missing, no radar rather than the other level's.
        radar.view.visible = !two || key === level;
        if (tint === tinted) continue;
        for (const sheet of radar.sheets) sheet.tint = tint;
        const [, second] = radar.sheets;
        if (second) second.visible = isInk(tint);
      }
      tinted = tint;
    },
  };
}
