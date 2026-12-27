// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { createTranslator } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import french from "../messages/fr.json";

vi.mock("next-intl/server", () => ({
  // biome-ignore lint/suspicious/noExplicitAny: a namespace picked at run time.
  getTranslations: async (namespace: any) =>
    createTranslator({ locale: "fr", messages: french, namespace }),
  getLocale: async () => "fr",
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/app/actions", () => ({ setLocale: "/locale" }));
vi.mock("@/components/landing-sample", () => ({ LandingSample: () => null }));

const { Landing } = await import("../src/components/landing");

async function page(props: { demo: boolean; toFaceit: boolean }) {
  const signup = { mode: "open", full: false, counted: false } as const;
  const html = renderToStaticMarkup(
    await Landing({ status: null, discord: null, signup, ...props }),
  ).replaceAll("&#x27;", "'");
  // Each way in, in order, with a star on the one that leads.
  const ways = [...html.matchAll(/<a href="\/api\/auth\/(\w+)" class="([^"]*)"/g)].map(
    ([, way, look = ""]) => way + (look.split(" ").includes("bg-primary") ? "*" : ""),
  );
  return { html, ways };
}

describe("the landing page's ways in", () => {
  // Twice: at the top, and at the end of the page.
  it.each([
    [{ demo: true, toFaceit: false }, ["demo*", "steam"]],
    [{ demo: true, toFaceit: true }, ["steam*", "demo"]],
    [{ demo: false, toFaceit: false }, ["steam*"]],
    [{ demo: false, toFaceit: true }, ["steam*"]],
  ])("lead with the visitor's next step (%o)", async (props, expected) => {
    expect((await page(props)).ways).toEqual([...expected, ...expected]);
  });

  it("say where signing in happens, and what comes of it", async () => {
    const { html } = await page({ demo: true, toFaceit: false });
    expect(html).toContain(french.landing.steamSafe);
    expect(html).toContain(french.landing.faq.steamAnswer);
  });
});
