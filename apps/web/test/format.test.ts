// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import type { MatchStatus, Result } from "@/lib/api";
import french from "../messages/fr.json";
import { pickLocale } from "../src/i18n/locale";
import { isTimeZone, pickTimeZone } from "../src/i18n/time-zone";
import {
  byPeriod,
  bytes,
  byWeek,
  compare,
  DIRECTION_ARROW,
  dateRange,
  day,
  dayStarts,
  delta,
  deltaOf,
  difference,
  direction,
  family,
  gap,
  gapPercent,
  gapTrend,
  gapWords,
  hours,
  isShare,
  killDiff,
  localDate,
  MINUS,
  mapName,
  metric,
  monday,
  number,
  percent,
  period,
  placeName,
  pluralLabel,
  referenceGap,
  relative,
  relativeGap,
  score,
  shortDay,
  shownDifference,
  shownGap,
  signed,
  tally,
  time,
  trend,
  twelveHours,
  verdict,
  weekdayDay,
} from "../src/lib/format";

const line = {
  kills: 20,
  deaths: 14,
  adr: 81.4,
  kast: 72.2,
  hltv1: 1.18,
  untraded: 1.05,
  untraded_deaths: 3,
};

describe("format", () => {
  it("knows which language writes a time in two halves of a day", () => {
    expect(twelveHours("en")).toBe(true);
    expect(twelveHours("fr")).toBe(false);
  });

  it("puts a number in a label", () => {
    const label = { one: "{count} autre match", other: "{count} autres matchs" };
    const said = [0, 1, 2, 64].map((count) => pluralLabel(label, count, "fr"));
    expect(said).toEqual(["0 autre match", "1 autre match", "2 autres matchs", "64 autres matchs"]);
    expect(pluralLabel({ one: "{count} match", other: "{count} matches" }, 0, "en")).toBe(
      "0 matches",
    );
  });

  it("formats numbers per language, with a dash when undefined", () => {
    expect(number(1.184, "en", 2)).toBe("1.18");
    expect(number(1.184, "fr", 2)).toBe("1,18");
    expect(number(null, "en")).toBe("–");
    expect(number(Number.NaN, "en")).toBe("–");
    expect(percent(72.2, "en")).toBe("72%");
  });

  it("signs the kill difference, with the minus sign", () => {
    expect(killDiff(line)).toBe("+6");
    expect(killDiff({ ...line, kills: 10 })).toBe("−4");
    expect(killDiff({ ...line, kills: 14 })).toBe("0");
    expect(killDiff({ ...line, kills: null })).toBe("–");
    expect(killDiff(null)).toBe("–");
  });

  it("names maps and shows the score from the player's side", () => {
    expect(mapName("de_ancient")).toBe("Ancient");
    expect(mapName("cs_italy")).toBe("Italy");
    expect(score(4, 11, "A")).toBe("4 – 11");
    expect(score(4, 11, "B")).toBe("11 – 4");
    expect(score(null, 11, "A")).toBe("–");
  });
});

describe("pickLocale", () => {
  it("prefers the cookie, then the browser's best supported language", () => {
    expect(pickLocale("fr", "en-US,en;q=0.9")).toBe("fr");
    expect(pickLocale(undefined, "de-DE,fr;q=0.8,en;q=0.5")).toBe("fr");
    expect(pickLocale(undefined, "en;q=0.3,fr-FR;q=0.9")).toBe("fr");
    expect(pickLocale("xx", "de")).toBe("en");
    expect(pickLocale(undefined, null)).toBe("en");
  });
});

