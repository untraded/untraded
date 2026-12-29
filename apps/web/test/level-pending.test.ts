// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// While FACEIT confirms the match, no priority yet: what the match page and the home page say then,
// and the way to the matches left to import.

import { createTranslator } from "next-intl";
import { createElement } from "react";
import { prerender } from "react-dom/static";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MatchDetail, Me } from "@/lib/api";
import english from "../messages/en.json";
import french from "../messages/fr.json";

const now = vi.hoisted(() => ({ locale: "en", api: {} as Record<string, unknown> }));

vi.mock("next-intl/server", () => ({
  // biome-ignore lint/suspicious/noExplicitAny: a namespace picked at run time.
  getTranslations: async (namespace: any) =>
    createTranslator({
      locale: now.locale,
      messages: now.locale === "fr" ? french : english,
      namespace,
    }),
  getLocale: async () => now.locale,
  getTimeZone: async () => "UTC",
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/app/actions", () => ({ setTone: "/tone", vote: "/vote" }));
/** What the home page tells the reminder: whether it already leads to the matches to import. */
vi.mock("@/components/start/faceit-reminder", () => ({
  FaceitReminder: ({ offered }: { offered: boolean }) => `offered:${offered}`,
}));
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  findSessions: async () => ({ items: [now.api.report] }),
  findSession: async () => now.api.report,
  findMatches: async () => ({
    items: [
      {
        id: "m",
        mode: "faceit",
        status: "ready",
        played_at: new Date().toISOString(),
        rounds_played: 22,
      },
    ],
  }),
  findUploads: async () => ({ items: [], refusal: null, max_bytes: 1 }),
  findExtension: async () => ({
    enabled: true,
    linked_at: "2026-12-20T20:00:00Z",
    last_used_at: "2026-12-21T20:00:00Z",
    install: { firefox: null, chrome: null },
  }),
}));

const { MatchReview } = await import("@/components/match/match-review");
const { Dashboard } = await import("@/components/dashboard");

const REPORT = {
  id: "s1",
  started_at: "2026-12-22T20:00:00Z",
  ended_at: "2026-12-22T21:00:00Z",
  matches: 1,
  rounds: 22,
  wins: 1,
  losses: 0,
  ties: 0,
  modes: ["faceit"],
  enough: false,
  headlines: [],
  metrics: [],
  advice: [],
  other_findings: [],
  follow_up: [],
  reference: {
    kind: "none",
    enough: false,
    level_pending: true,
    matches: 0,
    rounds: 0,
    min_matches: 5,
    min_rounds: 100,
  },
  match_list: [{ id: "m", map: "de_nuke", played_at: "2026-12-22T20:00:00Z", status: "ready" }],
};

async function html(element: Parameters<typeof prerender>[0]): Promise<string> {
  const { prelude } = await prerender(element);
  return (await new Response(prelude).text()).replaceAll("&#x27;", "'").replaceAll("<!-- -->", "");
}
const home = () =>
  html(
    createElement(Dashboard, {
      me: { steam_id: "76561190000000001", workspaces: [] } as unknown as Me,
      tone: "coach",
      start: null,
    }),
  );
const IMPORT = /href="\/upload#faceit"[^>]*>([^<]+)</;

beforeEach(() => {
  now.locale = "en";
  now.api.report = REPORT;
});

describe("while FACEIT confirms the match", () => {
  it.each([
    ["en", english],
    ["fr", french],
  ] as const)("says it on the match page (%s)", async (locale, { advice }) => {
    now.locale = locale;
    const review = createElement(MatchReview, {
      match: { id: "m", rounds: [] } as unknown as MatchDetail,
      priorities: [],
      session: { id: "s1", day: "22 Dec", lacks: "level" },
    });
    const text = await html(review);
    expect(text).toContain(advice.levelPending);
    expect(text).not.toContain("advice.levelPending");
  });

  it("keeps the way to the matches left to import on the home page", async () => {
    const page = await home();
    expect(page).toContain(english.advice.waitingLevel);
    expect(IMPORT.exec(page)?.[1]).toBe(english.start.seeMatches);
    expect(page).toContain("offered:true");
  });

  it("says the page has no such way beside a priority", async () => {
    now.api.report = {
      ...REPORT,
      advice: [
        {
          id: "a",
          rule_id: "trade.untraded_deaths",
          priority: 1,
          args: {
            unit: "count",
            basis: "per_round",
            session: 0.4,
            reference: 0.3,
            events: 1,
            rounds_touched: 1,
            rounds_lost: 1,
            actions: [],
            strong: false,
          },
          evidence: [],
          my_vote: null,
        },
      ],
    };
    const page = await home();
    expect(page).not.toMatch(IMPORT);
    expect(page).toContain("offered:false");
  });
});
