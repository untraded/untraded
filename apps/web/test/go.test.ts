// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "../src/app/faceit/route";
import { getMe, type Me } from "../src/lib/api";
import { waitsForFaceit } from "../src/lib/go";

vi.mock("../src/lib/api", () => ({ getMe: vi.fn() }));

const player = { id: "u" } as Me;
const demo = { id: "d", demo: true } as Me;

async function answer() {
  const response = await GET();
  return {
    status: response.status,
    location: response.headers.get("location"),
    cookie: response.headers.get("set-cookie") ?? "",
    cache: response.headers.get("cache-control"),
  };
}

beforeEach(() => vi.stubEnv("UNTRADED_SITE_URL", undefined));
afterEach(() => vi.unstubAllEnvs());

describe("/faceit", () => {
  it("leads a signed-in player to the step, and drops the cookie", async () => {
    vi.mocked(getMe).mockResolvedValue(player);
    const { status, location, cookie, cache } = await answer();
    expect([status, location, cache]).toEqual([307, "/welcome?play=faceit", "no-store"]);
    expect(cookie).toMatch(/^untraded_go=;/);
    expect(cookie).toContain("Max-Age=0");
  });

  it("signed out, keeps the destination for an hour and leads to the sign-in", async () => {
    vi.mocked(getMe).mockResolvedValue(null);
    const { location, cookie, cache } = await answer();
    expect([location, cache]).toEqual(["/", "no-store"]);
    expect(cookie).toMatch(/^untraded_go=faceit;/);
    for (const part of ["Path=/", "Max-Age=3600", "HttpOnly", "SameSite=lax"]) {
      expect(cookie).toContain(part);
    }
    expect(cookie).not.toContain("Secure");
  });

  it("marks the cookie Secure on an https site", async () => {
    vi.stubEnv("UNTRADED_SITE_URL", "https://site.test");
    vi.mocked(getMe).mockResolvedValue(null);
    expect((await answer()).cookie).toContain("Secure");
  });

  it("keeps the destination in the public demo, whose visitor has yet to sign in", async () => {
    vi.mocked(getMe).mockResolvedValue(demo);
    expect(await answer()).toMatchObject({
      location: "/",
      cookie: expect.stringMatching(/^untraded_go=faceit;/),
    });
  });

  it("leads to the step's page, which says so, when the API does not answer", async () => {
    vi.mocked(getMe).mockRejectedValue(new Error("down"));
    expect(await answer()).toMatchObject({
      location: "/welcome?play=faceit",
      cookie: expect.stringMatching(/^untraded_go=faceit;/),
    });
  });

  it("knows its one value alone", () => {
    expect(waitsForFaceit("faceit")).toBe(true);
    expect(waitsForFaceit(undefined)).toBe(false);
    expect(waitsForFaceit("https://evil.test")).toBe(false);
  });
});
