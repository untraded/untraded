// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The flat drawing on its own: no WebGL, no canvas and no model anywhere, only the elements it makes.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FlatSurface } from "../src/components/relief/flat-surface";
import { boundsOf } from "../src/lib/radar-fit";
import { LINE_END } from "../src/lib/relief/pace";
import type { ReliefRound } from "../src/lib/relief/round";
import { shotsOf } from "../src/lib/relief/shots";
import type { Anchors } from "../src/lib/relief/stand";
import { DEATH, RATE, roundOf } from "./relief-fixture";

const element = () => {
  const attributes: Record<string, string> = {};
  return {
    attributes,
    innerHTML: "",
    children: [] as unknown[],
    setAttribute: (name: string, value: string) => {
      attributes[name] = value;
    },
    append(...more: unknown[]) {
      this.children.push(...more);
    },
    remove: () => {},
  };
};
type Made = ReturnType<typeof element>;

let frames: (() => void)[] = [];
let made: Made[] = [];

beforeEach(() => {
  frames = [];
  made = [];
  vi.stubGlobal("document", {
    createElementNS: () => {
      const one = element();
      made.push(one);
      return one;
    },
  });
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => frames.push(run));
  vi.stubGlobal("cancelAnimationFrame", () => {});
});
afterEach(() => vi.unstubAllGlobals());

/** As the stage makes it for a round drawn flat, half a second before the line has gone. */
function drawn(round: ReliefRound) {
  const [left, top, right, bottom] = boundsOf(round.mapped ? round.map : null);
  const frame = [left, top, right, bottom] as const;
  const host = { clientWidth: 343, clientHeight: 300, prepend: () => {} };
  const pose = shotsOf(round, [...frame]).of("flat", round.moment, DEATH, true);
  const surface = new FlatSurface(host as unknown as HTMLElement, pose, null, [...frame]);
  let anchors: Anchors | null = null;
  surface.after = (found) => {
    anchors = found;
  };
  surface.show(round);
  surface.setWide(true);
  surface.seek(DEATH + (LINE_END - 0.5) * RATE);
  for (const run of frames.splice(0)) run();
  const [svg, map, pieces] = made as [Made, Made, Made];
  return { svg, map, pieces, anchors: anchors as Anchors | null };
}

describe("the flat drawing", () => {
  it("has the map, the marks, the line and the places of the names", () => {
    const round = roundOf();
    expect(round.mapped).toBe(true);
    const { map, pieces, anchors } = drawn(round);
    expect(map.innerHTML).toContain("/radars/");
    expect(pieces.innerHTML).toContain("<rect");
    expect(anchors?.line).not.toBeNull();
    // Every player who is somewhere has a place for a name, in the picture.
    const places = [...(anchors?.players.values() ?? [])].filter((place) => place !== null);
    expect(places.length).toBeGreaterThan(1);
    for (const { x, y } of places) {
      expect(x >= 0 && x <= 343 && y >= 0 && y <= 300, `${x} ${y}`).toBe(true);
    }
  });

  it("keeps the whole of its own frame for a round without a radar", () => {
    // A map we have drawn, in a replay without its transform: the frame is fitted on the round.
    const round = roundOf({ map: "de_nuke", radar: null });
    expect(round.mapped).toBe(false);
    const { map, svg, anchors } = drawn(round);
    expect(map.innerHTML).toBe("");
    const [x = 0, y = 0, wide = 0, high = 0] = (svg.attributes.viewBox ?? "")
      .split(" ")
      .map(Number);
    expect(x).toBeLessThanOrEqual(0);
    expect(y).toBeLessThanOrEqual(0);
    expect(x + wide).toBeGreaterThanOrEqual(1024);
    expect(y + high).toBeGreaterThanOrEqual(1024);
    expect(anchors?.line).not.toBeNull();
  });
});
