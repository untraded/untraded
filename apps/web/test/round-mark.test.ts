// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { halvesOf, ResultMark, RoundLegend, RoundMark } from "../src/components/round-mark";

const inked = (html: string) => /class="[^"]*\bink\b/.test(html);
const mark = (won: boolean | null) =>
  inked(renderToStaticMarkup(createElement(RoundMark, { won })));
const result = (of: "win" | "loss") =>
  inked(renderToStaticMarkup(createElement(ResultMark, { result: of })));

describe("a round's square", () => {
  it("is full for a won round, on strips and match results alike", () => {
    expect([mark(true), mark(false), mark(null)]).toEqual([true, false, false]);
    expect([result("win"), result("loss")]).toEqual([true, false]);
  });

  it("has a legend where height alone says to review: a tall full one and a tall empty one", () => {
    const html = renderToStaticMarkup(
      createElement(RoundLegend, { won: "won", lost: "lost", review: "to review" }),
    );
    const tall = [...html.matchAll(/class="([^"]*h-\[1\.125rem\][^"]*)"/g)].map((m) => m[1] ?? "");
    expect(tall).toHaveLength(2);
    expect(tall.map((classes) => /\bink\b/.test(classes))).toEqual([true, false]);
  });

  it("has a legend that says the same", () => {
    const html = renderToStaticMarkup(
      createElement(RoundLegend, { won: "round won", lost: "round lost" }),
    );
    // The word right after the full square.
    expect(/\bink\b[^>]*><\/span>([^<]+)/.exec(html)?.[1]).toBe("round won");
  });
});

describe("halvesOf", () => {
  it("cuts where the side changes and where overtime starts: 12 rounds a row at most", () => {
    // Overtime starts on the side of the half before, then changes every three rounds.
    const rounds = Array.from({ length: 30 }, (_, i) => ({
      round: i + 1,
      side: i < 12 ? "CT" : i < 27 ? "T" : "CT",
      overtime: i >= 24,
    }));
    const halves = halvesOf(rounds, (r) => r);
    expect(halves.map((half) => half.length)).toEqual([12, 12, 3, 3]);
    expect(halves.flat()).toEqual(rounds);
    expect(halvesOf([], () => ({ side: null, overtime: false }))).toEqual([]);
  });
});
