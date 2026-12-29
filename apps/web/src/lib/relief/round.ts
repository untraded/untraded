// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// A round as the model shows it, read from its replay (`docs/replay-format.md`): who stands where,
// how the player died and how far the closest teammate was, and the moment the page opens on.
// Whatever the replay lacks has its answer here, so that nothing drawn has to ask again. Pure.
import {
  angleBetween,
  between,
  bombCarrier,
  clock,
  clockText,
  type Frame,
  frameOf,
  killerless,
  type Level,
  levelOf,
  nearest,
  RADAR_MAPS,
  type Replay,
  type ReplayGrenade,
  type ReplayKill,
  type ReplayPlayer,
  type ReplayWinProb,
  type Sample,
  type Side,
  sampleAt,
  TWO_LEVELS,
} from "@/lib/replay";
import { curve, events, keyMoments, type Point, readAt, settled } from "@/lib/winprob";
import { ANSWER, LINE_END, readTick, walkTick } from "./pace";

/** Metres in a world unit. */
export const METRE = 0.0254;
/** How long a player without a sample stays where they were, in seconds, before they are gone. */
export const GONE_AFTER = 1;
/** A kill is shown a moment after it: the shot still in the air, the victim down. */
export const SHOWN_AFTER = 0.35;
/** How far before its event a moment is played from, when the link does not say. */
const LEAD = 5;

export interface Spot {
  x: number;
  y: number;
  z: number;
}

/** Someone a kill names, who may not be in the replay (a bot, a coach). */
export interface Person {
  id: string;
  name: string | null;
  side: Side | null;
  /** A bot: it has no name, and an id of its own, which is nobody's. */
  bot?: boolean;
  /** The dead player who had taken the bot over. */
  driver?: string | undefined;
}

export interface ReliefKill {
  tick: number;
  /** Null when nobody shot, or when the replay does not say who (`killerless`). */
  attacker: Person | null;
  victim: Person;
  weapon: string;
  headshot: boolean;
  teamKill: boolean;
  /** Where the shot came from; null for the bomb, a fall, or when unknown. */
  from: Spot | null;
  /** Where the victim fell; null for a bot, whose place the replay does not have. */
  at: Spot | null;
}

export interface ReliefPlayer {
  id: string;
  name: string;
  side: Side;
  /** The player the page is about. */
  mine: boolean;
  /** When and where they fell: their kill, else the last place they were alive. */
  fell: { tick: number; at: Spot; from: Spot | null } | null;
  /** From when they are off the model without having died: they left the match. */
  goneAt: number | null;
  states: ReplayPlayer;
}

/** The closest living teammate at the player's death, and the metres between the two. */
export interface Mate {
  id: string;
  name: string;
  at: Spot;
  metres: number;
  storey: Level;
}

/** The player's own death, as the signature draws it. */
export interface OwnDeath {
  tick: number;
  kill: ReliefKill;
  at: Spot;
  storey: Level;
  mate: Mate | null;
  /** Why there is no mate: nobody was left, the replay does not say where they were nor whether a
   * bot was left (`isFull`), or the page is not about that distance (`Opening.distance`). */
  why: "found" | "alone" | "unknown" | "unasked";
  /** Whether the whole team is accounted for (`isFull`): else a bot may have been nearer than `mate`. */
  full: boolean;
}

/** The moment the page opens on. */
export interface Moment {
  kind: "death" | "kill" | "tick";
  /** The event. */
  tick: number;
  /** What the still picture shows: a moment after the event. */
  shown: number;
  /** Where "play the moment" starts and stops. */
  from: number;
  until: number;
  kill: ReliefKill | null;
  storey: Level;
  /** Whether the page asked for it; else it is the round's own (`openingOf`). */
  asked: boolean;
}

export interface ReliefRound {
  map: string;
  number: number;
  tickrate: number;
  ticks: number[];
  /** What can be played, in ticks. */
  start: number;
  freezeEnd: number;
  end: number;
  /** When the round is over in the game: what happens after it changes nothing. */
  ended: number;
  /** The replay stops before the round does: `end` is its last moment. */
  truncated: boolean;
  me: string | null;
  players: ReliefPlayer[];
  kills: ReliefKill[];
  grenades: ReplayGrenade[];
  bomb: Replay["bomb"];
  planted: number | null;
  defused: number | null;
  exploded: number | null;
  death: OwnDeath | null;
  moment: Moment;
  winprob: ReplayWinProb | null;
  /** The counter-terrorists' chance over the round, 0 to 1, with one step for each instant
   * (`settled`): the one reading of it for the words, the figure and the border. Empty when the
   * model has none. */
  odds: Point[];
  /** World to the radar's 1024-pixel frame, or to a square fitted on the round (`mapped`: false). */
  frame: Frame;
  /** Whether the map has one of our radars, and the replay says where the round falls on it. */
  mapped: boolean;
  /** Whether the map has two storeys; `storeyOf` tells which one a height is on. */
  storeys: boolean;
  weapons: string[];
  radar: Replay["radar"];
}