describe("metric values", () => {
  it("follows the unit, or two decimals per round", () => {
    expect(metric(54.36, "pct", "value", "en")).toBe("54.4%");
    expect(metric(81.44, "damage_per_round", "value", "fr")).toBe("81,4");
    expect(metric(0.7354, "count", "per_round", "en")).toBe("0.74");
    expect(metric(1.5, "seconds", "value", "en")).toBe("1.50\u00a0s");
    expect(metric(null, "pct", "value", "en")).toBe("–");
  });

  it("signs differences, with no sign once rounded to zero", () => {
    expect(delta(-0.123, "count", "per_round", "fr")).toBe("−0,12");
    expect(delta(0.001, "ratio", "value", "en")).toBe("0.00");
    expect(delta(-4, "seconds", "value", "en")).toBe("−4.00\u00a0s");
    expect(delta(null, "ratio", "value", "en")).toBe("–");
  });

  it("writes a difference between two shares in points, never in %", () => {
    expect(isShare("pct", "value")).toBe(true);
    // A share counted per round is a count, not a share.
    expect(isShare("pct", "per_round")).toBe(false);
    expect(delta(3.21, "pct", "value", "en")).toBe("+3.2\u00a0pts");
    expect(delta(-9, "pct", "value", "fr")).toBe("−9,0\u00a0pts");
  });

  it("groups metrics by family and writes days and ranges", () => {
    expect(family("trade.untraded_deaths")).toBe("trade");
    expect(day("2026-10-18", "en")).toBe("Oct 18, 2026");
    expect(dateRange("2026-10-19T18:00:00Z", "2026-10-19T19:30:00Z", "en", "UTC")).toMatch(/–/);
  });
});

describe("signed", () => {
  it("signs as the number moves, with the minus sign, and drops the sign of a zero", () => {
    expect(signed(0.114, "fr", 2)).toBe("+0,11");
    expect(signed(-1.26, "en", 1)).toBe(`${MINUS}1.3`);
    expect(signed(-1.26, "en", 1)).not.toContain("-");
    expect(signed(-0.004, "en", 2)).toBe("0.00");
    expect(signed(0, "en")).toBe("0");
    expect(signed(-0, "en")).toBe("0");
    expect(signed(12.6, "en", 0, "%")).toBe("+13%");
    expect(signed(-9, "fr", 1, "\u00a0pts")).toBe("−9,0\u00a0pts");
  });

  it("writes a dash when there is no number", () => {
    expect(signed(null, "en")).toBe("–");
    expect(signed(undefined, "en")).toBe("–");
    expect(signed(Number.NaN, "en")).toBe("–");
    expect(signed(Number.POSITIVE_INFINITY, "en")).toBe("–");
  });
});

describe("shownDifference", () => {
  it("takes the difference of the values as displayed, so it never contradicts them", () => {
    // 51.14 and 71.46 show as 51.1 and 71.5: −20.4, not the exact −20.32 (−20.3).
    expect(shownDifference(51.14, 71.46, 1)).toBe(-20.4);
    expect(signed(shownDifference(51.14, 71.46, 1), "en", 1)).toBe("−20.4");
    // ADR shown whole: 80.6 (81) against 75.4 (75) is +6, not +5.
    expect(shownDifference(80.6, 75.4, 0)).toBe(6);
    // A K-D shown whole against a mean with one decimal: +1 against 1.3 is −0.3.
    expect(shownDifference(1, 1.26, 1, 0)).toBe(-0.3);
    expect(shownDifference(0.1 + 0.2, 0.3, 2)).toBe(0);
  });

  it("is null without both values", () => {
    expect(shownDifference(null, 1, 2)).toBeNull();
    expect(shownDifference(1, undefined, 2)).toBeNull();
    expect(shownDifference(Number.NaN, 1, 2)).toBeNull();
  });
});

describe("direction", () => {
  it("shows which way the number went, not whether it is better", () => {
    expect(direction(0.3)).toBe("flat");
    expect(direction(0.3, 1)).toBe("up");
    expect(direction(-2)).toBe("down");
    expect(direction(null)).toBe("flat");
    expect(DIRECTION_ARROW.up).toBe("▲");
    expect(DIRECTION_ARROW.down).toBe("▼");
    expect(DIRECTION_ARROW.flat).toBe("");
  });
});

describe("trend", () => {
  const base = {
    metric_id: "base.adr",
    version: "1.0.0",
    name: "ADR",
    unit: "damage_per_round",
    basis: "value" as const,
    session: 80,
    reference: 75,
    delta: 5,
    cases: null,
    signed: false,
  };
  it("reads the metric's direction", () => {
    expect(trend({ ...base, better: "higher" })).toBe("better");
    expect(trend({ ...base, better: "lower" })).toBe("worse");
    expect(trend({ ...base, better: "lower", session: 70, delta: -5 })).toBe("better");
    expect(trend({ ...base, better: "neutral" })).toBe("same");
  });
  it("calls a difference that rounds to zero the same", () => {
    expect(trend({ ...base, better: "higher", session: 75.04, delta: 0.04 })).toBe("same");
    expect(trend({ ...base, better: "higher", session: null, delta: null })).toBe("same");
  });
  it("judges the difference as displayed", () => {
    // 75.06 and 75.04 both show as 75.1 and 75.0 (one decimal): +0.1, better.
    expect(
      trend({ ...base, better: "higher", session: 75.06, reference: 75.04, delta: 0.02 }),
    ).toBe("better");
  });
});

