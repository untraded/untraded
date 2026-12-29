// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The scale model of a map as triangles: the slabs of `public/relief/<map>.json`, four terraces
// stacked one on the other, then the solids in one piece, each with its top and its side walls.
// Units are radar pixels; heights are ours: the terraces are ranks, never metres. Pure.
import { type Level, RADAR_MAPS, TWO_LEVELS } from "@/lib/replay";

export interface ModelData {
  map: string;
  /** x0, y0, x1, y1 in the radar's frame: the same for both storeys of a map. */
  box: [number, number, number, number];
  /** Rings: delta-coded points in eighths of a pixel. Tops: delta-coded triangle indices. */
  slabs: { rings: number[][]; tops: number[] }[];
}

/** The top of the table, of the four terraces, and of the walls' cut. */
export const HEIGHTS = [0, 5, 9.5, 14, 18.5, 27] as const;
/** The shade of a slab: 1 to 4 for the terraces, 5 for the solids. */
export const WALL = 5;

/** The storeys a map's model has, the upper one first; none for a map without a model. The upper
 * storey is the whole building; the lower one, the building with the upper storey taken off. */
export function modelStoreys(map: string | null | undefined): Level[] {
  if (!map || !RADAR_MAPS.has(map)) return [];
  return TWO_LEVELS.has(map) ? ["upper", "lower"] : ["upper"];
}

export function modelSrc(map: string, storey: Level): string {
  return `/relief/${map}${storey === "lower" ? "_lower" : ""}.json`;
}

/** A picture of the bare model (`components/relief/bake`), for the first paint. */
export function stillSrc(map: string, tone: "dark" | "light"): string {
  return `/relief/stills/${map}-${tone}.webp`;
}

export interface ModelMesh {
  /** Position, normal, slab (1 to 5). */
  data: Float32Array<ArrayBuffer>;
  index: Uint32Array<ArrayBuffer>;
  /** How many of the first indices are the terraces' tops: the floor. */
  floor: number;
}

/** The outlines of each slab around the model's centre, x then y, one ring after the other. */
export function outlinesOf(model: ModelData): number[][][] {
  const cx = (model.box[0] + model.box[2]) / 2;
  const cy = (model.box[1] + model.box[3]) / 2;
  return model.slabs.map(({ rings }) =>
    rings.map((ring) => {
      const points: number[] = [];
      let x = 0;
      let y = 0;
      for (let i = 0; i < ring.length; i += 2) {
        x += ring[i] ?? 0;
        y += ring[i + 1] ?? 0;
        points.push(x / 8 - cx, y / 8 - cy);
      }
      return points;
    }),
  );
}

export function modelMesh(model: ModelData): ModelMesh {
  const slabs = outlinesOf(model).map((outlines, k) => ({
    outlines,
    tops: model.slabs[k]?.tops ?? [],
  }));
  const data: number[] = [];
  const index: number[] = [];
  let floor = 0;
  slabs.forEach(({ tops, outlines }, k) => {
    const layer = k + 1;
    const base = data.length / 7;
    for (const p of outlines) {
      for (let i = 0; i < p.length; i += 2) {
        data.push(p[i] ?? 0, HEIGHTS[layer] ?? 0, p[i + 1] ?? 0, 0, 1, 0, layer);
      }
    }
    let at = 0;
    for (const step of tops) {
      at += step;
      index.push(base + at);
    }
    if (layer < WALL) floor = index.length;
  });
  slabs.forEach(({ outlines }, k) => {
    const layer = k + 1;
    const top = HEIGHTS[layer] ?? 0;
    const under = layer === WALL ? 0 : (HEIGHTS[k] ?? 0);
    for (const p of outlines) {
      for (let i = 0; i < p.length; i += 2) {
        const j = (i + 2) % p.length;
        const [xa, ya, xb, yb] = [p[i] ?? 0, p[i + 1] ?? 0, p[j] ?? 0, p[j + 1] ?? 0];
        const length = Math.hypot(xb - xa, yb - ya) || 1;
        const nx = (yb - ya) / length;
        const ny = (xa - xb) / length;
        const first = data.length / 7;
        data.push(xa, under, ya, -nx, 0, -ny, layer, xb, under, yb, -nx, 0, -ny, layer);
        data.push(xb, top, yb, -nx, 0, -ny, layer, xa, top, ya, -nx, 0, -ny, layer);
        index.push(first, first + 1, first + 2, first, first + 2, first + 3);
      }
    }
  });
  return { data: new Float32Array(data), index: new Uint32Array(index), floor };
}

/** Radar pixels between two readings of the floor. */
const CELL = 2;

const floors = new WeakMap<ModelData, ReturnType<typeof floorOf>>();

