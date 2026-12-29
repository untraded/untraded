// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// A read that got no answer (a connection refused, or closed while idle) is asked again before a
// page says that a part of it could not be loaded.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));

const { ApiError, apiGet, apiGetOptional, apiPost } = await import("@/lib/api");

/** What each call to the network gives, in order; the last one goes on. */
function network(...answers: (() => Response)[]) {
  const calls = vi.fn(async (_url: string, _init?: RequestInit) => {
    const answer = answers[Math.min(calls.mock.calls.length, answers.length) - 1];
    if (!answer) throw new Error("no answer planned");
    return answer();
  });
  vi.stubGlobal("fetch", calls);
  return calls;
}
const refused = () => {
  throw new TypeError("fetch failed");
};
const sessions = () => Response.json({ items: [] });

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Waits for the answer, with the pauses between two tries skipped. */
async function settled<T>(asked: Promise<T>): Promise<T> {
  asked.catch(() => {});
  await vi.runAllTimersAsync();
  return asked;
}

describe("a read of the API", () => {
  it("is asked again when no answer came", async () => {
    const calls = network(refused, sessions);
    expect(await settled(apiGetOptional("/sessions"))).toEqual({ items: [] });
    expect(calls).toHaveBeenCalledTimes(2);
    network(refused, refused, sessions);
    expect(await settled(apiGet("/sessions"))).toEqual({ items: [] });
  });

  it("goes out again with a signal: Next.js would else give back the first failure", async () => {
    const calls = network(refused, sessions);
    await settled(apiGet("/sessions"));
    expect(calls.mock.calls.map(([, init]) => Boolean(init?.signal))).toEqual([false, true]);
  });

  it("gives up after three tries, and says so", async () => {
    const calls = network(refused);
    expect(await settled(apiGetOptional("/sessions"))).toBeNull();
    expect(calls).toHaveBeenCalledTimes(3);
    await expect(settled(apiGet("/sessions"))).rejects.toThrow("fetch failed");
  });

  it("is not asked again once the API answered, even with an error", async () => {
    const calls = network(() => new Response("{}", { status: 500 }), sessions);
    await expect(settled(apiGet("/sessions"))).rejects.toThrow(ApiError);
    expect(calls).toHaveBeenCalledTimes(1);
  });

  it("does not wait on an API slow to fail", async () => {
    const calls = network(() => {
      vi.setSystemTime(Date.now() + 10_000);
      return refused();
    });
    await expect(settled(apiGet("/sessions"))).rejects.toThrow("fetch failed");
    expect(calls).toHaveBeenCalledTimes(1);
  });

  it("is the only thing sent twice: a write never is", async () => {
    const calls = network(refused);
    await expect(settled(apiPost("/votes"))).rejects.toThrow("fetch failed");
    expect(calls).toHaveBeenCalledTimes(1);
  });
});
