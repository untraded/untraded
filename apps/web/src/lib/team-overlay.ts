// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// A team's filtered rounds of one map laid over each other (`GET /teams/{slug}/rounds/overlay`),
// and what the radar shows of them at one instant: where everyone is and the way that led there, or
// the grenades or the kills up to then; and what a click points at. Pure, tested without a browser.
// The answer names nobody: a track is one player alive without a break, not a player (someone who
// comes back has two).

import type { RoundFilters } from "./api";
import { BOMB_SECONDS, type Level, MAX_STEP_MS, ROUND_SECONDS, type Side } from "./replay";
import { apiFilters, type RadarShow } from "./team-rounds";

/** In pixels of the 1024-pixel radar; a third number, 1, on the lower level. */
export type OverlayPoint = [number, number] | [number, number, 1];

export interface OverlayTrack {
  /** The second of the first position, from the end of freeze time. */
  from: number;
  /** x0, y0, x1, y1…: a position per second, until the death or the round's end. */
  p: number[];
  /** Per position, 1 on the lower level; absent on a map with one level. */
  low?: (0 | 1)[];
}

/** What the radar shows besides the positions: the kills, or the grenades of one kind. */
export type Events = Exclude<RadarShow, "positions">;
export type GrenadeKind = Exclude<Events, "kills">;

/** A grenade that went off before the round's end. */
export interface OverlayGrenade {
  /** When it is thrown: when it goes off is not in the answer. */
  t: number;
  side: Side;
  type: GrenadeKind;
  /** x0, y0, x1, y1…: six points at most, from the throw to where it goes off. */
  p: number[];
  low?: (0 | 1)[];
}

export interface OverlayKill {
  t: number;
  /** Null for the map, the bomb or a suicide. */
  killer: Side | null;
  /** Null for a bot nobody controls. */
  victim: Side | null;
  /** The killer's place, then the victim's. */
  from: OverlayPoint | null;
  at: OverlayPoint | null;
}

export interface OverlayRound {
  match_id: string;
  round: number;
  played_at: string;
  /** Ours. */
  side: Side;
  won: boolean;
  /** The score as the round starts. */
  score_us: number;
  score_them: number;
  /** A moment `t` of the round is the tick `freeze_end_tick + t * tickrate` of its replay. */
  freeze_end_tick: number;
  tickrate: number;
  /** From the end of freeze time to the round's end. */
  seconds: number;
  plant: { t: number; at: OverlayPoint | null } | null;
  tracks: Record<Side, OverlayTrack[]>;
  grenades: OverlayGrenade[];
  kills: OverlayKill[];
}

export interface TeamRoundOverlay {
  map: string;
  /** World units per pixel of the radar: a smoke's real size. Null without a round. */
  scale: number | null;
  /** The map has a lower level. */
  levels: boolean;
  /** The most rounds laid over each other: the first of the list. */
  limit: number;
  total: number;
  /** Among the first `limit` rounds, those without a replay to read. */
  unavailable: number;
  rounds: OverlayRound[];
}

/** Where the browser asks for the overlay, past the site's relay (`PUBLIC_API_PATH`). */
export function overlayPath(slug: string, map: string, filters: RoundFilters): string {
  return `/teams/${encodeURIComponent(slug)}/rounds/overlay?${apiFilters({ ...filters, map })}`;
}

/** The overlay as the API answered it, or why there is none: `busy` (too many requests are reading
 * rounds: what this one read is kept, asked again it goes on), or `failed`. Never throws. */
export async function readOverlay(
  response: Response,
): Promise<TeamRoundOverlay | "busy" | "failed"> {
  try {
    const body = (await response.json()) as (TeamRoundOverlay & { detail?: unknown }) | null;
    if (response.ok) return Array.isArray(body?.rounds) ? body : "failed";
    return response.status === 503 && body?.detail === "busy" ? "busy" : "failed";
  } catch {
    return "failed";
  }
}

/** What the rounds are lined up on: the end of freeze time, or the plant. */
export type Anchor = "start" | "plant";
/** Whose positions are drawn. */
export type Camp = "us" | "them" | "both";

