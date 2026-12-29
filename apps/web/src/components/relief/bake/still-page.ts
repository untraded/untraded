// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Runs in the browser `stills.mjs` opens: draws a map's bare model with the engine, returned as
// WebP.
import { pose } from "@/lib/relief/camera";
import { type ModelData, modelSrc } from "@/lib/relief/model";
import { paletteOf } from "@/lib/relief/palette";
import { Relief } from "../engine";

export interface Order {
  map: string;
  tone: "dark" | "light";
  width: number;
  height: number;
}

async function still({ map, tone, width, height }: Order): Promise<string> {
  const upper = (await (await fetch(modelSrc(map, "upper"))).json()) as ModelData;
  const canvas = document.createElement("canvas");
  canvas.style.cssText = `position:fixed;left:0;top:0;width:${width}px;height:${height}px`;
  document.body.append(canvas);
  const gl = Relief.context(canvas, { anyway: true });
  if (!gl) throw new Error("no WebGL2");
  const [x0, y0, x1, y1] = upper.box;
  // The whole map, as the stage's own view of it.
  const shot = pose({
    x: (x0 + x1) / 2,
    y: (y0 + y1) / 2,
    yaw: -24,
    pitch: 44,
    wide: (x1 - x0) * 1.06,
    tall: (y1 - y0) * 1.06,
    pool: 460,
  });
  const first = { palette: paletteOf(map, tone), storey: "upper" as const, pose: shot };
  const relief = await Relief.create(canvas, gl, { upper }, first);
  if (!relief) throw new Error("context lost");
  relief.grain = 0;
  relief.draw();
  const url = canvas.toDataURL("image/webp", 0.6);
  relief.destroy();
  canvas.remove();
  return url;
}

Object.assign(window, { still });
