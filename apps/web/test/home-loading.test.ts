// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The home page's placeholder, before the page knows where the player goes.
import { createTranslator } from "next-intl";
import { createElement } from "react";
import { prerender } from "react-dom/static";
import { describe, expect, it, vi } from "vitest";
import messages from "../messages/en.json";
import { SPACE_COOKIE } from "../src/i18n/locale";
import { SESSION_COOKIE } from "../src/lib/api";
import { PERSONAL_SPACE } from "../src/lib/space";

const now = vi.hoisted(() => ({ cookies: {} as Record<string, string>, search: "" }));
vi.mock("next-intl/server", () => ({
  // biome-ignore lint/suspicious/noExplicitAny: a namespace picked at run time.
  getTranslations: async (namespace: any) =>
    createTranslator({ locale: "en", messages, namespace }),
  getLocale: async () => "en",
  getTimeZone: async () => "UTC",
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    has: (name: string) => name in now.cookies,
    get: (name: string) => (name in now.cookies ? { value: now.cookies[name] } : undefined),
  }),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(now.search),
  useRouter: () => ({ refresh: () => {} }),
}));
vi.mock("@/app/actions", () => ({ setTone: "/tone", vote: "/vote" }));

const { default: HomeLoading } = await import("../src/app/(home)/loading");

/** How many dashboards' places the page shows while it loads. */
async function places(cookies: Record<string, string>, search = ""): Promise<number> {
  Object.assign(now, { cookies, search });
  const { prelude } = await prerender(createElement(HomeLoading));
  const html = await new Response(prelude).text();
  return html.split(`${messages.dashboard.recent}</h2>`).length - 1;
}
const session = { [SESSION_COOKIE]: "s" };

describe("the home page while it loads", () => {
  it("has the dashboard's place in the player's own space, once", async () => {
    expect(await places(session)).toBe(1);
    expect(await places({ ...session, [SPACE_COOKIE]: PERSONAL_SPACE })).toBe(1);
    expect(await places({ ...session, [SPACE_COOKIE]: PERSONAL_SPACE }, "space=personal")).toBe(1);
  });

  it("has it from a team to their own space, not on the way back to the team", async () => {
    const team = { ...session, [SPACE_COOKIE]: "northwind" };
    expect(await places(team, "space=personal")).toBe(1);
    expect(await places(team)).toBe(0);
  });

  it("has none signed out", async () => {
    expect(await places({}, "space=personal")).toBe(0);
  });
});
