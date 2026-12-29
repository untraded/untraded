// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("pixi.js", () => ({
  Application: class {
    canvas = { style: {} as Record<string, string>, setAttribute() {} };
    ticker = { stop() {} };
    init = async () => {};
  },
}));

const { createCanvas } = await import("../src/components/replay/radar-layer");

describe("the radar's canvas", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("never pushes another one down: two are in the box while the map changes", async () => {
    vi.stubGlobal("window", { devicePixelRatio: 1 });
    const inside: { style: Record<string, string> }[] = [];
    const host = { appendChild: (canvas: (typeof inside)[number]) => inside.push(canvas) };
    await createCanvas(host as unknown as HTMLElement, [375, 318]);
    await createCanvas(host as unknown as HTMLElement, [375, 318]);
    expect(inside).toHaveLength(2);
    for (const { style } of inside) {
      expect(style).toMatchObject({ position: "absolute", inset: "0", width: "100%" });
    }
  });
});
