// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendTest } from "../src/lib/notification-test";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

/** `fetch` answering each call in turn, the last answer again after; `null`: out of reach. */
function answers(...replies: ([number, unknown] | null)[]) {
  const fake = vi.fn(async (_url: string, _init?: RequestInit) => {
    const reply = replies.length > 1 ? replies.shift() : replies[0];
    if (!reply) throw new TypeError("Failed to fetch");
    return json(...reply);
  });
  vi.stubGlobal("fetch", fake);
  return fake;
}

async function run(wanted?: () => boolean) {
  const result = sendTest("discord", wanted);
  await vi.runAllTimersAsync();
  return result;
}

describe("the test message", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("asks until the worker has answered", async () => {
    const fake = answers([202, { id: "a" }], [200, { outcome: null }], null, [
      200,
      { outcome: "unreachable" },
    ]);
    expect(await run()).toBe("unreachable");
    expect(fake.mock.calls.map(([url]) => url)).toEqual([
      "/api/me/notifications/test",
      ...Array(3).fill("/api/me/notifications/test/a"),
    ]);
    expect(fake.mock.calls[0]?.[1]).toMatchObject({
      method: "POST",
      body: '{"channel":"discord"}',
    });
  });

  it.each([
    [409, "test_waiting", "waiting"],
    [409, "channel_off", "off"],
    [409, "discord_unavailable", "unavailable"],
    [429, "rate_limited", "limited"],
    [500, "anything", "failed"],
  ])("tells a refusal (%s %s)", async (status, detail, result) => {
    const fake = answers([status, { detail }]);
    expect(await run()).toBe(result);
    expect(fake).toHaveBeenCalledTimes(1);
  });

  it("does not wait for ever", async () => {
    answers([202, { id: "a" }], [200, { outcome: null }]);
    expect(await run()).toBe("expired");
    answers(null);
    expect(await run()).toBe("offline");
    answers([202, null]);
    expect(await run()).toBe("failed");
    answers([202, { id: "a" }], null);
    expect(await run()).toBe("offline");
  });

  it("stops asking once the page is gone", async () => {
    const fake = answers([202, { id: "a" }], [200, { outcome: null }]);
    await run(() => false);
    expect(fake).toHaveBeenCalledTimes(1);
  });
});
