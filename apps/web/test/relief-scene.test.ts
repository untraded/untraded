// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RADAR_BOUNDS } from "../src/lib/radar-fit";
import { viewOf } from "../src/lib/relief/camera";
import { flatLens, flatMap, flatRound, viewBoxOf } from "../src/lib/relief/flat";
import { collide, follow, type Label, settle } from "../src/lib/relief/labels";
import {
  floorOf,
  HEIGHTS,
  type ModelData,
  modelMesh,
  modelSrc,
  modelStoreys,
  stillSrc,
} from "../src/lib/relief/model";
import { ANSWER, lineAt, walkTick } from "../src/lib/relief/pace";
import { isDay, paletteOf, parseColour, stageVars } from "../src/lib/relief/palette";
import { Rig } from "../src/lib/relief/rig";
import { momentOf, playersAt } from "../src/lib/relief/round";
import { castOf, FRAMING, shotsOf, WHOLE } from "../src/lib/relief/shots";
import { projectOf } from "../src/lib/relief/stand";
import { RADAR_MAPS } from "../src/lib/replay";
import { DEATH, kill, player, RATE, roundOf } from "./relief-fixture";

const file = (path: string) => new URL(`../public${path}`, import.meta.url);
const load = (path: string) => JSON.parse(readFileSync(file(path), "utf8")) as ModelData;

describe("relief models", () => {
  it("has a model and its pictures for every map we draw", () => {
    for (const map of RADAR_MAPS) {
      for (const storey of modelStoreys(map)) {
        const model = load(modelSrc(map, storey));
        expect(model.slabs).toHaveLength(5);
        expect(model.box).toEqual(load(modelSrc(map, "upper")).box);
      }
      expect(existsSync(file(stillSrc(map, "dark")))).toBe(true);
      expect(existsSync(file(stillSrc(map, "light")))).toBe(true);
    }
    expect(modelStoreys("de_nuke")).toEqual(["upper", "lower"]);
    expect(modelStoreys("de_unknown")).toEqual([]);
    expect(modelStoreys(null)).toEqual([]);
  });

  it("makes triangles that exist, and a floor on the terraces", () => {
    const model = load(modelSrc("de_vertigo", "lower"));
    const mesh = modelMesh(model);
    const vertices = mesh.data.length / 7;
    expect(mesh.index.every((i) => i < vertices)).toBe(true);
    const [x0, y0, x1, y1] = model.box;
    const floor = floorOf(mesh, [x1 - x0, y1 - y0]);
    const heights = Array.from({ length: 400 }, (_, i) => floor((i % 20) * 20 - 200, i - 200));
    expect(Math.min(...heights)).toBeGreaterThanOrEqual(HEIGHTS[1] - 0.01);
    expect(Math.max(...heights)).toBeLessThanOrEqual(HEIGHTS[4] + 0.01);
    expect(floor(9999, 9999)).toBeCloseTo(HEIGHTS[1]);
  });
});

