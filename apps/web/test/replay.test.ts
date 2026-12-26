// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import english from "../messages/en.json";
import french from "../messages/fr.json";
import {
  angleBetween,
  between,
  bombCarrier,
  clock,
  clockText,
  focusLast,
  frameOf,
  hasLevels,
  killNames,
  killStory,
  levelAt,
  levelOf,
  momentKill,
  playbackStep,
  radarSrc,
  sampleAt,
  sidesById,
  startTick,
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
    expect(hasLevels({ radar: NUKE })).toBe(true);
    expect(hasLevels({ radar: { ...NUKE, lower_below: null } })).toBe(false);
    expect(hasLevels({ radar: null })).toBe(false);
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

  it("opens where asked, within the round", () => {
    const round = { start_tick: 100, end_tick: 900, freeze_end_tick: 300 };
    expect(startTick(round, null)).toBe(300);
    expect(startTick(round, 500)).toBe(500);
    expect(startTick(round, 50)).toBe(100);
    expect(startTick(round, 5000)).toBe(900);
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

  it("finds the level a player stands on, from their last known height", () => {
    const ticks = [0, 4, 8, 12];
    const player = (steamid: string, z: (number | null)[]) =>
      ({ steamid, z }) as unknown as Parameters<typeof levelAt>[0]["players"][number];
    const replay = {
      radar: NUKE,
      ticks,
      players: [player("up", [-400, -400, null, null]), player("down", [null, -600, -600, -600])],
    };
    expect(levelAt(replay, "up", 6)).toBe("upper");
    // No height yet at the opening sample: the next one counts, not a default.
    expect(levelAt(replay, "down", 0)).toBe("lower");
    // No height any more (dead): the last one counts.
    expect(levelAt(replay, "up", 12)).toBe("upper");
    expect(levelAt(replay, "nobody", 6)).toBe("upper");
    expect(levelAt({ ...replay, radar: { ...NUKE, lower_below: null } }, "down", 6)).toBe("upper");
  });
});

describe("momentKill", () => {
  const kill = (tick: number, attacker: string | null, victim: string) =>
    ({ tick, attacker, victim }) as never;
  const replay = {
    tickrate: 64,
    kills: [
      kill(1000, "a", "b"),
      kill(7000, "c", "d"),
      kill(7030, "e", "me"),
      kill(9000, "me", "f"),
    ],
  };

  it("finds the highlighted player's kill or death at the moment", () => {
    expect(momentKill(replay, 7026, "me")).toMatchObject({ tick: 7030, victim: "me" });
    expect(momentKill(replay, 9010, "me")).toMatchObject({ tick: 9000, attacker: "me" });
  });

  it("is null when the player is not in a kill within a second of the moment", () => {
    expect(momentKill(replay, 7000, "nobody")).toBeNull();
    expect(momentKill(replay, 5000, "me")).toBeNull();
  });

  it("is never the kill of a bot when no player is highlighted", () => {
    const bots = { tickrate: 64, kills: [{ tick: 1000, attacker: "a", victim: null } as never] };
    expect(momentKill(bots, 1000, null)).toBeNull();
    expect(momentKill(bots, 1000, "a")).toMatchObject({ tick: 1000, victim: null });
  });

  it("is not the death of a bot the player had taken over", () => {
    const twice = { tickrate: 64, kills: [kill(1000, "a", "me"), kill(3000, "b", "me")] };
    expect(momentKill(twice, 1000, "me")).toMatchObject({ tick: 1000 });
    expect(momentKill(twice, 3000, "me")).toBeNull();
    expect(momentKill(twice, 3000, "b")).toMatchObject({ tick: 3000 });
    // Nor when that bot dies by its own hand.
    const fall = { tickrate: 64, kills: [kill(1000, "a", "me"), kill(3000, "me", "me")] };
    expect(momentKill(fall, 3000, "me")).toBeNull();
    expect(momentKill({ ...fall, kills: [kill(3000, "me", "me")] }, 3000, "me")).not.toBeNull();
  });
});

describe("killNames", () => {
  type Named = Parameters<typeof killNames>[1];
  const said = (kills: Named[], { viewer } = french) =>
    kills.map((kill) => {
      const { attacker, victim } = killNames(kills, kill, (id) => `P${id}`, viewer);
      return [attacker, victim];
    });

  it("says a bot for a victim without an id, not the map", () => {
    // From the public fixture `faceit-bots`, round 21.
    const kills = [
      { tick: 143278, attacker: "1", victim: "8", weapon: "ak47" },
      { tick: 143291, attacker: "3", victim: null, weapon: "ak47" },
      { tick: 144913, attacker: "3", victim: "9", weapon: "ak47" },
    ];
    expect(said(kills)).toEqual([
      ["P1", "P8"],
      ["P3", "un bot"],
      ["P3", "P9"],
    ]);
    expect(said(kills, english)[1]).toEqual(["P3", "a bot"]);
  });

  it("says a bot for a killer without an id, with a gun or a knife", () => {
    for (const weapon of ["ak47", "usp_silencer_off", "taser", "knife_t"]) {
      expect(said([{ attacker: null, victim: "1", weapon }])).toEqual([["un bot", "P1"]]);
      expect(killStory({ attacker: null, victim: "1", weapon }, "1")).toEqual({ kind: "killed" });
      expect(killStory({ attacker: null, victim: "1", weapon }, null)).toEqual({ kind: "killed" });
    }
    expect(said([{ attacker: null, victim: null, weapon: "ak47" }])).toEqual([
      ["un bot", "un bot"],
    ]);
  });

  it("names no killer for a grenade or a fire without one, nor for a weapon it does not know", () => {
    for (const weapon of ["hegrenade", "inferno", "new_thing"]) {
      expect(said([{ attacker: null, victim: "1", weapon }])).toEqual([[null, "P1"]]);
      expect(killStory({ attacker: null, victim: "1", weapon }, "1")).toEqual({
        kind: "dies",
        cause: null,
      });
    }
  });

  it("says a bot for a player's second death in the round: they had taken it over", () => {
    // From the public fixture `faceit-bots`, round 23: 8 dies, kills with the bot, the bot dies.
    const kills = [
      { attacker: "1", victim: "8", weapon: "awp" },
      { attacker: "8", victim: "5", weapon: "awp" },
      { attacker: "2", victim: "8", weapon: "ak47" },
    ];
    expect(said(kills)).toEqual([
      ["P1", "P8"],
      ["P8", "P5"],
      ["P2", "un bot"],
    ]);
    const fall = { attacker: "8", victim: "8", weapon: "world" };
    expect(said([...kills.slice(0, 2), fall])[2]).toEqual(["un bot", "un bot"]);
  });

  it("still says the map for the bomb and a fall", () => {
    for (const weapon of ["planted_c4", "world"]) {
      expect(said([{ attacker: null, victim: "1", weapon }])).toEqual([["le décor", "P1"]]);
      expect(said([{ attacker: null, victim: "1", weapon }], english)).toEqual([["the map", "P1"]]);
    }
    expect(said([{ attacker: "1", victim: "1", weapon: "world" }])).toEqual([["P1", "P1"]]);
  });
});

describe("killStory", () => {
  it("tells a kill from a death", () => {
    expect(killStory({ attacker: "me", victim: "x", weapon: "ak47" }, "me")).toEqual({
      kind: "kills",
    });
    expect(killStory({ attacker: "x", victim: "me", weapon: "glock" }, "me")).toEqual({
      kind: "killed",
    });
  });

  it("says a death with no attacker: the bomb or the map", () => {
    expect(killStory({ attacker: null, victim: "me", weapon: "planted_c4" }, "me")).toEqual({
      kind: "dies",
      cause: "bomb",
    });
    expect(killStory({ attacker: null, victim: "me", weapon: "world" }, "me")).toEqual({
      kind: "dies",
      cause: "world",
    });
  });

  it("steps the playback by at most a tenth of a second of wall time", () => {
    const replay = { tickrate: 64, end_tick: 1000 };
    expect(playbackStep(replay, 100, 50, 1)).toBeCloseTo(103.2);
    expect(playbackStep(replay, 100, 50, 2)).toBeCloseTo(106.4);
    // Back from a hidden tab: one step, not the minutes it was away.
    expect(playbackStep(replay, 100, 120_000, 1)).toBeCloseTo(106.4);
    expect(playbackStep(replay, 100, -5, 1)).toBe(100);
    expect(playbackStep(replay, 998, 100, 4)).toBe(1000);
  });

  it("knows each victim's side", () => {
    const sides = sidesById([
      { steamid: "1", side: "CT" },
      { steamid: "2", side: "T" },
      { steamid: "1", side: "T" },
    ]);
    expect(sides.get("1")).toBe("CT");
    expect(sides.get("2")).toBe("T");
    expect(sides.has("3")).toBe(false);
  });

  it("draws the highlighted player last, the others in order", () => {
    const players = ["1", "2", "3", "4"].map((steamid) => ({ steamid }));
    const ids = (focus: string | null) => focusLast(players, focus).map((p) => p.steamid);
    expect(ids("2")).toEqual(["1", "3", "4", "2"]);
    expect(ids(null)).toEqual(["1", "2", "3", "4"]);
    expect(ids("9")).toEqual(["1", "2", "3", "4"]);
    // The same order as the sort it replaces.
    const sorted = [...players].sort(
      (a, b) => Number(a.steamid === "3") - Number(b.steamid === "3"),
    );
    expect(ids("3")).toEqual(sorted.map((p) => p.steamid));
  });

  it("finds our radars", () => {
    expect(radarSrc("de_nuke", "upper")).toBe("/radars/de_nuke.svg");
    expect(radarSrc("de_nuke", "lower")).toBe("/radars/de_nuke_lower.svg");
  });

  it("says a suicide, by grenade or not", () => {
    expect(killStory({ attacker: "me", victim: "me", weapon: "hegrenade" }, "me")).toEqual({
      kind: "suicide",
      grenade: true,
    });
    expect(killStory({ attacker: "me", victim: "me", weapon: "world" }, "me")).toEqual({
      kind: "suicide",
      grenade: false,
    });
  });
});
