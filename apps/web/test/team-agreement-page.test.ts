// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { createTranslator } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import english from "../messages/en.json";

/** What `redirect` and `notFound` throw here: the address, as Next.js stops the render. */
class Left extends Error {}
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Left(to);
  },
  notFound: () => {
    throw new Left("404");
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: "teams") =>
    createTranslator({ locale: "en", messages: english, namespace }),
}));
const api = vi.hoisted(() => ({
  getMe: vi.fn(),
  getTeamAgreement: vi.fn(),
  apiSend: vi.fn(),
}));
vi.mock("../src/lib/api", () => api);

const { default: Page } = await import("../src/app/teams/[slug]/agreement/page");

const params = Promise.resolve({ slug: "northwind" });
const searchParams = Promise.resolve({});

describe("the agreement's page before the consent to the analysis", () => {
  it.each([
    ["owner", true],
    ["player", false],
  ])("leads to the consent and keeps the ways out of the %s", async (role, deletes) => {
    api.getMe.mockResolvedValue({
      steam_id: "1",
      demo: false,
      consent: null,
      consent_version: "3",
      source: null,
      workspaces: [],
    });
    api.getTeamAgreement.mockResolvedValue({
      team_name: "Northwind",
      role,
      text_version: "1",
      agreed_version: null,
      required: true,
      share_solo: false,
    });
    const html = renderToStaticMarkup(await Page({ params, searchParams })).replaceAll(
      "&#x27;",
      "'",
    );
    expect(html).toContain('href="/welcome"');
    expect(html).toContain("You then read Northwind's agreement.");
    expect(html).not.toContain('name="agree"');
    expect(html).not.toContain(english.teamAgreement.v1.s1.title);
    expect(html).toContain('id="leave"');
    expect(html.includes('id="delete"')).toBe(deletes);
  });
});