/** For each anchor, how far the time goes and where it opens, in seconds. */
export const WINDOWS: Record<Anchor, { length: number; opens: number }> = {
  start: { length: ROUND_SECONDS, opens: 20 },
  plant: { length: BOMB_SECONDS, opens: 5 },
};
/** How much of the way behind a position is drawn, in seconds. */
export const TRAIL_SECONDS = 5;
/** The one speed the overlay plays at. */
export const PLAY_SPEED = 4;

/** Where the time opens. For the grenades and the kills it means "up to then": at the end, all of
 * them are in view at once. */
export function opensAt(anchor: Anchor, show: RadarShow): number {
  return show === "positions" ? WINDOWS[anchor].opens : WINDOWS[anchor].length;
}

/** The view shown, and what the others are found again with: where the positions were left, and the
 * kind of grenades last shown. */
export interface ViewMemory {
  show: RadarShow;
  left: { anchor: Anchor; time: number } | null;
  kind: GrenadeKind;
}

export function openingMemory(show: RadarShow): ViewMemory {
  return { show, left: null, kind: show === "positions" || show === "kills" ? "smoke" : show };
}

/** Turns to another view: the time it opens at, and what to remember from then on. The positions
 * open where they were left; the kills and the grenades at the end, or at the same time as each
 * other. `null` when it is the one shown already. */
export function turnTo(
  memory: ViewMemory,
  show: RadarShow,
  { anchor, time }: Pick<Moment, "anchor" | "time">,
): { time: number; memory: ViewMemory } | null {
  if (show === memory.show) return null;
  const kind = show === "positions" || show === "kills" ? memory.kind : show;
  if (show === "positions") {
    const { left } = memory;
    const back = left?.anchor === anchor ? left.time : opensAt(anchor, show);
    return { time: back, memory: { ...memory, show } };
  }
  return memory.show === "positions"
    ? { time: opensAt(anchor, show), memory: { show, kind, left: { anchor, time } } }
    : { time, memory: { ...memory, show, kind } };
}

/** The plant when the filters keep planted rounds only, else the start of the round. */
export function openingAnchor(filters: Pick<RoundFilters, "plant" | "situation">): Anchor {
  const planted = filters.plant !== null && filters.plant !== "none";
  return planted || filters.situation !== null ? "plant" : "start";
}

/** Where the time is `elapsed` ms of wall time after `time`: never past the anchor's window. */
export function playedTo(anchor: Anchor, time: number, elapsed: number): number {
  const ms = Math.min(MAX_STEP_MS, Math.max(0, elapsed));
  return Math.min(WINDOWS[anchor].length, time + (ms / 1000) * PLAY_SPEED);
}

/** Where a round is at the instant shown: under way, at that second of it; already over; or not
 * drawn at all, as it has no plant to be lined up on. */
export type Standing = { state: "live"; second: number } | { state: "over" | "noPlant" };

export function standing(
  round: Pick<OverlayRound, "seconds" | "plant">,
  anchor: Anchor,
  time: number,
): Standing {
  if (anchor === "plant" && !round.plant) return { state: "noPlant" };
  const second = anchor === "plant" && round.plant ? round.plant.t + time : time;
  return second > round.seconds ? { state: "over" } : { state: "live", second };
}

export interface Place {
  x: number;
  y: number;
  low: boolean;
}

/** The last whole second a round has positions for. Its length comes rounded to a tenth: 59.97 s
 * reads 60, and its last positions are those of second 59. */
export function lastSecond(round: Pick<OverlayRound, "seconds" | "tracks">): number {
  const last = Math.floor(round.seconds);
  if (last !== round.seconds) return last;
  const reached = [...round.tracks.CT, ...round.tracks.T].some(
    (track) => track.from + track.p.length / 2 - 1 >= last,
  );
  return reached ? last : last - 1;
}

/**
 * Where a track is at a second of its round, between its positions; `null` before it starts and
 * once it has ended: how long the player lived past the last second they were seen alive is not
 * known. A track that reaches the round's last second (`lastSecond`) goes on to its end.
 */
