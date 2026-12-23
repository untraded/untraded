// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// A team's filtered rounds of one map laid over each other (`GET /teams/{slug}/rounds/overlay`),
// and what the radar shows of them at one instant: where everyone is, the way that led there, the
// round a click points at. Pure, tested without a browser. The answer names nobody: a track is one
// player alive without a break, not a player (someone who comes back has two).

import type { RoundFilters } from "./api";
import { BOMB_SECONDS, type Level, MAX_STEP_MS, ROUND_SECONDS, type Side } from "./replay";
import { apiFilters } from "./team-rounds";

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
}

/** The API's answer, without what no view draws yet (grenades, kills, the map's scale). */
export interface TeamRoundOverlay {
  map: string;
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

/** The level with the most players: where a map with two of them opens. */
export function busiestLevel(spots: readonly Place[]): Level {
  const low = spots.filter((spot) => spot.low).length;
  return low > spots.length - low ? "lower" : "upper";
}

/** The rounds with a player within `radius` of a point, the nearest first, each once. */
export function roundsNear(
  spots: readonly Spot[],
  point: { x: number; y: number },
  radius: number,
): number[] {
  const near = spots
    .map((spot) => ({ round: spot.round, far: Math.hypot(spot.x - point.x, spot.y - point.y) }))
    .filter(({ far }) => far <= radius)
    .sort((a, b) => a.far - b.far);
  return [...new Set(near.map(({ round }) => round))];
}

/** The round a click chooses among those `near` it: the nearest; `again`, at the same place, the
 * one after the round chosen, back to the nearest after the last. None near: no round. */
export function pickRound(
  near: readonly number[],
  chosen: number | null,
  again: boolean,
): number | null {
  const at = again && chosen !== null ? near.indexOf(chosen) : -1;
  return near[(at + 1) % Math.max(1, near.length)] ?? null;
}

/** The tick of a round's replay at one of its seconds: what the 2D viewer opens on. */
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
