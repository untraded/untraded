// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The first bytes of a match: its real header when it is opened as a document, and nothing asked of
// the API for a link that prefetches it.

import { createTranslator } from "next-intl";
import { createElement } from "react";
import { prerender } from "react-dom/static";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MatchDetail } from "@/lib/api";
import messages from "../messages/en.json";

const now = vi.hoisted(() => ({ document: true, asked: 0, held: new Map<unknown, unknown>() }));

// Outside a server's render, `cache` keeps nothing: here, for one "request" at a time.
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  cache: (make: () => unknown) => () => {
    if (!now.held.has(make)) now.held.set(make, make());
    return now.held.get(make);
  },
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: "match") =>
    createTranslator({ locale: "en", messages, namespace }),
  getLocale: async () => "en",
  getTimeZone: async () => "UTC",
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/document-request", () => ({ isDocument: async () => now.document }));
const MATCH = {
  id: "m1",
  map: "de_cache",
  mode: "faceit",
  status: "ready",
  score_a: 13,
  score_b: 11,
  my_team: "A",
  my_result: "win",
  played_at: "2026-12-22T20:00:00Z",
  ended_at: null,
} as unknown as MatchDetail;
vi.mock("@/lib/api", () => ({
  getMatch: async () => {
    now.asked += 1;
    return MATCH;
  },
}));

const { default: MatchLayout } = await import("@/app/matches/[id]/(overview)/layout");
const { default: MatchLoading } = await import("@/app/matches/[id]/(overview)/loading");

/** What leaves first: the layout, then the loading state in the page's place. */
async function firstBytes(): Promise<string> {
  const around = await MatchLayout({ params: Promise.resolve({ id: "m1" }), children: "page" });
  expect(around).toBe("page");
  const { prelude } = await prerender(createElement(MatchLoading));
  return (await new Response(prelude).text()).replaceAll("<!-- -->", "");
}

beforeEach(() => {
  now.asked = 0;
  now.held.clear();
});

describe("a match on its way", () => {
  it("opens on its real header, with its map's picture, from the one read of the match", async () => {
    now.document = true;
    const page = await firstBytes();
    expect(page).toContain("Cache</span>");
    expect(page).toContain("/relief/stills/de_cache-");
    expect(page).toContain(messages.result.win);
    expect(now.asked).toBe(1);
  });

  it("asks the API for nothing when a link prefetches it, or on a move inside the site", async () => {
    now.document = false;
    const page = await firstBytes();
    expect(now.asked).toBe(0);
    expect(page).not.toContain("/relief/stills/");
    expect(page).toContain(messages.match.back);
  });
});