describe("gapWords", () => {
  it("says which way the number went, and too much only of what is worse", () => {
    expect(gapWords("+0,05", "lower", "worse")).toEqual({ way: "tooMuch", size: "0,05" });
    expect(gapWords("+0,02", "lower", "same")?.way).toBe("more");
    expect(gapWords("−0,05", "lower", "better")?.way).toBe("less");
    expect(gapWords("−6", "higher", "worse")?.way).toBe("less");
    expect(gapWords("+4.0\u00a0pts", "higher", "better")).toEqual({
      way: "more",
      size: "4.0\u00a0pts",
    });
    expect(gapWords("0.00", "lower", "same")).toBeNull();
    expect(gapWords("–", "lower", "same")).toBeNull();
  });
});

describe("gaps to a reference", () => {
  const comparison = {
    metric_id: "util.flash_assists",
    version: "1.0.0",
    name: "Flash assists",
    unit: "count",
    basis: "per_round" as const,
    better: "higher" as const,
    session: 0.2,
    reference: 0.13,
    delta: 0.07,
    cases: null,
    signed: false,
  };

  it("signs as the number moves when higher is better", () => {
    expect(relativeGap(comparison)).toBeCloseTo(53.85);
    expect(referenceGap(comparison, "fr")).toBe("+54\u00a0%");
    expect(deltaOf(comparison, "en")).toBe("+0.07");
  });

  it("signs as the number moves when lower is better: the sign never judges", () => {
    const lower = { ...comparison, better: "lower" as const };
    // The oriented gap (what ranks and points the bar) is negative: worse...
    expect(gap(lower)).toBeCloseTo(-53.85);
    expect(trend(lower)).toBe("worse");
    // ...but the number went up, and is written so.
    expect(referenceGap(lower, "fr")).toBe("+54\u00a0%");
    expect(deltaOf(lower, "en")).toBe("+0.07");
    expect(referenceGap({ ...lower, session: 0.1 }, "en")).toBe("−23%");
  });

  it("writes a gap between two shares in points, from the values as displayed", () => {
    const kast = {
      ...comparison,
      metric_id: "base.kast",
      unit: "pct",
      basis: "value" as const,
      session: 51.14,
      reference: 71.46,
      delta: 51.14 - 71.46,
    };
    expect(difference(kast)).toBe(-20.4);
    expect(referenceGap(kast, "en")).toBe("−20.4\u00a0pts");
    expect(deltaOf(kast, "fr")).toBe("−20,4\u00a0pts");
    // Above the reference, a + whichever way is better.
    expect(referenceGap({ ...kast, better: "lower", session: 106.5, reference: 78.6 }, "fr")).toBe(
      "+27,9\u00a0pts",
    );
  });

  it("writes the K-D's gap in units", () => {
    const kd = {
      ...comparison,
      metric_id: "base.kd_diff",
      signed: true,
      session: -0.05,
      reference: 0.08,
      delta: -0.13,
    };
    expect(deltaOf(kd, "en")).toBe("−0.13");
  });

  it("writes zero unsigned and nothing as a dash", () => {
    expect(referenceGap({ ...comparison, session: 0.13 }, "en")).toBe("0%");
    expect(deltaOf({ ...comparison, session: 0.13, delta: 0 }, "en")).toBe("0.00");
    expect(referenceGap({ ...comparison, session: null, delta: null }, "en")).toBe("–");
    // No share of a zero reference: the gap in units.
    expect(referenceGap({ ...comparison, reference: 0 }, "en")).toBe("+0.20");
    expect(deltaOf({ ...comparison, reference: null, delta: null }, "en")).toBe("–");
    // The API's difference when a value is missing.
    expect(difference({ ...comparison, session: null, delta: 0.07 })).toBe(0.07);
  });

  it("takes a relative gap from the values as displayed", () => {
    // 0.2049 and 0.1251 show as 0.20 and 0.13: +54 %, not the exact +64 %.
    expect(referenceGap({ ...comparison, session: 0.2049, reference: 0.1251 }, "en")).toBe("+54%");
    // A reference that shows as zero gives no relative gap: it would contradict the figures.
    expect(relativeGap({ ...comparison, session: 0.006, reference: 0.004 })).toBeNull();
  });

  it("never judges a gap that shows as zero", () => {
    // 0.104 and 0.096 both show as 0.10: exactly 8 % apart, but written "0.00", so stable.
    const lower = { ...comparison, better: "lower" as const, session: 0.104, reference: 0.096 };
    expect(gap(lower)).toBeLessThan(-5);
    expect(deltaOf(lower, "en")).toBe("0.00");
    expect(verdict(lower)).toBe("same");
    expect(verdict({ ...comparison, session: 0.2 })).toBe("better");
    expect(verdict({ ...comparison, better: "lower" as const, session: 0.2 })).toBe("worse");
    expect(verdict({ ...comparison, session: null, delta: null })).toBe("same");
  });

  it("judges the relative gap as written, not the exact one", () => {
    // 0.135 and 0.1295 show as 0.14 and 0.13: written "+8 %", so better (exactly +4.2 %).
    const a = { ...comparison, session: 0.135, reference: 0.1295 };
    expect(referenceGap(a, "en")).toBe("+8%");
    expect(verdict(a)).toBe("better");
    // 0.4049 and 0.385 show as 0.40 and 0.39: written "+3 %", so stable (exactly +5.2 %).
    const b = { ...comparison, session: 0.4049, reference: 0.385 };
    expect(referenceGap(b, "en")).toBe("+3%");
    expect(verdict(b)).toBe("same");
    // "+5 %" is judged alike whatever its further decimals: 4.6 % is written and judged as 5 %.
    const d = {
      ...comparison,
      session: 1.046,
      reference: 1,
      unit: "ratio",
      basis: "value" as const,
    };
    expect(referenceGap(d, "en")).toBe("+5%");
    expect(shownGap(d)).toBe(5);
    expect(verdict(d)).toBe("better");
    // An exact zero reference: judged on the difference in units, as written.
    const z = { ...comparison, session: 0.02, reference: 0, delta: 0.02 };
    expect(deltaOf(z, "en")).toBe("+0.02");
    expect(verdict(z)).toBe("better");
    expect(shownGap(z)).toBeNull();
    // A reference that shows as zero: written in units, judged on the exact gap.
    const c = { ...comparison, session: 0.01, reference: 0.004 };
    expect(referenceGap(c, "en")).toBe("+0.01");
    expect(verdict(c)).toBe("better");
  });

  it("measures a relative change by the size of its reference", () => {
    expect(relative(-2, -4)).toBeCloseTo(50);
    expect(relative(1, 0)).toBeNull();
    expect(relative(null, 1)).toBeNull();
  });
});

