// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// What the match page derives from the API, pure (tested without a browser).

import type { Advice, MatchDetail, MetricValue } from "./api";
import { teamMatchHref } from "./teams";

/** A round a priority flags in this match, and the moment the 2D viewer opens on. */
export interface FlaggedRound {
  round: number;
  /** The first flagged moment of the round, a few seconds before the event. */
  tick: number;
  /** That moment's event: `tick` is clamped to the demo's start, the event is not. */
  event: number;
  /** How many moments the priority flags in the round. */
  moments: number;
}

/** A priority of the match's session, with the rounds of this match it flags. */
export interface PriorityInMatch {
  advice: Advice;
  rounds: FlaggedRound[];
}

/** The session's priorities that flag rounds of this match, in their order, rounds sorted. */
export function prioritiesIn(advice: Advice[], matchId: string): PriorityInMatch[] {
  const found: PriorityInMatch[] = [];
  for (const item of [...advice].sort((a, b) => a.priority - b.priority)) {
    const byRound = new Map<number, FlaggedRound>();
    for (const event of item.evidence) {
      if (event.match_id !== matchId) continue;
      const known = byRound.get(event.round);
      if (!known)
        byRound.set(event.round, {
          round: event.round,
          tick: event.goto_tick,
          event: event.tick,
          moments: 1,
        });
      else {
        known.moments += 1;
        if (event.goto_tick < known.tick) {
          known.tick = event.goto_tick;
          known.event = event.tick;
        }
      }
    }
    if (byRound.size > 0) {
      found.push({ advice: item, rounds: [...byRound.values()].sort((a, b) => a.round - b.round) });
    }
  }
  return found;
}

/** A flagged round's first moment, with the priority it is evidence for. */
export interface FlaggedMoment {
  tick: number;
  event: number;
  rule: string;
}

/** Each flagged round's first moment across the priorities, with the priority it comes from (the
 * first in their order on a tie). */
export function flaggedRounds(priorities: PriorityInMatch[]): Map<number, FlaggedMoment> {
  const flagged = new Map<number, FlaggedMoment>();
  for (const { advice, rounds } of priorities) {
    for (const r of rounds) {
      const known = flagged.get(r.round);
      if (!known || r.tick < known.tick)
        flagged.set(r.round, { tick: r.tick, event: r.event, rule: advice.rule_id });
    }
  }
  return flagged;
}

export type Side = "CT" | "T";

/** The side the player's team played in a round. */
export function sideOf(match: MatchDetail, round: number): Side | null {
  const found = match.rounds.find((r) => r.round === round);
  if (!found || !match.my_team) return null;
  return found.ct_team === match.my_team ? "CT" : "T";
}

/** Whether the player's team won a round; `null` when unknown. */
export function wonRound(match: MatchDetail, round: number): boolean | null {
  const found = match.rounds.find((r) => r.round === round);
  if (!found || !match.my_team || !found.winner_team) return null;
  return found.winner_team === match.my_team;
}

/** How many rounds the player's team played on each side. */
export function roundsBySide(match: MatchDetail): Record<Side, number> {
  const count = { CT: 0, T: 0 };
  if (!match.my_team) return count;
  for (const round of match.rounds) count[round.ct_team === match.my_team ? "CT" : "T"] += 1;
  return count;
}

/** One metric on each side, `undefined` when the API did not give it. */
export function bySide(
  metrics: MetricValue[],
  id: string,
): { ct: number | null | undefined; t: number | null | undefined } {
  const value = (scope: "ct" | "t") =>
    metrics.find((m) => m.metric_id === id && m.scope === scope)?.value;
  return { ct: value("ct"), t: value("t") };
}

/** Minutes between the start and the end of a match; `null` when unknown. */
export function minutes(start: string | null, end: string | null): number | null {
  if (!start || !end) return null;
  const span = (Date.parse(end) - Date.parse(start)) / 60_000;
  return Number.isFinite(span) && span > 0 ? Math.round(span) : null;
}

/**
 * The 2D viewer on a round, opened at `tick` when given: 5 s before a moment to review, which the
 * viewer then announces; or `at` a tick, with nothing to announce. In the player's own space, or in
 * a team's when `team` is its slug: the team's viewer keeps the rail on the team, and its breadcrumb
 * and previous and next rounds on the team's pages. On a team's viewer only, `playlist` is the
 * playlist it was opened from (its previous and next rounds are then the playlist's) and `comment` a
 * comment of the team's review to open on. Every link to a round goes through here.
 */
export function roundHref(
  matchId: string,
  round: number,
  where: {
    team?: string | null;
    tick?: number | null;
    at?: number | null;
    playlist?: string | null;
    comment?: string | null;
  } = {},
): string {
  const match = where.team
    ? teamMatchHref(where.team, matchId)
    : `/matches/${encodeURIComponent(matchId)}`;
  const base = `${match}/rounds/${round}`;
  const query = new URLSearchParams();
  for (const [key, tick] of [
    ["t", where.tick],
    ["at", where.at],
  ] as const) {
    if (typeof tick === "number" && Number.isInteger(tick) && tick >= 0) query.set(key, `${tick}`);
  }
  if (where.team && where.playlist) query.set("playlist", where.playlist);
  if (where.team && where.comment) query.set("c", where.comment);
  const search = query.toString();
  return search ? `${base}?${search}` : base;
}

/** The 2D viewer on a moment to review: opened at `tick` (before the event), the event at `event`,
 * and the priority's `rule`, which the round's banner names. `session`: the report it comes from,
 * whose other proofs the viewer then leads to; without it, the viewer looks for the match's. */
export function momentHref(
  matchId: string,
  round: number,
  moment: { tick: number; event: number; rule: string; session?: string | null },
): string {
  const query = `t=${moment.tick}&e=${moment.event}&p=${encodeURIComponent(moment.rule)}`;
  const session = moment.session ? `&s=${encodeURIComponent(moment.session)}` : "";
  return `${roundHref(matchId, round)}?${query}${session}`;
}

/** An address, without the punctuation that may close it (`url: …`, `'url'`, `(url)`). */
const ADDRESS = /\b[a-z][a-z0-9+.-]*:\/\/[^\s'"<>()]*[^\s'"<>().,:;]/gi;
/** An absolute path on the server, after a space, a quote, a bracket or `=`. */
const PATH = /(?<=^|[\s'"(=])\/[^\s'"()]+/g;
const LONGEST_ERROR = 200;

/**
 * What the page shows of the worker's error on a match that failed or is unavailable: its first
 * line (the type and the message, never the traceback under it), with any address replaced by
 * `[url]` (a download address may carry a signed token) and any server path by `[path]`, cut
 * short. `null` when nothing is left.
 */
export function errorSummary(error: string | null): string | null {
  const first = error?.split("\n", 1)[0]?.replace(ADDRESS, "[url]").replace(PATH, "[path]").trim();
  if (!first) return null;
  return first.length > LONGEST_ERROR ? `${first.slice(0, LONGEST_ERROR - 1)}…` : first;
}
