// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import english from "../messages/en.json";
import french from "../messages/fr.json";
import type { Advice, AdviceEvent, FollowUp, MatchSummary } from "../src/lib/api";
import { proofPlace } from "../src/lib/proof-nav";
import {
  costOf,
  evidenceByMatch,
  firstProofMap,
  onlyMap,
  priorityToKeep,
  roundsToWatch,
  sharedRounds,
} from "../src/lib/report";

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

describe("roundsToWatch", () => {
  it("opens the first proof in the order played, and counts rounds, not moments", () => {
    expect(roundsToWatch(EVIDENCE, MATCHES)).toMatchObject({
      first: { matchId: "early", round: 3, tick: 1680, event: 2000 },
      rounds: 3,
      proofs: 4,
      matches: [
        { matchId: "early", map: "de_nuke", rounds: [3, 7] },
        { matchId: "late", map: "de_nuke", rounds: [2] },
      ],
    });
  });

  it("names the rounds in the order played, whichever proof is opened first", () => {
    const far = (match: string, round: number, distance: number) => ({
      ...event(match, round, 1000),
      nearest_teammate_distance: distance,
    });
    const evidence = [far("late", 2, 1500), far("early", 3, 200), far("early", 7, 200)];
    expect(roundsToWatch(evidence, MATCHES)).toMatchObject({
      first: { matchId: "late", round: 2 },
      matches: [
        { matchId: "early", rounds: [3, 7] },
        { matchId: "late", rounds: [2] },
      ],
    });
  });

  it("leaves out a match that is not ready, or not in the session any more", () => {
    const [late, early] = MATCHES;
    const parsing = { ...early, status: "parsing" } as MatchSummary;
    expect(roundsToWatch(EVIDENCE, [late as MatchSummary, parsing])).toMatchObject({
      first: { matchId: "late", round: 2 },
      rounds: 1,
    });
    expect(roundsToWatch([event("gone", 1, 10)], MATCHES)).toBeNull();
    expect(roundsToWatch(EVIDENCE, [])).toBeNull();
    expect(roundsToWatch([], MATCHES)).toBeNull();
  });
});

describe("the button and the page it opens", () => {
  it("agree: the first proof, of as many rounds as it says", () => {
    const watch = roundsToWatch(EVIDENCE, MATCHES);
    if (!watch) throw new Error("a proof");
    const { matchId, round, tick, event: at } = watch.first;
    const finding = { rule_id: "trade.isolated_deaths", evidence: EVIDENCE } as Advice;
    const report = { advice: [finding], other_findings: [], match_list: MATCHES };
    const opened = { matchId, round, tick, event: at };
    expect(proofPlace(report, finding.rule_id, opened)).toMatchObject({
      place: 1,
      total: watch.proofs,
      rounds: watch.rounds,
      previous: null,
    });
  });
});

describe("firstProofMap", () => {
  const advice = (...evidence: AdviceEvent[]) => ({ evidence }) as Advice;
  const match_list = [
    { ...played("late", "2026-12-22T21:00:00Z"), map: "de_nuke" },
    { ...played("early", "2026-12-22T20:00:00Z"), map: "de_mirage" },
  ];

  it("is the map of the first priority's first proof, in the order played", () => {
    const first = advice(event("late", 2, 900), event("early", 7, 5000));
    expect(firstProofMap({ advice: [first], match_list })).toBe("de_mirage");
    const second = advice(event("late", 2, 900));
    expect(firstProofMap({ advice: [second, first], match_list })).toBe("de_nuke");
  });

  it("is none without a priority, or a match of the session behind it", () => {
    expect(firstProofMap({ advice: [], match_list })).toBeNull();
    expect(firstProofMap({ advice: [advice(event("gone", 1, 1))], match_list })).toBeNull();
  });
});

describe("costOf", () => {
  const args = (rounds_lost: number, rounds_touched: number) => ({ rounds_lost, rounds_touched });

  it("calls the rounds to watch when the button opens every one of them", () => {
    const watch = roundsToWatch(EVIDENCE, MATCHES);
    expect(watch?.rounds).toBe(3);
    // The large figure is the button's: never the rounds lost, which are some of them.
    expect(costOf(args(2, 3), watch)).toEqual({
      figure: 3,
      unit: "roundsToReview",
      among: "amongLost",
    });
    expect(costOf(args(0, 3), watch)).toEqual({
      figure: 3,
      unit: "roundsToReview",
      among: "noneLost",
    });
  });

  it("only says they are affected when a match is not ready, or the report gives some of them", () => {
    const some = roundsToWatch(EVIDENCE, MATCHES.slice(1));
    expect(some?.rounds).toBe(2);
    for (const watch of [some, null]) {
      expect(costOf(args(2, 3), watch).unit).toBe("roundsAffected");
      expect(costOf(args(0, 3), watch)).toEqual({
        figure: 3,
        unit: "roundsAffected",
        among: "noneLost",
      });
    }
    expect(costOf(args(4, 9), roundsToWatch(EVIDENCE, MATCHES)).unit).toBe("roundsAffected");
  });

  it("reads the same rounds in both languages, whatever was lost", () => {
    const said = (locale: "en" | "fr", touched: number, lost: number, place = "") =>
      createTranslator({
        locale,
        messages: locale === "en" ? english : french,
        namespace: "advice",
      })("costToWatch", { touched, lost, place });
    expect(said("fr", 9, 7, ", tous sur Cache")).toBe(
      "9 rounds à revoir, tous sur Cache, dont 7 perdus.",
    );
    expect(said("fr", 9, 0)).toBe("9 rounds à revoir, aucun perdu.");
    expect(said("fr", 1, 1)).toBe("1 round à revoir, et il est perdu.");
    expect(said("en", 9, 7, ", all on Cache")).toBe(
      "9 rounds to watch, all on Cache, 7 of them lost.",
    );
    expect(said("en", 1, 0)).toBe("1 round to watch, none lost.");
  });
});

describe("where a finding's rounds were played", () => {
  const on = (late: string, early: string) => [
    { ...played("late", "2026-12-22T21:00:00Z"), map: late },
    { ...played("early", "2026-12-22T20:00:00Z"), map: early },
  ];
  const early = EVIDENCE.filter((found) => found.match_id === "early");
  const map = (evidence: AdviceEvent[], matches: MatchSummary[], rounds_touched: number) =>
    onlyMap(roundsToWatch(evidence, matches), { rounds_touched }, matches);

  it("names the one map they are all on, in a session that has others", () => {
    expect(map(early, on("de_inferno", "de_cache"), 2)).toBe("de_cache");
  });

  it("says nothing of one map only, of several, or of rounds it does not have", () => {
    expect(map(early, on("de_cache", "de_cache"), 2)).toBeNull();
    expect(map(EVIDENCE, on("de_inferno", "de_cache"), 3)).toBeNull();
    expect(map(early, on("de_inferno", "de_cache"), 5)).toBeNull();
    expect(map([], on("de_inferno", "de_cache"), 0)).toBeNull();
  });
});

describe("sharedRounds", () => {
  it("counts the rounds another finding leads to, match by match", () => {
    const first = roundsToWatch(EVIDENCE, MATCHES);
    const next = roundsToWatch([event("early", 3, 1), event("late", 3, 1)], MATCHES);
    if (!first || !next) throw new Error("proofs");
    expect(sharedRounds(next, first)).toBe(1);
    expect(sharedRounds(first, first)).toBe(3);
    expect(sharedRounds(next, null)).toBe(0);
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
    const watch = roundsToWatch(EVIDENCE, MATCHES);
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
