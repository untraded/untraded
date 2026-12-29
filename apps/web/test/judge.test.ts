// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// One figure, one verdict: the row of the sessions' list, the key figures of the home page and of
// the report, and the progress page read the same comparison the same way.

import { createTranslator } from "next-intl";
import { createElement } from "react";
import { prerender } from "react-dom/static";
import { describe, expect, it, vi } from "vitest";
import type { Comparison, SessionReport, SessionSummary } from "@/lib/api";
import { againstOf, judge } from "@/lib/judge";
import { series } from "@/lib/progress";
import { holdUnits } from "@/lib/punctuation";
import { type Who, whoOf } from "@/lib/reference";
import messages from "../messages/en.json";
import french from "../messages/fr.json";

vi.mock("next-intl/server", () => ({
  // biome-ignore lint/suspicious/noExplicitAny: a namespace picked at run time.
  getTranslations: async (namespace: any) =>
    createTranslator({ locale: "en", messages, namespace }),
  getLocale: async () => "en",
  getTimeZone: async () => "UTC",
}));
const served = vi.hoisted(() => ({ report: null as unknown }));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  apiGetOptional: async (path: string) =>
    path.startsWith("/sessions?") ? { items: [{ id: "s1" }] } : served.report,
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));

const { KeyFigures } = await import("@/components/key-figures");
const { SessionRow } = await import("@/components/session-row");
const { YourSession, YourSessionSkeleton } = await import("@/components/formulas/context");

const ROUNDS = 44;
const adr = (over: Partial<Comparison>): Comparison => ({
  metric_id: "base.adr",
  version: "1.0.0",
  name: "ADR",
  unit: "damage_per_round",
  better: "higher",
  basis: "value",
  session: 85,
  reference: 81,
  delta: 4,
  cases: ROUNDS,
  signed: false,
  ...over,
});
const kast = (over: Partial<Comparison>) =>
  adr({ metric_id: "base.kast", name: "KAST", unit: "pct", session: 76, reference: 72, ...over });
const deaths = (over: Partial<Comparison>) =>
  adr({
    metric_id: "trade.untraded_deaths",
    name: "Untraded deaths (5 s)",
    unit: "count",
    basis: "per_round",
    better: "lower",
    session: 0.4,
    reference: 0.3,
    cases: null,
    ...over,
  });

const summary = (c: Comparison) =>
  ({
    id: "s1",
    started_at: "2026-12-26T20:00:00Z",
    ended_at: "2026-12-26T22:00:00Z",
    matches: 2,
    rounds: ROUNDS,
    wins: 1,
    losses: 1,
    ties: 0,
    enough: true,
    headlines: [c],
    maps: [],
    top_priority: null,
  }) as unknown as SessionSummary;

async function html(element: Parameters<typeof prerender>[0]): Promise<string> {
  const { prelude } = await prerender(element);
  return (await new Response(prelude).text()).replaceAll("<!-- -->", "");
}
/** The verdict a piece of page shows, by the mark beside the figure. */
const shown = (page: string) =>
  page.includes("text-win") ? "better" : page.includes("text-loss") ? "worse" : "same";

const narrow = adr({ session: 83, reference_p10: 80, reference_p90: 82 });
const empty = adr({ session: 70, reference_p10: null, reference_p90: null });
const rare = deaths({ session: 0.44, reference_p10: 0.25, reference_p90: 0.36 });
// Under the id of a figure the row shows: none of its four is signed today.
const signed = (over: Partial<Comparison>) =>
  adr({
    metric_id: "base.adr",
    name: "K-D",
    unit: "units",
    session: 3,
    reference: 2,
    signed: true,
    cases: null,
    ...over,
  });
/** What it is, the comparison, the verdict, the session's rounds, why it is not judged. */
const CASES: [string, Comparison, string, number?, string?][] = [
  [
    "in the usual range, over 5 %",
    adr({ session: 86, reference_p10: 65, reference_p90: 97 }),
    "same",
  ],
  ["in the usual range, in points", kast({ reference_p10: 60, reference_p90: 84 }), "same"],
  ["past the usual range", adr({ reference_p10: 78, reference_p90: 84 }), "better"],
  ["under 5 %, but past a narrow range", narrow, "better"],
  ["lower is better", deaths({ reference_p10: 0.25, reference_p90: 0.36 }), "worse"],
  ["no range: over 5 % of the reference", adr({ session: 88 }), "better"],
  ["no range: under 5 %", adr({ session: 84 }), "same"],
  ["a range the API left empty", empty, "worse"],
  ["a signed figure", signed({ session: 6, reference: 1 }), "better"],
  ["a signed figure, in the usual range", signed({ reference_p10: -4, reference_p90: 9 }), "same"],
  // 16 rounds at 0.30: 4.8 deaths expected.
  ["too rare", deaths({ session: 0.44, reference: 0.3 }), "same", 16, "too rare"],
  ["too rare, with a range", rare, "same", 16, "too rare"],
  ["too few cases", kast({ session: 40, cases: 4 }), "same", ROUNDS, "too few cases"],
];

