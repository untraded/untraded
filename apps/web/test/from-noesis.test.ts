// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { createTranslator } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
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
  return renderToStaticMarkup(await FromNoesis()).replaceAll("&#x27;", "'");
}

const DISCORD = "https://discord.gg/example";
const PRIVACY = "https://www.noesis.gg/privacy/";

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
      texts.have.overlay,
      texts.have.teamNote,
      texts.missing.opponents,
      texts.missing.overlay,
      texts.notAffiliated,
    ]) {
      expect(page).toContain(text);
    }
    // Positions laid over the radar are among the team tools, before "What Untraded does not have".
    expect(page.indexOf(texts.have.overlay)).toBeGreaterThan(page.indexOf(texts.have.team));
    expect(page.indexOf(texts.have.overlay)).toBeLessThan(page.indexOf(texts.missing.title));
    expect(page).toContain(`href="${PRIVACY}"`);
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
    // Nobody may answer there any more.
    expect(page).not.toContain(PRIVACY);
  });

  it("speaks of Discord only when the instance has a server", async () => {
    expect(await html()).toContain(`href="${DISCORD}"`);
    for (const value of ["", "https://example.com/not-discord"]) {
      vi.stubEnv("UNTRADED_DISCORD_URL", value);
      expect(await html()).not.toMatch(/discord/i);
    }
  });

  it("offers the demo when the instance has one, and says how the beta lets people in", async () => {
    expect(await html()).not.toContain("/api/auth/demo");
    expect(await html()).toContain(english.landing.betaOpen);
    vi.stubEnv("UNTRADED_DEMO_STEAM_ID", "76561190000100001");
    now.signup = { mode: "invite", full: false };
    const page = await html();
    expect(page).toContain('href="/api/auth/demo"');
    expect(page).toContain(english.landing.betaNote);
  });

  it("leaves the ways in out for a signed-in player", async () => {
    now.me = { display_name: "Ada" };
    const page = await html();
    expect(page).toContain(english.comingFrom.title);
    expect(page).not.toContain(english.landing.betaOpen);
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
