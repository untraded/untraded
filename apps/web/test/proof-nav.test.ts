// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import type { Advice, AdviceEvent, MatchSummary, SessionReport } from "../src/lib/api";
import { findProof, proofPlace, proofsOf, sessionParam } from "../src/lib/proof-nav";

const event = (match_id: string, round: number, tick: number): AdviceEvent => ({
  match_id,
  round,
  tick,
  goto_tick: tick - 320,
});
const finding = (rule_id: string, evidence: AdviceEvent[]) => ({ rule_id, evidence }) as Advice;
const played = (id: string, map: string, played_at: string | null, status = "ready") =>
  ({ id, map, played_at, status }) as MatchSummary;

const DEATHS = "trade.untraded_deaths";
type Report = Pick<SessionReport, "advice" | "other_findings" | "match_list">;
// Newest match first, evidence in no order: the proofs follow the order they were played in.
const report: Report = {
  match_list: [
    played("late", "de_nuke", "2026-12-22T21:00:00Z"),
    played("early", "de_mirage", "2026-12-22T20:00:00Z"),
  ],
  advice: [
    finding(DEATHS, [
      event("late", 2, 900),
      event("early", 7, 5000),
      event("early", 3, 2000),
      event("early", 7, 4000),
    ]),
  ],
  other_findings: [finding("util.team_flashes", [event("early", 3, 2000)])],
};
const at = (matchId: string, round: number, tick: number, rule = DEATHS, from = report) =>
  proofPlace(from, rule, { matchId, round, tick: tick - 320, event: tick });

describe("proofPlace", () => {
  it("leads from proof to proof, within a round then across the matches", () => {
    const first = at("early", 3, 2000);
    expect(first).toMatchObject({ place: 1, total: 4, previous: null });
    expect(first?.next).toEqual({
      matchId: "early",
      map: "de_mirage",
      round: 7,
      tick: 3680,
      event: 4000,
    });
    expect(at("early", 7, 4000)).toMatchObject({
      place: 2,
      previous: { round: 3 },
      next: { round: 7, event: 5000 },
    });
    expect(at("early", 7, 5000)?.next).toMatchObject({ matchId: "late", map: "de_nuke", round: 2 });
  });

  it("ends on the last proof, with nothing after it", () => {
    expect(at("late", 2, 900)).toMatchObject({
      place: 4,
      total: 4,
      previous: { matchId: "early", event: 5000 },
      next: null,
    });
  });

  it("reaches every proof once by following the next one", () => {
    const seen: number[] = [];
    let place = at("early", 3, 2000);
    while (place?.next && seen.length < 10) {
      seen.push(place.place);
      const { matchId, round, tick, event } = place.next;
      place = proofPlace(report, DEATHS, { matchId, round, tick, event });
    }
    expect(seen).toEqual([1, 2, 3]);
    expect(place?.place).toBe(4);
  });

  it("puts first the deaths where no teammate was close, and leaves none out", () => {
    const death = (match: string, round: number, far: number | null) => ({
      ...event(match, round, 1000 * round),
      nearest_teammate_distance: far,
    });
    const evidence = [
      death("early", 5, 210),
      death("early", 3, 1750),
      death("late", 2, 1500),
      death("late", 9, 1000),
      // The closest one is not known: nothing says that they were near.
      death("early", 8, null),
    ];
    const order = proofsOf(evidence, report.match_list).map((p) => [p.matchId, p.round]);
    expect(order).toEqual([
      ["early", 3],
      ["early", 8],
      ["late", 2],
      ["early", 5],
      ["late", 9],
    ]);
    const mixed = { ...report, advice: [finding(DEATHS, evidence)] };
    expect(at("late", 2, 2000, DEATHS, mixed)).toMatchObject({
      place: 3,
      total: 5,
      rounds: 5,
      next: { matchId: "early", round: 5 },
    });
  });

  it("reads the other findings too, each with its own proofs", () => {
    expect(at("early", 3, 2000, "util.team_flashes")).toEqual({
      place: 1,
      total: 1,
      rounds: 1,
      previous: null,
      next: null,
    });
    // An API that predates them.
    const old = { ...report, other_findings: undefined } as unknown as Report;
    expect(at("early", 3, 2000, "util.team_flashes", old)).toBeNull();
  });

  it("finds the finding that holds the moment when a rule fired twice", () => {
    const twice: Report = {
      ...report,
      advice: [
        finding("pos.recurring_death_spot", [event("early", 3, 2000)]),
        finding("pos.recurring_death_spot", [event("late", 2, 900), event("late", 5, 1900)]),
      ],
    };
    expect(at("late", 5, 1900, "pos.recurring_death_spot", twice)).toMatchObject({
      place: 2,
      total: 2,
    });
  });

  it("counts one proof for two events on the same instant", () => {
    const flash = finding("util.team_flashes", [
      event("early", 3, 2000),
      event("early", 3, 2000),
      event("early", 4, 3000),
    ]);
    const both = { ...report, other_findings: [flash] };
    expect(at("early", 3, 2000, "util.team_flashes", both)).toMatchObject({
      total: 2,
      next: { round: 4 },
    });
  });

  it("leaves out the matches that cannot be opened", () => {
    const partial: Report = {
      ...report,
      match_list: [
        played("early", "de_mirage", null),
        played("late", "de_nuke", "2026-12-22T21:00:00Z", "failed"),
      ],
      advice: [finding(DEATHS, [event("early", 3, 2000), event("late", 2, 900), event("x", 1, 1)])],
    };
    expect(at("early", 3, 2000, DEATHS, partial)).toMatchObject({ total: 1, next: null });
  });

  it("matches a link without its event on the instant it opens at", () => {
    const opened = { matchId: "early", round: 7, tick: 3680, event: null };
    expect(proofPlace(report, DEATHS, opened)?.place).toBe(2);
  });

  it("is null for a moment, a match or a rule the report does not hold", () => {
    expect(at("early", 3, 2001)).toBeNull();
    expect(at("early", 4, 2000)).toBeNull();
    expect(at("other", 3, 2000)).toBeNull();
    expect(at("early", 3, 2000, "clutch.clutches_lost")).toBeNull();
    expect(at("early", 3, 2000, DEATHS, { ...report, advice: [] })).toBeNull();
  });
});