describe("gap", () => {
  const base = {
    metric_id: "base.adr",
    version: "1.0.0",
    name: "ADR",
    unit: "damage_per_round",
    basis: "value" as const,
    delta: null,
    cases: null,
    signed: false,
  };

  it("is a share of the reference, positive when better", () => {
    expect(gap({ ...base, better: "higher", session: 90, reference: 75 })).toBeCloseTo(20);
    expect(gap({ ...base, better: "lower", session: 0.3, reference: 0.25 })).toBeCloseTo(-20);
  });

  it("measures a negative reference by its size, so a better K-D stays positive", () => {
    // K-D of -2 against -4: two kills better, a 50 % improvement.
    expect(gap({ ...base, better: "higher", session: -2, reference: -4 })).toBeCloseTo(50);
    expect(gap({ ...base, better: "higher", session: -6, reference: -4 })).toBeCloseTo(-50);
  });

  it("is undefined without a session value", () => {
    expect(gap({ ...base, better: "higher", session: null, reference: 75 })).toBeNull();
  });

  it("is undefined without a reference, for a zero reference or a neutral metric", () => {
    expect(gap({ ...base, better: "higher", session: 90, reference: null })).toBeNull();
    expect(gap({ ...base, better: "higher", session: 90, reference: 0 })).toBeNull();
    expect(gap({ ...base, better: "neutral", session: 90, reference: 75 })).toBeNull();
  });

  it("reads small gaps as stable and signs whole percents", () => {
    expect(gapTrend(4.9)).toBe("same");
    expect(gapTrend(-5)).toBe("worse");
    expect(gapTrend(12)).toBe("better");
    expect(gapTrend(null)).toBe("same");
    expect(gapPercent(-24.4, "fr")).toBe("−24\u00a0%");
    expect(gapPercent(12.6, "en")).toBe("+13%");
    expect(gapPercent(0.2, "en")).toBe("0%");
  });
});

