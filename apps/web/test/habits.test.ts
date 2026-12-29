// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import type { Habit, HabitsReport } from "../src/lib/api";
import {
  bandEnds,
  bandUnit,
  byFamily,
  comparedMode,
  evidenceByMatch,
  faceitOff,
  faceitUnavailable,
  HABIT_BAND_CHOICES,
  HABIT_ELO_BAND_CHOICES,
  habitsHref,
  habitsNotice,
  habitValue,
  percentileRuler,
  percentileText,
  pickMode,
  pickReference,
  storedHabitSettings,
  switchableModes,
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
    expect(habitValue(0.274, "share", "en")).toBe("27%");
    expect(habitValue(4380, "dollars", "en")).toBe("4,380\u00a0$");
    expect(habitValue(812.4, "units", "en")).toBe("20.6\u00a0m");
    expect(habitValue(640, "units", "fr")).toBe("16,3\u00a0m");
    expect(habitValue(1.84, "seconds", "en")).toBe("1.8\u00a0s");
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

describe("FACEIT", () => {
  const noBand = {
    low: null,
    high: null,
    source: null,
    used_low: null,
    used_high: null,
    players: null,
  };
  const elo = {
    low: 2250,
    high: 2500,
    source: "faceit" as const,
    unit: "elo" as const,
    used_low: 2000,
    used_high: 2750,
    players: 81,
  };

  it("reads an API that predates FACEIT as Premier, in rating", () => {
    expect(comparedMode(report())).toBe("premier");
    expect(bandUnit(report())).toBe("rating");
    expect(switchableModes(report())).toEqual([]);
  });

  it("reads the mode and unit the API gives", () => {
    const faceit = report({ mode: "faceit", band: elo, modes: { premier: 0, faceit: 13 } });
    expect(comparedMode(faceit)).toBe("faceit");
    expect(bandUnit(faceit)).toBe("elo");
    expect(comparedMode(report({ mode: null, band: noBand }))).toBeNull();
  });

  it("offers the mode choice only when both modes have comparable matches", () => {
    expect(switchableModes(report({ modes: { premier: 0, faceit: 13 } }))).toEqual([]);
    expect(switchableModes(report({ modes: { premier: 9, faceit: 12 } }))).toEqual([
      "premier",
      "faceit",
    ]);
  });

  it("says FACEIT is unavailable on the instance before the missing band", () => {
    const off = report({
      mode: "faceit",
      band: noBand,
      not_enough: [{ id: "trade.traded_death_pct", reason: "faceit_unavailable" }],
    });
    expect(faceitUnavailable(off)).toBe(true);
    expect(habitsNotice(off)).toBe("faceit_unavailable");
    // A player forced to Premier without a rating: choosing a band by hand helps.
    expect(habitsNotice({ ...off, mode: "premier" })).toBe("no_band");
    expect(habitsNotice(report({ mode: "faceit", band: noBand }))).toBe("no_band");
  });

  it("knows FACEIT is off from the flag, or from the reason of an API without it", () => {
    expect(faceitOff(report())).toBe(false);
    expect(faceitOff(report({ faceit_available: true }))).toBe(false);
    expect(faceitOff(report({ faceit_available: false }))).toBe(true);
    expect(faceitOff(report({ not_enough: [{ id: "x", reason: "faceit_unavailable" }] }))).toBe(
      true,
    );
  });

  it("writes a band with its upper end included", () => {
    expect(bandEnds(2250, 2500, "en")).toEqual({ low: "2,250", high: "2,499" });
    expect(bandEnds(20000, 22500, "en")).toEqual({ low: "20,000", high: "22,499" });
  });

  it("keeps the mode in the address, and only one the API knows", () => {
    expect(habitsHref("level", "faceit")).toBe("/habits?reference=level&mode=faceit");
    expect(habitsHref("above", null)).toBe("/habits?reference=above");
    expect(pickMode("faceit")).toBe("faceit");
    expect(pickMode("auto")).toBeUndefined();
  });

  it("offers ELO bands on the API's 250 grid", () => {
    expect(HABIT_ELO_BAND_CHOICES.every((b) => b % 250 === 0)).toBe(true);
  });

  it("reads the stored setting, or guesses it from an older API", () => {
    const stored = {
      reference: "above" as const,
      mode: "faceit" as const,
      band: null,
      faceit_band: 2000,
    };
    expect(storedHabitSettings(report({ settings: stored }))).toEqual(stored);
    expect(
      storedHabitSettings(report({ band: { ...report().band, source: "manual", low: 15000 } })),
    ).toEqual({ reference: "level", mode: "auto", band: 15000, faceit_band: null });
    expect(
      storedHabitSettings(report({ mode: "faceit", band: { ...elo, source: "manual" } })),
    ).toEqual({ reference: "level", mode: "auto", band: null, faceit_band: 2250 });
  });
});
