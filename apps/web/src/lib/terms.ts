// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The game's and the site's words that a new player may not know, each with a plain explanation
// (`messages/*.json`, `terms`): where they stand in a finding's sentence, and the formula of those
// that are a metric. Pure.

export type Term =
  | "trade"
  | "untraded"
  | "kast"
  | "adr"
  | "kd"
  | "rating"
  | "level"
  | "opening"
  | "clutch"
  | "peek"
  | "utility";

/** The metric page a term's explanation leads to, for the terms that are one. */
export const TERM_FORMULA: Partial<Record<Term, string>> = {
  untraded: "trade.untraded_deaths",
  kast: "base.kast",
  adr: "base.adr",
  kd: "base.kd_diff",
  rating: "rating.untraded",
  level: "rating.untraded_level",
  opening: "duel.opening_success_pct",
};

/** The term a metric's name is, if a new player may not know it. */
export function termOf(metricId: string): Term | null {
  const found = Object.entries(TERM_FORMULA).find(([, id]) => id === metricId);
  return (found?.[0] as Term | undefined) ?? null;
}

const word = (pattern: string) => new RegExp(`(?<!\\p{L})(?:${pattern})(?!\\p{L})`, "iu");

/** How the findings write each term, in both languages; an untraded death before a trade. */
const WRITTEN: readonly (readonly [Term, RegExp])[] = [
  ["untraded", word("sans trade|non tradées?|without a trade|untraded")],
  ["trade", word("trad(?:es?|er|é|ée|és|ées)")],
  ["kast", word("KAST")],
  ["opening", word("duels? d.ouverture|opening duels?")],
  ["clutch", word("clutch(?:s|es)?")],
  ["peek", word("peek(?:s|ed)?")],
  ["utility", word("utilitaires?|utility")],
];

/**
 * The terms of a title that the sentence under it does not explain itself: a title stays clean, so
 * they are explained at the end of that sentence.
 */
export function leftToExplain(title: string, sentence: string): Term[] {
  const seen = new Set<Term>();
  explained(sentence, seen);
  return explained(title, new Set(seen)).flatMap(({ term }) =>
    // What a trade is says what a death without one is.
    term && !(term === "untraded" && seen.has("trade")) ? [term] : [],
  );
}

export interface Piece {
  text: string;
  term?: Term;
}

/**
 * A sentence cut around the first use of each term it holds. `seen` carries the terms already
 * explained from one sentence to the next, and takes those of this one: a word is explained once.
 */
export function explained(text: string, seen: Set<Term> = new Set()): Piece[] {
  const found: { term: Term; at: number; length: number }[] = [];
  for (const [term, pattern] of WRITTEN) {
    if (seen.has(term)) continue;
    const match = pattern.exec(text);
    if (!match) continue;
    const at = match.index;
    if (found.some((f) => at < f.at + f.length && f.at < at + match[0].length)) continue;
    found.push({ term, at, length: match[0].length });
    seen.add(term);
    // Its explanation says what a trade is.
    if (term === "untraded") seen.add("trade");
  }
  const pieces: Piece[] = [];
  let from = 0;
  for (const { term, at, length } of found.sort((a, b) => a.at - b.at)) {
    if (at > from) pieces.push({ text: text.slice(from, at) });
    pieces.push({ text: text.slice(at, at + length), term });
    from = at + length;
  }
  if (from < text.length) pieces.push({ text: text.slice(from) });
  return pieces;
}
