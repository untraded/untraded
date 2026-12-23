// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import type { MatchStatus, UploadLine } from "../src/lib/api";
import { countdown, justAnalysed, onTheWay, pendingOf } from "../src/lib/first-report";

const NOW = new Date("2026-12-23T12:00:00Z");
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
const match = (mode: string, days: number, rounds: number | null = 22) => ({
  status: "ready" as MatchStatus,
  mode,
  played_at: ago(days),
  rounds_played: rounds,
});
const times = <T>(n: number, one: T): T[] => Array.from({ length: n }, () => one);

describe("onTheWay", () => {
  const row = (id: string, status: MatchStatus) => ({ id, status });
  const sent = (match_id: string, state: UploadLine["state"]) => ({ match_id, state });

  it("counts the matches being analysed, and nothing finished", () => {
    const matches = [
      row("a", "pending"),
      row("b", "parsing"),
      row("c", "ready"),
      row("d", "failed"),
    ];
    expect(pendingOf(matches).map((m) => m.id)).toEqual(["a", "b"]);
    expect(onTheWay(matches, [])).toBe(2);
  });

  it("adds the demos still downloading, a match in both counting once", () => {
    const uploads = [sent("a", "processing"), sent("x", "fetching"), sent("y", "refused")];
    expect(onTheWay([row("a", "pending")], uploads)).toBe(2);
  });

  it("counts demos sent that no list of matches has yet, as the API gives them", () => {
    expect(onTheWay([], [sent("a", "processing"), sent("b", "fetching")])).toBe(2);
  });

  it("trusts the match list for a match it already has", () => {
    expect(onTheWay([row("a", "ready")], [sent("a", "processing")])).toBe(0);
  });
});

describe("countdown", () => {
  it("has nothing to count without an analysed match", () => {
    expect(countdown([], NOW)).toBeNull();
    expect(countdown([{ ...match("faceit", 1), status: "parsing" }], NOW)).toBeNull();
  });

  it("counts the analysed matches of the last 30 days", () => {
    const matches = [match("faceit", 1), match("faceit", 29), match("faceit", 31)];
    expect(countdown(matches, NOW)).toMatchObject({ matches: 2, rounds: 44, reached: false });
  });

  it("needs both 5 matches and 100 rounds", () => {
    expect(countdown(times(5, match("faceit", 2, 20)), NOW)?.reached).toBe(true);
    expect(countdown(times(5, match("faceit", 2, 19)), NOW)?.reached).toBe(false);
    expect(countdown(times(4, match("faceit", 2, 30)), NOW)?.reached).toBe(false);
  });

  it("counts every mode together, as a reference does, and names the newest one's", () => {
    const mixed = [match("premier", 1), match("faceit", 2), match("faceit", 3)];
    expect(countdown(mixed, NOW)).toMatchObject({ mode: "premier", matches: 3, rounds: 66 });
  });

  it("takes the report's limits, and the usual ones when it gives none", () => {
    const matches = times(3, match("faceit", 2, 20));
    expect(countdown(matches, NOW, { matches: 3, rounds: 60 })?.reached).toBe(true);
    expect(countdown(matches, NOW, { matches: 0, rounds: 0 })).toMatchObject({
      needMatches: 5,
      needRounds: 100,
    });
  });

  it("does without a date or a round count", () => {
    const matches = [match("faceit", 1, null), { ...match("faceit", 1), played_at: null }];
    expect(countdown(matches, NOW)).toMatchObject({ matches: 1, rounds: 0 });
  });
});

describe("justAnalysed", () => {
  const sent = (minutes: number, state: UploadLine["state"]) => ({
    state,
    received_at: ago(minutes / 1440),
  });

  it("says so within the hour, never of an old demo nor of a refused one", () => {
    expect(justAnalysed([sent(5, "ready")], NOW)).toBe(true);
    expect(justAnalysed([sent(90, "ready")], NOW)).toBe(false);
    expect(justAnalysed([sent(5, "refused"), sent(5, "processing")], NOW)).toBe(false);
    expect(justAnalysed([], NOW)).toBe(false);
  });
});
