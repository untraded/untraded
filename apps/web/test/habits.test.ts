// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import type { Habit, HabitsReport } from "../src/lib/api";
import {
  aboveFellBack,
  byFamily,
  evidenceByMatch,
  HABIT_BAND_CHOICES,
  habitsHref,
  habitsNotice,
  habitValue,
  percentileRuler,
  percentileText,
  pickReference,
} from "../src/lib/habits";

function report(overrides: Partial<HabitsReport> = {}): HabitsReport {
  return {
    window_days: 30,
    matches: 17,
    compared_matches: 12,
    min_matches: 8,
    band: {
      low: 20000,
      high: 22500,
      source: "premier",
      used_low: 17500,
      used_high: 25000,
      players: 291,
    },
    reference: "level",
    habits: [],
    not_enough: [],
    ...overrides,
  };
}

function habit(overrides: Partial<Habit>): Habit {
  return {
    id: "trade.traded_death_pct",
    family: "duels",
    metric_id: "trade.traded_death_pct",
    version: "1.0.0",
    value: 0.27,
    median: 0.41,
    unit: "share",
    percentile: 12,
    percentile_reason: null,
    direction: "low_is_bad",
    cases: 212,
    chance: 0.003,
    rounds: 155,
    cost: 29.7,
    map: null,
    side: null,
    zone: null,
    evidence: [],
    ...overrides,
  };
}

describe("habitValue", () => {
  it("writes a share in whole percent and a sum in dollars", () => {
    expect(habitValue(0.274, "share", "en")).toBe("27 %");
    expect(habitValue(4380, "dollars", "en")).toBe("4,380 $");
    expect(habitValue(812.4, "units", "en")).toBe("812");
    expect(habitValue(1.84, "seconds", "en")).toBe("1.8 s");
    expect(habitValue(0.416, "per_round", "en")).toBe("0.42");
  });

  it("writes a missing value as a dash", () => {
    expect(habitValue(null, "share", "en")).toBe(habitValue(Number.NaN, "share", "en"));
  });
});

describe("habitsNotice", () => {
  it("says too few matches first", () => {
    expect(habitsNotice(report({ matches: 5, band: { ...report().band, low: null } }))).toBe(
      "too_few",
    );
  });

  it("tells no band from a band the instance does not publish", () => {
    const none = {
      low: null,
      high: null,
      source: null,
      used_low: null,
      used_high: null,
      players: null,
    };
    expect(habitsNotice(report({ band: none }))).toBe("no_band");
    expect(
      habitsNotice(
        report({ band: { ...report().band, used_low: null, used_high: null, players: null } }),
      ),
    ).toBe("unpublished");
    expect(habitsNotice(report())).toBeNull();
  });
});

describe("too few compared matches", () => {
  it("is said when the band is published but few Premier matches count", () => {
    expect(habitsNotice(report({ compared_matches: 3 }))).toBe("too_few_compared");
  });
});

describe("aboveFellBack", () => {
  it("tells the level above that is the player's own band", () => {
    const above = report({ reference: "above" });
    expect(aboveFellBack(above, report())).toBe(true);
    const higher = report({
      reference: "above",
      band: { ...report().band, used_low: 20000, used_high: 27500 },
    });
    expect(aboveFellBack(higher, report())).toBe(false);
    expect(aboveFellBack(report(), report())).toBe(false);
    expect(aboveFellBack(above, null)).toBe(false);
  });
});

describe("percentileText", () => {
  it("never writes a bottom 0 %", () => {
    expect(percentileText(0)).toBe("< 1");
    expect(percentileText(12)).toBe("12");
  });
});

describe("byFamily", () => {
  it("keeps the API's order within each family", () => {
    const found = byFamily([
      habit({ id: "a", cost: 9 }),
      habit({ id: "spot", family: "positions" }),
      habit({ id: "b", cost: 3 }),
      habit({ id: "eco", family: "economy" }),
    ]);
    expect(found.duels.map((h) => h.id)).toEqual(["a", "b"]);
    expect(found.economy.map((h) => h.id)).toEqual(["eco"]);
    expect(found.positions.map((h) => h.id)).toEqual(["spot"]);
  });
});

describe("percentileRuler", () => {
  it("places the percentile on the players' axis, better to the right", () => {
    expect(percentileRuler(12)).toEqual({
      percentile: 12,
      zone: 1,
      at: 12,
      median: 50,
      bandFrom: 10,
      bandTo: 90,
    });
    expect(percentileRuler(0)?.at).toBe(1);
    expect(percentileRuler(0)?.zone).toBe(0);
  });

  it("draws nothing without a percentile", () => {
    expect(percentileRuler(null)).toBeNull();
    expect(percentileRuler(Number.NaN)).toBeNull();
  });
});

describe("evidenceByMatch", () => {
  it("groups the rounds by match, in order, without repeats", () => {
    expect(
      evidenceByMatch([
        { match_id: "m1", round: 7 },
        { match_id: "m2", round: 3 },
        { match_id: "m1", round: 12 },
        { match_id: "m1", round: 7 },
      ]),
    ).toEqual([
      { matchId: "m1", rounds: [7, 12] },
      { matchId: "m2", rounds: [3] },
    ]);
  });
});

describe("the reference in the address", () => {
  it("is always explicit and only one the API knows", () => {
    expect(habitsHref("above")).toBe("/habits?reference=above");
    expect(pickReference("level")).toBe("level");
    expect(pickReference("x")).toBeUndefined();
    expect(pickReference(undefined)).toBeUndefined();
  });

  it("offers bands on the API's 2,500-point grid", () => {
    expect(HABIT_BAND_CHOICES.every((b) => b % 2500 === 0)).toBe(true);
  });
});
