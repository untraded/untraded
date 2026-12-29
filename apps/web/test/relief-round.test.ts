// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  aliveAt,
  bombAt,
  chanceFor,
  clockAt,
  isFull,
  METRE,
  playersAt,
  type ReliefRound,
  reliefRound,
} from "../src/lib/relief/round";
import type { ReplayPlayer } from "../src/lib/replay";
import { DEATH, full, kill, player, RATE, replayOf, roundOf } from "./relief-fixture";

const NUKE = { map: "de_nuke", radar: { pos_x: -3453, pos_y: 2887, scale: 7, lower_below: -495 } };
const at = (round: ReturnType<typeof roundOf>, tick: number, id: string) =>
  playersAt(round, tick).find((p) => p.player.id === id);

describe("relief round", () => {
  it("places and turns the players, between two samples too", () => {
    const walker = player("me", "CT", (t) => [t, -t, 0]);
    const round = roundOf({ players: [walker], kills: [] });
    expect(at(round, 102, "me")).toMatchObject({
      x: 102,
      y: -102,
      yaw: 90,
      state: "alive",
      hp: 80,
    });
    expect(at(round, 102, "me")?.weapon).toBe("AK-47");
  });

  it("reads the kills in order, whoever they name", () => {
    const world = { ...kill(900, null, "coach", [5, 5, 0], null), weapon: "world" };
    const round = roundOf({
      kills: [kill(DEATH, "t1", "me", [0, 0, 0]), world],
    });
    expect(round.kills.map((k) => k.tick)).toEqual([900, DEATH]);
    expect(round.kills[0]).toMatchObject({ attacker: null, from: null });
    expect(round.kills[0]?.victim).toEqual({ id: "coach", name: null, side: null });
    expect(round.kills[1]?.attacker?.side).toBe("T");
  });

  it("leaves the dead where they fell", () => {
    const round = roundOf();
    expect(at(round, DEATH - 1, "me")?.state).toBe("alive");
    expect(at(round, DEATH + 640, "me")).toMatchObject({ state: "dead", x: 0, y: 0, down: 10 });
    expect(aliveAt(round, DEATH + 1)).toEqual({ CT: 2, T: 1 });
  });

  it("measures the closest teammate in the world, height included", () => {
    // "near" is closer on the ground, a storey away: "far" is the closest.
    const { death } = roundOf();
    expect(death?.why).toBe("found");
    expect(death?.mate?.id).toBe("far");
    expect(death?.mate?.metres).toBeCloseTo(100 * METRE);
  });

  it("opens still on the player's death, the line drawn", () => {
    const { moment } = roundOf();
    expect(moment).toMatchObject({ kind: "death", tick: DEATH, asked: false });
    expect(moment.shown).toBeGreaterThan(DEATH);
    expect(moment.from).toBe(DEATH - 5 * RATE);
  });

  it("opens on the moment the page asks for, if the round holds it", () => {
    const asked = roundOf({}, { me: "me", start: 900, event: DEATH - 10 });
    expect(asked.moment).toMatchObject({ kind: "death", from: 900, asked: true });
    const quiet = roundOf({}, { me: "me", start: 700, event: 800 });
    expect(quiet.moment).toMatchObject({ kind: "tick", tick: 800, kill: null });
    const outside = roundOf({}, { me: "me", start: 90000, event: 90100 });
    expect(outside.moment).toMatchObject({ kind: "death", asked: false });
    expect(roundOf({}, { me: "me", at: 333 }).moment.shown).toBe(333);
  });

  it("opens on what happens once the round is over, and shows it whole", () => {
    const kills = [kill(DEATH, "t1", "me", [0, 0, 0]), kill(2600, "t1", "far", [100, 0, 0])];
    const round = roundOf({ kills }, { me: "me", start: 2300, event: 2600 });
    expect(round.moment).toMatchObject({ kind: "kill", tick: 2600, asked: true });
    expect(round.moment.kill?.victim.id).toBe("far");
    expect(round.moment.shown).toBeGreaterThan(2600);
    expect(round.end).toBeGreaterThanOrEqual(round.moment.shown);
    expect(round.ended).toBe(2560);
    expect(playersAt(round, round.moment.shown).find((p) => p.player.id === "far")?.state).toBe(
      "dead",
    );
    // Chosen in the list of a round opened elsewhere: reached all the same.
    expect(roundOf({ kills }).end).toBe(round.end);
    // A flash that goes off after the end, when it is the one asked for.
    const blinds = [{ tick: 2580, victim: "far", flasher: "t1", duration: 2 }];
    const flash = roundOf({ blinds }, { me: "t1", start: 2300, event: 2580 });
    expect(flash.moment).toMatchObject({ kind: "tick", tick: 2580, asked: true });
    expect(roundOf({ blinds }).end).toBe(2560);
  });

  it("opens on the player's death when they kill someone else on its tick", () => {
    const kills = [kill(DEATH, "me", "t2", [600, 0, 0]), kill(DEATH, "t1", "me", [0, 0, 0])];
    const { moment } = roundOf({ kills }, { me: "me", start: 960, event: DEATH });
    expect([moment.kind, moment.kill?.attacker?.id]).toEqual(["death", "t1"]);
  });

  it("opens at the edge of the round for a tick just past it", () => {
    // A second rounded to a tenth gives a tick a little after the end.
    const late = roundOf({}, { me: "me", at: 2563 });
    expect(late.end).toBe(2560);
    expect(late.moment).toMatchObject({ kind: "tick", tick: 2560, shown: 2560, asked: true });
    const early = roundOf({ start_tick: 128 }, { me: "me", at: 0 });
    expect(early.moment).toMatchObject({ tick: 128, shown: 128, from: 128, asked: true });
    expect(roundOf({}, { me: "me", at: Number.NaN }).moment.asked).toBe(false);
  });

  it("opens by itself on the action that weighed most, when it is about nobody", () => {
    const winprob = {
      model: "v1",
      ticks: [640, DEATH, DEATH, 1800, 1800],
      p_ct: [0.5, 0.5, 0.45, 0.45, 0.9],
      swings: [
        { tick: DEATH, event: "kill" as const, player: "t1", side: "T" as const, swing: 0.05 },
        { tick: 1800, event: "kill" as const, player: "far", side: "CT" as const, swing: 0.45 },
      ],
    };
    const kills = [kill(DEATH, "t1", "me", [0, 0, 0]), kill(1800, "far", "t1", [500, 0, 0])];
    const { moment } = roundOf({ kills, winprob }, { me: null });
    expect(moment).toMatchObject({ kind: "kill", tick: 1800, asked: false });
  });

  it("draws no line when the page is not about the distance", () => {
    const round = roundOf({}, { me: "me", distance: false });
    expect(round.death).toMatchObject({ mate: null, why: "unasked" });
    expect(round.moment).toMatchObject({ kind: "death", tick: DEATH });
  });

  it("says when the player had nobody left, or nobody it knows of", () => {
    const alone = roundOf(
      full({
        players: [player("me", "CT", [0, 0, 0], DEATH), player("t1", "T", [500, 0, 0])],
      }),
    );
    expect(alone.death).toMatchObject({ mate: null, why: "alone" });
    // Without its five players, the team may have a bot.
    const players = alone.players.map((p) => p.states).filter((p) => p.steamid !== "CT 0");
    expect(roundOf({ players }).death).toMatchObject({ mate: null, why: "unknown" });
    const unseen = roundOf({
      players: [player("me", "CT", [0, 0, 0], DEATH), player("ghost", "CT", () => null)],
    });
    expect(unseen.death).toMatchObject({ mate: null, why: "unknown" });
  });

  it("has no death for who survived, or for nobody", () => {
    const survivor = roundOf({}, { me: "t1" });
    expect(survivor.death).toBeNull();
    expect(survivor.moment).toMatchObject({ kind: "kill", tick: DEATH });
    const nobody = roundOf({ kills: [] }, { me: null });
    expect(nobody.moment).toMatchObject({ kind: "tick", shown: 640 });
    // A player the round does not know is nobody.
    expect(roundOf({}, { me: "stranger" }).me).toBeNull();
  });

  it("knows a whole team only while each of the five stands or was killed", () => {
    const { players = [], kills } = full();
    const without = (id: string, states?: ReplayPlayer) =>
      roundOf({ kills, players: players.flatMap((p) => (p.steamid !== id ? p : (states ?? []))) });
    const known = (round: ReliefRound) =>
      [700, 1000, DEATH, 2560].map((tick) => isFull(round, "CT", tick));
    expect(known(roundOf(full()))).toEqual([true, true, true, true]);
    expect(known(without("CT 0"))).toEqual([false, false, false, false]);
    // Gone from the replay during the round.
    const left = without(
      "far",
      player("far", "CT", (t) => (t > 800 ? null : [100, 0, 0])),
    );
    expect(known(left)).toEqual([true, false, false, false]);
    expect(left.death).toMatchObject({ full: false, mate: { id: "near" } });
    // Down without a kill that says it: they may as well have left.
    const down = without("far", player("far", "CT", [100, 0, 0], 900));
    expect(known(down)).toEqual([true, false, false, false]);
    expect(isFull(down, "T", 2560)).toBe(true);
    // Everyone else dead or gone is not "alone".
    const last = roundOf({
      players: players
        .filter((p) => p.steamid !== "near")
        .map((p) => (p.steamid === "far" ? player("far", "CT", [100, 0, 0], 900) : p)),
      kills,
    });
    expect(last.death).toMatchObject({ mate: null, why: "unknown" });
  });

  it("knows both teams at every tick of the sample round", () => {
    const sample = reliefRound(
      JSON.parse(readFileSync(join(__dirname, "../public/relief/sample-round.json"), "utf8")),
      { me: null },
    );
    if (!sample) throw new Error("no round");
    const { ticks } = sample;
    for (let tick = ticks[0] ?? 0; tick <= (ticks.at(-1) ?? 0) + RATE; tick++) {
      if (!isFull(sample, "CT", tick) || !isFull(sample, "T", tick)) expect.fail(`at ${tick}`);
    }
  });

  it("takes a disconnected player off the model, and out of the closest", () => {
    const leaver = player("far", "CT", (t) => (t > 800 ? null : [100, 0, 0]));
    const round = roundOf({
      players: [
        player("me", "CT", [0, 0, 0], DEATH),
        leaver,
        player("near", "CT", [30, 0, 400]),
        player("t1", "T", [500, 0, 0]),
      ],
    });
    expect(at(round, 820, "far")?.state).toBe("alive");
    expect(at(round, 800 + 2 * RATE, "far")?.state).toBe("away");
    expect(round.death?.mate?.id).toBe("near");
    expect(aliveAt(round, 1000).CT).toBe(2);
  });

  it("shows the storey of the moment that matters", () => {
    const below = roundOf({
      ...NUKE,
      players: [player("me", "CT", [0, 0, -600], DEATH), player("far", "CT", [100, 0, 0])],
      kills: [kill(DEATH, "t1", "me", [0, 0, -600])],
    });
    expect(below.storeys).toBe(true);
    expect(below.moment.storey).toBe("lower");
    expect(below.death?.mate?.storey).toBe("upper");
    // The same heights on a map with one storey say nothing.
    expect(roundOf({ kills: [kill(DEATH, "t1", "me", [0, 0, -600])] }).moment.storey).toBe("upper");
  });

  it("fits a round on an unknown map, or without its radar", () => {
    for (const change of [{ map: "de_unknown" }, { radar: null }]) {
      const round = roundOf(change);
      expect(round.mapped).toBe(false);
      expect(round.storeys).toBe(false);
      const [x, y] = round.frame.toPixel(0, 0);
      expect(x >= 0 && x <= 1024 && y >= 0 && y <= 1024).toBe(true);
      expect(round.death?.mate?.metres).toBeCloseTo(100 * METRE);
    }
  });

  it("has no round in an empty replay", () => {
    expect(reliefRound(replayOf({ ticks: [] }), { me: "me" })).toBeNull();
    expect(reliefRound(replayOf({ players: [] }), { me: "me" })).toBeNull();
  });

  it("stops where a truncated replay does", () => {
    const { ticks } = replayOf();
    const round = roundOf({ ticks: ticks.slice(0, 401) });
    expect(round).toMatchObject({ truncated: true, end: 1600 });
    expect(roundOf().truncated).toBe(false);
  });

  it("shows whole a death that ends the round", () => {
    const { ticks } = replayOf();
    const round = roundOf({ ticks: ticks.slice(0, 321), end_tick: DEATH });
    expect(round.truncated).toBe(false);
    expect(round.end).toBeGreaterThan(DEATH + 2 * RATE);
    expect(aliveAt(round, round.end)).toEqual({ CT: 2, T: 1 });
  });

  it("reads the sides from the round, in overtime and with any number of players", () => {
    const crowd = ["a", "b", "c", "d", "e", "f"].map((id) => player(id, "T", [0, 9, 0]));
    const round = roundOf({
      round: 28,
      players: [player("me", "CT", [0, 0, 0]), ...crowd],
      kills: [],
    });
    expect(round.number).toBe(28);
    expect(aliveAt(round, 700)).toEqual({ CT: 1, T: 6 });
  });

  it("keeps a bot for what it is: nobody of the round, and without a place", () => {
    const round = roundOf({
      kills: [
        kill(1000, "t1", null, null),
        kill(DEATH, "t1", "me", [0, 0, 0]),
        kill(1500, "t1", "me", [90, 0, 0]),
        kill(1600, null, "far", [100, 0, 0], null),
      ],
    });
    const [bot, own, again, byBot] = round.kills;
    expect(bot).toMatchObject({ victim: { bot: true, name: null, side: null }, at: null });
    // The second death of a player is the bot's they had taken over.
    expect(own?.victim.id).toBe("me");
    expect(again?.victim).toMatchObject({ bot: true, side: "CT", driver: "me" });
    expect(round.death).toMatchObject({ tick: DEATH, at: { x: 0 } });
    expect(byBot?.attacker).toMatchObject({ bot: true, side: null });
    expect(new Set(round.kills.map((k) => k.victim.id)).size).toBe(4);
    // By its own hand too: the same bot twice, never the player.
    const fall = { ...kill(1500, "me", "me", [90, 0, 0]), weapon: "world" };
    const [, last] = roundOf({ kills: [kill(DEATH, "t1", "me", [0, 0, 0]), fall] }).kills;
    expect(last?.victim).toMatchObject({ bot: true, side: "CT", driver: "me" });
    expect(last?.attacker).toEqual(last?.victim);
  });

  it("finds a player's death where they last stood when the kill does not say", () => {
    const round = roundOf({ kills: [kill(DEATH, "t1", "me", null)] });
    expect(round.death).toMatchObject({ tick: DEATH, at: { x: 0, y: 0, z: 0 } });
  });

  it("follows the bomb", () => {
    const events = [
      { tick: 0, type: "picked_up" as const, player: "t1", site: null },
      { tick: 700, type: "dropped" as const, player: "t1", site: null },
      { tick: 800, type: "picked_up" as const, player: "t1", site: null },
      { tick: 1500, type: "planted" as const, player: "t1", site: "A" },
      { tick: 2000, type: "defused" as const, player: "far", site: "A" },
    ];
    const round = roundOf({ bomb: { events, planted_at: [40, 50, 0] } });
    expect(bombAt(round, 100)).toMatchObject({ state: "carried", by: "t1" });
    expect(bombAt(round, 750)).toMatchObject({ state: "dropped", at: { x: 500 } });
    expect(bombAt(round, 1600)).toMatchObject({ state: "planted", at: { x: 40, y: 50 } });
    expect(bombAt(round, 2100)?.state).toBe("defused");
    expect(clockAt(round, 1564).kind).toBe("bomb");
    expect(clockAt(round, 100).kind).toBe("freeze");
  });

  it("gives each side its chance, the death's while its line is shown", () => {
    const winprob = { model: "1", ticks: [640, 1400], p_ct: [0.6, 0.2], swings: [] };
    const round = roundOf({ winprob });
    expect(chanceFor(round, "CT", 700)).toBeCloseTo(0.6);
    expect(chanceFor(round, "T", 2400)).toBeCloseTo(0.8);
    expect(chanceFor(round, "CT", DEATH + 2 * RATE)).toBeCloseTo(0.6);
    expect(round.odds.length).toBeGreaterThan(1);
    expect(chanceFor(roundOf(), "CT", 700)).toBeNull();
  });
});