export interface Opening {
  /** The player the page is about; null for nobody. */
  me: string | null;
  /** The moment to review: where its link opens the round, and its event (`?t=`, `?e=`). */
  start?: number | null;
  event?: number | null;
  /** Without a moment to review, the tick to open on (`?at=`). */
  at?: number | null;
  /** Whether the distance to the closest teammate is what the page is about: without it, the
   * player's death is shown with their killer, and no line is drawn to a teammate. */
  distance?: boolean;
}

/** The round of a replay; null when there is nothing in it to show (no sample, no player). */
export function reliefRound(replay: Replay, opening: Opening): ReliefRound | null {
  const last = replay.ticks.at(-1);
  if (last === undefined || replay.players.length === 0) return null;
  const known = RADAR_MAPS.has(replay.map) && replay.radar !== null;
  const radar = known ? replay.radar : null;
  const sides = new Map<string, Person>();
  for (const { steamid, name, side } of replay.players) {
    if (!sides.has(steamid)) sides.set(steamid, { id: steamid, name, side });
  }
  const person = (id: string): Person => sides.get(id) ?? { id, name: null, side: null };
  const fallen = new Set<string>();
  const kills = [...replay.kills]
    .sort((a, b) => a.tick - b.tick)
    .map((kill, i) => {
      // Nobody dies twice: the second time, it is the bot they had taken over.
      const twice = kill.victim !== null && fallen.has(kill.victim);
      if (kill.victim !== null) fallen.add(kill.victim);
      return killOf(kill, i, person, twice);
    });
  const players = [...sides.keys()].flatMap((id) => {
    const states = replay.players.find((p) => p.steamid === id);
    return states ? [playerOf(replay, states, kills, opening.me)] : [];
  });
  const me = players.some((p) => p.mine) ? opening.me : null;
  const truncated = last < replay.end_tick - replay.tickrate;
  const event = (type: string) => replay.bomb.events.find((e) => e.type === type)?.tick ?? null;
  const bare = {
    map: replay.map,
    number: replay.round,
    tickrate: replay.tickrate,
    ticks: replay.ticks,
    start: Math.min(replay.start_tick, last),
    freezeEnd: Math.min(replay.freeze_end_tick, last),
    ended: Math.min(
      replay.end_tick,
      event("defused") ?? Number.POSITIVE_INFINITY,
      event("exploded") ?? Number.POSITIVE_INFINITY,
    ),
    truncated,
    me,
    players,
    kills,
    grenades: replay.grenades,
    bomb: replay.bomb,
    planted: event("planted"),
    defused: event("defused"),
    exploded: event("exploded"),
    winprob: replay.winprob,
    odds: replay.winprob
      ? settled(
          curve(replay, replay.winprob),
          replay.winprob,
          kills,
          replay.reason === "elimination",
        )
      : [],
    frame: frameOf({ radar, players: replay.players }),
    mapped: known,
    storeys: known && TWO_LEVELS.has(replay.map) && replay.radar?.lower_below != null,
    weapons: replay.weapons,
    radar,
  };
  const found = ownDeath(bare);
  const death: OwnDeath | null =
    found?.mate && opening.distance === false ? { ...found, mate: null, why: "unasked" } : found;
  // What happens as the round ends, or once it is over, is still shown whole: the player's death,
  // whose line takes a moment to be read, and any action of the list, or the one asked for.
  const late = truncated ? [] : [...kills.map((k) => k.tick), ...lateMoments(replay, opening)];
  const end = Math.max(
    truncated ? last : replay.end_tick,
    death ? Math.ceil(death.tick + LINE_END * replay.tickrate) : 0,
    ...late.map((tick) => Math.ceil(tick + SHOWN_AFTER * replay.tickrate)),
  );
  const round = { ...bare, death, end };
  return { ...round, moment: openingOf(round, opening) };
}

