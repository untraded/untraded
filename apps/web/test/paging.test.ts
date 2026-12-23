// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { offsetParam, pageOf } from "@/lib/paging";

const items = (count: number) => Array.from({ length: count }, (_, i) => i);

describe("pageOf", () => {
  it("offers an older page only when the API returned one item more than the page holds", () => {
    expect(pageOf(items(31), 0, 30)).toEqual({
      items: items(30),
      more: true,
      range: { from: 1, to: 30 },
      beyond: false,
    });
  });

  it("offers no older page when the page is exactly full and nothing follows", () => {
    const page = pageOf(items(30), 30, 30);
    expect(page.more).toBe(false);
    expect(page.range).toEqual({ from: 31, to: 60 });
  });

  it("shows a short last page as it is", () => {
    expect(pageOf(items(4), 60, 30)).toMatchObject({ more: false, range: { from: 61, to: 64 } });
  });

  it("has no range past the end of the list, and says it is past the end", () => {
    expect(pageOf([], 30, 30)).toEqual({ items: [], more: false, range: null, beyond: true });
  });

  it("tells an empty list from a page past its end", () => {
    expect(pageOf([], 0, 30)).toMatchObject({ range: null, beyond: false });
  });
});

describe("offsetParam", () => {
  it("reads a whole number of items", () => {
    expect(offsetParam("30")).toBe(30);
    expect(offsetParam("30.9")).toBe(30);
  });

  it("falls back to the first page on anything else", () => {
    for (const raw of [["30", "60"], undefined, "", "-20", "abc", "1e400", "Infinity"]) {
      expect(offsetParam(raw)).toBe(0);
    }
  });
});