describe("compare", () => {
  const count = {
    metric_id: "base.multikills_4",
    version: "1.0.0",
    name: "4K",
    unit: "count",
    basis: "per_round" as const,
    better: "higher" as const,
    delta: null,
    cases: null,
    signed: false,
  };

  it("leaves out a count the reference expects fewer than 5 times this session", () => {
    // 0.1 per round over 39 rounds: about 4 expected.
    expect(compare({ ...count, session: 0.2, reference: 0.1 }, 39)).toEqual({
      kind: "rare",
      gap: null,
    });
  });

  it("ranks the same count once 5 events are expected", () => {
    // 0.13 per round over 39 rounds: about 5 expected.
    const result = compare({ ...count, session: 0.26, reference: 0.13 }, 39);
    expect(result.kind).toBe("ranked");
    expect(result.gap).toBeCloseTo(100);
  });

  it("leaves out a rate over fewer than 5 cases, and ranks it from 5", () => {
    const rate = {
      ...count,
      metric_id: "clutch.win_pct",
      unit: "pct",
      basis: "value" as const,
      session: 50,
      reference: 40,
    };
    expect(compare({ ...rate, cases: 2 }, 39)).toEqual({ kind: "few", gap: null });
    expect(compare({ ...rate, cases: 4 }, 39).kind).toBe("few");
    expect(compare({ ...rate, cases: 5 }, 39).kind).toBe("ranked");
    // A total has no cases: the count rule applies instead.
    expect(compare({ ...rate, cases: null }, 39).kind).toBe("ranked");
  });

  it("compares a signed metric (the K-D) in units, never as a share", () => {
    const kd = { ...count, metric_id: "base.kd_diff", signed: true, session: 0.2, reference: 0.01 };
    expect(compare(kd, 39)).toEqual({ kind: "units", gap: null });
  });

  it("tells neutral metrics apart from missing comparisons", () => {
    expect(compare({ ...count, better: "neutral", session: 1, reference: 1 }, 39).kind).toBe(
      "neutral",
    );
    expect(compare({ ...count, session: null, reference: 1 }, 39).kind).toBe("none");
    expect(
      compare({ ...count, unit: "pct", basis: "value", session: 50, reference: 0 }, 39).kind,
    ).toBe("none");
  });
});

describe("time zone", () => {
  // 22:30 UTC on 19 October is 00:30 on 20 October in Paris (summer time).
  const late = "2026-10-19T22:30:00Z";

  it("writes days and times in the given time zone, not the server's", () => {
    expect(shortDay(late, "fr", "Europe/Paris")).toBe("20 oct.");
    expect(shortDay(late, "fr", "UTC")).toBe("19 oct.");
    expect(time(late, "fr", "Europe/Paris")).toBe("00:30");
    expect(time(null, "fr", "Europe/Paris")).toBe("–");
    expect(dateRange(late, "2026-10-19T23:10:00Z", "fr", "Europe/Paris")).toMatch(
      /^20 oct\. 2026, 00:30/,
    );
  });

  it("keeps a valid cookie, else the instance's zone, else Paris", () => {
    expect(pickTimeZone("America/New_York", "UTC")).toBe("America/New_York");
    expect(pickTimeZone("Mars/Olympus", "Asia/Tokyo")).toBe("Asia/Tokyo");
    expect(pickTimeZone("Mars/Olympus", "nope")).toBe("Europe/Paris");
    expect(pickTimeZone(undefined, undefined)).toBe("Europe/Paris");
    expect(isTimeZone("Europe/Paris")).toBe(true);
    expect(isTimeZone("")).toBe(false);
  });
});

