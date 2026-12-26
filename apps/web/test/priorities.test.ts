// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The report's priorities panel as the server renders it: what comes first in a priority, its one
// primary button, and what a session without a priority says.

import { createTranslator } from "next-intl";
import { createElement } from "react";
import { prerender } from "react-dom/static";
import { describe, expect, it, vi } from "vitest";
import type { Advice, AdviceEvent, MatchDetail, MatchSummary, SessionReport } from "@/lib/api";
import messages from "../messages/en.json";

vi.mock("next-intl/server", () => ({
  // biome-ignore lint/suspicious/noExplicitAny: a namespace picked at run time.
  getTranslations: async (namespace: any) =>
    createTranslator({ locale: "en", messages, namespace }),
}));
vi.mock("@/app/actions", () => ({ setTone: "/tone", vote: "/vote" }));

const { Priorities } = await import("@/components/priorities");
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
const panel = (found: SessionReport, readOnly = false, loaded = ["early", "late"]) =>
  html(
    createElement(Priorities, {
      report: found,
      locale: "en",
      tone: "coach",
      matches: new Map(loaded.map((id) => [id, match(id)])),
      readOnly,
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
  it("leads to its first proof, then says what to do, then draws the rounds, the command last", async () => {
    const text = await panel(TWO);
    const order = [
      "7 lost",
      "Watch the 2 rounds",
      "What to do",
      "2 rounds to watch",
      "demo_gototick 3680",
      "Does this priority help you?",
    ].map((part) => text.indexOf(part));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("opens the first proof played, with the session the viewer goes on in", async () => {
    const [link] =
      /<a [^>]*href="[^"]*"[^>]*>(?=<svg[^>]*lucide-play)/.exec(await panel(TWO)) ?? [];
    expect(link).toContain(
      'href="/matches/early/rounds/5?t=3680&amp;e=4000&amp;p=trade.untraded_deaths&amp;s=s1"',
    );
  });

  it("has the panel's only primary button", async () => {
    const text = await panel(TWO);
    expect(text.match(/bg-primary /g)).toHaveLength(1);
    expect(text.match(/lucide-play/g)).toHaveLength(3);
    // One proof: its round is named.
    expect(text).toContain("Watch round 4");
    // Only the first of the three leads to several proofs.
    expect(text.match(/from one proof to the next/g)).toHaveLength(1);
  });

  it("shows one round at a time, across its matches", async () => {
    const [first = ""] = (await panel(TWO)).split("Does this priority help you?");
    expect(first.match(/aria-pressed="true"[^>]*aria-label="Round/g)).toHaveLength(2); // One per layout.
    expect(first.match(/<code/g)).toHaveLength(2); // The round's two moments.
    // The block that holds the commands is not for a phone.
    const block = first.slice(0, first.indexOf("Nuke 13")).split("<div").at(-1);
    expect(block).toContain("max-sm:hidden");
  });

  it("keeps its rounds and commands, without a button, when no match can be opened", async () => {
    const text = await panel(TWO, false, []);
    expect(text).not.toContain("lucide-play");
    expect(text).toContain("match unavailable");
    expect(text).toContain("demo_gototick 3680");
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
