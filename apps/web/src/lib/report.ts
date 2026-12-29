// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// What the session report derives from its findings: where "watch the rounds" leads, the rounds to
// draw, and what it says next when it has no priority. Pure, tested without a browser.

import type { Advice, AdviceEvent, FollowUp, SessionReport } from "./api";
import { countRounds, type Proof, playedMatches, proofsOf } from "./proof-nav";
import { isDrawn } from "./proof-view";

type Matches = SessionReport["match_list"];

/** What "watch the rounds" opens, and how many rounds it says. */
export interface RoundsToWatch {
  first: Proof;
  rounds: number;
  /** The proofs in those rounds, which the viewer counts: a round may hold several. */
  proofs: number;
  /** Those rounds' numbers, by match, in the order played. */
  matches: { matchId: string; map: string | null; rounds: number[] }[];
}

/**
 * The finding's first proof, in the viewer's own order, and the rounds it leads through from
 * there. It counts by the session's own list, as the home page, the report and the viewer all can:
 * they then say one number, even when the report could not load a match to draw its strip. `null`
 * when no proof can be opened.
 */
export function roundsToWatch(evidence: AdviceEvent[], matches: Matches): RoundsToWatch | null {
  const proofs = proofsOf(evidence, matches);
  const first = proofs[0];
  if (!first) return null;
  const rounds = countRounds(proofs.map((p) => [p.matchId, p.round]));
  const byMatch = new Map<string, RoundsToWatch["matches"][number]>();
  for (const { matchId, map, round } of proofs) {
    const match = byMatch.get(matchId) ?? { matchId, map, rounds: [] };
    byMatch.set(matchId, match);
    if (!match.rounds.includes(round)) match.rounds.push(round);
  }
  // Read as a list, whatever order the viewer goes through them in.
  for (const { rounds } of byMatch.values()) rounds.sort((a, b) => a - b);
  const listed = playedMatches(matches).flatMap(({ id }) => byMatch.get(id) ?? []);
  return { first, rounds, proofs: proofs.length, matches: listed };
}

/** The map of the first priority's first proof, whose light the page takes; `null` without one. */
export function firstProofMap({
  advice,
  match_list,
}: Pick<SessionReport, "advice" | "match_list">): string | null {
  return proofsOf(advice[0]?.evidence ?? [], match_list)[0]?.map ?? null;
}

/** The map a session's page is about: its first proof's, else the first one played that we have
 * drawn. A page without a proof then still has a model to show, and its light. */
export function sessionMap(report: Pick<SessionReport, "advice" | "match_list">): string | null {
  const drawn = playedMatches(report.match_list).find((match) => isDrawn(match.map));
  return firstProofMap(report) ?? drawn?.map ?? null;
}

/** The map whose picture opens the home page and the report: the first priority's first proof, else
 * nothing to show; without a priority, the session's map. */
export function pictureMap(report: Pick<SessionReport, "advice" | "match_list">): string | null {
  return report.advice.length > 0 ? firstProofMap(report) : sessionMap(report);
}

/**
 * What a finding cost, in large type (keys of `advice`): the rounds it touches, then how many of
 * them were lost. The rounds first: they are the ones the button under them opens, and "7
 * rounds lost of 9" reads as 7 to watch, or as the session's record. They are called rounds to
 * watch only when each of them can be opened (`watch`).
 */
export function costOf(
  { rounds_lost, rounds_touched }: Pick<Advice["args"], "rounds_lost" | "rounds_touched">,
  watch: Pick<RoundsToWatch, "rounds"> | null,
) {
  return {
    figure: rounds_touched,
    unit: watch?.rounds === rounds_touched ? "roundsToReview" : "roundsAffected",
    among: rounds_lost > 0 ? "amongLost" : "noneLost",
  } as const;
}

/** The one map all of a finding's rounds were played on, in a session that has others: a pattern
 * the numbers alone do not show. `null` when there is nothing to say, or when some of its rounds
 * cannot be opened and their map is not known here. */
export function onlyMap(
  watch: RoundsToWatch | null,
  { rounds_touched }: Pick<Advice["args"], "rounds_touched">,
  matches: Matches,
): string | null {
  const [first, ...others] = watch?.matches ?? [];
  if (!first?.map || watch?.rounds !== rounds_touched) return null;
  if (others.some(({ map }) => map !== first.map)) return null;
  const elsewhere = playedMatches(matches).some(({ map }) => map !== null && map !== first.map);
  return elsewhere ? first.map : null;
}

/** How many of a finding's rounds another one already leads to. */
export function sharedRounds(watch: RoundsToWatch, other: RoundsToWatch | null): number {
  const known = new Set(
    other?.matches.flatMap(({ matchId, rounds }) => rounds.map((round) => `${matchId} ${round}`)),
  );
  return watch.matches
    .flatMap(({ matchId, rounds }) => rounds.map((round) => `${matchId} ${round}`))
    .filter((round) => known.has(round)).length;
}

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
