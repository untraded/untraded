// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Where a map's radar stands in the picture it is drawn in. A radar is a square of 1024 pixels
// that its map rarely fills: the picture is fit on the map itself. Everything drawn over it, and a
// click on it, go through the same `Fit`. Pure.

/** In pixels of the 1024-pixel radar. */
export type Bounds = readonly [left: number, top: number, right: number, bottom: number];

/** What each radar (`public/radars`) holds, both levels together where there are two, so that
 * nothing moves from one to the other. A test reads them again from the files. */
export const RADAR_BOUNDS: Readonly<Record<string, Bounds>> = {
  de_ancient: [131, 78, 870, 939],
  de_anubis: [157, 30, 881, 983],
  de_cache: [31, 170, 965, 868],
  de_dust2: [62, 28, 969, 1000],
  de_inferno: [73, 73, 970, 946],
  de_mirage: [115, 165, 937, 863],
  de_nuke: [66, 279, 993, 767],
  de_overpass: [168, 21, 932, 1015],
  de_train: [32, 74, 1005, 949],
  de_vertigo: [129, 161, 816, 840],
};

const WHOLE: Bounds = [0, 0, 1024, 1024];

/** Kept free around the map, in pixels of the screen: a dot at its edge, its ring, its health. */
export const EDGE = 16;

/** In pixels of the screen. */
export type Size = readonly [width: number, height: number];

/** What a box holds; before it is laid out, a size to start from. */
export const sizeOf = (box: HTMLElement): Size => [box.clientWidth || 600, box.clientHeight || 600];

/** From a pixel of the radar to one of the picture: `x * scale + left`, `y * scale + top`. */
export interface Fit {
  scale: number;
  left: number;
  top: number;
}

/** Where the map is on its radar. */
export const boundsOf = (map: string | null): Bounds => (map && RADAR_BOUNDS[map]) || WHOLE;

/** The map as large as the picture allows, in its middle. `null`: the whole square. */
export function fitRadar(map: string | null, wide: number, tall: number): Fit {
  const [left, top, right, bottom] = boundsOf(map);
  const room = (side: number) => Math.max(1, side - 2 * EDGE);
  const scale = Math.min(room(wide) / (right - left), room(tall) / (bottom - top));
  return {
    scale,
    left: (wide - (left + right) * scale) / 2,
    top: (tall - (top + bottom) * scale) / 2,
  };
}

/** The least kept between the edge of the picture and the middle of a mark: the largest of them, a
 * terrorist's death in the round chosen, is whole there. */
export const INSIDE = 13;

/** Where a pixel of the radar is drawn in the picture. A grenade may go off outside the map (over a
 * roof, a wall): past the edge of the picture, it is drawn at the edge rather than not at all. */
export function drawnAt({ scale, left, top }: Fit, [wide, tall]: Size) {
  const within = (at: number, side: number) => Math.max(INSIDE, Math.min(side - INSIDE, at));
  return {
    x: (x: number) => within(x * scale + left, wide),
    y: (y: number) => within(y * scale + top, tall),
  };
}

/** How wide a map is for its height, for the place kept for it. */
export function radarRatio(map: string | null): number {
  const [left, top, right, bottom] = boundsOf(map);
  return (right - left) / (bottom - top);
}