export function placeAt(track: OverlayTrack, second: number, end: number): Place | null {
  const last = track.p.length / 2 - 1;
  const at = second - track.from;
  if (last < 0 || at < 0) return null;
  if (at > last && track.from + last < end) return null;
  const i = Math.min(last, Math.floor(at));
  const j = Math.min(last, i + 1);
  const f = j === i ? 0 : at - i;
  const x0 = track.p[2 * i] ?? 0;
  const y0 = track.p[2 * i + 1] ?? 0;
  return {
    x: x0 + ((track.p[2 * j] ?? x0) - x0) * f,
    y: y0 + ((track.p[2 * j + 1] ?? y0) - y0) * f,
    low: track.low?.[f < 0.5 ? i : j] === 1,
  };
}

/** A position of the way behind a player: `age` in seconds before the instant shown. */
export interface Step extends Place {
  age: number;
}

/** The way that led to where a track is, the oldest position first and the present one last. */
export function trailOf(track: OverlayTrack, second: number, end: number): Step[] {
  const steps: Step[] = [];
  const add = (s: number) => {
    const place = placeAt(track, s, end);
    if (place) steps.push({ ...place, age: second - s });
  };
  const oldest = Math.max(track.from, second - TRAIL_SECONDS);
  if (oldest > second) return steps;
  add(oldest);
  for (let s = Math.floor(oldest) + 1; s < second; s++) add(s);
  if (second > oldest) add(second);
  return steps;
}

/** One player alive at the instant shown. */
export interface Spot extends Place {
  /** Their round, by its place in `rounds`. */
  round: number;
  side: Side;
  ours: boolean;
  trail: Step[];
}

/** What the time and the controls ask to see. */
export interface Moment {
  anchor: Anchor;
  time: number;
  camp: Camp;
}

/** Everyone alive at the instant shown, in the rounds still under way, on both levels; with the
 * way behind them when `trails`: only the drawing needs it. */
export function spotsAt(
  rounds: readonly OverlayRound[],
  { anchor, time, camp }: Moment,
  trails = false,
): Spot[] {
  const spots: Spot[] = [];
  rounds.forEach((round, index) => {
    const at = standing(round, anchor, time);
    if (at.state !== "live") return;
    const end = lastSecond(round);
    for (const side of ["CT", "T"] as const) {
      const ours = side === round.side;
      if (camp !== "both" && ours !== (camp === "us")) continue;
      for (const track of round.tracks[side]) {
        const place = placeAt(track, at.second, end);
        if (!place) continue;
        const trail = trails ? trailOf(track, at.second, end) : [];
        spots.push({ ...place, round: index, side, ours, trail });
      }
    }
  });
  return spots;
}

export function onLevel(place: Place, level: Level): boolean {
  return place.low === (level === "lower");
}

/** The level with the most players, or the most kills or grenades. */
export function busiestLevel(places: readonly Place[]): Level {
  const low = places.filter((place) => place.low).length;
  return low > places.length - low ? "lower" : "upper";
}

/** A kill or a grenade told from our side, whichever side is shown: theirs on one of ours is our
 * death. */
export type EventStory = "ourKill" | "ourDeath" | "theirKill" | "theirDeath" | "ours" | "theirs";

/** What a kill or a grenade puts on the radar: where one of a side kills, where one dies, where a
 * grenade goes off. */
export interface Mark extends Place {
  /** Their round, by its place in `rounds`. */
  round: number;
  /** Which kill or grenade of the answer it is: a kill may put two marks. */
  event: string;
  story: EventStory;
  /** Its second of the round. */
  t: number;
  /** Seconds after what the rounds are lined up on; negative before it. */
  since: number;
  shape: "kill" | "death" | "landing";
  side: Side;
  ours: boolean;
  /** A grenade's flight from the throw, or from the killer to the victim when both are known. */
  way: Place[];
}

const placeOf = (point: OverlayPoint): Place => ({
  x: point[0],
  y: point[1],
  low: point[2] === 1,
});

/** The side a kill counts for. Shooting a teammate is not a kill: only a death, as a suicide. */
const killerOf = (kill: OverlayKill): Side | null =>
  kill.killer === kill.victim ? null : kill.killer;

