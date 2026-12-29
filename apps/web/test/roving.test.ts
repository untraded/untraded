// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it, vi } from "vitest";

vi.mock("react", () => ({
  useRef: (current: unknown) => ({ current }),
  useLayoutEffect: (run: () => void) => run(),
}));

const { useRoving } = await import("../src/components/replay/roving");

/** A bar of two buttons, as far as the group looks at them. */
function bar() {
  const focused: number[] = [];
  const stops = [0, 1].map((i) => {
    const stop = {
      tabIndex: 0,
      contains: (one: unknown) => one === stop,
      closest: () => stop,
      getClientRects: () => [{}],
      focus: () => focused.push(i),
    };
    return stop;
  });
  const box = Object.assign(new EventTarget(), {
    querySelectorAll: () => stops,
    contains: (one: unknown) => stops.includes(one as (typeof stops)[number]),
  });
  const fire = (type: string, on: number, more: object = {}) => {
    const event = Object.assign(new Event(type, { cancelable: true }), more);
    Object.defineProperty(event, "target", { value: stops[on] });
    box.dispatchEvent(event);
  };
  // biome-ignore lint/correctness/useHookAtTopLevel: the hooks of React are replaced above
  useRoving({ current: box as unknown as HTMLElement }, "row");
  return { stops, focused, fire };
}

describe("a group of buttons that is one stop", () => {
  it("leaves the arrows to the playback after a press, and after another in the same bar", () => {
    const { stops, focused, fire } = bar();
    fire("pointerdown", 0);
    fire("focusin", 0);
    fire("keydown", 0, { key: "ArrowRight" });
    fire("pointerdown", 1);
    fire("focusout", 0, { relatedTarget: stops[1] });
    fire("focusin", 1);
    fire("keydown", 1, { key: "ArrowRight" });
    expect(focused).toEqual([]);
    // Left, then entered again with the keyboard.
    fire("focusout", 1, { relatedTarget: null });
    fire("focusin", 1);
    fire("keydown", 1, { key: "ArrowRight" });
    expect(focused).toEqual([0]);
    expect(stops.map(({ tabIndex }) => tabIndex)).toEqual([-1, 0]);
  });
});
