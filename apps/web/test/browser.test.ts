// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { readBrowser } from "../src/lib/browser";

const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";
const WEBKIT = "AppleWebKit/537.36 (KHTML, like Gecko)";
const CHROME = `${WINDOWS} ${WEBKIT} Chrome/143.0.0.0 Safari/537.36`;
const MAC_SAFARI =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15";

const read = (userAgent: string, more: Partial<Parameters<typeof readBrowser>[0]> = {}) =>
  readBrowser({
    userAgent,
    platform: "Win32",
    maxTouchPoints: 0,
    touchOnly: false,
    brave: false,
    ...more,
  });

describe("readBrowser", () => {
  it("tells Firefox on a computer", () => {
    for (const system of ["Windows NT 10.0; Win64; x64", "X11; Linux x86_64"]) {
      expect(read(`Mozilla/5.0 (${system}; rv:146.0) Gecko/20100101 Firefox/146.0`)).toEqual({
        family: "firefox",
        name: "Firefox",
        mobile: false,
      });
    }
  });

  it("tells the browsers of Chrome's shop apart, Brave by its own flag", () => {
    const chromium = (name: string) => ({ family: "chromium", name, mobile: false });
    expect(read(CHROME)).toEqual(chromium("Chrome"));
    expect(read(CHROME, { brave: true })).toEqual(chromium("Brave"));
    expect(read(`${CHROME} Edg/143.0.0.0`)).toEqual(chromium("Edge"));
    expect(read(`${CHROME} OPR/127.0.0.0`)).toEqual(chromium("Opera"));
  });

  it("takes a touch-screen PC for a computer", () => {
    expect(read(CHROME, { maxTouchPoints: 10 }).mobile).toBe(false);
  });

  it("knows neither Safari nor the old Edge as one that runs the extension", () => {
    const other = { family: "other", name: null, mobile: false };
    expect(read(MAC_SAFARI, { platform: "MacIntel" })).toEqual(other);
    const edge = `${WINDOWS} ${WEBKIT} Chrome/70.0.3538.102 Safari/537.36 Edge/18.19042`;
    expect(read(edge)).toEqual(other);
    expect(read("")).toEqual(other);
  });

  it("tells phones and tablets, whatever their browser", () => {
    const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15";
    const android = "Mozilla/5.0 (Linux; Android 10; K)";
    for (const agent of [
      `${android} ${WEBKIT} Chrome/143.0.0.0 Mobile Safari/537.36`,
      // A tablet says Android, not Mobile.
      `${android} ${WEBKIT} Chrome/143.0.0.0 Safari/537.36`,
      `${android} ${WEBKIT} SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36`,
      "Mozilla/5.0 (Android 15; Mobile; rv:146.0) Gecko/146.0 Firefox/146.0",
      `${iphone} (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1`,
      `${iphone} (KHTML, like Gecko) CriOS/143.0.0.0 Mobile/15E148 Safari/604.1`,
      `${iphone} (KHTML, like Gecko) FxiOS/146.0 Mobile/15E148 Safari/605.1.15`,
    ]) {
      expect(read(agent, { maxTouchPoints: 5 }).mobile, agent).toBe(true);
    }
  });

  it("sees through an Android tablet that asks for desktop sites, not a Linux laptop", () => {
    const linux = "Mozilla/5.0 (X11; Linux x86_64)";
    for (const agent of [
      `${linux} ${WEBKIT} Chrome/143.0.0.0 Safari/537.36`,
      "Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0",
    ]) {
      expect(read(agent, { maxTouchPoints: 5, touchOnly: true }).mobile, agent).toBe(true);
      expect(read(agent, { maxTouchPoints: 10 }).mobile, agent).toBe(false);
    }
    // A Windows tablet runs the extension.
    expect(read(CHROME, { maxTouchPoints: 10, touchOnly: true }).mobile).toBe(false);
  });

  it("sees through an iPad that says it is a Mac", () => {
    expect(read(MAC_SAFARI, { platform: "MacIntel", maxTouchPoints: 5 }).mobile).toBe(true);
  });
});
