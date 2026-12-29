// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import english from "../messages/en.json";
import french from "../messages/fr.json";
import { explained, leftToExplain, TERM_FORMULA, type Term, termOf } from "../src/lib/terms";

const terms = (text: string, seen?: Set<Term>) =>
  explained(text, seen).flatMap((piece) => (piece.term ? [[piece.term, piece.text]] : []));

describe("explained", () => {
  it("finds the first use of a term, and keeps every other word", () => {
    const text = "9 morts sans trade. Joue assez près d'un coéquipier pour qu'il puisse te trader.";
    expect(terms(text)).toEqual([["untraded", "sans trade"]]);
    expect(
      explained(text)
        .map((piece) => piece.text)
        .join(""),
    ).toBe(text);
  });

  it("explains a term once from one sentence to the next", () => {
    const seen = new Set<Term>();
    expect(terms("9 deaths without a trade.", seen)).toEqual([["untraded", "without a trade"]]);
    expect(terms("Play close enough for them to trade you.", seen)).toEqual([]);
  });

  it("reads accented forms whole, and never a word inside another", () => {
    expect(terms("Tu ne l'as pas tradé.")).toEqual([["trade", "tradé"]]);
    expect(terms("9 trade opportunities missed.")).toEqual([["trade", "trade"]]);
    expect(terms("Une stratégie sans intrade.")).toEqual([]);
  });

  it("leaves a sentence without a term as it is", () => {
    expect(explained("Regarde où est ton équipe.")).toEqual([
      { text: "Regarde où est ton équipe." },
    ]);
  });
});

describe("leftToExplain", () => {
  it("leaves nothing of the title when the sentence under it says the same word", () => {
    const lead = "Play close enough to a teammate for them to trade you.";
    expect(leftToExplain("9 deaths without a trade.", lead)).toEqual([]);
  });

  it("gives what the title alone says", () => {
    expect(leftToExplain("9 morts non tradées", "0,41 par round, contre 0,29.")).toEqual([
      "untraded",
    ]);
    expect(leftToExplain("9 rounds sans impact", "KAST 66 %, contre 72 %.")).toEqual([]);
  });
});

describe("the terms", () => {
  it("lead to formulas that exist, and back from a metric", () => {
    for (const [term, id] of Object.entries(TERM_FORMULA)) {
      expect(existsSync(new URL(`../../../docs/metrics/${id}.md`, import.meta.url))).toBe(true);
      expect(termOf(id)).toBe(term);
    }
    expect(termOf("base.hs_pct")).toBeNull();
  });

  it("have a name and an explanation in both languages", () => {
    for (const { terms: told } of [english, french]) {
      expect(Object.keys(told.text).sort()).toEqual(Object.keys(told.names).sort());
      for (const term of Object.keys(TERM_FORMULA)) expect(told.text).toHaveProperty(term);
    }
  });
});
