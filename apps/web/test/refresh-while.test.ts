// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, expect, it, vi } from "vitest";
import { refreshWhenUp } from "@/components/upload/refresh-while";

afterEach(() => vi.unstubAllGlobals());

async function refreshes(answer: () => Promise<{ status: number }>): Promise<number> {
  vi.stubGlobal("fetch", vi.fn(answer));
  const refresh = vi.fn();
  await refreshWhenUp({ refresh });
  return refresh.mock.calls.length;
}

it("refreshes the page when the API answers, signed out included", async () => {
  expect(await refreshes(async () => ({ status: 200 }))).toBe(1);
  expect(await refreshes(async () => ({ status: 401 }))).toBe(1);
});

it("leaves the page as it is while the API is down", async () => {
  expect(await refreshes(async () => ({ status: 503 }))).toBe(0);
  expect(await refreshes(() => Promise.reject(new TypeError("no answer")))).toBe(0);
  expect(await refreshes(async () => ({ status: 200 }))).toBe(1); // and asks again
});

it("leaves a page whose subject is gone, asking about it", async () => {
  expect(await refreshes(async () => ({ status: 404 }))).toBe(0);
  const asked = vi.fn(async () => ({ status: 200 }));
  vi.stubGlobal("fetch", asked);
  await refreshWhenUp({ refresh: vi.fn() }, "/sessions/a");
  expect(asked).toHaveBeenCalledWith("/api/sessions/a", expect.anything());
});

it("asks one question at a time", async () => {
  let answer = (_: { status: number }) => {};
  const asked = vi.fn(
    () =>
      new Promise<{ status: number }>((resolve) => {
        answer = resolve;
      }),
  );
  vi.stubGlobal("fetch", asked);
  const refresh = vi.fn();
  const first = refreshWhenUp({ refresh });
  await refreshWhenUp({ refresh });
  answer({ status: 200 });
  await first;
  expect(asked).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledTimes(1);
});