function killStory(kill: OverlayKill, ours: Side): EventStory {
  if (kill.victim === ours) return "ourDeath";
  if (kill.killer === ours) return "ourKill";
  return kill.victim === null ? "theirKill" : "theirDeath";
}

/** Every mark of a side or both, at any time, on both levels. A round without a plant has none when
 * they are lined up on it; nor has a kill whose place is not known. */
export function marksOf(
  rounds: readonly OverlayRound[],
  events: Events,
  { anchor, camp }: Pick<Moment, "anchor" | "camp">,
): Mark[] {
  const marks: Mark[] = [];
  rounds.forEach((round, index) => {
    if (anchor === "plant" && !round.plant) return;
    const zero = anchor === "plant" && round.plant ? round.plant.t : 0;
    const add = (
      event: Pick<Mark, "event" | "story" | "t" | "way">,
      shape: Mark["shape"],
      side: Side | null,
      at: Place | undefined,
    ) => {
      if (side === null || !at) return;
      const ours = side === round.side;
      if (camp !== "both" && ours !== (camp === "us")) return;
      // Tenths of a second: their difference is one too.
      const since = Math.round((event.t - zero) * 10) / 10;
      marks.push({ ...at, ...event, round: index, since, shape, side, ours });
    };
    const key = (i: number) => `${round.match_id}:${round.round}:${events}:${i}`;
    if (events === "kills") {
      round.kills.forEach((kill, i) => {
        const killer = killerOf(kill);
        const from = killer !== null && kill.from ? placeOf(kill.from) : undefined;
        const at = kill.at ? placeOf(kill.at) : undefined;
        const event = {
          event: key(i),
          story: killStory(kill, round.side),
          t: kill.t,
          way: from && at ? [from, at] : [],
        };
        add(event, "kill", killer, from);
        add(event, "death", kill.victim, at);
      });
      return;
    }
    round.grenades.forEach(({ type, side, t, p, low }, i) => {
      if (type !== events) return;
      const way: Place[] = [];
      for (let k = 0; 2 * k + 1 < p.length; k++) {
        way.push({ x: p[2 * k] ?? 0, y: p[2 * k + 1] ?? 0, low: low?.[k] === 1 });
      }
      const story = side === round.side ? "ours" : "theirs";
      add({ event: key(i), story, t, way }, "landing", side, way.at(-1));
    });
  });
  return marks;
}

/** The marks from what the rounds are lined up on to the instant shown. The window's end stands for
 * the round's: a round with a plant lasts longer than the 1:55 of the slider, and nothing of it may
 * go missing in silence. */
export function marksUpTo(marks: readonly Mark[], anchor: Anchor, time: number): Mark[] {
  // A sum of tenths may fall a hair short of the one it stands for.
  const until = time >= WINDOWS[anchor].length ? Number.POSITIVE_INFINITY : time + 1e-6;
  return marks.filter(({ since }) => since >= 0 && since <= until);
}

/** The marks from before what the rounds are lined up on: no instant shows them. */
export function marksBefore(marks: readonly Mark[]): Mark[] {
  return marks.filter(({ since }) => since < 0);
}

/** Why there is no mark to see on the level shown, `null` when there is one: none at all, none yet,
 * or only on the other level; lined up on the plant, only the rounds with one are spoken for, and
 * only from it on. */
export type EmptyReason =
  | "never"
  | "yet"
  | "level"
  | "neverPlanted"
  | "sincePlant"
  | "yetSincePlant"
  | "levelSincePlant";

export function emptyReason(
  anchor: Anchor,
  all: readonly Mark[],
  upTo: readonly Mark[],
  shown: readonly Mark[],
): EmptyReason | null {
  const planted = anchor === "plant";
  if (shown.length > 0) return null;
  if (upTo.length > 0) return planted ? "levelSincePlant" : "level";
  if (all.length === 0) return planted ? "neverPlanted" : "never";
  if (!planted) return "yet";
  return all.every(({ since }) => since < 0) ? "sincePlant" : "yetSincePlant";
}

/** The kills or the grenades of one round among these marks, in the order they come, one mark
 * each. */
export function eventsOf(marks: readonly Mark[], round: number): Mark[] {
  const found = new Map<string, Mark>();
  for (const mark of marks) {
    if (mark.round === round && !found.has(mark.event)) found.set(mark.event, mark);
  }
  return [...found.values()].sort((a, b) => a.t - b.t);
}

