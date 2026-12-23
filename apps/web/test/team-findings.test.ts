// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import type { TeamFinding, TeamFindings, TeamSituation } from "@/lib/api";
import { HOME_DAYS, shares, situationFilters, stateOf } from "@/lib/team-findings";
import { countedIn, roundFiltersOf } from "@/lib/team-rounds";
import { filtersOf, PERIODS, statsHref } from "@/lib/team-stats";

const COUNT = { rounds: 40, won: 10, matches: 5 };
const SIDE: TeamSituation = { kind: "side", map: "de_nuke", side: "T", site: null, ...COUNT };
const PISTOL: TeamSituation = { kind: "pistol", map: null, side: null, site: null, ...COUNT };
const SITUATIONS: [TeamSituation, string][] = [
  [SIDE, "/teams/crew/rounds?map=de_nuke&days=90&side=T"],
  [
    { kind: "post_plant", map: "de_nuke", side: "T", site: "A", ...COUNT },
    "/teams/crew/rounds?map=de_nuke&days=90&side=T&plant=A",
  ],
  [
    { kind: "retake", map: "de_nuke", side: "CT", site: "B", ...COUNT },
    "/teams/crew/rounds?map=de_nuke&days=90&side=CT&plant=B",
  ],
  [PISTOL, "/teams/crew/rounds?days=90&buy=pistol"],
  [
    { kind: "full_buys", map: null, side: null, site: null, ...COUNT },
    "/teams/crew/rounds?days=90&buy=full&enemy_buy=full",
  ],
];
const FINDINGS: TeamFindings = {
  map: null,
  days: HOME_DAYS,
  type: "all",
  matches: 9,
  rounds: 200,
  pending: 0,
  compared: 6,
  work: [],
  strengths: [],
  closest: null,
  min_rounds: 20,
  min_matches: 3,
  margin: 0.05,
};
const FINDING: TeamFinding = {
  ...SIDE,
  against: "same_kind",
  others_rounds: 50,
  others_won: 30,
  gap: [-0.5, -0.1],
};

describe("situationFilters", () => {
  it.each(SITUATIONS)(
    "opens the round list on the situation's rounds: %o",
    (situation, address) => {
      const href = countedIn("crew", FINDINGS)(situationFilters(situation));
      expect(href).toBe(address);
      // The page reads back the same filters.
      const query = Object.fromEntries(new URL(href ?? "", "http://site").searchParams);
      expect(roundFiltersOf(query)).toMatchObject({ days: 90, ...situationFilters(situation) });
    },
  );

  it("keeps the map of the selection for a situation of every map", () => {
    const rounds = countedIn("crew", { ...FINDINGS, map: "de_nuke", type: "scrim" });
    expect(rounds(situationFilters(PISTOL))).toBe(
      "/teams/crew/rounds?map=de_nuke&days=90&type=scrim&buy=pistol",
    );
  });
});

describe("the home's period", () => {
  it("is one the stats and the round list can show", () => {
    expect(PERIODS).toContain(HOME_DAYS);
    const query = Object.fromEntries(
      new URL(statsHref("crew", FINDINGS), "http://site").searchParams,
    );
    expect(filtersOf(query)).toEqual({ map: null, days: HOME_DAYS, type: "all" });
  });
});

describe("shares", () => {
  it("compares with the other rounds of the same kind, or with 50 %", () => {
    expect(shares(FINDING)).toEqual({ here: 25, reference: 60 });
    expect(shares({ ...FINDING, against: "even", others_rounds: 0, others_won: 0 })).toEqual({
      here: 25,
      reference: 50,
    });
  });
});

describe("stateOf", () => {
  it("tells nothing beyond chance from too little to tell", () => {
    expect(stateOf({ ...FINDINGS, strengths: [FINDING] })).toBe("found");
    expect(stateOf(FINDINGS)).toBe("none");
    expect(stateOf({ ...FINDINGS, compared: 0 })).toBe("few");
    expect(stateOf({ ...FINDINGS, compared: 0, matches: 0, pending: 2 })).toBe("pending");
    expect(stateOf({ ...FINDINGS, compared: 0, matches: 0 })).toBe("empty");
  });
});
