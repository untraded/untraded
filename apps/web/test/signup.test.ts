// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { createTranslator } from "next-intl";
import { prerender } from "react-dom/static";
import { afterEach, describe, expect, it, vi } from "vitest";
import english from "../messages/en.json";
import french from "../messages/fr.json";

const now = vi.hoisted(() => ({ locale: "en", go: undefined as string | undefined }));

vi.mock("next-intl/server", () => ({
  // biome-ignore lint/suspicious/noExplicitAny: a namespace picked at run time.
  getTranslations: async (namespace: any) =>
    createTranslator({
      locale: now.locale,
      messages: now.locale === "fr" ? french : english,
      namespace,
    }),
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => now.go && { value: now.go } }),
}));

const { getSignup } = await import("../src/lib/api");
const { DemoBanner } = await import("../src/components/demo-banner");
const { DemoUploadNote } = await import("../src/components/upload/demo-note");

const UNKNOWN = { mode: null, full: false, counted: false };

const answer = (body: unknown, status = 200) =>
  vi.stubGlobal("fetch", async () => Response.json(body, { status }));

describe("how a newcomer gets in", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    [
      { mode: "open", full: false, counted: true },
      { mode: "open", full: false, counted: true },
    ],
    [
      { mode: "open", full: true },
      { mode: "open", full: true, counted: false },
    ],
    [
      { mode: "invite", full: true, counted: true },
      { mode: "invite", full: false, counted: true },
    ],
    // Not a mode: nothing is claimed, and no visit is counted.
    [{ mode: "closed", full: true, counted: true }, UNKNOWN],
    [{ counted: true }, UNKNOWN],
    [null, UNKNOWN],
  ])("reads %o", async (body, signup) => {
    answer(body);
    expect(await getSignup()).toEqual(signup);
  });

  it("does not guess when the API does not answer", async () => {
    answer({ mode: "invite", counted: true }, 503);
    expect(await getSignup()).toEqual(UNKNOWN);
    vi.stubGlobal("fetch", async () => new Response("<html>"));
    expect(await getSignup()).toEqual(UNKNOWN);
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed");
    });
    expect(await getSignup()).toEqual(UNKNOWN);
  });

  it.each([
    [{ mode: "open", full: false }, "join"],
    [{ mode: "open", full: true }, "askPlace"],
    [{ mode: "invite" }, "invite"],
    [{}, "signIn"],
  ] as const)("words the demo's links from %o: %s", async (body, key) => {
    answer(body);
    for (const [locale, { demo }] of [
      ["en", english],
      ["fr", french],
    ] as const) {
      now.locale = locale;
      for (const part of [await DemoBanner(), await DemoUploadNote({})]) {
        const { prelude } = await prerender(part);
        expect(await new Response(prelude).text()).toContain(`>${demo[key]}</a>`);
      }
    }
  });

  it("says in the demo that `/faceit`, opened before, goes on after signing in", async () => {
    answer({ mode: "open", full: false });
    now.locale = "en";
    const banner = async () => new Response((await prerender(await DemoBanner())).prelude).text();
    expect(await banner()).not.toContain(english.home.toFaceit);
    now.go = "faceit";
    expect(await banner()).toContain(english.home.toFaceit);
    now.go = undefined;
  });
});
