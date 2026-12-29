// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { createTranslator } from "next-intl";
import { createElement } from "react";
import { prerender } from "react-dom/static";
import { describe, expect, it, vi } from "vitest";
import type { Comparison, FollowUp, SessionReport, SessionSummary } from "@/lib/api";
import { judge, standingOf } from "@/lib/judge";
import { curvesAbove, series } from "@/lib/progress";
import type { Who } from "@/lib/reference";
import messages from "../messages/fr.json";

vi.mock("next-intl/server", () => ({
  // biome-ignore lint/suspicious/noExplicitAny: a namespace picked at run time.
  getTranslations: async (namespace: any) =>
    createTranslator({ locale: "fr", messages, namespace }),
  getTimeZone: async () => "Europe/Paris",
}));

const { FollowUpList, followMark, followTrend } = await import("@/components/follow-up");

const item = (
  then: number | null,
  now: number | null,
  reference: number | null,
  earlier: number[] = [],
): FollowUp => ({
  rule_id: "trade.untraded_deaths",
  indicator: "trade.untraded_deaths",
  name: "Untraded deaths",
  unit: "count",
  basis: "per_round",
  better: "lower",
  then,
  now,
  reference,
  history: [...earlier, then, now].map((value, i) => ({
    session_id: `s${i}`,
    started_at: `2026-12-${String(10 + i)}T20:00:00Z`,
    value,
  })),
});

type Report = Pick<SessionReport, "follow_up" | "metrics" | "rounds" | "reference">;

/** The report around it: whom it is compared with, and the metric's own comparison where the test
 * says more of it than the priority does. */
function reportOf(found: FollowUp, who: Who | null, comparison?: Partial<Comparison>): Report {
  return {
    follow_up: [found],
    metrics: comparison
      ? [
          {
            metric_id: found.indicator,
            version: "1.0.0",
            name: found.name,
            unit: found.unit,
            better: found.better,
            basis: found.basis,
            session: found.now,
            reference: found.reference,
            delta: null,
            cases: null,
            signed: false,
            ...comparison,
          },
        ]
      : [],
    rounds: 100,
    reference: {
      kind: who === null ? "none" : who === "self" ? "self" : "level",
      modes: [who === "faceit" ? "faceit" : "premier"],
      level_low: null,
      level_high: null,
      since: "2026-11-12",
      until: "2026-12-11",
      matches: 20,
      rounds: 400,
      enough: who !== null,
      min_matches: 5,
      min_rounds: 100,
    },
  };
}

/** Its mark, as the list draws it. */
const markOf = (found: FollowUp, comparison?: Partial<Comparison>) =>
  followMark(found, standingOf(found, reportOf(found, "self", comparison)));

/** The list as a reader has it: its words, and its marks (a check, a cross, or neither). */
async function list(found: FollowUp, who: Who | null, comparison?: Partial<Comparison>) {
  const element = createElement(FollowUpList, {
    report: reportOf(found, who, comparison),
    locale: "fr",
  });
  const { prelude } = await prerender(element);
  const page = (await new Response(prelude).text()).replaceAll("<!-- -->", "");
  return {
    page,
    text: page
      .replaceAll(/<[^>]+>/g, " ")
      .replaceAll("&#x27;", "'")
      .replaceAll(/[ \n]+/g, " "),
    mark: page.includes("lucide-check") ? "check" : page.includes("lucide-x") ? "cross" : null,
  };
}