describe("bytes", () => {
  it("picks the largest unit above 1, in the player's language", () => {
    expect(bytes(412_000_000, "en")).toBe("412 MB");
    expect(bytes(21_500_000_000, "en")).toBe("21.5 GB");
    expect(bytes(512, "en")).toBe("512 byte");
    expect(bytes(null, "fr")).toBe("–");
    expect(bytes(400_000_000, "en")).toBe("400 MB"); // the upload limit, as the API counts it
  });
});

describe("weeks", () => {
  it("finds the Monday of a day, across months and years", () => {
    expect(monday("2026-10-21")).toBe("2026-10-19");
    expect(monday("2026-10-19")).toBe("2026-10-19");
    expect(monday("2026-10-25")).toBe("2026-10-19");
    expect(monday("2026-11-01")).toBe("2026-10-26");
    expect(monday("2027-01-02")).toBe("2026-12-28");
  });

  it("groups sessions by the week they start in, in the player's time zone", () => {
    // 22:30 UTC on Sunday 18 October is already Monday 19 in Paris.
    const sessions = [
      { id: "c", started_at: "2026-10-20T18:00:00Z" },
      { id: "b", started_at: "2026-10-18T22:30:00Z" },
      { id: "a", started_at: "2026-10-15T18:00:00Z" },
    ];
    expect(localDate(sessions[1]?.started_at ?? "", "Europe/Paris")).toBe("2026-10-19");
    const paris = byWeek(sessions, "Europe/Paris").map((w) => [w.monday, w.items.map((s) => s.id)]);
    expect(paris).toEqual([
      ["2026-10-19", ["c", "b"]],
      ["2026-10-12", ["a"]],
    ]);
    expect(byWeek(sessions, "UTC").map((w) => w.items.length)).toEqual([1, 2]);
  });

  it("writes the weekday and the hours, with the end's day when it changes", () => {
    expect(weekdayDay("2026-10-20T18:00:00Z", "fr", "Europe/Paris")).toBe("mar. 20 oct.");
    expect(weekdayDay("2026-10-20T18:00:00Z", "en", "Europe/Paris")).toBe("Tue, Oct 20");
    expect(hours("2026-10-20T15:00:00Z", "2026-10-20T19:38:00Z", "fr", "Europe/Paris")).toBe(
      "17:00 – 21:38",
    );
    expect(hours("2026-10-20T20:00:00Z", "2026-10-20T23:10:00Z", "fr", "Europe/Paris")).toBe(
      "22:00 – 21 oct. 01:10",
    );
  });

  it("counts every match of a period, those without a result by what they are missing", () => {
    const match = (status: MatchStatus, result: Result | null = null) => ({ status, result });
    const matches = [
      match("ready", "win"),
      match("ready", "loss"),
      match("ready", "loss"),
      match("ready", "tie"),
      match("ready"),
      match("pending"),
      match("parsing"),
      match("failed"),
      match("unavailable"),
    ];
    const found = tally(matches, (m) => m.result);
    expect(found).toEqual({ wins: 1, losses: 2, ties: 1, waiting: 2, missing: 2, unscored: 1 });
    expect(Object.values(found).reduce((a, b) => a + b)).toBe(matches.length);

    const fr = createTranslator({ locale: "fr", messages: french, namespace: "matches" });
    const line = (missing: number) =>
      fr("periodSummary", {
        matches: 10,
        record: "2 V – 6 D",
        waiting: 0,
        unscored: 0,
        missing,
      });
    expect(line(2)).toBe("10 matchs · 2 V – 6 D · 2 non analysés");
    expect(line(0)).toBe("10 matchs · 2 V – 6 D");
  });

  it("groups matches by period, from today back to more than a month", () => {
    // Wednesday 21 October 2026, 10:00 in Paris; the week started on Monday 19.
    const now = "2026-10-21T08:00:00Z";
    const at = (iso: string | null) => period(iso, now, "Europe/Paris");
    expect(at("2026-10-20T22:30:00Z")).toBe("today"); // 00:30 on the 21st in Paris
    expect(at("2026-10-20T21:30:00Z")).toBe("yesterday");
    expect(at("2026-10-19T06:00:00Z")).toBe("thisWeek");
    expect(at("2026-10-18T20:00:00Z")).toBe("lastWeek");
    expect(at("2026-10-12T06:00:00Z")).toBe("lastWeek");
    expect(at("2026-10-11T20:00:00Z")).toBe("thisMonth");
    expect(at("2026-09-21T06:00:00Z")).toBe("thisMonth");
    expect(at("2026-09-20T06:00:00Z")).toBe("older");
    expect(at(null)).toBe("older");
    // On a Monday, yesterday is still "yesterday", not last week.
    expect(period("2026-10-18T10:00:00Z", "2026-10-19T10:00:00Z", "UTC")).toBe("yesterday");
    const groups = byPeriod(
      [
        { played_at: "2026-10-21T07:00:00Z" },
        { played_at: "2026-10-21T06:00:00Z" },
        { played_at: null },
      ],
      now,
      "Europe/Paris",
    );
    expect(groups.map((g) => [g.period, g.items.length])).toEqual([
      ["today", 2],
      ["older", 1],
    ]);
  });
});

