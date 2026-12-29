// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { createTranslator } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";
import english from "../messages/en.json";
import french from "../messages/fr.json";
import { metricDoc } from "../src/lib/metric-docs-files";
import { publicPage, publicPages, robotsTxt, sitemapXml } from "../src/lib/search-engines";

const now = vi.hoisted(() => ({ locale: "en", me: null as unknown }));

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
vi.mock("next/font/local", () => ({ default: () => ({ variable: "" }) }));
vi.mock("@/app/actions", () => ({}));
vi.mock("@/lib/api", () => ({
  PUBLIC_API_PATH: "/api",
  getMe: async () => now.me,
  getSignup: async () => ({ mode: "open", full: false }),
}));

const SITE = { UNTRADED_SITE_URL: "https://cs.example.org" };
const ON = { ...SITE, UNTRADED_SEARCH_ENGINES: "on" };

afterEach(() => {
  now.locale = "en";
  now.me = null;
  vi.unstubAllEnvs();
});

describe("an instance that says nothing of search engines", () => {
  it.each([undefined, "", "off", "yes"])("stays out of them (%o)", (value) => {
    const env = { ...SITE, UNTRADED_SEARCH_ENGINES: value };
    expect(publicPage("/", env)).toEqual({});
    expect(sitemapXml(["duel.kd"], env)).toBeNull();
    // Not closed to them: they must read `noindex` to obey it.
    expect(robotsTxt(env)).toBe("User-agent: *\nDisallow: /api/\n");
  });
});

describe("an instance that lets them in", () => {
  it("lists its public pages, at its own address", () => {
    const xml = sitemapXml(["duel.kd", "a&b"], ON) ?? "";
    expect(xml.match(/(?<=<loc>).*?(?=<\/loc>)/g)).toEqual([
      "https://cs.example.org/",
      "https://cs.example.org/formulas",
      "https://cs.example.org/formulas/duel.kd",
      "https://cs.example.org/formulas/a%26b",
    ]);
    expect(robotsTxt(ON)).toContain("Disallow: /api/\n");
    expect(robotsTxt(ON)).toContain("\nSitemap: https://cs.example.org/sitemap.xml\n");
    expect(publicPages([], { ...ON, UNTRADED_NOESIS_PAGE: "on" })).toContain("/from-noesis");
  });

  it("gives each its one address", () => {
    expect(publicPage("/formulas", ON)).toEqual({
      robots: { index: true, follow: true },
      alternates: { canonical: "/formulas" },
    });
  });

  it.each([undefined, "not an address"])("has no site map without its address (%o)", (value) => {
    const env = { ...ON, UNTRADED_SITE_URL: value };
    expect(sitemapXml([], env)).toBeNull();
    expect(robotsTxt(env)).not.toContain("Sitemap");
    expect(publicPage("/", env)).toEqual({ robots: { index: true, follow: true } });
  });
});

describe("the routes", () => {
  it("answer by the instance's settings", async () => {
    const { GET: sitemap } = await import("../src/app/sitemap.xml/route");
    const { GET: robots } = await import("../src/app/robots.txt/route");
    vi.stubEnv("UNTRADED_SITE_URL", ON.UNTRADED_SITE_URL);
    vi.stubEnv("UNTRADED_SEARCH_ENGINES", "");
    expect(sitemap().status).toBe(404);
    vi.stubEnv("UNTRADED_SEARCH_ENGINES", "on");
    const xml = await sitemap().text();
    const metrics = [...xml.matchAll(/\/formulas\/([^<]+)</g)].map((found) => found[1] ?? "");
    expect(metrics.length).toBeGreaterThan(20);
    for (const id of metrics) expect(metricDoc(id, "en"), id).not.toBeNull();
    expect(await robots().text()).toContain("Sitemap: https://cs.example.org/sitemap.xml");
  });
});

describe("what a shared link shows", () => {
  it.each([
    ["en", english.landing],
    ["fr", french.landing],
  ] as const)(
    "is the landing page's promise, in its language (%s)",
    async (locale, texts) => {
      now.locale = locale;
      const { generateMetadata: site } = await import("../src/app/layout");
      const { generateMetadata: home } = await import("../src/app/(home)/page");
      expect(await site()).toMatchObject({
        description: texts.lead,
        robots: { index: false, follow: false },
      });
      expect(await home()).toEqual({ title: { absolute: `Untraded · ${texts.title}` } });
      // The whole home page is read first, which is long on a busy computer.
    },
    30_000,
  );

  it("keeps the site's name on a player's own home", async () => {
    const { generateMetadata: home } = await import("../src/app/(home)/page");
    now.me = { display_name: "Ada" };
    expect(await home()).toEqual({});
  });
});
