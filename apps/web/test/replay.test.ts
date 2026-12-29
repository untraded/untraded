// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import {
  angleBetween,
  between,
  bombCarrier,
  clock,
  clockText,
  frameOf,
  killerless,
  levelOf,
  radarSrc,
  sampleAt,
  weaponKind,
  weaponName,
} from "../src/lib/replay";

const NUKE = { pos_x: -3453, pos_y: 2887, scale: 7, lower_below: -495 };
const bomb = {
  events: [
    { tick: 100, type: "picked_up" as const, player: "6", site: null },
    { tick: 200, type: "dropped" as const, player: "6", site: null },
    { tick: 300, type: "picked_up" as const, player: "7", site: null },
    { tick: 400, type: "planted" as const, player: "7", site: "A" },
  ],
  planted_at: null,
};

describe("replay", () => {
  it("finds the samples around a tick", () => {
    const ticks = [0, 4, 8, 12];
    expect(sampleAt(ticks, 6)).toEqual({ i0: 1, i1: 2, f: 0.5 });
    expect(sampleAt(ticks, 8)).toEqual({ i0: 2, i1: 3, f: 0 });
    expect(sampleAt(ticks, -5)).toEqual({ i0: 0, i1: 0, f: 0 });
    expect(sampleAt(ticks, 99)).toEqual({ i0: 3, i1: 3, f: 0 });
  });

  it("blends values and angles between samples", () => {
    const sample = { i0: 0, i1: 1, f: 0.25 };
    expect(between([100, 200], sample)).toBe(125);
    expect(between([null, 200], sample)).toBe(200);
    expect(between([null, null], sample)).toBeNull();
    // 350° to 10° goes through 0°, not back through 180°.
    expect(angleBetween([350, 10], { i0: 0, i1: 1, f: 0.5 })).toBe(360);
  });

  it("places world points with the map's transform", () => {
    const frame = frameOf({ radar: NUKE, players: [] });
    expect(frame.radar).toBe(true);
    expect(frame.toPixel(-3453, 2887)).toEqual([0, 0]);
    expect(frame.toPixel(-3453 + 700, 2887 - 1400)).toEqual([100, 200]);
    expect(frame.scale).toBeCloseTo(1 / 7);
  });

  it("fits the round in the square when the map has no transform", () => {
    const player = (x: (number | null)[], y: (number | null)[]) =>
      ({ x, y }) as unknown as Parameters<typeof frameOf>[0]["players"][number];
    const frame = frameOf({
      radar: null,
      players: [player([0, 1000], [0, 500]), player([null], [null])],
    });
    expect(frame.radar).toBe(false);
    const [left, mid] = frame.toPixel(0, 250);
    const [right] = frame.toPixel(1000, 250);
    expect(mid).toBeCloseTo(512);
    expect((left + right) / 2).toBeCloseTo(512);
    // A 6 % margin on each side of the widest extent.
    expect(right - left).toBeCloseTo(1024 / 1.12);
  });

  it("tells the level from the height, only on a two-level map", () => {
    expect(levelOf({ radar: NUKE }, -600)).toBe("lower");
    expect(levelOf({ radar: NUKE }, -400)).toBe("upper");
    expect(levelOf({ radar: null }, -600)).toBe("upper");
  });

  it("reads the clock: buy time, round time, then the bomb", () => {
    const replay = { tickrate: 64, freeze_end_tick: 640, bomb: { ...bomb, events: [] } };
    expect(clock(replay, 0)).toEqual({ kind: "freeze", seconds: 10 });
    expect(clock(replay, 640 + 64 * 15)).toEqual({ kind: "round", seconds: 100 });
    expect(clock({ ...replay, bomb }, 400 + 64 * 10)).toEqual({ kind: "bomb", seconds: 30 });
    expect(clockText(65)).toBe("1:05");
    expect(clockText(4.2)).toBe("0:05");
    expect(clockText(-3)).toBe("0:00");
  });

  it("follows the bomb from carrier to carrier", () => {
    expect(bombCarrier({ bomb }, 150)).toBe("6");
    expect(bombCarrier({ bomb }, 250)).toBeNull();
    expect(bombCarrier({ bomb }, 350)).toBe("7");
    expect(bombCarrier({ bomb }, 450)).toBeNull();
  });

  it("names every knife a knife", () => {
    expect(weaponKind("Butterfly Knife")).toBe("knife");
    expect(weaponKind("knife_t")).toBe("knife");
    expect(weaponKind("C4 Explosive")).toBe("c4");
    expect(weaponKind("AK-47")).toBeNull();
  });

  it("names a weapon the same in hand and of a kill, a gun by its own name", () => {
    const labels = {
      knife: "Couteau",
      c4: "C4",
      flash: "Flash",
      smoke: "Smoke",
      he: "HE",
      molotov: "Molotov",
      incendiary: "Incendiaire",
      decoy: "Leurre",
    };
    const names = (...raw: (string | null)[]) => raw.map((name) => weaponName(name, labels));
    expect(names("knife", "Karambit")).toEqual(["Couteau", "Couteau"]);
    expect(names("High Explosive Grenade", "hegrenade")).toEqual(["HE", "HE"]);
    expect(names("Molotov", "molotov", "inferno")).toEqual(["Molotov", "Molotov", "Molotov"]);
    expect(names("Incendiary Grenade", "incgrenade")).toEqual(["Incendiaire", "Incendiaire"]);
    expect(names("Flashbang", "Smoke Grenade", "Decoy Grenade")).toEqual([
      "Flash",
      "Smoke",
      "Leurre",
    ]);
    expect(names("C4 Explosive", "planted_c4")).toEqual(["C4", "C4"]);
    expect(names("AK-47", "ak47", "new_gun")).toEqual(["AK-47", "AK-47", "new_gun"]);
    // The silencer taken off is the same gun.
    expect(names("m4a1_silencer_off", "usp_silencer_off")).toEqual(["M4A1-S", "USP-S"]);
    expect(names(null, "", "world")).toEqual([null, null, null]);
  });

  it("tells who killed without an id by the weapon: a bot, the bomb, the map, or nobody known", () => {
    for (const gun of ["ak47", "m4a1_silencer_off", "usp_silencer_off", "taser", "knife_t"]) {
      expect(killerless(gun)).toBe("bot");
    }
    expect(killerless("planted_c4")).toBe("bomb");
    expect(killerless("world")).toBe("world");
    // A grenade or a fire does not say whose it was; nor does a weapon we do not know.
    for (const weapon of ["hegrenade", "inferno", "new_thing", "constructor"]) {
      expect(killerless(weapon)).toBe("unknown");
    }
  });

  it("finds our radars", () => {
    expect(radarSrc("de_nuke", "upper")).toBe("/radars/de_nuke.svg");
    expect(radarSrc("de_nuke", "lower")).toBe("/radars/de_nuke_lower.svg");
  });
});