describe("relief colours", () => {
  it("reads what browsers write", () => {
    expect(parseColour("rgb(255, 0, 51)")).toEqual([1, 0, 0.2]);
    expect(parseColour("#ff0033")).toEqual([1, 0, 0.2]);
    expect(parseColour("color(srgb 1 0 0.2)")).toEqual([1, 0, 0.2]);
    expect(parseColour("oklch(0.5 0.1 20)")).toBeNull();
  });

  it("takes all its colours from the map's climate, none from the page", () => {
    const vars = Object.entries(stageVars("de_mirage"));
    expect(vars.map(([name]) => name)).toContain("--rl-ct");
    for (const [, value] of vars) expect(value).toMatch(/^light-dark\(#\w{6}, #\w{6}\)$/);
    const read = (name: string) =>
      name === "--rl-ink" ? ([1, 0, 0] as [number, number, number]) : null;
    expect(paletteOf("de_mirage", "dark", read).ink).toEqual([1, 0, 0]);
    expect(isDay(paletteOf("de_mirage", "dark"))).toBe(false);
    expect(isDay(paletteOf("de_mirage", "light"))).toBe(true);
    expect(isDay(paletteOf("de_unknown", "light"))).toBe(true);
  });
});

describe("the round seen flat", () => {
  it("holds the whole map, as large as the picture lets it be", () => {
    for (const [map, [left, top, right, bottom]] of Object.entries(RADAR_BOUNDS)) {
      const shot = shotsOf(roundOf(), [left, top, right, bottom]).of(
        "flat",
        roundOf().moment,
        0,
        true,
      );
      for (const size of [
        [343, 240],
        [288, 240],
        [640, 700],
      ] as [number, number][]) {
        const [x, y, wide, high] = viewBoxOf(shot, size);
        expect(x, map).toBeLessThanOrEqual(left);
        expect(y, map).toBeLessThanOrEqual(top);
        expect(x + wide, map).toBeGreaterThanOrEqual(right);
        expect(y + high, map).toBeGreaterThanOrEqual(bottom);
        const taken = Math.max((right - left) / wide, (bottom - top) / high);
        expect(taken, map).toBeGreaterThan(0.6);
      }
    }
  });

  it("shows the player, the line and its distance at their death, as on the model", () => {
    const round = roundOf();
    const { shown } = round.moment;
    const drawn = flatRound(round, shown, playersAt(round, shown), "upper", flatLens(round, 1));
    // The empty square and the full one, and the line between them.
    expect(drawn.match(/<rect/g)?.length).toBeGreaterThanOrEqual(2);
    expect(lineAt(round, shown)).toMatchObject({ reach: 1 });
  });
});

describe("relief shots", () => {
  const round = roundOf();
  const shots = shotsOf(round, WHOLE);

  it("holds the death and the teammate in the picture, wide or narrow", () => {
    const shot = shots.of("moment", round.moment, round.moment.shown, false);
    const { death, frame } = round;
    if (!death?.mate) throw new Error("no mate");
    for (const aspect of [0.6, 0.8, 1.5, 2]) {
      const { matrix: m } = viewOf(shot, aspect, [512, 512]);
      for (const spot of [death.at, death.mate.at]) {
        const [px, py] = frame.toPixel(spot.x, spot.y);
        const [x, y, z] = [px - 512, 5, py - 512];
        const row = (r: number) =>
          (m[r] ?? 0) * x + (m[4 + r] ?? 0) * y + (m[8 + r] ?? 0) * z + (m[12 + r] ?? 0);
        expect(Math.abs(row(0) / row(3))).toBeLessThan(1);
        expect(Math.abs(row(1) / row(3))).toBeLessThan(1);
      }
    }
  });

  it("holds them above what covers the foot of the picture", () => {
    const foot = 0.2;
    const low = shotsOf(round, WHOLE, { ...FRAMING, foot });
    const shot = low.of("moment", round.moment, round.moment.shown, false);
    const { death, frame } = round;
    if (!death?.mate) throw new Error("no mate");
    const project = projectOf(viewOf(shot, 1.4, [512, 512]), [375, 268]);
    for (const spot of [death.at, death.mate.at]) {
      const [px, py] = frame.toPixel(spot.x, spot.y);
      const y = project(px - 512, 5, py - 512)?.[1] ?? Number.NaN;
      expect(y).toBeGreaterThan(0);
      expect(y).toBeLessThan(268 * (1 - foot));
    }
  });

  it("keeps one bearing for a round that is read, the death's own", () => {
    const steady = shotsOf(round, WHOLE, { ...FRAMING, steady: true });
    const { moment } = round;
    const death = shots.of("moment", moment, moment.shown, false);
    const { kill } = moment;
    if (!kill) throw new Error("no kill");
    const other = { ...moment, kind: "kill" as const };
    const seen = [
      steady.of("moment", moment, moment.shown, false),
      steady.of("moment", other, moment.shown, false),
      steady.of("map", moment, 900, false),
      ...[640, DEATH, DEATH + RATE, DEATH + 8 * RATE].map((tick) =>
        steady.of("follow", moment, tick, false),
      ),
    ];
    for (const { yaw } of seen) expect(yaw).toBeCloseTo(death.yaw);
    expect(steady.of("moment", moment, moment.shown, false)).toEqual(death);
    // The north up, as on a radar; and the public page's pictures stay as they were taken.
    expect(steady.of("flat", moment, 900, false).yaw).toBe(0);
    expect(shots.of("map", moment, 900, false).yaw).toBe(-24);
  });

  it("cuts instead of travelling with reduced motion", () => {
    const walker = player("me", "CT", (t) => [t * 0.5, 0, 0]);
    const walk = shotsOf(roundOf({ players: [walker], kills: [] }), WHOLE);
    const { moment } = round;
    const xs = (calm: boolean) =>
      new Set(Array.from({ length: 60 }, (_, i) => walk.of("follow", moment, 640 + i * 8, calm).x));
    expect(xs(false).size).toBeGreaterThan(50);
    expect(xs(true).size).toBeLessThan(6);
  });

  it("shows the whole map without a player to follow", () => {
    const nobody = roundOf({}, { me: null });
    const of = shotsOf(nobody, WHOLE);
    expect(of.of("follow", nobody.moment, 900, false)).toEqual(
      of.of("map", nobody.moment, 900, false),
    );
  });

  it("never looks for a bot at a place the replay does not have", () => {
    const kills = [kill(1000, "t1", null, null), kill(1100, null, null, null, null)];
    const round = roundOf({ kills });
    const of = shotsOf(round, WHOLE);
    const [shot, blind] = round.kills.map((k) => {
      const moment = momentOf(round, k, k.tick);
      return of.of("moment", moment, moment.shown, false);
    });
    // On the killer, then on nobody: the map.
    const [x, y] = round.frame.toPixel(500, 0);
    expect(shot?.x).toBeCloseTo(x);
    expect(shot?.y).toBeCloseTo(y);
    expect(blind).toEqual(of.of("map", round.moment, 0, false));
    // Nor is a shot drawn to it.
    const drawn = (list: typeof kills) => {
      const one = roundOf({ kills: list });
      const lens = flatLens(one, 1);
      return flatRound(one, 1010, playersAt(one, 1010), "upper", lens).split("<path").length;
    };
    expect(drawn(kills)).toBe(drawn([]));
    expect(drawn([kill(1000, "t1", "far", [100, 0, 0])])).toBeGreaterThan(drawn([]));
  });

  it("draws a grenade that went off nobody knows where until its path ends, as the model does", () => {
    const thrown = {
      id: 1,
      type: "flash" as const,
      thrower: "t1",
      side: "T" as const,
      throw_tick: 1000,
      detonate_tick: null,
      end_tick: null,
      detonate: null,
      path: { ticks: [1000, 1050, 1100], x: [0, 50, 100], y: [0, 0, 0], z: [0, 60, 0] },
    };
    const paths = (
      tick: number,
      change: Partial<typeof thrown> | { detonate_tick: number } = {},
    ) => {
      const one = roundOf({ grenades: [{ ...thrown, ...change }] });
      return flatRound(one, tick, [], "upper", flatLens(one, 1)).split("<path").length - 1;
    };
    expect([999, 1060, 1099, 1100, 2000].map((tick) => paths(tick))).toEqual([0, 1, 1, 0, 0]);
    expect([1060, 1080, 2000].map((t) => paths(t, { detonate_tick: 1080 }))).toEqual([1, 0, 0]);
  });

  it("names first who the moment is about", () => {
    expect(castOf(round, round.moment)).toEqual(["me", "far", "t1"]);
  });

  it("travels between shots, or cuts", () => {
    const a = shots.of("map", round.moment, 0, false);
    const b = shots.of("moment", round.moment, 0, false);
    const rig = new Rig(a);
    rig.go(() => b, 900, 1000);
    expect(rig.moving(1000)).toBe(true);
    expect(rig.at(1450).x).not.toBeCloseTo(b.x);
    expect(rig.at(1900).x).toBeCloseTo(b.x);
    expect(rig.moving(1900)).toBe(false);
    rig.go(() => a, 0, 2000);
    expect(rig.moving(2000)).toBe(false);
    expect(rig.at(2000).x).toBeCloseTo(a.x);
  });
});

describe("relief pace", () => {
  const round = roundOf();
  it("keeps everyone where they stood while the line is drawn, then catches up", () => {
    expect(walkTick(round, DEATH + ANSWER * RATE)).toBe(DEATH);
    const later = DEATH + 3 * RATE;
    expect(walkTick(round, later)).toBe(later);
    expect(lineAt(round, DEATH - 1)).toBeNull();
    expect(lineAt(round, round.moment.shown)).toEqual({ reach: 1, ink: 1 });
    expect(lineAt(roundOf({ kills: [] }), DEATH)).toBeNull();
  });
});

describe("relief labels", () => {
  const label = (x: number, y: number, hard = false): Label => ({
    anchor: { x, y, room: 10 },
    size: [80, 20],
    hard,
    side: null,
  });
  const boxes = (labels: Label[], frame: [number, number]) => {
    settle(labels, frame).forEach((side, i) => {
      const one = labels[i];
      if (one) one.side = side;
    });
    return labels.flatMap((one) => {
      const at = follow(one, frame);
      return at ? [[at[0], at[1], at[0] + one.size[0], at[1] + one.size[1]] as const] : [];
    });
  };

  it("keeps names off each other and inside the picture", () => {
    const crowd = Array.from({ length: 12 }, (_, i) => label(20 + (i % 4) * 90, 15 + i * 14));
    const placed = boxes(crowd, [360, 200]);
    expect(placed.length).toBeGreaterThan(2);
    placed.forEach((a, i) => {
      expect(a[0] >= 0 && a[1] >= 0 && a[2] <= 360 && a[3] <= 200).toBe(true);
      for (const b of placed.slice(i + 1)) {
        expect(a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1]).toBe(true);
      }
    });
  });

  it("places a hard one on the line rather than nowhere, but never on another name", () => {
    const line = Array.from({ length: 40 }, (_, i): [number, number] => [150, i * 5]);
    const wall = Array.from({ length: 60 }, (_, i): [number, number] => [i * 5, 100]);
    const tight: [number, number] = [170, 60];
    const cross = [...line, ...wall];
    expect(settle([label(150, 30, true)], tight, cross)[0]).not.toBeNull();
    expect(settle([label(50, 50, true), label(50, 50, true)], [100, 60])[1]).toBeNull();
    expect(boxes([label(150, 100, true), label(152, 101, true)], [300, 200])).toHaveLength(2);
  });

  it("never writes a name over the player of the page", () => {
    const mine = { ...label(150, 100, true), mine: true };
    const frame: [number, number] = [300, 200];
    const near = label(150, 122);
    const [, other] = boxes([mine, near], frame);
    const [x, y, room] = [150, 100, mine.anchor?.room ?? 0];
    if (other) {
      const apart =
        other[2] <= x - room ||
        other[0] >= x + room ||
        other[3] <= y - room ||
        other[1] >= y + room;
      expect(apart).toBe(true);
    }
    // Nowhere else to go: it leaves rather than cover them.
    const tight: [number, number] = [60, 40];
    expect(settle([{ ...label(30, 20, true), mine: true }, label(32, 21)], tight)[1]).toBeNull();
  });

  it("sees two names cross, and places none for who is out of the picture", () => {
    const two = [label(50, 50), label(200, 50)];
    expect(
      collide(two, [
        [10, 10],
        [95, 10],
      ]),
    ).toBe(false);
    expect(
      collide(two, [
        [10, 10],
        [80, 25],
      ]),
    ).toBe(true);
    expect(collide(two, [[10, 10], null])).toBe(false);
    expect(settle([label(-40, 50, true)], [300, 200])).toEqual([null]);
  });
});

describe("relief drawn flat", () => {
  const round = roundOf();
  const draw = (r = round, storey: "upper" | "lower" = "upper") =>
    flatRound(r, r.moment.shown, playersAt(r, r.moment.shown), storey, flatLens(r, 1));

  it("draws the signature, and the sides by their form", () => {
    const svg = draw();
    expect(svg).toMatch(/<rect [^>]*fill="var\(--rl-ground\)" stroke="var\(--rl-ink\)"/);
    expect(svg).toMatch(/<rect [^>]*fill="var\(--rl-ink\)"/);
    expect(svg).toContain("<circle r=");
    expect(svg).toContain("L0 9.4L");
  });

  it("writes nothing of what the replay names", () => {
    const evil = roundOf({
      players: [
        { ...player("me", "CT", [0, 0, 0], DEATH), name: "<script>" },
        player("<img>", "T", [500, 0, 0]),
      ],
      kills: [kill(DEATH, "<img>", "me", [0, 0, 0])],
      weapons: ["<b>"],
    });
    expect(draw(evil)).not.toMatch(/<script|<img|<b>/);
    expect(flatMap('de_x"><script>', "upper", "i")).toBe("");
    expect(flatMap("de_nuke", "lower", "i")).toContain("de_nuke");
  });

  it("holds a line lying across a narrow picture", () => {
    const shot = shotsOf(round, WHOLE).of("moment", round.moment, round.moment.shown, true);
    const { death, frame } = round;
    if (!death?.mate) throw new Error("no mate");
    const [x, , wide] = viewBoxOf(shot, [300, 500]);
    for (const spot of [death.at, death.mate.at]) {
      const [px] = frame.toPixel(spot.x, spot.y);
      expect(px > x && px < x + wide).toBe(true);
    }
  });
});