describe("findProof", () => {
  const opened = { matchId: "early", round: 3, tick: 1680, event: 2000 };
  /** The reports by session, the match's own session, and what was asked for. */
  const reports = (known: Record<string, Report>, own: string | null) => {
    const asked: string[] = [];
    return {
      asked,
      report: async (session: string) => {
        asked.push(session);
        return known[session] ?? null;
      },
      sessionOfMatch: async () => {
        asked.push("of match");
        return own;
      },
    };
  };

  it("reads the session the link names, and nothing else", async () => {
    const from = reports({ s1: report }, "s1");
    expect(await findProof(DEATHS, opened, "s1", from)).toMatchObject({
      session: "s1",
      place: { place: 1, total: 4 },
    });
    expect(from.asked).toEqual(["s1"]);
  });

  it("finds the match's session when the link names none, or one that is gone", async () => {
    for (const named of [null, "gone"]) {
      const found = await findProof(DEATHS, opened, named, reports({ s2: report }, "s2"));
      expect(found).toMatchObject({ session: "s2", place: { place: 1 } });
    }
  });

  it("is null without a session, so that the match's rounds lead on", async () => {
    expect(await findProof(DEATHS, opened, "gone", reports({}, null))).toBeNull();
    expect(await findProof(DEATHS, opened, null, reports({}, "gone"))).toBeNull();
    // The named session does not hold the moment: it is not read twice.
    const empty = reports({ s1: { ...report, advice: [] } }, "s1");
    expect(await findProof(DEATHS, opened, "s1", empty)).toBeNull();
    expect(empty.asked).toEqual(["s1", "of match"]);
  });
});

describe("sessionParam", () => {
  it("keeps an id, refuses anything else", () => {
    const id = "00000000-0000-0002-0000-000000000001";
    expect(sessionParam(id)).toBe(id);
    for (const raw of [undefined, "", "../me", "a b", ["a", "b"], "a".repeat(65)]) {
      expect(sessionParam(raw)).toBeNull();
    }
  });
});
