// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The report's priorities as the server renders them: what comes first in the first one, the page's
// one primary button, the others folded, and what a session without a priority says.

import { createTranslator } from "next-intl";
import { createElement } from "react";
import { prerender } from "react-dom/static";
import { describe, expect, it, vi } from "vitest";
import type { Advice, AdviceEvent, MatchDetail, MatchSummary, SessionReport } from "@/lib/api";
import messages from "../messages/en.json";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next-intl/server", () => ({
  // biome-ignore lint/suspicious/noExplicitAny: a namespace picked at run time.
  getTranslations: async (namespace: any) =>
    createTranslator({ locale: "en", messages, namespace }),
}));
vi.mock("@/app/actions", () => ({ setTone: "/tone", vote: "/vote" }));

const { Priorities } = await import("@/components/priorities");
const { RoundStrips } = await import("@/components/round-strip");
const { describeReference, ReferenceLine } = await import("@/components/reference");

const event = (match_id: string, round: number, tick: number): AdviceEvent => ({
  match_id,
  round,
  tick,
  goto_tick: tick - 320,
  map: "de_nuke",
  side: "CT",
});
const finding = (id: string, rule_id: string, evidence: AdviceEvent[], strong = false) =>
  ({
    id,
    rule_id,
    priority: 1,
    args: {
      unit: "count",
      basis: "per_round",
      session: 0.41,
      reference: 0.29,
      events: evidence.length,
      rounds_touched: 9,
      rounds_lost: 7,
      actions: ["adjust.trade_distance"],
      strong,
    },
    evidence,
    my_vote: null,
  }) as unknown as Advice;
const rounds = Array.from({ length: 20 }, (_, i) => ({
  round: i + 1,
  ct_team: i < 12 ? "A" : "B",
  winner_team: "A",
}));
const match = (id: string) =>
  ({ id, map: "de_nuke", score_a: 13, score_b: 7, my_team: "A", rounds }) as unknown as MatchDetail;
const listed = (id: string, played_at: string) =>
  ({ id, map: "de_nuke", played_at, status: "ready" }) as MatchSummary;

const REFERENCE = { kind: "self", enough: true, matches: 14, rounds: 300 };
const NO_REFERENCE = {
  kind: "none",
  enough: false,
  matches: 2,
  rounds: 44,
  min_matches: 5,
  min_rounds: 100,
};
const report = (over: object) =>
  ({
    id: "s1",
    advice: [],
    other_findings: [],
    follow_up: [],
    reference: REFERENCE,
    match_list: [listed("late", "2026-12-22T21:00:00Z"), listed("early", "2026-12-22T20:00:00Z")],
    ...over,
  }) as unknown as SessionReport;

async function html(element: Parameters<typeof prerender>[0]): Promise<string> {
  const { prelude } = await prerender(element);
  return (await new Response(prelude).text()).replaceAll("<!-- -->", "");
}
const panel = (
  found: SessionReport,
  readOnly = false,
  loaded = ["early", "late"],
  over: Partial<Parameters<typeof Priorities>[0]> = {},
) =>
  html(
    createElement(Priorities, {
      report: found,
      locale: "en",
      tone: "coach",
      matches: new Map(loaded.map((id) => [id, match(id)])),
      readOnly,
      theme: "dark",
      me: "76561190000000001",
      ...over,
    }),
  );

const DEATHS = "trade.untraded_deaths";
const TWO = report({
  advice: [
    finding("a", DEATHS, [event("late", 2, 900), event("early", 5, 4000), event("early", 5, 5000)]),
    finding("b", "trade.slow_trades", [event("late", 4, 9000)]),
  ],
  other_findings: [finding("c", "trade.isolated_deaths", [event("late", 6, 12000)])],
});