/** The floor of a model, read once: the sketch and the engine stand their pieces on the same. */
export function floorFor(model: ModelData, shape?: ModelMesh): ReturnType<typeof floorOf> {
  const known = floors.get(model);
  if (known) return known;
  const [x0, y0, x1, y1] = model.box;
  const floor = floorOf(shape ?? modelMesh(model), [x1 - x0, y1 - y0]);
  floors.set(model, floor);
  return floor;
}

/**
 * The floor's height anywhere on the model, around its centre: what the pieces stand on. Read on a
 * grid smoothed over a step, so that a piece climbs a terrace instead of jumping on it. Off the
 * walkable area (a player on a ledge the mesh leaves out), the lowest terrace.
 */
export function floorOf(
  { data, index, floor }: ModelMesh,
  size: [number, number],
): (x: number, z: number) => number {
  const w = Math.ceil(size[0] / CELL) + 2;
  const h = Math.ceil(size[1] / CELL) + 2;
  const raw = new Float32Array(w * h);
  const at = (i: number): [number, number, number] => {
    const v = (index[i] ?? 0) * 7;
    return [
      ((data[v] ?? 0) + size[0] / 2) / CELL,
      ((data[v + 2] ?? 0) + size[1] / 2) / CELL,
      data[v + 1] ?? 0,
    ];
  };
  // The tops come from the lowest terrace up: the last one written is the highest.
  for (let i = 0; i < floor; i += 3) fillTriangle(raw, w, h, at(i), at(i + 1), at(i + 2));
  const known = raw.map((v) => (v > 0 ? 1 : 0));
  const sum = blur(raw, w, h);
  const count = blur(known, w, h);
  const low = HEIGHTS[1];
  const grid = sum.map((v, i) => ((count[i] ?? 0) > 0 ? v / (count[i] ?? 1) : low));
  return (x, z) => {
    const gx = Math.min(w - 1.001, Math.max(0, (x + size[0] / 2) / CELL));
    const gy = Math.min(h - 1.001, Math.max(0, (z + size[1] / 2) / CELL));
    const [i, j] = [Math.floor(gx), Math.floor(gy)];
    const [fx, fy] = [gx - i, gy - j];
    const k = j * w + i;
    const upper = (grid[k] ?? low) * (1 - fx) + (grid[k + 1] ?? low) * fx;
    const lower = (grid[k + w] ?? low) * (1 - fx) + (grid[k + w + 1] ?? low) * fx;
    return upper * (1 - fy) + lower * fy;
  };
}

type Corner = [x: number, y: number, value: number];

/** Writes a flat triangle's value in every cell whose corner it covers. */
function fillTriangle(out: Float32Array, w: number, h: number, a: Corner, b: Corner, c: Corner) {
  const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  if (area === 0) return;
  const y0 = Math.max(0, Math.ceil(Math.min(a[1], b[1], c[1])));
  const y1 = Math.min(h - 1, Math.floor(Math.max(a[1], b[1], c[1])));
  for (let y = y0; y <= y1; y++) {
    let from = Number.POSITIVE_INFINITY;
    let to = Number.NEGATIVE_INFINITY;
    for (const [p, q] of [
      [a, b],
      [b, c],
      [c, a],
    ] as const) {
      if ((p[1] > y && q[1] > y) || (p[1] < y && q[1] < y)) continue;
      if (p[1] === q[1]) {
        from = Math.min(from, p[0], q[0]);
        to = Math.max(to, p[0], q[0]);
        continue;
      }
      const x = p[0] + ((y - p[1]) / (q[1] - p[1])) * (q[0] - p[0]);
      from = Math.min(from, x);
      to = Math.max(to, x);
    }
    const [x0, x1] = [Math.max(0, Math.ceil(from)), Math.min(w - 1, Math.floor(to))];
    if (x1 >= x0) out.fill(a[2], y * w + x0, y * w + x1 + 1);
  }
}

/** A box blur over 5 cells each way (sums: the caller divides by the known cells). */
function blur(values: Float32Array, w: number, h: number): Float32Array {
  const pass = (from: Float32Array, step: number, length: number, lines: number, next: number) => {
    const out = new Float32Array(from.length);
    for (let line = 0; line < lines; line++) {
      const base = line * next;
      let sum = 0;
      for (let i = -2; i < length; i++) {
        if (i + 2 < length) sum += from[base + (i + 2) * step] ?? 0;
        if (i - 3 >= 0) sum -= from[base + (i - 3) * step] ?? 0;
        if (i >= 0) out[base + i * step] = sum;
      }
    }
    return out;
  };
  return pass(pass(values, 1, w, h, w), w, h, w, 1);
}