describe("cached formatters", () => {
  const at = "2026-10-20T21:05:00Z";

  it("write the same as a fresh formatter, called again or with other options", () => {
    for (const locale of ["en", "fr"] as const) {
      for (const pass of [1, 2]) {
        expect(number(1234.567, locale, 2), `pass ${pass}`).toBe(
          new Intl.NumberFormat(locale, {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          }).format(1234.567),
        );
        expect(number(1234.567, locale), `pass ${pass}`).toBe(
          new Intl.NumberFormat(locale, {
            minimumFractionDigits: 0,
            maximumFractionDigits: 0,
          }).format(1234.567),
        );
        expect(time(at, locale, "Europe/Paris")).toBe(
          new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone: "Europe/Paris" }).format(
            new Date(at),
          ),
        );
        expect(time(at, locale, "America/New_York")).toBe(
          new Intl.DateTimeFormat(locale, {
            timeStyle: "short",
            timeZone: "America/New_York",
          }).format(new Date(at)),
        );
        expect(bytes(412_000_000, locale)).toBe(
          new Intl.NumberFormat(locale, {
            style: "unit",
            unit: "megabyte",
            unitDisplay: "short",
            maximumFractionDigits: 0,
          }).format(412),
        );
      }
    }
  });

  it("keep the day of an instant per time zone", () => {
    expect(localDate("2026-10-20T23:30:00Z", "Europe/Paris")).toBe("2026-10-21");
    expect(localDate("2026-10-20T23:30:00Z", "America/New_York")).toBe("2026-10-20");
    expect(localDate("2026-10-20T23:30:00Z", "Europe/Paris")).toBe("2026-10-21");
  });
});

describe("placeName", () => {
  const site = (letter: string) => `site ${letter}`;

  it("names a bombsite by its letter", () => {
    expect(placeName("BombsiteA", site)).toBe("site A");
    expect(placeName("BombsiteB", site)).toBe("site B");
  });

  it("keeps any other place as the engine names it", () => {
    expect(placeName("BackofA", site)).toBe("BackofA");
    expect(placeName("CTSpawn", site)).toBe("CTSpawn");
    expect(placeName("BombsiteBack", site)).toBe("BombsiteBack");
  });

  it("is empty without a place", () => {
    expect(placeName(null, site)).toBe("");
    expect(placeName(undefined, site)).toBe("");
    expect(placeName("", site)).toBe("");
  });
});

describe("dayStarts", () => {
  it("keeps the first item of each day, in the reader's time zone", () => {
    const at = (played_at: string | null) => ({ played_at });
    const items = [
      at("2026-12-20T22:30:00Z"),
      at("2026-12-20T20:00:00Z"),
      at("2026-12-19T23:30:00Z"),
      at("2026-12-19T12:00:00Z"),
      at(null),
    ];
    expect([...dayStarts(items, "UTC")]).toEqual([items[0], items[2], items[4]]);
    // 23:30 UTC on the 19th is the 20th in Paris.
    expect([...dayStarts(items, "Europe/Paris")]).toEqual([items[0], items[3], items[4]]);
    expect(dayStarts([], "UTC").size).toBe(0);
  });
});