/** When the bomb did something, and the moment asked for when a grenade is what happens on it. */
function lateMoments({ bomb, blinds, grenades }: Replay, { start, event }: Opening): number[] {
  const done = bomb.events.filter(({ type }) => type === "defused" || type === "exploded");
  const on = (tick: number | null) => tick !== null && event != null && Math.abs(tick - event) <= 1;
  const asked =
    start != null &&
    event != null &&
    (blinds.some(({ tick }) => on(tick)) || grenades.some((g) => on(g.detonate_tick)));
  return [...done.map(({ tick }) => tick), ...(asked ? [event] : [])];
}

/** A round before what is read from it. */
type Bare = Omit<ReliefRound, "death" | "end" | "moment">;

const botOf = (id: string, driver?: Person | null): Person => ({
  id: `bot ${id}`,
  name: null,
  side: driver?.side ?? null,
  bot: true,
  driver: driver?.id,
});

function killOf(
  kill: ReplayKill,
  index: number,
  person: (id: string) => Person,
  takenOver: boolean,
): ReliefKill {
  const { attacker, victim, attacker_x: x, attacker_y: y, attacker_z: z } = kill;
  const { victim_x, victim_y, victim_z } = kill;
  const own = attacker !== null && attacker === victim;
  const dead = victim === null ? null : person(victim);
  const fallen = dead && !takenOver ? dead : botOf(`${index} victim`, dead);
  const shooter = killerless(kill.weapon) === "bot" ? botOf(`${index} attacker`) : null;
  return {
    tick: kill.tick,
    // By their own hand: the same one twice, a bot taken over included.
    attacker: own ? fallen : attacker === null ? shooter : person(attacker),
    victim: fallen,
    weapon: kill.weapon,
    headshot: kill.headshot,
    teamKill: kill.team_kill,
    from: x === null || y === null || own ? null : { x, y, z: z ?? victim_z ?? 0 },
    at:
      victim_x === null || victim_y === null
        ? null
        : { x: victim_x, y: victim_y, z: victim_z ?? 0 },
  };
}

function playerOf(
  replay: Replay,
  states: ReplayPlayer,
  kills: ReliefKill[],
  me: string | null,
): ReliefPlayer {
  const kill = kills.find((k) => k.victim.id === states.steamid);
  let fell: ReliefPlayer["fell"] = kill?.at
    ? { tick: kill.tick, at: kill.at, from: kill.from }
    : null;
  if (!fell) {
    // No kill says it, or not where (the format allows it): the first sample they are no longer
    // alive in.
    const down = states.alive.findIndex((alive, i) => alive === 0 && states.alive[i - 1] === 1);
    const at = down > 0 ? spotIn(states, { i0: down - 1, i1: down - 1, f: 0 }) : null;
    if (at) fell = { tick: kill?.tick ?? replay.ticks[down] ?? 0, at, from: kill?.from ?? null };
  }
  let seen = states.x.length - 1;
  while (seen >= 0 && states.x[seen] == null) seen--;
  const lost = seen < replay.ticks.length - 1;
  return {
    id: states.steamid,
    name: states.name,
    side: states.side,
    mine: states.steamid === me,
    fell,
    goneAt: lost && !fell ? (replay.ticks[seen] ?? 0) + GONE_AFTER * replay.tickrate : null,
    states,
  };
}

function spotIn(states: ReplayPlayer, sample: Sample): Spot | null {
  const x = between(states.x, sample);
  const y = between(states.y, sample);
  return x === null || y === null ? null : { x, y, z: between(states.z, sample) ?? 0 };
}

export const storeyOf = (round: Pick<ReliefRound, "storeys" | "radar">, z: number): Level =>
  round.storeys ? levelOf(round, z) : "upper";

/** The metres between two places, height included, as the metric behind the finding counts them
 * (`duel.nearest_teammate_at_death`): never read off the model, whose heights are ranks. */
export const metresBetween = (a: Spot, b: Spot): number =>
  Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) * METRE;