describe("a priority", () => {
  it("says what happened, what it cost and where to see it, then its rounds and what to do", async () => {
    const text = await panel(TWO);
    const order = [
      "3 deaths without a trade.</h2>",
      "Play close enough to a teammate",
      "9 rounds affected, 7 of them lost.",
      "Watch the 2 rounds",
      "2 rounds to watch",
      "demo_gototick 3680",
      "/relief/stills/de_nuke-dark.webp",
      "Replay round 5",
      "What to do",
      "Does this priority help you?",
    ].map((part) => text.indexOf(part));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("has the controls over everything, then its heading in the words' column", async () => {
    const over = { bar: "[controls]", heading: "[heading]" };
    const text = await panel(TWO, false, undefined, over);
    const [before = "", opening = ""] = text.split("<section");
    expect(before).toContain(over.bar);
    // The picture is beside them all: its place comes after the words, as tall as they are.
    const [words = "", picture = ""] = opening.split("lg:min-h-[clamp(");
    expect(words).toContain(over.heading);
    expect(words).toContain("demo_gototick 3680");
    expect(picture).toContain("/relief/stills/de_nuke-dark.webp");
    // Its caption keeps its two lines before the distance is known.
    expect(picture).toMatch(/<figcaption class="[^"]*lg:min-h-12/);
    const none = await panel(report({}), false, undefined, over);
    expect(none.indexOf(over.bar)).toBeGreaterThan(0);
    expect(none.indexOf(over.heading)).toBeGreaterThan(none.indexOf(over.bar));
  });

  it("opens the first proof played, with the session the viewer goes on in", async () => {
    const [link] =
      /<a [^>]*href="[^"]*"[^>]*>(?=<svg[^>]*lucide-play)/.exec(await panel(TWO)) ?? [];
    expect(link).toContain(
      'href="/matches/early/rounds/5?t=3680&amp;e=4000&amp;p=trade.untraded_deaths&amp;s=s1"',
    );
  });

  it("leads to the same proof from the picture as from the button", async () => {
    const to =
      'href="/matches/early/rounds/5?t=3680&amp;e=4000&amp;p=trade.untraded_deaths&amp;s=s1"';
    const [hero = ""] = (await panel(TWO)).split("</section>");
    // The button, the round chosen on its strip, the picture.
    expect(hero.split(to)).toHaveLength(4);
  });

  it("starts its strip on the round of the picture, though an earlier one is marked", async () => {
    // A teammate was close in the first one: it shows the priority less well, and comes last.
    const far = (round: number, tick: number, nearest_teammate_distance: number) => ({
      ...event("early", round, tick),
      nearest_teammate_distance,
    });
    const deaths = finding("a", DEATHS, [far(3, 1000, 400), far(12, 9000, 1500)]);
    const text = await panel(report({ advice: [deaths] }));
    // The page's button and its picture open that one.
    expect(text.match(/href="\/matches\/early\/rounds\/12\?/g)?.length).toBeGreaterThan(2);
    expect(text).not.toContain('href="/matches/early/rounds/3?');
    expect(text).toContain("<span>Round 12, CT, won</span>");
    expect(text).not.toContain("The model still shows");
  });

  it("says which round the model shows once the strip is on another", async () => {
    const mark = (round: number) => ({
      label: `Round ${round}`,
      command: "",
      moments: [{ tick: round, label: "", copy: "" }],
    });
    const cells = [3, 12].map((round) => ({
      round,
      won: true,
      side: "CT" as const,
      overtime: false,
    }));
    const strip = { id: "early", title: "Nuke", name: "Nuke", match: true, cells };
    const words = "The model still shows Nuke, round 12.";
    const drawn = (marks: Parameters<typeof RoundStrips>[0]["strips"][number]["marks"]) =>
      html(
        createElement(RoundStrips, {
          strips: [{ ...strip, marks }],
          model: { strip: "early", round: 12, words },
          labels: { copied: "", view: "" },
        }),
      );
    expect(await drawn({ 3: mark(3), 12: mark(12) })).not.toContain(words);
    // Its own round is not to review here: the strip starts on the first that is.
    expect(await drawn({ 3: mark(3) })).toContain(words);
  });

  it("stands without a picture on a map we have not drawn", async () => {
    const undrawn = finding("a", DEATHS, [{ ...event("early", 5, 4000), map: "cs_office" }]);
    const match_list = [{ ...listed("early", "2026-12-22T20:00:00Z"), map: "cs_office" }];
    const text = await panel(report({ advice: [undrawn], match_list }));
    expect(text).not.toContain("/relief/stills/");
    expect(text).toContain("Watch round 5");
    // The strip still starts on the round the button opens, though an earlier one is marked.
    const far = (round: number, tick: number, nearest_teammate_distance: number) => ({
      ...event("early", round, tick),
      map: "cs_office",
      nearest_teammate_distance,
    });
    const two = finding("a", DEATHS, [far(3, 1000, 400), far(12, 9000, 1500)]);
    const both = await panel(report({ advice: [two], match_list }));
    expect(both).toContain("<span>Round 12, CT, won</span>");
    expect(both).not.toContain("The model still shows");
  });

  it("folds the others under their headline", async () => {
    const text = await panel(TWO);
    expect(text).not.toContain("<details open");
    const [, folded = ""] = text.split("<summary");
    expect(folded.split("</summary>")[0]).toContain("of your trades took more than 3 seconds.");
  });

  it("has the page's only primary button", async () => {
    const text = await panel(TWO);
    expect(text.match(/bg-primary /g)).toHaveLength(1);
    expect(text.match(/lucide-play/g)).toHaveLength(3);
    // One proof: its round is named.
    expect(text).toContain("Watch round 4");
    // Only the first of the three leads to several proofs.
    expect(text.match(/from one proof to the next/g)).toHaveLength(1);
  });

  it("says once what every finding shares, and gives the next ones their rounds by number", async () => {
    const page = report({
      advice: [
        finding("a", DEATHS, [event("early", 5, 4000), event("early", 7, 9000)], true),
        finding("b", "trade.slow_trades", [event("early", 5, 5000), event("late", 4, 900)], true),
        finding("c", "trade.isolated_deaths", [event("early", 7, 9000)]),
      ],
    });
    const compared = { who: "faceit" as const, sentence: "Compared with FACEIT players." };
    const { advice, actions } = messages;
    for (const tone of ["coach", "analyst"] as const) {
      const text = await panel(page, false, undefined, { compared, tone });
      const [first = "", next = ""] = text.split(`${advice.next}</h2>`);
      const how = actions.adjust.trade_distance.how.replaceAll("'", "&#x27;");
      for (const once of [advice.strip.review, advice.strongHint, "demo_gototick", how]) {
        expect(first).toContain(once);
        expect(next).not.toContain(once);
      }
      // The strips are the first one's: no other draws a round that is not to watch.
      expect(next).not.toContain("<fieldset");
      expect(next).toContain("1 of these rounds is already in your priority 1.");
      expect(next).toContain("This round is already in your priority 1.");
      expect(next.split(advice.actionSaid)).toHaveLength(3);
      // The comparison, whose figure it is and where it comes from, in both tones.
      for (const part of [first, next]) {
        expect(part.replaceAll(/<[^>]+>/g, "")).toMatch(/against 0\.29 for FACEIT players/);
        expect(part).toContain(compared.sentence);
      }
    }
  });

  it("opens each of the next findings' rounds in the viewer, on its first moment", async () => {
    const [, next = ""] = (await panel(TWO)).split(`${messages.advice.next}</h2>`);
    // The button and the round's own mark.
    expect(next.split('href="/matches/late/rounds/4?t=8680')).toHaveLength(3);
    expect(next).toContain("Round 4, CT, won");
  });

  it("shows one round at a time, across its matches", async () => {
    const [first = ""] = (await panel(TWO)).split("Does this priority help you?");
    expect(first.match(/aria-pressed="true"[^>]*aria-label="Round/g)).toHaveLength(1);
    expect(first.match(/<code/g)).toHaveLength(2); // The round's two moments.
    // The block that holds the commands is not for a phone.
    const block = first.slice(0, first.indexOf("Nuke 13")).split("<div").at(-1);
    expect(block).toContain("max-sm:hidden");
  });

  it("opens a round from its strip whenever the button does, its match's details loaded or not", async () => {
    const to =
      'href="/matches/early/rounds/5?t=3680&amp;e=4000&amp;p=trade.untraded_deaths&amp;s=s1"';
    for (const loaded of [["early", "late"], ["late"], []]) {
      const [opening = ""] = (await panel(TWO, false, loaded)).split("</section>");
      // The button, the round chosen on its strip, the picture.
      expect(opening.split(to)).toHaveLength(4);
    }
    // Loaded, but not in the session's list any more: neither opens.
    const closed = await panel({ ...TWO, match_list: [] });
    expect(closed).not.toContain("/rounds/");
  });

  it("keeps its rounds and commands, without a button, when no match can be opened", async () => {
    const text = await panel({ ...TWO, match_list: [] }, false, []);
    expect(text).not.toContain("lucide-play");
    expect(text).toContain("match details unavailable");
    expect(text).toContain("demo_gototick 580");
  });

  it("gives one number of rounds to watch: those the button opens", async () => {
    const rounds = [event("early", 5, 4000), event("early", 7, 9000), event("late", 2, 900)];
    const cost = { rounds_touched: 3, rounds_lost: 2 };
    const found = finding("a", DEATHS, rounds);
    const session = report({ advice: [{ ...found, args: { ...found.args, ...cost } }] });
    const all = await panel(session);
    for (const text of ["2 of them lost", "Watch the 3 rounds", "3 rounds to watch"]) {
      expect(all).toContain(text);
    }
    // A match whose details did not load changes nothing: the home page and the viewer, which do not
    // know, say the same number.
    const apart = await panel(session, false, ["early"]);
    for (const text of ["2 of them lost", "Watch the 3 rounds", "3 rounds to watch"]) {
      expect(apart).toContain(text);
    }
    expect(apart).toContain("match details unavailable");
    // One of the two matches cannot be opened.
    const early = session.match_list.filter((match) => match.id === "early");
    const some = await panel({ ...session, match_list: early }, false, ["early"]);
    for (const text of [
      "3 rounds affected, 2 of them lost",
      "Watch the 2 rounds",
      "2 rounds to watch",
    ]) {
      expect(some).toContain(text);
    }
    expect(some).not.toMatch(/3 (rounds )?to watch/);
    const none = await panel({ ...session, match_list: [] }, false, []);
    expect(none).toContain("The rounds affected");
    expect(none).not.toMatch(/ to watch/);
  });

  it("takes no vote in the read-only demo, but still leads to its proofs", async () => {
    const text = await panel(TWO, true);
    expect(text).not.toContain("Does this priority help you?");
    expect(text).toContain("Watch the 2 rounds");
  });
});

describe("a session without a priority", () => {
  const followed = {
    rule_id: DEATHS,
    indicator: DEATHS,
    unit: "count",
    basis: "per_round",
    better: "lower",
    // biome-ignore lint/suspicious/noThenProperty: the API's own field name.
    then: 0.3,
    now: 0.4,
  };

  it("says nothing goes beyond chance, and what to go on with", async () => {
    const text = await panel(report({ follow_up: [followed] }));
    expect(text).toContain("Nothing beyond chance this session");
    expect(text).toContain("Untraded deaths");
    expect(text).toContain('href="#follow-up"');
    expect(text).toContain('href="#session-matches"');
    expect(text).toContain('href="#metrics"');
  });

  it("does not speak of chance against a level, where it is not tested", async () => {
    const text = await panel(report({ reference: { ...REFERENCE, kind: "level" } }));
    expect(text).toContain("Nothing clear to work on this session");
    expect(text).not.toContain("chance");
  });

  it("points to no last priority when there is none", async () => {
    expect(await panel(report({}))).not.toContain('href="#follow-up"');
  });

  it("does not mistake a missing reference for a quiet session", async () => {
    const text = await panel(report({ reference: NO_REFERENCE, follow_up: [followed] }));
    expect(text).toContain("Your priorities come with your reference");
    expect(text).toContain("it takes at least 5, and 100 rounds");
    expect(text).toContain("You have 2 for now (44 rounds)");
    expect(text).not.toContain("beyond chance");
    expect(text).not.toContain('href="#follow-up"');
  });

  it("tells a first session that the matches before it are missing, not its own", async () => {
    const reference = { ...NO_REFERENCE, matches: 0, rounds: 0 };
    const text = await panel(report({ reference }));
    expect(text).toContain("You have 0 for now (0 rounds)");
    expect(text).toContain("matches will count for your sessions of the days after");
  });
});

describe("the reference's line", () => {
  const line = async (reference: object, modes?: string[]) => {
    const named = await describeReference(
      {
        since: "2026-11-22",
        until: "2026-12-21",
        level_low: null,
        level_high: null,
        ...reference,
      } as SessionReport["reference"],
      "en",
      modes,
    );
    const text = await html(createElement(ReferenceLine, { named }));
    const [summary = "", detail = ""] = text.replace(/<svg.*?<\/svg>/g, "").split("</summary>");
    const plain = (part: string) => part.replace(/<[^>]*>/g, "").trim();
    return [plain(summary), plain(detail)];
  };

  it("names the mode of the player's own matches, and unfolds the dates", async () => {
    const [short, detail] = await line({ ...REFERENCE, modes: ["faceit"] }, ["faceit"]);
    expect(short).toBe("Reference: your 14 FACEIT matches");
    expect(detail).toContain("300 rounds");
  });

  it("names every mode, and unfolds why they are mixed", async () => {
    const mixed = { ...REFERENCE, modes: ["faceit", "premier"], min_matches: 5, min_rounds: 100 };
    const [short, detail] = await line(mixed, ["faceit"]);
    expect(short).toBe("Reference: your 14 matches, FACEIT and Premier");
    expect(detail).toContain("Not enough FACEIT matches yet");
    expect((await line(mixed, ["faceit", "premier"]))[1]).toContain("mixes several modes");
  });

  it("names a level in its own mode", async () => {
    const level = { ...REFERENCE, kind: "level", level_low: 1750, level_high: 2500 };
    expect((await line({ ...level, modes: ["faceit"] }))[0]).toBe(
      "Reference: FACEIT players, 1,750 to 2,500 ELO",
    );
    expect((await line({ ...level, modes: ["premier"] }))[0]).toBe(
      "Reference: Premier players 1,750 to 2,500",
    );
  });

  it("stays plain on a report older than the modes, and without a reference", async () => {
    expect((await line({ ...REFERENCE, modes: [] }, ["premier"]))[0]).toBe(
      "Reference: your 14 matches",
    );
    expect((await line(REFERENCE))[0]).toBe("Reference: your 14 matches");
    expect(await line(NO_REFERENCE)).toEqual([
      "No reference yet",
      expect.stringContaining("Not enough history"),
    ]);
  });
});
