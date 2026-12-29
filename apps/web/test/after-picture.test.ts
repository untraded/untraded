// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { afterPicture } from "../src/lib/relief/after-picture";

/** A box around a picture, still on its way or not. */
function boxed(complete: boolean) {
  const picture = Object.assign(new EventTarget(), { complete });
  return { picture, box: { querySelector: () => picture } as unknown as ParentNode };
}

describe("the model after its picture", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("comes at once when the picture is there, or when there is none", () => {
    const run = vi.fn();
    afterPicture(boxed(true).box, run);
    afterPicture({ querySelector: () => null } as unknown as ParentNode, run);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it.each(["load", "error"])("waits for the picture's %s, and comes once", (event) => {
    const run = vi.fn();
    const { box, picture } = boxed(false);
    afterPicture(box, run);
    expect(run).not.toHaveBeenCalled();
    picture.dispatchEvent(new Event(event));
    picture.dispatchEvent(new Event(event));
    vi.runAllTimers();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("does not wait for ever, nor for a page that is gone", () => {
    const run = vi.fn();
    const { box, picture } = boxed(false);
    afterPicture(box, run, 1000);
    vi.advanceTimersByTime(999);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
    const gone = vi.fn();
    afterPicture(box, gone, 1000)();
    picture.dispatchEvent(new Event("load"));
    vi.runAllTimers();
    expect(gone).not.toHaveBeenCalled();
  });
});
