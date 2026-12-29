// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// A small replay for the relief tests: 40 seconds, everyone still unless told otherwise. "me" (CT)
// is shot by "t1" at tick 1280, 100 units from "far" and, one storey up, 50 from "near".
import { type Opening, type ReliefRound, reliefRound } from "../src/lib/relief/round";
import type { Replay, ReplayKill, ReplayPlayer, Side } from "../src/lib/replay";

export const RATE = 64;
const TICKS = Array.from({ length: 641 }, (_, i) => i * 4);
export const DEATH = 1280;

type At = [x: number, y: number, z: number];

export function player(
  id: string,
  side: Side,
  at: At | ((tick: number) => At | null),
  died: number | null = null,
): ReplayPlayer {
  const place = (tick: number) => (typeof at === "function" ? at(tick) : at);
  const each = <T>(value: (tick: number) => T) => TICKS.map(value);
  const alive = (tick: number) => died === null || tick < died;
  return {
    steamid: id,
    name: `name of ${id}`,
    team: side === "CT" ? "A" : "B",
    side,
    x: each((t) => place(t)?.[0] ?? null),
    y: each((t) => place(t)?.[1] ?? null),
    z: each((t) => place(t)?.[2] ?? null),
    yaw: each(() => 90),
    hp: each((t) => (alive(t) ? 80 : 0)),
    armor: each(() => 100),
    alive: each((t) => (alive(t) ? 1 : 0)),
    flash: each(() => 0),
    scoped: each(() => 0),
    defusing: each(() => 0),
    weapon: each(() => 0),
  } as ReplayPlayer;
}

/** A round with five players on each side, so that nobody may be a bot: those it does not name were
 * killed before anything matters. */
export function full(change: Partial<Replay> = {}): Partial<Replay> {
  const { players, kills } = { ...replayOf(), ...change };
  const fallen = (["CT", "T"] as const).flatMap((side) =>
    Array.from({ length: 5 - players.filter((p) => p.side === side).length }, (_, i) =>
      player(`${side} ${i}`, side, [900, 900, 0], 648),
    ),
  );
  return {
    ...change,
    players: [...players, ...fallen],
    kills: [...fallen.map((p) => kill(648, null, p.steamid, [900, 900, 0], null)), ...kills],
  };
}

export function kill(
  tick: number,
  attacker: string | null,
  victim: string | null,
  at: At | null,
  from: At | null = [500, 0, 0],
): ReplayKill {
  return {
    tick,
    attacker,
    victim,
    assister: null,
    weapon: "ak47",
    headshot: true,
    wallbang: false,
    through_smoke: false,
    team_kill: false,
    attacker_x: from?.[0] ?? null,
    attacker_y: from?.[1] ?? null,
    attacker_z: from?.[2] ?? null,
    victim_x: at?.[0] ?? null,
    victim_y: at?.[1] ?? null,
    victim_z: at?.[2] ?? null,
  };
}

export function replayOf(change: Partial<Replay> = {}): Replay {
  return {
    version: 2,
    match_id: "m",
    round: 3,
    map: "de_mirage",
    tickrate: RATE,
    radar: { pos_x: -3230, pos_y: 1713, scale: 5, lower_below: null },
    start_tick: 0,
    freeze_end_tick: 640,
    end_tick: 2560,
    winner_side: "T",
    reason: "t_killed",
    ticks: TICKS,
    weapons: ["AK-47"],
    players: [
      player("me", "CT", [0, 0, 0], DEATH),
      player("far", "CT", [100, 0, 0]),
      player("near", "CT", [30, 0, 400]),
      player("t1", "T", [500, 0, 0]),
    ],
    kills: [kill(DEATH, "t1", "me", [0, 0, 0])],
    grenades: [],
    blinds: [],
    bomb: { events: [], planted_at: null },
    winprob: null,
    ...change,
  };
}

/** The round of a replay, which has one. */
export function roundOf(
  change: Partial<Replay> = {},
  opening: Opening = { me: "me" },
): ReliefRound {
  const round = reliefRound(replayOf(change), opening);
  if (!round) throw new Error("no round");
  return round;
}