describe("a previous priority", () => {
  it("is judged against before and against the reference, each apart", () => {
    const both = (found: FollowUp) => [
      followTrend(found),
      standingOf(found, reportOf(found, "self"))?.trend,
    ];
    expect(both(item(0.6, 0.45, 0.29))).toEqual(["better", "worse"]);
    expect(both(item(0.2, 0.25, 0.4))).toEqual(["worse", "better"]);
  });

  it("gets a check only when it is also at the reference or past it", () => {
    expect(markOf(item(0.6, 0.45, 0.29))).toBe("same");
    expect(markOf(item(0.6, 0.29, 0.29))).toBe("better");
    expect(markOf(item(0.6, 0.2, 0.29))).toBe("better");
    expect(markOf(item(0.2, 0.25, 0.4))).toBe("same");
    expect(markOf(item(0.3, 0.45, 0.29))).toBe("worse");
    // Nothing to be at the level of, or to have come from.
    expect(markOf(item(0.6, 0.2, null))).toBe("same");
    expect(markOf(item(null, 0.2, 0.29))).toBe("same");
  });

  it("stands where its metric does in the rest of the report", async () => {
    // Behind the median, at about the 40th percentile: in line, in every panel.
    const band = { reference_p10: 0.2, reference_p90: 0.4 };
    const lost = item(0.25, 0.32, 0.3);
    const [comparison] = reportOf(lost, "faceit", band).metrics;
    expect(comparison && judge(comparison, 100).word).toBe("zone.2");
    const inLine = await list(lost, "faceit", band);
    expect(inLine.text).toContain(
      "en recul sur ta session d'avant, dans la norme des joueurs FACEIT (0,30)",
    );
    expect(inLine.mark).toBeNull();
    expect((await list(item(0.4, 0.32, 0.3), "faceit", band)).mark).toBe("check");
    // Past the 30th percentile, it is behind there too.
    const behind = await list(item(0.25, 0.38, 0.3), "faceit", band);
    expect(behind.text).toContain("derrière les joueurs FACEIT (0,30)");
    expect(behind.mark).toBe("cross");
  });

  it("is not placed on too few cases, nor against too small a reference", async () => {
    for (const [then, now] of [
      [0.2, 0.6],
      [0.6, 0.2],
    ] as const) {
      const few = await list(item(then, now, 0.3), "faceit", { cases: 3 });
      expect(few.text).toContain("session d'avant, trop peu de cas pour situer ce chiffre");
      expect(few.text).not.toContain("joueurs FACEIT");
      expect(few.mark).toBeNull();
    }
    const found = item(0.2, 0.6, 0.3);
    const report = reportOf(found, "self");
    expect(standingOf(found, { ...report, rounds: 10 })?.word).toBe("rare");
    const small = { ...report, reference: { ...report.reference, enough: false } };
    expect(standingOf(found, small)).toBeNull();
  });

  it("says in one sentence what each verdict compares with", async () => {
    const behind = await list(item(0.22, 0.2, 0.16), "self");
    expect(behind.text).toContain(
      "en progrès sur ta session d'avant, encore derrière ta référence de 30 jours (0,16)",
    );
    expect(behind.mark).toBeNull();
    const ahead = await list(item(0.22, 0.12, 0.16), "faceit");
    expect(ahead.text).toContain(
      "en progrès sur ta session d'avant, et devant les joueurs FACEIT (0,16)",
    );
    expect(ahead.mark).toBe("check");
    const lost = await list(item(0.22, 0.3, 0.16), "premier");
    expect(lost.text).toContain(
      "en recul sur ta session d'avant, et derrière les joueurs Premier (0,16)",
    );
    expect(lost.mark).toBe("cross");
    const alone = await list(item(null, 0.3, 0.16), "premier");
    expect(alone.text).toContain(" derrière les joueurs Premier (0,16)");
    expect(alone.text).not.toContain("session d'avant");
  });

  it("leads to the curve the page already draws, without a second one", async () => {
    const found = item(0.25, 0.22, 0.16, [0.1, 0.18]);
    const element = createElement(FollowUpList, {
      report: reportOf(found, "self"),
      locale: "fr",
      above: { [found.indicator]: "figure-here" },
    });
    const page = await new Response((await prerender(element)).prelude).text();
    expect(page).toContain('href="#figure-here"');
    expect(page).toContain("Morts non tradées");
    for (const again of ["<svg", "0,22", "Les chiffres", "La courbe"]) {
      expect(page).not.toContain(again);
    }
  });

  it("keeps its own figures and line where the page has one value, so no curve", async () => {
    const found = item(0.25, 0.22, 0.16, [0.1, 0.18]);
    const page = async (values: (number | null)[]) => {
      const sessions = values.map((session, i) => ({
        id: `s${i}`,
        started_at: `2026-12-${10 + i}T20:00:00Z`,
        rounds: 40,
        enough: true,
        headlines: [{ metric_id: found.indicator, better: "lower", reference: 0.16, session }],
      })) as unknown as SessionSummary[];
      const line = series(sessions, found.indicator);
      const element = createElement(FollowUpList, {
        report: reportOf(found, "self"),
        locale: "fr",
        above: curvesAbove(line ? [line] : []),
      });
      return new Response((await prerender(element)).prelude).text();
    };
    for (const values of [[0.22], [null, 0.22], []]) {
      const alone = await page(values);
      expect(alone).toContain("0,22");
      expect(alone).toContain("<svg");
      expect(alone).not.toContain(messages.advice.followAbove);
    }
    expect(await page([0.25, 0.22])).toContain('href="#figure-trade-untraded_deaths"');
  });

  it("names the sessions its figures and its line cover, and thickens the step they speak of", async () => {
    // Better than last time, though the line ends higher than it starts.
    const { page, text } = await list(item(0.25, 0.22, 0.16, [0.1, 0.18]), "self");
    // A French month ends on its own period ("déc."): never the last word of a sentence.
    expect(text).toContain("Les chiffres : tes sessions du 12 déc. et du 13 déc., dans cet ordre.");
    expect(text).not.toContain("..");
    expect(text).toContain("La courbe : 4 sessions");
    expect(page.match(/<polyline/g)).toHaveLength(2);
    expect((await list(item(0.25, 0.22, 0.16), "self")).text).not.toContain("La courbe");
  });
});