function ownDeath(round: Bare): OwnDeath | null {
  const kill = round.kills.find((k) => k.victim.id === round.me);
  const mine = round.players.find((p) => p.mine);
  const at = mine?.fell?.at;
  if (!kill || !mine || !at) return null;
  const full = isFull(round, mine.side, kill.tick);
  const base = { tick: kill.tick, kill, at, storey: storeyOf(round, at.z), full };
  const mates = round.players.filter(
    (p) => !p.mine && p.side === mine.side && !(p.fell && p.fell.tick <= kill.tick),
  );
  if (mates.length === 0) return { ...base, mate: null, why: full ? "alone" : "unknown" };
  let mate: Mate | null = null;
  for (const other of mates) {
    const now = standing(round, other, kill.tick);
    if (!now || !up(other.states, sampleAt(round.ticks, kill.tick))) continue;
    const metres = metresBetween(at, now);
    if (!mate || metres < mate.metres) {
      const { x, y, z } = now;
      const storey = storeyOf(round, z);
      mate = { id: other.id, name: other.name, at: { x, y, z }, metres, storey };
    }
  }
  return { ...base, mate, why: mate ? "found" : "unknown" };
}

/** Whether the replay accounts for the five players of a side at a tick: each stands somewhere, or
 * was killed. One who never came, who left, or who is down without a kill to say it (leaving looks
 * the same) may have a bot in their place, which the replay does not list: how many are left, and who
 * is the closest, is then not known. */
export function isFull(round: Bare, side: Side, tick: number): boolean {
  const last = round.ticks.at(-1) ?? 0;
  const now = round.truncated ? tick : Math.min(last, tick);
  const known = round.players.filter(
    (p) =>
      p.side === side &&
      (round.kills.some((k) => k.victim.id === p.id && k.tick <= tick) ||
        (up(p.states, sampleAt(round.ticks, now)) && standing(round, p, now) !== null)),
  );
  return known.length >= 5;
}

/** Whether the replay has them alive at a sample: the last one before the instant, since a death
 * always has its own. */
const up = (states: ReplayPlayer, { i0 }: Sample) => states.alive[i0] !== 0;

/** Where a living player is at a tick, null when the replay does not say. */
function standing(
  round: Pick<ReliefRound, "ticks" | "tickrate">,
  player: ReliefPlayer,
  tick: number,
): Spot | null {
  const sample = sampleAt(round.ticks, tick);
  const last = round.ticks.at(-1) ?? 0;
  if (tick > last + GONE_AFTER * round.tickrate) return null;
  const spot = spotIn(player.states, sample);
  if (spot) return spot;
  // A gap: where they were, for a moment.
  for (let i = sample.i0; i >= 0; i--) {
    if (tick - (round.ticks[i] ?? 0) > GONE_AFTER * round.tickrate) return null;
    const held = spotIn(player.states, { i0: i, i1: i, f: 0 });
    if (held) return held;
  }
  return null;
}

export interface PlayerNow extends Spot {
  player: ReliefPlayer;
  /** `away`: not on the model (they left the match, or have not joined it yet). */
  state: "alive" | "dead" | "away";
  storey: Level;
  /** Degrees, counter-clockwise from the east, as the game has it. */
  yaw: number;
  hp: number;
  armor: number;
  weapon: string | null;
  /** Seconds of blindness left. */
  flash: number;
  scoped: boolean;
  defusing: boolean;
  /** Seconds since they fell; negative while they stand. */
  down: number;
}

/** Every player at a tick, in the round's order. */
export function playersAt(round: ReliefRound, tick: number): PlayerNow[] {
  const last = round.ticks.at(-1) ?? 0;
  // A death that ends the round is shown past its last sample: everyone stands where they were.
  const walk = round.truncated ? walkTick(round, tick) : Math.min(last, walkTick(round, tick));
  const sample = sampleAt(round.ticks, walk);
  return round.players.map((player) => {
    const { states, fell, goneAt } = player;
    const dead = fell !== null && tick >= fell.tick;
    const spot = dead ? fell.at : standing(round, player, walk);
    const here =
      spot !== null && (dead || ((goneAt === null || walk < goneAt) && up(states, sample)));
    const alive = here && !dead;
    const weapon = nearest(states.weapon, sample);
    return {
      player,
      state: !here ? "away" : dead ? "dead" : "alive",
      x: spot?.x ?? 0,
      y: spot?.y ?? 0,
      z: spot?.z ?? 0,
      storey: storeyOf(round, spot?.z ?? 0),
      yaw: angleBetween(states.yaw, sample) ?? 0,
      hp: alive ? (nearest(states.hp, sample) ?? 0) : 0,
      armor: alive ? (nearest(states.armor, sample) ?? 0) : 0,
      weapon: alive && weapon !== null ? (round.weapons[weapon] ?? null) : null,
      flash: alive ? (between(states.flash, sample) ?? 0) : 0,
      scoped: alive && nearest(states.scoped, sample) === 1,
      defusing: alive && nearest(states.defusing, sample) === 1,
      down: fell ? (tick - fell.tick) / round.tickrate : -1,
    };
  });
}

