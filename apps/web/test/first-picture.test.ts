// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The picture of a page's first screen is asked for by the layout, before the page has anything.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Advice, MatchSummary, SessionReport } from "../src/lib/api";
import { HERO, SAMPLE } from "../src/lib/landing";

const now = vi.hoisted(() => ({
  accept: "text/html,application/xhtml+xml",
  cookies: {} as Record<string, string>,
  api: {} as Record<string, unknown>,
  called: [] as string[],
  asked: [] as unknown[][],
}));

vi.mock("react-dom", async (original) => ({
  ...(await original<typeof import("react-dom")>()),
  preload: (...asked: unknown[]) => void now.asked.push(asked),
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ accept: now.accept }),
  cookies: async () => ({
    has: (name: string) => name in now.cookies,
    get: (name: string) => (name in now.cookies ? { value: now.cookies[name] } : undefined),
  }),
}));
vi.mock("@/lib/api", () => {
  const answer = (name: string) => async () => {
    now.called.push(name);
    const value = now.api[name];
    if (value instanceof Error) throw value;
    return value ?? null;
  };
  return {
    SESSION_COOKIE: "untraded_session",
    getMe: answer("me"),
    findSessions: answer("sessions"),
    findSession: answer("report"),
    getSession: answer("report"),
    getMatch: answer("match"),
  };
});

const { firstPicture, PICTURE_WAIT } = await import("../src/lib/first-picture");
const { default: HomeLayout } = await import("../src/app/(home)/layout");
const { default: SessionLayout } = await import("../src/app/sessions/[id]/layout");
const { default: MatchLayout } = await import("../src/app/matches/[id]/(overview)/layout");

const played = (id: string, map: string, hour: number) =>
  ({ id, map, status: "ready", played_at: `2026-12-22T${hour}:00:00Z` }) as MatchSummary;
const REPORT = {
  advice: [{ evidence: [{ match_id: "b", round: 3, tick: 900, goto_tick: 600 }] }],
  match_list: [played("b", "de_nuke", 21), played("a", "de_mirage", 20)],
} as unknown as SessionReport;

const still = (map: string, tone: string, media?: string) => [
  `/relief/stills/${map}-${tone}.webp`,
  { as: "image", fetchPriority: "high", ...(media && { media }) },
];
const params = Promise.resolve({ id: "x" });

beforeEach(() => {
  now.accept = "text/html,application/xhtml+xml";
  now.cookies = { untraded_session: "s", untraded_theme: "dark" };
  now.api = {
    me: { workspaces: [{ kind: "team", slug: "northwind" }] },
    sessions: { items: [{ id: "x" }] },
    report: REPORT,
    match: { map: "de_dust2" },
  };
  now.called = [];
  now.asked = [];
});
afterEach(() => vi.useRealTimers());

describe("the home page's picture", () => {
  it("is that of the latest session's first proof", async () => {
    await HomeLayout({ children: null });
    expect(now.asked).toEqual([still("de_nuke", "dark")]);
  });

  it("is the session's map without a priority, and the sample's before the first session", async () => {
    now.api.report = { ...REPORT, advice: [] };
    await HomeLayout({ children: null });
    now.api.sessions = { items: [] };
    await HomeLayout({ children: null });
    expect(now.asked).toEqual([still("de_mirage", "dark"), still(SAMPLE.map, "dark")]);
  });

  it("asks for nothing when the first priority has no proof to open: the page shows none", async () => {
    now.api.report = { ...REPORT, advice: [{ evidence: [] } as unknown as Advice] };
    await HomeLayout({ children: null });
    expect(now.asked).toEqual([]);
  });

  it("is the landing page's own for a visitor, without a call to the API", async () => {
    now.cookies = {};
    await HomeLayout({ children: null });
    expect(now.called).toEqual([]);
    // The system's theme: both are named, the browser fetches the one that is its own.
    expect(now.asked).toEqual([
      still(HERO.map, "dark", "(prefers-color-scheme: dark)"),
      still(HERO.map, "light", "(prefers-color-scheme: light)"),
    ]);
  });

  it("is the landing page's own once the session has ended", async () => {
    now.api.me = null;
    await HomeLayout({ children: null });
    expect([now.called, now.asked]).toEqual([["me"], [still(HERO.map, "dark")]]);
  });

  it("is left out for a player sent back to their team", async () => {
    now.cookies.untraded_space = "northwind";
    await HomeLayout({ children: null });
    expect([now.called, now.asked]).toEqual([["me"], []]);
  });

  it("is there for a player who has left the team last opened", async () => {
    now.cookies.untraded_space = "ashgrove";
    await HomeLayout({ children: null });
    expect(now.asked).toEqual([still("de_nuke", "dark")]);
  });
});

describe("the other first pictures", () => {
  it("are the report's, on a phone too, and the match's", async () => {
    await SessionLayout({ params, children: null });
    await MatchLayout({ params, children: null });
    expect(now.asked).toEqual([still("de_nuke", "dark"), still("de_dust2", "dark")]);
  });

  it("wait for nothing that fails, is not drawn, or is not there", async () => {
    for (const match of [new Error("404"), { map: "de_unknown" }, { map: null }, null]) {
      now.api.match = match;
      await MatchLayout({ params, children: null });
    }
    expect(now.asked).toEqual([]);
  });

  it("are not asked for by a link's prefetch or a move between pages", async () => {
    now.accept = "*/*";
    await HomeLayout({ children: null });
    await SessionLayout({ params, children: null });
    await MatchLayout({ params, children: null });
    expect([now.called, now.asked]).toEqual([[], []]);
  });

  it("do not hold the page when the API is slow", async () => {
    vi.useFakeTimers();
    let done = false;
    const asked = firstPicture(() => new Promise(() => {})).then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(PICTURE_WAIT - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await asked;
    expect(now.asked).toEqual([]);
  });
});
