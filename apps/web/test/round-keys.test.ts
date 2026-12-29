// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { type Pressed, playbackKey, rovedTo } from "../src/lib/round-keys";

/** An element as far as the selectors of the keys go: a tag, and its attributes. */
interface Node {
  tag: string;
  has?: Record<string, string>;
  in?: Node;
}

/** The parts of a list of selectors, the commas inside brackets left alone. */
const parts = (list: string) => list.split(/,\s*(?![^(]*\))/);

function matches({ tag, has = {} }: Node, one: string): boolean {
  const [, bare = "", not] = /^([^:]*)(?::not\((.*)\))?$/.exec(one) ?? [];
  if (not && parts(not).some((inner) => matches({ tag, has }, inner))) return false;
  const name = /^[a-z]+/.exec(bare)?.[0];
  const wanted = [...bare.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)];
  return (
    (!name || name === tag) &&
    wanted.every(([, key = "", value]) =>
      value === undefined ? key in has : (has[key] ?? null) === value,
    )
  );
}

const target = (node: Node): EventTarget =>
  ({
    closest: (list: string) => {
      for (let at: Node | undefined = node; at; at = at.in) {
        const here = at;
        if (parts(list).some((one) => matches(here, one))) return here;
      }
      return null;
    },
  }) as unknown as EventTarget;

const press = (key: string, on: Node = { tag: "body" }, more: Partial<Pressed> = {}) =>
  playbackKey({
    key,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    target: target(on),
    ...more,
  });

const input = (type: string, more = {}): Node => ({ tag: "input", has: { type, ...more } });
const role = (name: string): Node => ({ tag: "div", has: { role: name } });

describe("the keys of the playback", () => {
  it("work wherever the focus is on the page", () => {
    expect(press(" ")).toBe("toggle");
    expect(press("ArrowRight")).toBe(1);
    expect(press("ArrowLeft")).toBe(-1);
    expect(press("ArrowRight", undefined, { shiftKey: true })).toBe(5);
    expect(press("ArrowLeft", undefined, { shiftKey: true })).toBe(-5);
    // Nothing has the focus, not even an element.
    expect(press(" ", undefined, { target: null })).toBe("toggle");
    // From a proof to the next, the focus is on the link: Space would only scroll.
    expect(press(" ", { tag: "a", has: { href: "/" } })).toBe("toggle");
    for (const key of ["Enter", "ArrowUp", "ArrowDown", "Home", "a", "Tab"]) {
      expect(press(key)).toBeNull();
    }
  });

  it("leave Space to what is pressed with it", () => {
    const button: Node = { tag: "button" };
    for (const node of [button, { tag: "svg", in: button }, { tag: "summary" }, role("switch")]) {
      expect(press(" ", node)).toBeNull();
    }
    for (const type of ["text", "search", "checkbox"]) expect(press(" ", input(type))).toBeNull();
    // An arrow is nothing to a button.
    expect(press("ArrowRight", button)).toBe(1);
  });

  it("leave the arrows to fields, tabs and other sliders", () => {
    const kept = [
      input("text"),
      input("range"),
      input("radio"),
      { tag: "select" },
      { tag: "textarea" },
      { tag: "p", has: { contenteditable: "true" } },
      role("tab"),
      role("slider"),
      { tag: "button", in: { tag: "div", has: { "data-comment-marks": "" } } },
    ];
    for (const node of kept) expect(press("ArrowLeft", node)).toBeNull();
    // The round's own timeline is the playback.
    const timeline = input("range", { "data-timeline": "" });
    expect(press("ArrowLeft", timeline)).toBe(-1);
    expect(press(" ", timeline)).toBe("toggle");
  });

  it("leave everything to a modifier, and to what stands over the page", () => {
    for (const more of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
      expect(press("ArrowLeft", undefined, more)).toBeNull();
      expect(press(" ", undefined, more)).toBeNull();
    }
    for (const over of [role("dialog"), role("menu"), { tag: "dialog" }]) {
      expect(press(" ", { tag: "p", in: over })).toBeNull();
      expect(press("ArrowRight", { tag: "p", in: over })).toBeNull();
    }
  });

  it("keep a letter to the player itself", () => {
    expect(press("k")).toBeNull();
    const on = target({ tag: "p" });
    const letter = { key: "k", shiftKey: false, ctrlKey: false, metaKey: false, altKey: false };
    expect(playbackKey({ ...letter, target: on }, true)).toBe("toggle");
    expect(playbackKey({ ...letter, target: target(input("text")) }, true)).toBeNull();
    // The next proof, the one before, the flat map: on the page alone, a letter is nobody's.
    const asks = (key: string, more = {}) =>
      playbackKey({ ...letter, key, target: on, ...more }, true);
    expect(["n", "p", "f", "N"].map((key) => asks(key))).toEqual([
      "next",
      "previous",
      "flat",
      "next",
    ]);
    expect(["n", "p", "f"].map((key) => press(key))).toEqual([null, null, null]);
    expect(asks("f", { ctrlKey: true })).toBeNull();
    expect(asks("n", { shiftKey: true })).toBeNull();
    expect(asks("n", { target: target({ tag: "p", in: role("dialog") }) })).toBeNull();
    expect(asks("constructor")).toBeNull();
  });

  it("go from button to button in a group that is one stop", () => {
    const row = (key: string, at: number) => rovedTo(key, at, 4, "row");
    expect([row("ArrowRight", 0), row("ArrowRight", 3), row("ArrowLeft", 0)]).toEqual([1, 0, 3]);
    expect([row("Home", 2), row("End", 2), row("ArrowDown", 2), row(" ", 2)]).toEqual([
      0,
      3,
      null,
      null,
    ]);
    const column = (key: string, at: number) => rovedTo(key, at, 4, "column");
    expect([column("ArrowDown", 0), column("ArrowDown", 3), column("ArrowUp", 0)]).toEqual([
      1, 3, 0,
    ]);
    // Left and right stay the playback's.
    expect(column("ArrowRight", 0)).toBeNull();
  });
});
