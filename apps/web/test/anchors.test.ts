// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// A link to a part of the page that is still on its way, in the least of a browser that it needs.
import { afterEach, describe, expect, it, vi } from "vitest";

class FakeElement extends EventTarget {
  constructor(readonly href: string | null = null) {
    super();
  }
  closest = () => (this.href ? this : null);
  getAttribute = () => this.href;
}

/** A page opened at `hash`; its parts come with `arrives`. */
async function page(hash = "") {
  const parts = new Map<string, { scrollIntoView: ReturnType<typeof vi.fn> }>();
  const frames: (() => void)[] = [];
  const page = new EventTarget();
  const doc = Object.assign(new EventTarget(), { getElementById: (id: string) => parts.get(id) });
  vi.stubGlobal("window", page);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("Element", FakeElement);
  vi.stubGlobal("location", { hash });
  vi.stubGlobal("scrollY", 0);
  vi.stubGlobal("addEventListener", page.addEventListener.bind(page));
  vi.stubGlobal("removeEventListener", page.removeEventListener.bind(page));
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => frames.push(run));
  vi.resetModules();
  const { followAnchor, watchAnchors } = await import("../src/lib/anchors");
  watchAnchors();
  return {
    scrollTo: (y: number) => vi.stubGlobal("scrollY", y),
    click(id: string) {
      const event = new Event("click");
      Object.defineProperty(event, "target", { value: new FakeElement(`#${id}`) });
      doc.dispatchEvent(event);
      location.hash = `#${id}`;
      page.dispatchEvent(new Event("hashchange"));
    },
    /** The part mounts, folded. */
    arrives(id: string) {
      const part = { scrollIntoView: vi.fn() };
      parts.set(id, part);
      const open = vi.fn();
      const leave = followAnchor(id, open);
      return { open, leave, scrolled: part.scrollIntoView };
    },
    paint: () => {
      while (frames.length > 0) frames.shift()?.();
    },
  };
}
afterEach(() => vi.unstubAllGlobals());

describe("a link to a part of the page", () => {
  it("opens the part and goes to it when the part comes after the click", async () => {
    const at = await page();
    at.scrollTo(300);
    at.click("metrics");
    const [metrics, other] = [at.arrives("metrics"), at.arrives("follow-up")];
    at.paint();
    expect(metrics.open).toHaveBeenCalledTimes(1);
    expect(metrics.scrolled).toHaveBeenCalledTimes(1);
    expect(other.open).not.toHaveBeenCalled();
    expect(other.scrolled).not.toHaveBeenCalled();
  });

  it("does so when the page was opened at that part, once", async () => {
    const at = await page("#session-matches");
    const first = at.arrives("session-matches");
    at.paint();
    expect(first.open).toHaveBeenCalledTimes(1);
    expect(first.scrolled).toHaveBeenCalledTimes(1);
    first.leave();
    const again = at.arrives("session-matches");
    at.paint();
    expect(again.open).toHaveBeenCalledTimes(1);
    expect(again.scrolled).not.toHaveBeenCalled();
  });

  it("leaves the page where the player scrolled it since, the part open all the same", async () => {
    const at = await page();
    at.click("metrics");
    at.scrollTo(420);
    const metrics = at.arrives("metrics");
    at.paint();
    expect(metrics.open).toHaveBeenCalledTimes(1);
    expect(metrics.scrolled).not.toHaveBeenCalled();
  });

  it("leaves it too when they scroll while it opens", async () => {
    const at = await page("#metrics");
    const metrics = at.arrives("metrics");
    at.scrollTo(420);
    at.paint();
    expect(metrics.scrolled).not.toHaveBeenCalled();
  });

  it("lets the browser scroll to a part that is there, and opens it at every click", async () => {
    const at = await page();
    const metrics = at.arrives("metrics");
    at.click("metrics");
    at.paint();
    expect(metrics.open).toHaveBeenCalled();
    expect(metrics.scrolled).not.toHaveBeenCalled();
    metrics.leave();
    const before = metrics.open.mock.calls.length;
    at.click("metrics");
    expect(metrics.open).toHaveBeenCalledTimes(before);
  });
});
