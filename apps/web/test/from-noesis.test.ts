// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { createTranslator } from "next-intl";
import { prerender } from "react-dom/static";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import english from "../messages/en.json";
import french from "../messages/fr.json";
import type { Me, Signup } from "../src/lib/api";
import { noesisClosed, noesisPageEnabled } from "../src/lib/noesis";

const now = vi.hoisted(() => ({ locale: "en", me: null as unknown, signup: {} as unknown }));

vi.mock("next-intl/server", () => ({
  // biome-ignore lint/suspicious/noExplicitAny: a namespace picked at run time.
  getTranslations: async (namespace: any) =>
    createTranslator({
      locale: now.locale,
      messages: now.locale === "fr" ? french : english,
      namespace,
    }),
  getLocale: async () => now.locale,
  getTimeZone: async () => "Europe/Paris",
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("404");
  },
}));
vi.mock("@/app/actions", () => ({ setLocale: "/locale" }));
vi.mock("@/lib/api", () => ({
  PUBLIC_API_PATH: "/api",
  getMe: async () => now.me as Me | null,
  getSignup: async () => now.signup as Signup,
}));

const { default: FromNoesis, generateMetadata } = await import("../src/app/from-noesis/page");

async function html(): Promise<string> {
  // Waits for what the page streams.
  const { prelude } = await prerender(await FromNoesis());
  return (await new Response(prelude).text()).replaceAll("&#x27;", "'");
}

const DISCORD = "https://discord.gg/example";

