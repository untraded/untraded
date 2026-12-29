// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Pages in front of an API that fails: a failure is said as one, with a way to try again, and never
// as a fact about the player ("no priority yet").
import { createTranslator } from "next-intl";
import type { ReactElement } from "react";
import { prerender } from "react-dom/static";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Me } from "@/lib/api";
import messages from "../messages/en.json";

vi.mock("next-intl/server", () => ({
  // biome-ignore lint/suspicious/noExplicitAny: a namespace picked at run time.
  getTranslations: async (namespace: any) =>
    createTranslator({ locale: "en", messages, namespace }),
  getLocale: async () => "en",
  getTimeZone: async () => "UTC",
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {} }),
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  notFound: () => {
    throw new Error("not found");
  },
}));
vi.mock("@/app/actions", () => ({ setTone: "/tone", vote: "/vote" }));

const { Dashboard } = await import("@/components/dashboard");
const { default: MatchPage } = await import("@/app/matches/[id]/(overview)/page");
const { default: ProgressPage } = await import("@/app/progress/page");

const me = { steam_id: "1", source: null, workspaces: [] } as unknown as Me;
const said = messages.loadFailed.parts;

/** What the API answers by path; a number is a status without a body, a missing path a 500. */
function api(answers: Record<string, unknown>) {
  vi.stubGlobal("fetch", async (url: string) => {
    const path = new URL(url).pathname;
    const answer = path in answers ? answers[path] : 500;
    return typeof answer === "number"
      ? new Response("{}", { status: answer })
      : Response.json(answer);
  });
}
afterEach(() => vi.unstubAllGlobals());

async function html(element: ReactElement): Promise<string> {
  const { prelude } = await prerender(element);
  return (await new Response(prelude).text()).replaceAll("<!-- -->", "").replaceAll("&#x27;", "'");
}

const session = {
  id: "s1",
  started_at: "2026-12-20T18:00:00Z",
  ended_at: "2026-12-20T20:00:00Z",
  matches: 1,
  rounds: 20,
  wins: 1,
  losses: 0,
  ties: 0,
  enough: false,
  headlines: [],
  maps: [{ match_id: "m1", map: "de_nuke", result: "win", my_score: 13, their_score: 7 }],
};
const sessions = { items: [session], limit: 20, offset: 0 };
const none = { items: [], limit: 20, offset: 0 };

describe("the home page", () => {
  const home = async () => html(await Dashboard({ me, tone: "coach", start: null }));

  it("says that the sessions did not come, and leads elsewhere", async () => {
    api({});
    const text = await home();
    expect(text).toContain(said.sessions);
    expect(text).toMatch(/<a href="\/"[^>]*>Try again/);
    expect(text).toContain('href="/sessions"');
    expect(text).toContain('href="/matches"');
    expect(text).not.toContain(messages.start.bring);
  });

  it("keeps the sessions when only the report failed", async () => {
    api({ "/sessions": sessions, "/matches": none, "/uploads": none });
    const text = await home();
    expect(text).toContain(said.report);
    expect(text).toContain('href="/sessions/s1"');
  });

  it("does not ask for a first match when it cannot tell whether some are on their way", async () => {
    api({ "/sessions": none, "/matches": none });
    const text = await home();
    expect(text).toContain(said.arrivals);
    expect(text).not.toContain(messages.start.bring);
  });
});

describe("a match's page", () => {
  const match = {
    id: "m1",
    map: "de_nuke",
    mode: "faceit",
    status: "ready",
    played_at: "2026-12-20T18:00:00Z",
    ended_at: "2026-12-20T18:40:00Z",
    score_a: 13,
    score_b: 7,
    my_team: "A",
    my_result: "win",
    my_line: null,
    rounds_played: 20,
    team_a_name: null,
    team_b_name: null,
    unavailable: [],
    rounds: [],
    players: [{ steam_id: "1", name: "me", team: "A", line: {} }],
  };
  const page = async () => html(await MatchPage({ params: Promise.resolve({ id: "m1" }) }));

  it("says each part that failed, never that there is none", async () => {
    api({ "/me": me, "/matches/m1": match });
    const text = await page();
    for (const part of ["review", "rating", "sides", "previous"] as const) {
      expect(text, part).toContain(said[part]);
    }
    expect(text).toContain('href="/matches/m1"');
    for (const fact of [
      messages.match.noSession,
      messages.match.noPriority,
      messages.match.sideMissing,
      messages.match.rating.none,
      messages.match.self.none,
    ]) {
      expect(text).not.toContain(fact);
    }
  });

  it("still states a fact when the API answers", async () => {
    api({
      "/me": me,
      "/matches/m1": match,
      "/matches": none,
      "/sessions": none,
      "/matches/m1/players/1": 404,
      "/matches/m1/players/1/rating": 404,
    });
    const text = await page();
    expect(text).toContain(messages.match.noSession);
    expect(text).toContain(messages.match.rating.none);
    for (const failure of Object.values(said)) expect(text).not.toContain(failure);
  });
});

describe("the progress page", () => {
  const page = async () =>
    html(await ProgressPage({ searchParams: Promise.resolve({ period: "all" }) }));

  it("says that the priorities did not come, and tries again on the same period", async () => {
    api({ "/sessions": sessions });
    const text = await page();
    expect(text).toContain(said.followed);
    expect(text).toContain('<a href="/progress?period=all"');
    expect(text).not.toContain(messages.progress.noPriority);
  });

  it("says there is none when the report says so", async () => {
    api({ "/sessions": sessions, "/sessions/s1": { ...session, follow_up: [] } });
    expect(await page()).toContain(messages.progress.noPriority);
  });
});
