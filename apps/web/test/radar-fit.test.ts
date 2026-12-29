// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { reachOf } from "../src/components/teams/overlay-form";
import { drawnAt, EDGE, fitRadar, INSIDE, RADAR_BOUNDS, radarRatio } from "../src/lib/radar-fit";
import { RADAR_MAPS, radarSrc, TWO_LEVELS } from "../src/lib/replay";

/** Every point of a radar's drawing. */
function pointsOf(map: string, level: "upper" | "lower"): [number, number][] {
  const svg = readFileSync(new URL(`../public${radarSrc(map, level)}`, import.meta.url), "utf8");
  return [...svg.matchAll(/ d="([^"]*)"/g)].flatMap(([, d = ""]) =>
    [...d.matchAll(/(-?[\d.]+)[, ](-?[\d.]+)/g)].map(([, x, y]): [number, number] => [
      Number(x),
      Number(y),
    ]),
  );
}

describe("radar bounds", () => {
  it.each([...RADAR_MAPS])("%s: the edges of what is drawn, both levels together", (map) => {
    const points = [
      ...pointsOf(map, "upper"),
      ...(TWO_LEVELS.has(map) ? pointsOf(map, "lower") : []),
    ];
    const edge = (axis: 0 | 1, pick: (a: number, b: number) => number) =>
      points.map((p) => p[axis]).reduce((a, b) => pick(a, b));
    expect(RADAR_BOUNDS[map]).toEqual([
      Math.floor(edge(0, Math.min)),
      Math.floor(edge(1, Math.min)),
      Math.ceil(edge(0, Math.max)),
      Math.ceil(edge(1, Math.max)),
    ]);
  });
});

describe("radar fit", () => {
  const sizes = [
    [702, 724],
    [375, 319],
    [320, 200],
  ] as const;

  it("shows the whole map, as large as the picture allows, in its middle", () => {
    for (const [map, [left, top, right, bottom]] of Object.entries(RADAR_BOUNDS)) {
      for (const [wide, tall] of sizes) {
        const fit = fitRadar(map, wide, tall);
        const x = [left * fit.scale + fit.left, wide - (right * fit.scale + fit.left)];
        const y = [top * fit.scale + fit.top, tall - (bottom * fit.scale + fit.top)];
        expect(x[0]).toBeCloseTo(x[1] ?? 0);
        expect(y[0]).toBeCloseTo(y[1] ?? 0);
        expect(Math.min(x[0] ?? 0, y[0] ?? 0)).toBeCloseTo(EDGE);
      }
    }
  });

  it("draws what is on the map at its place, at every size", () => {
    for (const [map, [left, top, right, bottom]] of Object.entries(RADAR_BOUNDS)) {
      for (const [wide, tall] of sizes) {
        const fit = fitRadar(map, wide, tall);
        const at = drawnAt(fit, [wide, tall]);
        for (const x of [left, 500, right]) expect(at.x(x)).toBeCloseTo(x * fit.scale + fit.left);
        for (const y of [top, 500, bottom]) expect(at.y(y)).toBeCloseTo(y * fit.scale + fit.top);
      }
    }
  });

  it("keeps in the picture a smoke that goes off outside the map", () => {
    // One of the `faceit-bots` fixture's, in round 21, by the terrorists: past the right edge.
    const smoke = { x: 1016.15, y: 388.93 };
    expect(smoke.x).toBeGreaterThan(RADAR_BOUNDS.de_dust2?.[2] ?? 0);
    for (const wide of [375, 470]) {
      const size = [wide, Math.round(wide / radarRatio("de_dust2"))] as const;
      const fit = fitRadar("de_dust2", ...size);
      expect(smoke.x * fit.scale + fit.left).toBeGreaterThan(wide);
      const at = drawnAt(fit, size);
      expect(at.x(smoke.x)).toBe(wide - INSIDE);
      expect(at.y(smoke.y)).toBeCloseTo(smoke.y * fit.scale + fit.top);
    }
    // Where there is room beside the map, at its own place.
    const size = [900, 600] as const;
    const fit = fitRadar("de_dust2", ...size);
    expect(drawnAt(fit, size).x(smoke.x)).toBeCloseTo(smoke.x * fit.scale + fit.left);
  });

  it("keeps what is past any edge whole in the picture", () => {
    const at = drawnAt(fitRadar("de_dust2", 375, 402), [375, 402]);
    expect([at.x(-900), at.x(3000), at.y(-900), at.y(3000)]).toEqual([13, 362, 13, 389]);
    // The largest mark: a terrorist's death, in the round chosen, on a radar of few rounds.
    expect(INSIDE).toBeGreaterThanOrEqual(reachOf("T", 5 + 3 + 2));
    expect(INSIDE).toBeLessThan(EDGE);
  });

  it("falls back on the whole square without a radar", () => {
    expect(radarRatio(null)).toBe(1);
    expect(radarRatio("de_unknown")).toBe(1);
    expect(radarRatio("de_nuke")).toBeGreaterThan(1.8);
    expect(fitRadar(null, 1056, 1056)).toEqual({ scale: 1, left: 16, top: 16 });
  });
});
