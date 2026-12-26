// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// What drops the destination `/faceit` left in its cookie (`lib/go.ts`): leaving the account and
// joining a team, but not leaving the public demo to sign in.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { eraseMe, signOut } from "../src/app/actions";
import { acceptInvitation } from "../src/app/teams/actions";
import { apiSend, getMe, type Me } from "../src/lib/api";

const jar = vi.hoisted(() => new Map<string, string>());

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
    has: (name: string) => jar.has(name),
    delete: (name: string) => jar.delete(name),
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next-intl/server", () => ({ getLocale: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`to ${to}`);
  },
}));
vi.mock("../src/lib/api", () => ({
  SESSION_COOKIE: "untraded_session",
  apiPost: vi.fn(),
  apiSend: vi.fn(),
  getMe: vi.fn(),
  refusalCode: () => "invitation_invalid",
}));

const invitation = () => {
  const form = new FormData();
  form.set("token", "a".repeat(43));
  form.set("text_version", "1");
  form.set("agree", "on");
  return form;
};

beforeEach(() => {
  jar.clear();
  jar.set("untraded_session", "s").set("untraded_go", "faceit");
  vi.mocked(getMe).mockResolvedValue({ demo: false } as Me);
  vi.mocked(apiSend).mockResolvedValue({
    ok: true,
    status: 200,
    detail: null,
    data: { slug: "one" },
  });
});

describe("the destination of /faceit", () => {
  it("goes with the account signed out", async () => {
    await expect(signOut(null)).rejects.toThrow("to /");
    expect([...jar.keys()]).toEqual([]);
  });

  it("stays when the public demo is left, to sign in", async () => {
    vi.mocked(getMe).mockResolvedValue({ demo: true } as Me);
    await expect(signOut(null)).rejects.toThrow("to /");
    expect([...jar.keys()]).toEqual(["untraded_go"]);
  });

  it("goes with the account erased, and stays when nothing was", async () => {
    vi.mocked(apiSend).mockResolvedValueOnce({ ok: false, status: 500, detail: null });
    await expect(eraseMe()).rejects.toThrow("to /settings?erase=failed#erase");
    expect(jar.has("untraded_go")).toBe(true);
    await expect(eraseMe()).rejects.toThrow("to /?erased=1");
    expect([...jar.keys()]).toEqual([]);
  });

  it("gives way to a team joined, not to a link refused", async () => {
    vi.mocked(apiSend).mockResolvedValueOnce({ ok: false, status: 404, detail: null });
    await expect(acceptInvitation(invitation())).rejects.toThrow("error=invitation_invalid");
    expect(jar.has("untraded_go")).toBe(true);
    await expect(acceptInvitation(invitation())).rejects.toThrow("to /teams/one");
    expect(jar.has("untraded_go")).toBe(false);
  });
});