/** Who can still act at a tick, by side. */
export function aliveAt(round: ReliefRound, tick: number): Record<Side, number> {
  const count = { CT: 0, T: 0 };
  for (const { state, player } of playersAt(round, tick)) {
    if (state === "alive") count[player.side]++;
  }
  return count;
}

export interface BombNow {
  state: "carried" | "dropped" | "planted" | "exploded" | "defused";
  /** Who carries it. */
  by: string | null;
  at: Spot | null;
}

/** The bomb at a tick; null when the replay does not say. */
export function bombAt(round: ReliefRound, tick: number): BombNow | null {
  const { planted, defused, exploded, bomb } = round;
  if (planted !== null && tick >= planted) {
    const [x, y, z] = bomb.planted_at ?? [];
    const at = x === undefined || y === undefined ? null : { x, y, z: z ?? 0 };
    const state =
      defused !== null && tick >= defused
        ? "defused"
        : exploded !== null && tick >= exploded
          ? "exploded"
          : "planted";
    return { state, by: null, at };
  }
  const by = bombCarrier(round, tick);
  if (by) return { state: "carried", by, at: null };
  const drop = bomb.events.findLast((e) => e.type === "dropped" && e.tick <= tick);
  const carrier = round.players.find((p) => p.id === drop?.player);
  if (!drop || !carrier) return null;
  // The replay does not say where it lies: where its carrier was when they let it go.
  const at =
    carrier.fell && carrier.fell.tick <= drop.tick
      ? carrier.fell.at
      : standing(round, carrier, drop.tick);
  return at ? { state: "dropped", by: null, at } : null;
}

/** Where the bomb is, for the instant it is planted, defused or explodes; null at any other. */
export function bombDone(
  round: Pick<ReliefRound, "planted" | "defused" | "exploded" | "bomb" | "tickrate">,
  tick: number,
): Spot | null {
  const [x, y, z] = round.bomb.planted_at ?? [];
  const near = [round.planted, round.defused, round.exploded].some(
    (at) => at !== null && Math.abs(at - tick) < round.tickrate / 2,
  );
  return near && x !== undefined && y !== undefined ? { x, y, z: z ?? 0 } : null;
}

/** A side's chance of winning, 0 to 1, as the page writes it at a tick; null when the round has
 * none. */
export function chanceFor(round: ReliefRound, side: Side, tick: number): number | null {
  if (!round.winprob) return null;
  const ct = readAt(round.odds, readTick(round, tick)).after;
  return side === "CT" ? ct : 1 - ct;
}

/** The game's clock as the page writes it at a tick. */
export function clockAt(
  round: ReliefRound,
  tick: number,
): { kind: "freeze" | "round" | "bomb"; text: string } {
  const read = readTick(round, tick);
  const { kind, seconds } = clock(
    { tickrate: round.tickrate, freeze_end_tick: round.freezeEnd, bomb: round.bomb },
    read,
  );
  return { kind, text: clockText(seconds) };
}

/** The storey the player of the page is on at a tick (their death's, once dead); the upper one
 * without a player, or on a map with one storey. */
export function myStorey(round: Omit<ReliefRound, "moment">, tick: number): Level {
  if (!round.storeys) return "upper";
  const mine = round.players.find((p) => p.mine);
  if (!mine) return "upper";
  if (mine.fell && tick >= mine.fell.tick) return storeyOf(round, mine.fell.at.z);
  const { i0 } = sampleAt(round.ticks, tick);
  const heights = mine.states.z;
  // The last height known, else the next one.
  for (let i = i0; i >= 0; i--) if (heights[i] != null) return storeyOf(round, heights[i] ?? 0);
  const next = heights.find((z) => z !== null && z !== undefined);
  return next == null ? "upper" : storeyOf(round, next);
}

/**
 * The moment the page opens on: the one it asks for, if the round holds it; else the tick asked
 * for; else the player's death, their last kill, the action that weighed most on the round, or the
 * end of the freeze time.
 */
