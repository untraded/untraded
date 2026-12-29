// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import english from "../messages/en.json";
import french from "../messages/fr.json";
import type { Comparison, SessionSummary } from "../src/lib/api";
import {
  change,
  changeWord,
  geometry,
  inPeriod,
  NARROW,
  NOT_POINTED,
  opensReport,
  type Pointed,
  type Pointing,
  pickPeriod,
  pointed,
  said,
  series,
  WIDE,
} from "../src/lib/progress";

const NOW = Date.parse("2026-10-25T20:00:00Z");
const DAY = 86_400_000;

const headline = (session: number, reference: number | null): Comparison => ({
  metric_id: "base.adr",
  version: "1.0.0",
  name: "ADR",
  unit: "damage_per_round",
  better: "higher",
  basis: "value",
  session,
  reference,
  delta: reference === null ? null : session - reference,
  cases: null,
  signed: false,
});

/** A session `daysAgo` days before NOW, newest first in the lists below. */
const session = (n: number, daysAgo: number, adr: number, enough = true): SessionSummary =>
  ({
    id: `s${n}`,
    started_at: new Date(NOW - daysAgo * DAY).toISOString(),
    rounds: 40,
    enough,
    headlines: [headline(adr, 80)],
  }) as SessionSummary;

const list = [
  session(0, 1, 84),
  session(1, 10, 82, false),
  session(2, 40, 78),
  session(3, 100, 70),
];

describe("progress", () => {
  it("reads a period, defaulting to 30 days", () => {
    expect(pickPeriod(undefined)).toBe("days30");
    expect(pickPeriod("all")).toBe("all");
    expect(pickPeriod("year")).toBe("days30");
  });

  it("keeps the sessions of a period, oldest first", () => {
    expect(inPeriod(list, "days30", NOW).map((s) => s.id)).toEqual(["s1", "s0"]);
    expect(inPeriod(list, "days90", NOW).map((s) => s.id)).toEqual(["s2", "s1", "s0"]);
    expect(inPeriod(list, "all", NOW)).toHaveLength(4);
    expect(inPeriod(list, "last10", NOW).at(-1)?.id).toBe("s0");
  });

  it("builds a series, without the reference of a session that had none", () => {
    const line = series(inPeriod(list, "days90", NOW), "base.adr");
    expect(line?.points.map((p) => [p.value, p.reference])).toEqual([
      [78, 80],
      [82, null],
      [84, 80],
    ]);
    expect(series(list, "base.kast")).toBeNull();
    // The newest one's place against its reference, for the card's sentence.
    expect(line?.standing?.trend).toBe("better");
    expect(series([session(0, 1, 84, false)], "base.adr")?.standing).toBeNull();
  });

  it("says how much a figure moved, the better way positive", () => {
    const points = [
      { sessionId: "a", startedAt: "", value: 0.4, reference: null, trend: null },
      { sessionId: "b", startedAt: "", value: null, reference: null, trend: null },
      { sessionId: "c", startedAt: "", value: 0.3, reference: null, trend: null },
    ];
    expect(change(points, "lower")).toBeCloseTo(25);
    expect(change(points, "higher")).toBeCloseTo(-25);
    expect(change(points, "neutral")).toBeNull();
    expect(change(points.slice(0, 1), "lower")).toBeNull();
  });

  it("compares its two ends, and says nothing of the days between", () => {
    const words = (values: number[], locale: "en" | "fr") => {
      const moved = change(
        values.map((value, i) => ({
          sessionId: `s${i}`,
          startedAt: "",
          value,
          reference: null,
          trend: null,
        })),
        "higher",
      );
      const t = createTranslator({
        locale,
        messages: locale === "en" ? english : french,
        namespace: "progress",
      });
      return moved === null ? null : t(`since.${changeWord(moved)}`, { date: "28", value: "60" });
    };
    // The curve drops and comes back: the same as on that day, not steady since.
    expect(words([60, 40, 60], "fr")).toBe("comme le 28");
    expect(words([60, 40, 60], "en")).toBe("same as on 28");
    // Too close to be better, and yet another figure: both are written.
    expect(words([60, 40, 62], "fr")).toBe("proche du 28 (60)");
    expect(words([60, 40, 62], "en")).toBe("close to 28 (60)");
    expect(words([60, 80, 70], "fr")).toBe("mieux que le 28 (60)");
    expect(words([60, 80, 50], "en")).toBe("worse than on 28 (60)");
  });

  it("draws one dot per measured session and breaks the reference where it is missing", () => {
    const line = series(inPeriod(list, "all", NOW), "base.adr");
    if (!line) throw new Error("no series");
    const g = geometry(line.points);
    expect(g.dots).toHaveLength(4);
    expect(g.bands).toHaveLength(4);
    expect(g.referenceLine.match(/M/g)).toHaveLength(2);
    expect(g.ticks.map((t) => t.value)).toEqual([70, 77, 84]);
    expect(g.dates.at(-1)?.index).toBe(3);
  });
});