describe("/from-noesis", () => {
  beforeEach(() => {
    now.locale = "en";
    now.me = null;
    now.signup = { mode: "open", full: false };
    vi.useFakeTimers({ now: new Date("2026-12-23T12:00:00Z"), toFake: ["Date"] });
    vi.stubEnv("UNTRADED_NOESIS_PAGE", "on");
    vi.stubEnv("UNTRADED_DISCORD_URL", DISCORD);
    vi.stubEnv("UNTRADED_DEMO_STEAM_ID", "");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it.each(["", "off"])("answers 404 and names nothing when the setting is %o", async (value) => {
    vi.stubEnv("UNTRADED_NOESIS_PAGE", value);
    await expect(FromNoesis()).rejects.toThrow("404");
    expect(await generateMetadata()).toEqual({});
  });

  it.each([
    ["en", english.comingFrom],
    ["fr", french.comingFrom],
  ] as const)("says what to save, what is here, what is not (%s)", async (locale, texts) => {
    now.locale = locale;
    const page = await html();
    for (const text of [
      texts.title,
      texts.lead,
      texts.save.title,
      texts.save.notesText,
      texts.have.team,
      texts.have.priorities,
      texts.have.overlay,
      texts.have.teamNote,
      texts.missing.opponents,
      texts.missing.history,
      texts.notAffiliated,
    ]) {
      expect(page).toContain(text);
    }
    // Rounds laid over the radar are among the team tools, before "What Untraded does not have".
    expect(page.indexOf(texts.have.overlay)).toBeGreaterThan(page.indexOf(texts.have.team));
    expect(page.indexOf(texts.have.overlay)).toBeLessThan(page.indexOf(texts.missing.title));
    // No link to Noesis's own site.
    expect(page).not.toContain("noesis.gg");
    expect(await generateMetadata()).toEqual({
      title: texts.title,
      description: texts.description,
    });
  });

  it.each([
    ["en", english.comingFrom],
    ["fr", french.comingFrom],
  ] as const)("changes its words once the day is over (%s)", async (locale, texts) => {
    now.locale = locale;
    vi.setSystemTime(new Date("2026-12-31T12:00:00Z"));
    expect(await html()).toContain(texts.lead);
    vi.setSystemTime(new Date("2027-01-01T12:00:00Z"));
    const page = await html();
    expect(page).toContain(texts.leadAfter);
    expect(page).toContain(texts.save.titleAfter);
    expect(page).toContain(texts.save.notesAfterText);
    expect(page).not.toContain(texts.lead);
    expect(page).not.toContain(texts.save.title);
  });

  it("speaks of Discord only when the instance has a server", async () => {
    expect(await html()).toContain(`href="${DISCORD}"`);
    for (const value of ["", "https://example.com/not-discord"]) {
      vi.stubEnv("UNTRADED_DISCORD_URL", value);
      expect(await html()).not.toMatch(/discord/i);
    }
  });

  it("offers the demo when the instance has one, and says how the beta lets people in", async () => {
    const without = await html();
    expect(without).not.toContain("/api/auth/demo");
    expect(without).not.toContain(english.comingFrom.have.teamDemo);
    expect(without).toContain(english.landing.betaOpen);
    vi.stubEnv("UNTRADED_DEMO_STEAM_ID", "76561190000100001");
    now.signup = { mode: "invite", full: false };
    const page = await html();
    expect(page).toContain('href="/api/auth/demo"');
    expect(page).toContain(english.comingFrom.demo);
    expect(page).toContain(english.comingFrom.have.teamDemo);
    expect(page).toContain(english.landing.betaNote);
  });

  it.each([
    [{ mode: "open", full: false }, true],
    [{ mode: "open", full: true }, false],
    [{ mode: "invite", full: false }, false],
    [{ mode: null, full: false }, false],
  ])("offers to sign in, and to join only when anyone can (%o)", async (signup, joins) => {
    now.signup = signup;
    const page = await html();
    expect(page).toContain('href="/api/auth/steam"');
    expect(page).toContain(english.home.signIn);
    expect(page.includes(english.home.signInJoin)).toBe(joins);
  });

  it("says nothing of the beta when the API did not answer", async () => {
    now.signup = { mode: null, full: false };
    const { betaOnly, betaOpen, betaFull, demoNote } = english.landing;
    const without = await html();
    for (const note of [betaOnly, betaOpen, betaFull, demoNote])
      expect(without).not.toContain(note);
    expect(without).not.toMatch(/<p[^>]*><\/p>/);
    vi.stubEnv("UNTRADED_DEMO_STEAM_ID", "76561190000100001");
    const page = await html();
    expect(page).toContain(`${demoNote}</p>`);
    expect(page).not.toContain(betaOnly);
  });

  it("keeps one main button: the demo's, or Steam's without a demo", async () => {
    const main = (page: string) =>
      [...page.matchAll(/<a [^>]*>/g)].map(([tag]) => tag).filter((tag) => /bg-primary/.test(tag));
    expect(main(await html())).toEqual([expect.stringContaining('href="/api/auth/steam"')]);
    vi.stubEnv("UNTRADED_DEMO_STEAM_ID", "76561190000100001");
    expect(main(await html())).toEqual([expect.stringContaining('href="/api/auth/demo"')]);
  });

  it("leaves the ways in out for a signed-in player", async () => {
    vi.stubEnv("UNTRADED_DEMO_STEAM_ID", "76561190000100001");
    now.me = { display_name: "Ada" };
    const page = await html();
    expect(page).toContain(english.comingFrom.title);
    expect(page).not.toContain(english.landing.betaOpenNote);
    expect(page).not.toContain("/api/auth/");
    expect(page).not.toContain(english.comingFrom.have.teamDemo);
    expect(page).not.toContain('action="/locale"');
  });
});

describe("noesisPageEnabled", () => {
  it("is off unless the instance says on", () => {
    for (const value of [undefined, "", "off", "1", "true"]) {
      expect(noesisPageEnabled({ UNTRADED_NOESIS_PAGE: value })).toBe(false);
    }
    expect(noesisPageEnabled({ UNTRADED_NOESIS_PAGE: " On " })).toBe(true);
  });
});

describe("noesisClosed", () => {
  it("waits for the last day to be over where the visitor is", () => {
    const paris = (iso: string) => noesisClosed(new Date(iso), "Europe/Paris");
    expect(paris("2026-12-31T22:59:59Z")).toBe(false);
    expect(paris("2026-12-31T23:00:00Z")).toBe(true);
    expect(noesisClosed(new Date("2027-01-01T04:00:00Z"), "America/New_York")).toBe(false);
  });
});
