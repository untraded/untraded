// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Sparkline } from "@/components/sparkline";
import { sparkPoints } from "@/lib/sparkline";

describe("sparkPoints", () => {
  it("runs from edge to edge, the highest value at the top", () => {
    expect(sparkPoints([1, 3, 2])).toEqual([
      { x: 3, y: 87.5 },
      { x: 50, y: 12.5 },
      { x: 97, y: 50 },
    ]);
  });

  it("keeps the place of a session that did not measure it", () => {
    expect(sparkPoints([1, null, 2]).map((p) => p.x)).toEqual([3, 97]);
    expect(sparkPoints([1, 2, null]).at(-1)?.x).toBe(50);
  });

  it("draws a flat series in the middle", () => {
    expect(sparkPoints([2, 2]).map((p) => p.y)).toEqual([50, 50]);
  });

  it("draws nothing under two known values", () => {
    expect(sparkPoints([])).toEqual([]);
    expect(sparkPoints([1])).toEqual([]);
    expect(sparkPoints([null, 1, null])).toEqual([]);
  });
});

describe("Sparkline", () => {
  const html = renderToStaticMarkup(
    createElement(Sparkline, { values: [1, 3, 2], trend: "worse", className: "h-8" }),
  );

  it("lays its dot over the stretched picture, where the line ends", () => {
    const [svg = "", after = ""] = html.split("</svg>");
    expect(svg).toContain('points="3,87.5 50,12.5 97,50"');
    expect(svg).not.toContain("<circle");
    expect(after).toContain("rounded-full");
    expect(after).toContain("bg-loss");
    expect(after).toContain("left:97%;top:50%");
  });

  it("thickens its last step, the one the words speak of", () => {
    expect(html).toContain('points="50,12.5 97,50"');
    const two = renderToStaticMarkup(createElement(Sparkline, { values: [1, 2], trend: "same" }));
    expect(two.match(/<polyline/g)).toHaveLength(1);
  });

  it("draws nothing without a line", () => {
    expect(
      renderToStaticMarkup(createElement(Sparkline, { values: [1, null], trend: "same" })),
    ).toBe("");
  });
});