describe("one figure, one verdict", () => {
  it.each(CASES)("%s", async (_, c, expected, rounds = ROUNDS, why = "") => {
    const session = { ...summary(c), rounds };
    const reference = { kind: "level", modes: ["faceit"] };
    served.report = { id: "s1", rounds, metrics: [c], reference } as unknown as SessionReport;
    const formula = await html(await YourSession({ id: c.metric_id, locale: "en" }));
    const figures = await html(
      createElement(KeyFigures, {
        figures: [c],
        enough: true,
        rounds,
        locale: "en",
        reference: null,
        who: "faceit",
      }),
    );
    const row = await html(createElement(SessionRow, { session }));
    expect(judge(c, rounds).trend).toBe(expected);
    expect(shown(formula)).toBe(expected);
    expect(shown(figures)).toBe(expected);
    expect(shown(row)).toBe(expected);
    expect(series([session], c.metric_id)?.points[0]?.trend).toBe(expected);
    // Said where it is not judged, beside the gap.
    for (const page of [figures, formula]) expect(page).toContain(why);
    // Every verdict names what it compares with; what is not judged compares with nothing.
    for (const page of [figures, formula]) {
      expect(page.includes("FACEIT players")).toBe(why === "");
    }
  });

  it("keeps the place of a formula's value, whether it comes or not", async () => {
    const place = (page: string) => /<(?:dl|div)[^>]* class="([^"]*basis-96[^"]*)"/.exec(page)?.[1];
    const waiting = place(await html(createElement(YourSessionSkeleton)));
    expect(waiting).toBeTruthy();
    const reference = { kind: "level", modes: ["faceit"] };
    for (const metrics of [[deaths({})], []]) {
      served.report = { id: "s1", rounds: ROUNDS, metrics, reference } as unknown as SessionReport;
      const page = await html(await YourSession({ id: deaths({}).metric_id, locale: "en" }));
      expect(place(page)).toBe(waiting);
      expect(page.includes("–</dd>")).toBe(metrics.length === 0);
    }
  });

  it("leads from its word to what it compares with, in both languages", () => {
    const said = (locale: "en" | "fr", word: Parameters<typeof againstOf>[0], who: Who) => {
      const t = createTranslator({
        locale,
        messages: locale === "en" ? messages : french,
        namespace: "sessions",
      });
      const against = againstOf(word);
      return against ? `${t(word)} ${t(`against.${against}`, { who })}` : t(word);
    };
    expect(said("fr", "zone.0", "faceit")).toBe("Nettement moins bien que les joueurs FACEIT");
    expect(said("fr", "zone.2", "premier")).toBe("Dans la norme des joueurs Premier");
    expect(said("fr", "zone.4", "self")).toBe("Nettement mieux que tes 30 jours d'avant");
    expect(said("fr", "stable", "self")).toBe("stable face à tes 30 jours d'avant");
    expect(said("en", "zone.2", "self")).toBe("In line with the 30 days before");
    expect(said("en", "worse", "premier")).toBe("worse than Premier players");
    expect(said("en", "rare", "premier")).toBe("too rare");
  });

  it("never calls the reference of a session or a match the last days: the page may be an old one", () => {
    for (const words of [messages, french]) {
      const { against, refSelf, refSelfMode, refSelfMixed } = words.sessions;
      const { self, state } = words.match;
      const named = [against, refSelf, refSelfMode, refSelfMixed, self.title, state];
      expect(JSON.stringify(named)).not.toMatch(
        /\b30 derniers|\blast 30|\{count\} derniers|last \{count\}/,
      );
    }
  });

  it("knows whom a session is compared with", () => {
    expect(whoOf({ kind: "level", modes: ["faceit"] })).toBe("faceit");
    expect(whoOf({ kind: "level", modes: ["premier"] })).toBe("premier");
    // A report computed before the modes were noted: a level was a Premier one then.
    expect(whoOf({ kind: "level" })).toBe("premier");
    expect(whoOf({ kind: "self", modes: ["faceit"] })).toBe("self");
    expect(whoOf({ kind: "none" })).toBeNull();
  });

  it("writes a gap between shares in points in the row, whatever its width", async () => {
    const row = await html(createElement(SessionRow, { session: summary(kast({})) }));
    expect(row).toContain("<span>+4.0\u00a0pts</span>");
  });
});

describe("holdUnits", () => {
  it("never leaves a unit on its own line", () => {
    expect(holdUnits("Morts non trad\u00e9es (5 s)")).toBe("Morts non trad\u00e9es (5\u00a0s)");
    expect(holdUnits("3 smokes or 2 seconds")).toBe("3 smokes or 2 seconds");
  });
});
