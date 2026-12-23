// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// What the session report derives from its findings: where "watch the rounds" leads, the rounds to
// draw, and what it says next when it has no priority. Pure, tested without a browser.

import type { AdviceEvent, FollowUp, SessionReport } from "./api";
import { type Proof, playedMatches, proofsOf } from "./proof-nav";

type Matches = SessionReport["match_list"];

/** What "watch the rounds" opens, and how many rounds it says. */
export interface RoundsToWatch {
  first: Proof;
  rounds: number;
  /** The proofs in those rounds, which the viewer counts: a round may hold several. */
  proofs: number;
}

/**
 * The finding's first proof, in the viewer's own order, and the rounds it leads through from
 * there. `openable`: the matches that could be loaded, the others would open on nothing. `null`
 * when no proof can be opened.
 */
export function roundsToWatch(
  evidence: AdviceEvent[],
  matches: Matches,
  openable: { has: (matchId: string) => boolean },
): RoundsToWatch | null {
  const proofs = proofsOf(evidence, matches).filter((proof) => openable.has(proof.matchId));
  const first = proofs[0];
  if (!first) return null;
  const rounds = countRounds(proofs.map((p) => [p.matchId, p.round]));
  return { first, rounds, proofs: proofs.length };
}

/** How many rounds the evidence holds: a round flagged twice is one round to watch. */
export function evidenceRounds(evidence: AdviceEvent[]): number {
  return countRounds(evidence.map((event) => [event.match_id, event.round]));
}

const countRounds = (rounds: [match: string, round: number][]) =>
  new Set(rounds.map(([match, round]) => `${match} ${round}`)).size;

/** One match's share of a finding's evidence. */
export interface MatchEvidence {
  matchId: string;
  /** The moments of each round, in the order they happened. */
  rounds: Map<number, AdviceEvent[]>;
}

/**
 * The evidence by match, in the order played (as the viewer goes through it), then by round. A
 * match the session does not list comes last. Events on one instant (a flash on two teammates) are
 * one moment, as in the viewer.
 */
export function evidenceByMatch(evidence: AdviceEvent[], matches: Matches): MatchEvidence[] {
  const order = new Map(playedMatches(matches).map((match, i) => [match.id, i]));
  const place = (id: string) => order.get(id) ?? order.size;
  const groups = new Map<string, Map<number, AdviceEvent[]>>();
  for (const event of [...evidence].sort((a, b) => a.round - b.round || a.tick - b.tick)) {
    const rounds = groups.get(event.match_id) ?? new Map<number, AdviceEvent[]>();
    groups.set(event.match_id, rounds);
    const moments = rounds.get(event.round) ?? [];
    rounds.set(event.round, moments);
    if (!moments.some((known) => known.tick === event.tick)) moments.push(event);
  }
  return [...groups]
    .map(([matchId, rounds]) => ({ matchId, rounds }))
    .sort((a, b) => place(a.matchId) - place(b.matchId));
}

/**
 * The previous priority to keep in mind when a session gives none: the first one that has not
 * improved (`improved` judges it), else the first measured one. `null` without any.
 */
export function priorityToKeep(
  items: FollowUp[],
  improved: (item: FollowUp) => boolean,
): FollowUp | null {
  const measured = items.filter((item) => item.now !== null);
  return measured.find((item) => !improved(item)) ?? measured[0] ?? null;
}
