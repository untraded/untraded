// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// From one proof of a finding to the next in the 2D viewer: which moments the session's report
// gives as evidence, and where the one on screen stands among them. Pure, tested without a browser.

import type { AdviceEvent, SessionReport } from "./api";

/** A teammate within this distance could have traded (`isolation.radius` of the metrics), in the
 * game's units. */
export const CLOSE = 1000;

/** Whether a death shows less well why to stay close: a teammate was, and did not trade. The events
 * of an untraded death say how far the closest one was; the others say nothing of it. */
const beside = ({ nearest_teammate_distance: far }: AdviceEvent) =>
  typeof far === "number" && far <= CLOSE;

/** A moment a finding rests on, as the viewer opens it. */
export interface Proof {
  matchId: string;
  map: string | null;
  round: number;
  /** Where the viewer opens, a few seconds before the event, and the event itself. */
  tick: number;
  event: number;
}

/** Where a proof stands among its finding's (from 1), and its neighbours. */
export interface ProofPlace {
  place: number;
  total: number;
  /** The rounds they are in, which the report's button counts: a round may hold several. */
  rounds: number;
  previous: Proof | null;
  next: Proof | null;
}

/** The moment the viewer was opened on, from its address. */
export interface OpenedMoment {
  matchId: string;
  round: number;
  /** `?t=`, and `?e=` (absent from the oldest links). */
  tick: number;
  event: number | null;
}

/** What the proofs are read from in a session's report. */
export type ReportProofs = Pick<SessionReport, "advice" | "other_findings" | "match_list">;

/** The session named in the address (`?s=`), or `null` when it cannot be one. */
export function sessionParam(raw: unknown): string | null {
  return typeof raw === "string" && /^[0-9a-f-]{1,64}$/i.test(raw) ? raw : null;
}

/** A session's matches that can be opened (ready), in the order they were played. */
export function playedMatches(matches: SessionReport["match_list"]): SessionReport["match_list"] {
  const at = (match: { played_at: string | null }) =>
    match.played_at ? Date.parse(match.played_at) : Number.MAX_VALUE;
  return matches.filter((match) => match.status === "ready").sort((a, b) => at(a) - at(b));
}

/**
 * The finding's proofs, in the order they were played; of deaths nobody traded, first those where no
 * teammate was close, which show what the priority asks, then the others: they count as much, and
 * none is left out. Events on the same instant (one flash on
 * two teammates) are one proof: the viewer would open twice on the same picture. A match that
 * cannot be opened (not ready, or not in the session any more) is left out.
 */
export function proofsOf(evidence: AdviceEvent[], matches: SessionReport["match_list"]): Proof[] {
  const played = playedMatches(matches);
  const order = new Map(played.map((match, i) => [match.id, { i, map: match.map }]));
  const seen = new Set<string>();
  return evidence
    .filter((event) => {
      const key = `${event.match_id} ${event.round} ${event.tick}`;
      if (!order.has(event.match_id) || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort(
      (a, b) =>
        Number(beside(a)) - Number(beside(b)) ||
        (order.get(a.match_id)?.i ?? 0) - (order.get(b.match_id)?.i ?? 0) ||
        a.round - b.round ||
        a.tick - b.tick,
    )
    .map((event) => ({
      matchId: event.match_id,
      map: order.get(event.match_id)?.map ?? null,
      round: event.round,
      tick: event.goto_tick,
      event: event.tick,
    }));
}

/** How many different rounds: one flagged twice is one round to watch. */
export const countRounds = (rounds: [match: string, round: number][]) =>
  new Set(rounds.map(([match, round]) => `${match} ${round}`)).size;

/**
 * Where the opened moment stands among the proofs of the finding of `rule`, a priority or not.
 * `null` when the report does not hold this very moment (another player's link, a report
 * recomputed since): a neighbouring moment would be counted as the wrong proof.
 */
export function proofPlace(
  report: ReportProofs,
  rule: string,
  opened: OpenedMoment,
): ProofPlace | null {
  for (const finding of [...report.advice, ...(report.other_findings ?? [])]) {
    if (finding.rule_id !== rule) continue;
    const proofs = proofsOf(finding.evidence, report.match_list);
    const index = proofs.findIndex(
      (proof) =>
        proof.matchId === opened.matchId &&
        proof.round === opened.round &&
        (opened.event === null ? proof.tick === opened.tick : proof.event === opened.event),
    );
    if (index < 0) continue;
    return {
      place: index + 1,
      total: proofs.length,
      rounds: countRounds(proofs.map((proof) => [proof.matchId, proof.round])),
      previous: proofs[index - 1] ?? null,
      next: proofs[index + 1] ?? null,
    };
  }
  return null;
}

/** The reports the proofs are read from: each `null` when there is none, never a failure. */
export interface Reports {
  report: (session: string) => Promise<ReportProofs | null>;
  /** The session the opened match belongs to. */
  sessionOfMatch: () => Promise<string | null>;
}

/**
 * The session whose report holds the opened moment, and its place there: the session named in the
 * link, else the match's own (a link without one, another player's, or one whose session was
 * replaced by a new analysis). `null` when neither does.
 */
export async function findProof(
  rule: string,
  opened: OpenedMoment,
  named: string | null,
  reports: Reports,
): Promise<{ session: string; place: ProofPlace } | null> {
  const placeIn = async (session: string) => {
    const report = await reports.report(session);
    const place = report && proofPlace(report, rule, opened);
    return place ? { session, place } : null;
  };
  const found = named ? await placeIn(named) : null;
  if (found) return found;
  const own = await reports.sessionOfMatch();
  return own && own !== named ? placeIn(own) : null;
}
