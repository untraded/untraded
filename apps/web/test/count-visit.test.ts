// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { beforeEach, describe, expect, it, vi } from "vitest";

const sendBeacon = vi.fn((_url: string | URL) => true);

/** The module as a new page load has it. */
async function load() {
  vi.resetModules();
  return (await import("../src/lib/count-visit")).countLanding;
}

/** A page, and what makes one the browser prepared ahead come on screen. */
function page(prerendering: boolean) {
  const target = new EventTarget();
  return {
    prerendering,
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    show: () => target.dispatchEvent(new Event("prerenderingchange")),
  } as unknown as Document & { prerendering: boolean; show: () => void };
}

describe("counting the landing page", () => {
  beforeEach(() => sendBeacon.mockClear());

  it("sends one empty request per page load, whatever is drawn again", async () => {
    const count = await load();
    count(page(false), { webdriver: false, sendBeacon });
    count(page(false), { webdriver: false, sendBeacon });
    expect(sendBeacon.mock.calls).toEqual([["/api/signup/landing"]]);
  });

  it("waits for a page prepared ahead to be shown", async () => {
    const count = await load();
    const ahead = page(true);
    const stop = count(ahead, { webdriver: false, sendBeacon });
    expect(sendBeacon).not.toHaveBeenCalled();
    stop?.();
    ahead.show();
    expect(sendBeacon).not.toHaveBeenCalled();
    count(ahead, { webdriver: false, sendBeacon });
    ahead.show();
    expect(sendBeacon).toHaveBeenCalledTimes(1);
  });

  it("does not take a player signing out for a visitor", async () => {
    const count = await load();
    (await import("../src/lib/count-visit")).sameVisit();
    count(page(false), { webdriver: false, sendBeacon });
    expect(sendBeacon).not.toHaveBeenCalled();
  });

  it("leaves out a browser driven by a program, and one without beacons", async () => {
    const count = await load();
    count(page(false), { webdriver: true, sendBeacon });
    expect(sendBeacon).not.toHaveBeenCalled();
    expect(() => count(page(false), { webdriver: false })).not.toThrow();
  });
});
