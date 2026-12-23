// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import type { Advice, MatchDetail, MetricValue, Round } from "../src/lib/api";
import {
  bySide,
  errorSummary,
  flaggedRounds,
  minutes,
  momentHref,
  prioritiesIn,
  roundHref,
  roundsBySide,
  sideOf,
  wonRound,
} from "../src/lib/match";

const round = (n: number, ct: "A" | "B", winner: "A" | "B" | null): Round => ({
  round: n,
  winner_side: winner === null ? null : winner === ct ? "CT" : "T",
  winner_team: winner,
  reason: "elimination",
  ct_team: ct,
  score_a: 0,
  score_b: 0,
  is_overtime: false,
  bomb_site: null,
  bomb_planted: false,
});

const match = {
  id: "m1",
  my_team: "B",
  rounds: [round(1, "A", "A"), round(2, "A", "B"), round(13, "B", null)],
} as MatchDetail;

const advice = (priority: number, events: [string, number, number][]): Advice =>
  ({
    id: `a${priority}`,
    priority,
    rule_id: "trade.untraded_deaths",
    evidence: events.map(([match_id, round, goto_tick]) => ({
      match_id,
      round,
      tick: goto_tick + 320,
      goto_tick,
    })),
  }) as Advice;

describe("match", () => {
  it("keeps the priorities that flag this match, in order, one box per round", () => {
    const found = prioritiesIn(
      [
        advice(2, [
          ["m1", 7, 900],
          ["m1", 3, 500],
          ["m1", 3, 400],
        ]),
        advice(3, [["other", 1, 100]]),
        advice(1, [["m1", 2, 200]]),
      ],
      "m1",
    );
    expect(found.map((p) => p.advice.priority)).toEqual([1, 2]);
    expect(found[1]?.rounds).toEqual([
      { round: 3, tick: 400, event: 720, moments: 2 },
      { round: 7, tick: 900, event: 1220, moments: 1 },
    ]);
  });

  it("keeps each flagged round's first moment and its priority", () => {
    const first = advice(1, [
      ["m1", 3, 500],
      ["m1", 7, 900],
    ]);
    const second = { ...advice(2, [["m1", 3, 400]]), rule_id: "util.team_flash" } as Advice;
    const flagged = flaggedRounds(prioritiesIn([first, second], "m1"));
    expect([...flagged.entries()].sort((a, b) => a[0] - b[0])).toEqual([
      [3, { tick: 400, event: 720, rule: "util.team_flash" }],
      [7, { tick: 900, event: 1220, rule: "trade.untraded_deaths" }],
    ]);
    expect(flaggedRounds([]).size).toBe(0);
  });

  it("links a round in the player's space, encoding the match id", () => {
    expect(roundHref("m 1", 4)).toBe("/matches/m%201/rounds/4");
    expect(roundHref("m", 4, { tick: 3250 })).toBe("/matches/m/rounds/4?t=3250");
    expect(roundHref("m", 4, { tick: 1.5 })).toBe("/matches/m/rounds/4");
    expect(roundHref("m", 4, { tick: -1 })).toBe("/matches/m/rounds/4");
    expect(roundHref("m", 4, { team: null })).toBe("/matches/m/rounds/4");
  });

  it("links a round in a team's space, under the team's match", () => {
    expect(roundHref("m1", 7, { team: "north" })).toBe("/teams/north/matches/m1/rounds/7");
    expect(roundHref("a/b", 7, { team: "north wind" })).toBe(
      "/teams/north%20wind/matches/a%2Fb/rounds/7",
    );
    expect(roundHref("m1", 7, { team: "north", tick: 0 })).toBe(
      "/teams/north/matches/m1/rounds/7?t=0",
    );
    expect(roundHref("m1", 7, { team: "north", at: 640 })).toBe(
      "/teams/north/matches/m1/rounds/7?at=640",
    );
    expect(roundHref("m1", 7, { team: "north", tick: null })).toBe(
      "/teams/north/matches/m1/rounds/7",
    );
  });

  it("keeps a team's playlist and comment in the address, never in the player's space", () => {
    expect(roundHref("m1", 7, { team: "north", playlist: "p-1" })).toBe(
      "/teams/north/matches/m1/rounds/7?playlist=p-1",
    );
    expect(roundHref("m1", 7, { team: "north", tick: 64, playlist: "p&1", comment: "c1" })).toBe(
      "/teams/north/matches/m1/rounds/7?t=64&playlist=p%261&c=c1",
    );
    expect(roundHref("m1", 7, { playlist: "p-1", comment: "c1" })).toBe("/matches/m1/rounds/7");
  });

  it("links a moment with its event and its priority", () => {
    expect(momentHref("m1", 3, { tick: 0, event: 120, rule: "util.team_flash" })).toBe(
      "/matches/m1/rounds/3?t=0&e=120&p=util.team_flash",
    );
    const moment = { tick: 0, event: 120, rule: "util.team_flash" };
    expect(momentHref("m1", 3, { ...moment, session: "s-1" })).toBe(
      "/matches/m1/rounds/3?t=0&e=120&p=util.team_flash&s=s-1",
    );
    expect(momentHref("m1", 3, { ...moment, session: null })).toBe(momentHref("m1", 3, moment));
  });

  it("reads sides and results from the player's team", () => {
    expect(sideOf(match, 1)).toBe("T");
    expect(sideOf(match, 13)).toBe("CT");
    expect(sideOf(match, 99)).toBeNull();
    expect(wonRound(match, 1)).toBe(false);
    expect(wonRound(match, 2)).toBe(true);
    expect(wonRound(match, 13)).toBeNull();
    expect(roundsBySide(match)).toEqual({ CT: 1, T: 2 });
    expect(roundsBySide({ ...match, my_team: null })).toEqual({ CT: 0, T: 0 });
  });

  it("splits a metric by side, undefined when missing", () => {
    const value = (scope: MetricValue["scope"], v: number | null): MetricValue => ({
      metric_id: "base.adr",
      version: "1.0.0",
      name: "ADR",
      unit: "damage_per_round",
      better: "higher",
      scope,
      value: v,
    });
    const metrics = [value("match", 80), value("ct", 90), value("t", null)];
    expect(bySide(metrics, "base.adr")).toEqual({ ct: 90, t: null });
    expect(bySide(metrics, "base.kast")).toEqual({ ct: undefined, t: undefined });
  });

  it("gives the length of a match in minutes", () => {
    expect(minutes("2026-10-20T12:00:00Z", "2026-10-20T12:38:20Z")).toBe(38);
    expect(minutes(null, "2026-10-20T12:38:00Z")).toBeNull();
    expect(minutes("2026-10-20T12:38:00Z", "2026-10-20T12:00:00Z")).toBeNull();
  });
});

describe("errorSummary", () => {
  it("keeps the first line only, without addresses or paths, cut short", () => {
    expect(errorSummary("demo is truncated")).toBe("demo is truncated");
    expect(errorSummary('ParseError: the parser failed\n  File "/app/x.py", line 3')).toBe(
      "ParseError: the parser failed",
    );
    expect(errorSummary("https://cdn.example/m.dem.bz2?token=secret: HTTP 404")).toBe(
      "[url]: HTTP 404",
    );
    expect(errorSummary("not an http(s) URL: 'ftp://a/b?k=1'")).toBe("not an http(s) URL: '[url]'");
    expect(errorSummary("No such file: '/app/store/demos/ab12.dem'")).toBe(
      "No such file: '[path]'",
    );
    expect(errorSummary("x".repeat(300))).toHaveLength(200);
    expect(errorSummary(null)).toBeNull();
    expect(errorSummary("\n  traceback")).toBeNull();
  });
});
