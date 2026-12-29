// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Who is sent away from `/welcome`: decided before the page sends anything, so that the answer is a
// redirect and not a page that leaves by itself.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createTranslator } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import english from "../messages/en.json";

const now = vi.hoisted(() => ({ me: null as unknown, arrivals: false as boolean | null }));

vi.mock("next-intl/server", () => ({
  // biome-ignore lint/suspicious/noExplicitAny: a namespace picked at run time.
  getTranslations: async (namespace: any) =>
    createTranslator({ locale: "en", messages: english, namespace }),
  getLocale: async () => "en",
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`to ${to}`);
  },
  useRouter: () => ({}),
}));
vi.mock("@/app/actions", () => ({}));
vi.mock("@/lib/start", () => ({ findArrivals: async () => now.arrivals }));
vi.mock("@/lib/api", () => ({
  PUBLIC_API_PATH: "/api",
  getMe: async () => now.me,
  // The step waits for these: the page must not.
  findExtension: () => new Promise(() => {}),
  findUploads: () => new Promise(() => {}),
}));

const { default: Welcome } = await import("../src/app/welcome/page");
const open = (query: { next?: string; play?: string } = {}) =>
  Welcome({ searchParams: Promise.resolve(query) });

const consent = { text_version: "1", analysis: true, research_corpus: false, recorded_at: "" };
const player = {
  id: "u",
  steam_id: "76561190000000001",
  display_name: "you",
  admin: false,
  consent,
  consent_version: "1",
  source: null,
  can_add_source: true,
};
const source = { enabled: true, last_success_at: null, last_error: null };

describe("/welcome", () => {
  beforeEach(() => {
    now.me = player;
    now.arrivals = false;
  });

  it("sends away who has nothing to do there", async () => {
    now.me = null;
    await expect(open()).rejects.toThrow("to /");
    now.me = { ...player, demo: true };
    await expect(open()).rejects.toThrow("to /");
    now.me = player;
    await expect(open({ next: "/join/abc" })).rejects.toThrow("to /join/abc");
    now.arrivals = true;
    await expect(open()).rejects.toThrow("to /");
    now.me = { ...player, source };
    await expect(open({ play: "premier" })).rejects.toThrow("to /");
    await expect(open({ play: "both" })).rejects.toThrow("to /welcome?play=faceit");
  });

  it("answers the others without waiting for what a step reads", async () => {
    await expect(open()).resolves.toBeTruthy();
    await expect(open({ play: "faceit" })).resolves.toBeTruthy();
    now.me = { ...player, consent: null };
    await expect(open({ next: "/join/abc" })).resolves.toBeTruthy();
  });

  it("has no loading screen of its own, which would answer before the redirect", () => {
    const file = fileURLToPath(new URL("../src/app/welcome/loading.tsx", import.meta.url));
    expect(existsSync(file)).toBe(false);
  });
});