describe("the dates of a chart", () => {
  const drawn = (values: number[], reference: number, width: number) =>
    geometry(
      values.map((value, i) => ({
        sessionId: `s${i}`,
        startedAt: "",
        value,
        reference,
        trend: null,
      })),
      width,
    );
  it("drops the date before the last one when they would touch", () => {
    for (const width of [WIDE, NARROW]) {
      for (let n = 2; n <= 60; n++) {
        const { dates } = drawn(
          Array.from({ length: n }, (_, i) => 80 + i),
          81,
          width,
        );
        expect(dates.at(-1)?.index).toBe(n - 1);
        for (const [i, date] of dates.entries()) {
          const before = dates[i - 1];
          // Two centred dates, or half of one and the whole last one, which ends at the edge.
          const apart = date.index === n - 1 ? 84 : 66;
          if (before) expect(date.x - before.x).toBeGreaterThanOrEqual(apart);
        }
      }
    }
  });
});

describe("pointing at a session of a chart", () => {
  /** What a browser sends for a tap: the finger comes, leaves, takes the focus, then clicks. */
  const tap = (now: Pointed, index: number) => {
    const before: Pointing[] = [
      { kind: "over", index, touch: true },
      { kind: "out", touch: true },
      ...(now.active !== null && now.active !== index ? [{ kind: "blur" } as const] : []),
      ...(now.active !== index ? [{ kind: "focus", index } as const] : []),
    ];
    const then = before.reduce(pointed, now);
    const opens = opensReport(then, index, true);
    return { opens, now: opens ? then : pointed(then, { kind: "tap", index }) };
  };

  it("shows it on a first tap, and opens it on the second", () => {
    const first = tap(NOT_POINTED, 3);
    expect(first).toEqual({ opens: false, now: { active: 3, tapped: 3 } });
    expect(tap(first.now, 3).opens).toBe(true);
  });

  it("says the session aloud on a first tap only, as a screen reader's double tap needs", () => {
    const points = [
      { date: "12/20", value: "1.10", reference: null },
      { date: "12/22", value: "0.94", reference: "ref. 1.02" },
    ];
    const heard = (now: Pointed) => said(now, points, "Tap again to open");
    expect(heard(tap(NOT_POINTED, 1).now)).toBe("12/22, 0.94, ref. 1.02. Tap again to open");
    expect(heard(tap(NOT_POINTED, 0).now)).toBe("12/20, 1.10. Tap again to open");
    expect(heard(NOT_POINTED)).toBe("");
    expect(heard(pointed(NOT_POINTED, { kind: "focus", index: 1 }))).toBe("");
  });

  it("starts again on another session, and once the focus is gone", () => {
    const first = tap(NOT_POINTED, 3).now;
    const second = tap(first, 1);
    expect(second).toEqual({ opens: false, now: { active: 1, tapped: 1 } });
    expect(tap(second.now, 3).opens).toBe(false);
    expect(tap(pointed(first, { kind: "blur" }), 3).opens).toBe(false);
  });

  it("does not choose what a finger scrolls over", () => {
    const over = pointed(NOT_POINTED, { kind: "over", index: 2, touch: true });
    expect(over).toEqual(NOT_POINTED);
    const chosen = tap(NOT_POINTED, 3).now;
    expect(pointed(chosen, { kind: "over", index: 2, touch: true })).toEqual(chosen);
  });

  it("opens at once with a mouse or a key, which show it by pointing or by the focus", () => {
    const over = pointed(NOT_POINTED, { kind: "over", index: 2, touch: false });
    expect(over.active).toBe(2);
    expect(opensReport(over, 2, false)).toBe(true);
    expect(pointed(over, { kind: "out", touch: false })).toEqual(NOT_POINTED);
    const focus = pointed(NOT_POINTED, { kind: "focus", index: 4 });
    expect(focus).toEqual({ active: 4, tapped: null });
    expect(opensReport(focus, 4, false)).toBe(true);
  });
});
