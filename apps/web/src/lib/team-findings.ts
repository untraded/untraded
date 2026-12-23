// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// What stands out in a team's rounds (`GET /teams/{slug}/findings`, `docs/team-findings.md`), on
// the team's home and at the head of its Stats page: each finding opens on the list of its rounds.

import type { RoundFilters, TeamFinding, TeamFindings, TeamSituation } from "./api";

/** The period the team's home reads, longer than its record's: a month of a team's matches is
 * rarely enough for anything to stand out. One of the periods of the round list. */
export const HOME_DAYS = 90;
/** The most the home shows of what to work on, and of what works. */
export const HOME_LINES = 3;

/** The filters of the round list that show exactly a situation's rounds, beside the selection's own
 * (map, period, type). The API tests hold each list to its count (`test_team_findings.py`). */
export function situationFilters(of: TeamSituation): Partial<RoundFilters> {
  if (of.kind === "pistol") return { buy: "pistol" };
  if (of.kind === "full_buys") return { buy: "full", enemyBuy: "full" };
  return { map: of.map, side: of.side, ...(of.site && { plant: of.site }) };
}

/** The shares a finding compares, 0 to 100: ours, and what it is compared with. */
export function shares(finding: TeamFinding): { here: number; reference: number } {
  const { rounds, won, against, others_rounds, others_won } = finding;
  return {
    here: (won / rounds) * 100,
    reference: against === "even" ? 50 : (others_won / others_rounds) * 100,
  };
}

/** What a selection has to say: findings, nothing beyond chance, or too little to tell, and why. */
export type FindingsState = "found" | "none" | "few" | "pending" | "empty";

export function stateOf(findings: TeamFindings): FindingsState {
  if (findings.work.length > 0 || findings.strengths.length > 0) return "found";
  if (findings.compared > 0) return "none";
  if (findings.matches > 0) return "few";
  return findings.pending > 0 ? "pending" : "empty";
}
