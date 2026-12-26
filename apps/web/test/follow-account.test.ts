// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { followAccount, isOutOfDate } from "@/components/extension/follow-account";

const MARK = "acace68be9a7c9c1";
const refresh = vi.fn();
/** The status of every answer, and the mark of the account signed in. */
let api = { status: 200, link_mark: MARK as string | null };
const asked = vi.fn(async (_path: string) => {
  if (api.status === 0) throw new TypeError("no answer");
  return { status: api.status, ok: api.status < 400, json: async () => api };
});
const page = Object.assign(new EventTarget(), { location: { origin: "https://app.test" } });
const shown = Object.assign(new EventTarget(), { hidden: false });

beforeEach(() => {
  api = { status: 200, link_mark: MARK };
  shown.hidden = false;
  refresh.mockClear();
  asked.mockClear();
  vi.stubGlobal("fetch", asked);
  vi.stubGlobal("window", page);
  vi.stubGlobal("document", shown);
});
afterEach(() => vi.unstubAllGlobals());

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("followAccount", () => {
  const back = () => shown.dispatchEvent(new Event("visibilitychange"));
  const linked = () =>
    page.dispatchEvent(
      Object.assign(new Event("message"), {
        data: { type: "untraded:linked" },
        origin: page.location.origin,
        source: page,
      }),
    );

  it.each([
    ["coming back to the tab", back],
    ["the extension linked", linked],
  ])("%s: renders the page again, but not while the API is down", async (_name, happens) => {
    const stop = followAccount({ refresh });
    for (const status of [502, 503, 0]) {
      api.status = status;
      happens();
      await settle();
    }
    // The page, and the files being sent from it, are left alone.
    expect(refresh).not.toHaveBeenCalled();
    api.status = 200;
    happens();
    await settle();
    expect(refresh).toHaveBeenCalledOnce();
    stop();
    happens();
    await settle();
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("leaves a tab just hidden alone", async () => {
    const stop = followAccount({ refresh });
    shown.hidden = true;
    back();
    await settle();
    expect(asked).not.toHaveBeenCalled();
    stop();
  });
});

it("the list of matches never renders the page again without asking the API first", () => {
  const list = new URL("../src/components/upload/faceit-list.tsx", import.meta.url);
  expect(readFileSync(list, "utf8")).not.toMatch(/router\.refresh/);
});

describe("isOutOfDate", () => {
  it("is not, with the account's own link: the extension is another's, and nothing moves", async () => {
    expect(await isOutOfDate(MARK, { refresh })).toBe(false);
    expect(asked).toHaveBeenCalledOnce();
    expect(refresh).not.toHaveBeenCalled();
  });

  it.each([
    ["linked again in another window", "0123456789abcdef"],
    ["unlinked there", null],
  ])("is, once %s: the page is rendered again, once", async (_name, link_mark) => {
    api.link_mark = link_mark;
    expect(await isOutOfDate(MARK, { refresh })).toBe(true);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("is, once signed out", async () => {
    api.status = 401;
    expect(await isOutOfDate(MARK, { refresh })).toBe(true);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("cannot tell while the API is down: the page is left alone", async () => {
    api.link_mark = null; // an error names no mark
    for (const status of [503, 0]) {
      api.status = status;
      expect(await isOutOfDate(MARK, { refresh })).toBe(false);
    }
    expect(refresh).not.toHaveBeenCalled();
  });
});
