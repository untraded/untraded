// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { bars, FEW, groups, readPeriod, share } from "../src/lib/admin-funnel";
import type { FunnelStep } from "../src/lib/api";

const step = (key: FunnelStep["key"], count: number | null): FunnelStep => ({
  key,
  count,
  reached: null,
  of: null,
});

describe("the sign-up page", () => {
  it("reads three periods, 30 days for anything else", () => {
    expect(["7", "30", "90"].map(readPeriod)).toEqual([7, 30, 90]);
    for (const other of [undefined, "", "365", "07", ["7", "30"]]) {
      expect(readPeriod(other)).toBe(30);
    }
  });

  it("gives a share only where it means something, and says when it stands on few", () => {
    expect(share(3, 5)).toEqual({ reached: 3, of: 5, value: 60, few: true });
    expect(share(0, 4)?.value).toBe(0);
    expect(share(FEW, FEW)?.few).toBe(false);
    expect(share(FEW - 1, FEW - 1)?.few).toBe(true);
    // Nothing before, nothing to compare with, or more than the step before.
    for (const [reached, of] of [
      [null, 4],
      [2, null],
      [0, 0],
      [5, 4],
    ] as const) {
      expect(share(reached, of)).toBeNull();
    }
  });

  it("draws the bars out of the group's largest number", () => {
    expect(bars([step("landing", 40), step("demo", 10), step("steam", null)])).toEqual([
      100, 25, 0,
    ]);
    expect(bars([step("landing", 0), step("demo", 0)])).toEqual([0, 0]);
    expect(bars([])).toEqual([]);
  });

  it("splits the visits from the accounts", () => {
    const { visits, accounts } = groups([step("back", 3), step("account", 2), step("consent", 1)]);
    expect(visits.map((s) => s.key)).toEqual(["back"]);
    expect(accounts.map((s) => s.key)).toEqual(["account", "consent"]);
  });
});