/** What screen readers are told of the round chosen. */
export interface Told {
  text: string;
  /** How many times "previous" or "next" had been used. */
  steps: number;
  /** The event reached with them while playing: told until another one is chosen. */
  reached: string | null;
}

/** What to tell of the round chosen, after what was `told`: `text` when paused; while playing,
 * its kills go by too fast, so nothing but the one "previous" or "next" was just used for. The same
 * object when nothing changes. */
export function tellRound(
  told: Told,
  now: { text: string; event: string | null; steps: number; playing: boolean },
): Told {
  const stepped = now.steps !== told.steps;
  const reached =
    now.playing && now.event !== null && (stepped || told.reached === now.event) ? now.event : null;
  const kept = reached === null ? "" : told.text;
  const text = !now.playing || (stepped && reached !== null) ? now.text : kept;
  return text === told.text && !stepped && reached === told.reached
    ? told
    : { text, steps: now.steps, reached };
}

/** The event after the one chosen, or before it (`by` -1), around the round's; the first or the
 * last when none is chosen. */
export function stepEvent(events: readonly Mark[], chosen: string | null, by: 1 | -1): Mark | null {
  const at = events.findIndex(({ event }) => event === chosen);
  const next = at < 0 ? (by > 0 ? 0 : -1) : at + by;
  return events.at(next % Math.max(1, events.length)) ?? null;
}

/** The level a map with two of them opens on: the busiest for what is shown. */
export function openingLevel(
  rounds: readonly OverlayRound[],
  show: RadarShow,
  moment: Moment,
): Level {
  return busiestLevel(
    show === "positions"
      ? spotsAt(rounds, moment)
      : marksUpTo(marksOf(rounds, show, moment), moment.anchor, moment.time),
  );
}

/** What a click may point at: a mark, and where its grenade was thrown from. */
export function handlesOf(marks: readonly Mark[]): (Place & { event: string })[] {
  return marks.flatMap((mark) => {
    const thrown = mark.shape === "landing" ? mark.way[0] : undefined;
    const { event } = mark;
    return [{ ...mark, event }, ...(thrown ? [{ ...thrown, event }] : [])];
  });
}

/** What is within `radius` of a point, the nearest first, each once: the rounds of players, or
 * events (`of`: which one a place stands for). */
export function nearest<P extends Place, K>(
  places: readonly P[],
  point: { x: number; y: number },
  radius: number,
  of: (place: P) => K,
): K[] {
  const near = places
    .map((place) => ({ what: of(place), far: Math.hypot(place.x - point.x, place.y - point.y) }))
    .filter(({ far }) => far <= radius)
    .sort((a, b) => a.far - b.far);
  return [...new Set(near.map(({ what }) => what))];
}

/** What a click chooses among those `near` it: the nearest; `again`, at the same place, the one
 * after the one chosen, back to the nearest after the last. None near: nothing. */
export function pick<K>(near: readonly K[], chosen: K | null, again: boolean): K | null {
  const at = again && chosen !== null ? near.indexOf(chosen) : -1;
  return near[(at + 1) % Math.max(1, near.length)] ?? null;
}

/** How long before a kill or a grenade the round's page opens, in seconds. */
const LEAD_SECONDS = 5;

/** The tick the round's page opens on to show an event coming. */
export function leadTick(
  round: Pick<OverlayRound, "freeze_end_tick" | "tickrate">,
  second: number,
): number {
  return Math.max(0, tickAt(round, second - LEAD_SECONDS));
}

/** The tick of a round's replay at one of its seconds: what the round's page opens on. */
export function tickAt(
  round: Pick<OverlayRound, "freeze_end_tick" | "tickrate">,
  second: number,
): number {
  return Math.round(round.freeze_end_tick + second * round.tickrate);
}

/** Seconds gone by, as `0:05`: whole ones, not yet the next. */
export function elapsedText(seconds: number): string {
  // A sum of tenths may fall a hair short of the second it stands for.
  const whole = Math.max(0, Math.floor(seconds + 1e-6));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}