function openingOf(round: Omit<ReliefRound, "moment">, asked: Opening): Moment {
  const { me, kills, tickrate, start, end } = round;
  const own = kills.filter((k) => me !== null && (k.victim.id === me || k.attacker?.id === me));
  /** The action a tick is about. What happens on it comes first, whoever did it: a teammate's
   * death, or the player's flash, is not the player's own death half a second later. Only a tick
   * where nothing happens (an old link, which has no event) is given to what they did around it. */
  const actionOn = (tick: number): ReliefKill | null => {
    // The player dies as they kill, their killer or another: the death comes first.
    const fatal = round.death?.kill;
    const exact =
      fatal?.tick === tick
        ? fatal
        : (own.find((k) => k.tick === tick) ?? kills.find((k) => k.tick === tick));
    if (exact || isDoing(round, tick)) return exact ?? null;
    const apart = (k: ReliefKill) => Math.abs(k.tick - tick);
    return own.filter((k) => apart(k) <= tickrate).sort((a, b) => apart(a) - apart(b))[0] ?? null;
  };
  const event = asked.start == null ? null : (asked.event ?? asked.start + LEAD * round.tickrate);
  if (event !== null && event >= start && event <= end) {
    return momentOf(round, actionOn(event), event, asked.start ?? null, true);
  }
  if (asked.at != null && Number.isFinite(asked.at)) {
    // Within the round: a link made from a second rounded to a tenth may fall just past its end.
    const at = Math.max(start, Math.min(end, asked.at));
    return { ...momentOf(round, null, at, at, true), shown: at };
  }
  const mine = round.death?.kill ?? own.findLast((k) => k.attacker?.id === me);
  if (mine) return momentOf(round, mine, mine.tick, null, false);
  const heaviest = round.winprob ? keyMoments(events(round.winprob), 1)[0] : undefined;
  if (heaviest && heaviest.tick >= start && heaviest.tick <= end) {
    const kill = kills.find((k) => k.tick === heaviest.tick) ?? null;
    return momentOf(round, kill, heaviest.tick, null, false);
  }
  return { ...momentOf(round, null, round.freezeEnd, null, false), shown: round.freezeEnd };
}

/** Whether a kill is that of a killer by their own victim, on the same tick: they killed each
 * other. */
export const isAnswerTo = (kill: ReliefKill, fatal: ReliefKill): boolean =>
  kill.tick === fatal.tick &&
  kill.victim.id === fatal.attacker?.id &&
  kill.attacker?.id === fatal.victim.id &&
  kill !== fatal;

/** Whether a kill is the end, by its own hand, of a bot this player had taken over. It is not their
 * death, but they were driving: "a bot dies" would not tell them what they did. */
export const isOwnBot = ({ attacker, victim }: ReliefKill, player: string | null): boolean =>
  player !== null && victim.driver === player && attacker?.id === victim.id;

/** Whether something other than a kill happens on a tick: the bomb, a grenade of the player's, or
 * the round's end. */
function isDoing(round: Omit<ReliefRound, "moment">, tick: number): boolean {
  const { me, planted, defused, exploded, grenades, ended, end } = round;
  const thrown = grenades.some(
    (g) =>
      g.thrower === me &&
      me !== null &&
      [g.throw_tick, g.detonate_tick].some((at) => at !== null && Math.abs(at - tick) <= 1),
  );
  return thrown || [planted, defused, exploded, ended, end].includes(tick);
}

/** A kill, or an instant without one, as a moment of the round. */
export function momentOf(
  round: Omit<ReliefRound, "moment">,
  kill: ReliefKill | null,
  tick: number,
  from: number | null = null,
  asked = false,
): Moment {
  const { tickrate, start, end, death } = round;
  const at = kill?.tick ?? tick;
  const mine = death !== null && kill === death.kill;
  // About something else, it is over before the player's own death, which would take its place.
  const last = death && !mine && death.tick > at ? death.tick - 1 : end;
  const later = (seconds: number) => Math.min(last, at + seconds * tickrate);
  const shown = later(mine ? ANSWER : SHOWN_AFTER);
  const place = kill ? (kill.at ?? kill.from) : bombDone(round, at);
  return {
    kind: mine ? "death" : kill ? "kill" : "tick",
    tick: at,
    shown,
    from: Math.max(start, Math.min(from ?? at - LEAD * tickrate, at)),
    until: mine ? shown : later(2),
    kill,
    storey: place ? storeyOf(round, place.z) : myStorey(round, at),
    asked,
  };
}
