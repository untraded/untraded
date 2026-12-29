// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import english from "../messages/en.json";
import french from "../messages/fr.json";
import nextConfig from "../next.config";
import { LOCALE_COOKIE, THEME_COOKIE } from "../src/i18n/locale";
import { readCookie } from "../src/lib/cookie";
import { bound } from "../src/lib/punctuation";

// The compiler makes these (`next/font`); here, only their class names matter.
vi.mock("../src/app/fonts", () => ({
  plexSans: { variable: "sans" },
  plexMono: { variable: "mono" },
  geologica: { variable: "display" },
}));

// The build writes the texts into the script; here, the same configuration gives them.
let SiteDown: typeof import("../src/components/site-down").SiteDown;
beforeAll(async () => {
  vi.stubEnv("SITE_DOWN_TEXTS", nextConfig.env?.SITE_DOWN_TEXTS);
  ({ SiteDown } = await import("../src/components/site-down"));
});

describe("SiteDown", () => {
  it.each([
    ["en", english.siteDown],
    ["fr", french.siteDown],
  ] as const)("speaks %s, without the server's messages", (locale, texts) => {
    const html = renderToStaticMarkup(createElement(SiteDown, { locale })).replaceAll(
      "&#x27;",
      "'",
    );
    expect(html).toContain(`lang="${locale}"`);
    const { pageTitle, ...whole } = texts;
    for (const text of Object.values(whole)) expect(html).toContain(bound(text));
    expect(html).not.toContain(pageTitle);
  });

  it("goes home with a full load", () => {
    expect(renderToStaticMarkup(createElement(SiteDown, { locale: "en" }))).toContain('href="/"');
  });
});

describe("the error pages", () => {
  it("draw a whole document when the frame fails, and show nothing of the error", async () => {
    const { default: GlobalError } = await import("../src/app/global-error");
    const { default: PageError } = await import("../src/app/error");
    const error = Object.assign(new Error("API /me: HTTP 502"), { digest: "1234567890" });
    const props = { error, reset: () => {}, unstable_retry: () => {} };
    const whole = renderToStaticMarkup(createElement(GlobalError as never, props));
    const page = renderToStaticMarkup(createElement(PageError as never, props));
    expect(whole).toMatch(/^<html lang="en"/);
    expect(whole).toContain(english.siteDown.title);
    // The frame answered: only the page is at fault.
    expect(page).toContain(english.siteDown.pageTitle);
    expect(page).not.toContain(english.siteDown.title);
    for (const html of [whole, page]) {
      expect(html).toContain(english.siteDown.lead);
      expect(html).not.toMatch(/API|HTTP 502|1234567890/);
    }
  });
});

describe("readCookie", () => {
  it("finds a cookie by its exact name", () => {
    const cookies = `x${LOCALE_COOKIE}=en; ${LOCALE_COOKIE}=fr; ${THEME_COOKIE}=dark`;
    expect(readCookie(cookies, LOCALE_COOKIE)).toBe("fr");
    expect(readCookie(cookies, THEME_COOKIE)).toBe("dark");
    expect(readCookie(cookies, "untraded_tone")).toBeUndefined();
    expect(readCookie("", LOCALE_COOKIE)).toBeUndefined();
  });

  it("keeps a value that holds an equals sign, and an empty one", () => {
    expect(readCookie("a=b=c", "a")).toBe("b=c");
    expect(readCookie("a=", "a")).toBe("");
  });
});
