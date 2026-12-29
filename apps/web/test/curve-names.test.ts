// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { NAME, nameAt } from "../src/lib/curve-names";

// A phone's curve: 255 by 56 pixels, and "Antiterroristes" in 81 of them.
const [WIDTH, HEIGHT, WIDE] = [255, 56, 81];
/** The border from the shares of the figure a name's ground takes. */
const line = (...points: [x: number, share: number][]) =>
  points.map(([x, share]) => [x, share * HEIGHT] as const);
const flat = (share: number) => line([0, share], [WIDTH, share]);

describe("a team's name on the curve", () => {
  it("stands at the left of an even round", () => {
    expect(nameAt(flat(0.5), [], WIDE, WIDTH)).toBe(NAME.left);
  });

  it("goes when its ground is too thin all along: at 1 %, and as long as the border crosses it", () => {
    for (const share of [0, 0.01, 0.1, 0.2, 0.3, 0.37]) {
      expect(nameAt(flat(share), [], WIDE, WIDTH)).toBeNull();
    }
    expect(nameAt(flat(0.38), [], WIDE, WIDTH)).toBe(NAME.left);
    expect(nameAt(flat(1), [], WIDE, WIDTH)).toBe(NAME.left);
  });

  it("moves past the step that gives it room, clear of it", () => {
    const steps = line([0, 0.1], [100, 0.1], [100, 0.6], [WIDTH, 0.6]);
    const at = nameAt(steps, [], WIDE, WIDTH);
    expect(at).toBeGreaterThan(100);
    expect(at).toBeLessThan(110);
    // Not when what is left is too short for it.
    expect(nameAt(steps, [], 160, WIDTH)).toBeNull();
  });

  it("is not crossed by a step, a dip or a slope between two points", () => {
    expect(nameAt(line([0, 0.6], [50, 0.6], [50, 0.1], [WIDTH, 0.1]), [], WIDE, WIDTH)).toBeNull();
    const dip = line([0, 0.6], [40, 0.6], [40, 0.1], [45, 0.1], [45, 0.6], [WIDTH, 0.6]);
    expect(nameAt(dip, [], WIDE, WIDTH)).toBeGreaterThan(45);
    // From 20 to 60 % over the whole width: wide enough only at the end, where it does not fit.
    expect(nameAt(line([0, 0.2], [WIDTH, 0.6]), [], WIDE, WIDTH)).toBeNull();
  });

  it("leaves the marks on the border alone", () => {
    const mark = [30, 0.4 * HEIGHT] as const;
    expect(nameAt(flat(0.4), [mark], WIDE, WIDTH)).toBeGreaterThan(39);
    // Far enough from the edge, a mark is no trouble.
    expect(nameAt(flat(0.6), [[30, 0.6 * HEIGHT]], WIDE, WIDTH)).toBe(NAME.left);
  });
});
