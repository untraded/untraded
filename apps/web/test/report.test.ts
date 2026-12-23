// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import type { AdviceEvent, FollowUp, MatchSummary } from "../src/lib/api";
import { evidenceByMatch, evidenceRounds, priorityToKeep, roundsToWatch } from "../src/lib/report";

const event = (match_id: string, round: number, tick: number): AdviceEvent => ({
  match_id,
  round,
  tick,
  goto_tick: tick - 320,
});
const played = (id: string, played_at: string | null, status = "ready") =>
  ({ id, map: "de_nuke", played_at, status }) as MatchSummary;

// Newest first, as the API lists them.
const MATCHES = [played("late", "2026-12-22T21:00:00Z"), played("early", "2026-12-22T20:00:00Z")];
const EVIDENCE = [
  event("late", 2, 900),
  event("early", 7, 5000),
  event("early", 3, 2000),
  event("early", 7, 4000),
];
const ALL = new Set(["late", "early"]);

describe("roundsToWatch", () => {
  it("opens the first proof in the order played, and counts rounds, not moments", () => {
    expect(roundsToWatch(EVIDENCE, MATCHES, ALL)).toMatchObject({
      first: { matchId: "early", round: 3, tick: 1680, event: 2000 },
      rounds: 3,
      proofs: 4,
    });
  });

  it("leaves out a match that could not be loaded, or is not in the session any more", () => {
    expect(roundsToWatch(EVIDENCE, MATCHES, new Set(["late"]))).toMatchObject({
      first: { matchId: "late", round: 2 },
      rounds: 1,
    });
    expect(roundsToWatch([event("gone", 1, 10)], MATCHES, new Set(["gone"]))).toBeNull();
    expect(roundsToWatch(EVIDENCE, MATCHES, new Set())).toBeNull();
    expect(roundsToWatch([], MATCHES, ALL)).toBeNull();
  });
});

describe("evidenceRounds", () => {
  it("counts a round flagged twice once, and the same round of two matches twice", () => {
    expect(evidenceRounds(EVIDENCE)).toBe(3);
    expect(evidenceRounds([event("early", 2, 1), event("late", 2, 1)])).toBe(2);
    expect(evidenceRounds([])).toBe(0);
  });
});

describe("evidenceByMatch", () => {
  it("groups by match in the order played, then by round and moment", () => {
    const groups = evidenceByMatch(EVIDENCE, MATCHES);
    expect(groups.map((g) => [g.matchId, [...g.rounds.keys()]])).toEqual([
      ["early", [3, 7]],
      ["late", [2]],
    ]);
    expect(groups[0]?.rounds.get(7)?.map((e) => e.tick)).toEqual([4000, 5000]);
  });

  it("starts on the round the button opens", () => {
    const [first] = evidenceByMatch(EVIDENCE, MATCHES);
    const watch = roundsToWatch(EVIDENCE, MATCHES, ALL);
    expect([first?.matchId, [...(first?.rounds.keys() ?? [])][0]]).toEqual([
      watch?.first.matchId,
      watch?.first.round,
    ]);
  });

  it("puts a match the session does not list last, and keeps one moment per instant", () => {
    const groups = evidenceByMatch(
      [event("gone", 1, 10), event("early", 3, 20), event("early", 3, 20)],
      MATCHES,
    );
    expect(groups.map((g) => g.matchId)).toEqual(["early", "gone"]);
    expect(groups[0]?.rounds.get(3)).toHaveLength(1);
  });
});

describe("priorityToKeep", () => {
  const item = (rule_id: string, now: number | null) => ({ rule_id, now }) as FollowUp;
  const improved = (found: FollowUp) => (found.now ?? 0) < 1;

  it("keeps the first one that has not improved", () => {
    expect(priorityToKeep([item("a", 0), item("b", 2), item("c", 2)], improved)?.rule_id).toBe("b");
  });

  it("falls back on the first measured one", () => {
    expect(priorityToKeep([item("a", null), item("b", 0)], improved)?.rule_id).toBe("b");
    expect(priorityToKeep([item("a", null)], improved)).toBeNull();
    expect(priorityToKeep([], improved)).toBeNull();
  });
});
