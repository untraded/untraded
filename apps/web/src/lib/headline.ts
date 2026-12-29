// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// A finding's sentence as a page's headline: what happened in large type, the rest under it. Pure.

import { bound } from "./punctuation";

export interface Headline {
  /** What happened: "9 deaths without a trade." */
  fact: string;
  /** What to do about it (coach), or the figures behind it (analyst); null for a bare fact. */
  rest: string | null;
}

const cut = (text: string) => bound(text.trim());

/** The sentence cut after its first full stop, or at a colon before it ("9 untraded deaths: 0.41
 * per round, against 0.29."): what follows a colon then stands as a sentence of its own. */
export function headline(text: string): Headline {
  const stop = text.search(/[.!?]\s/);
  const colon = text.search(/\s?:\s/);
  if (colon > 0 && (stop < 0 || colon < stop)) {
    const rest = text.slice(colon).replace(/^\s?:\s+/, "");
    return { fact: cut(text.slice(0, colon)), rest: cut(capital(rest)) };
  }
  if (stop < 0) return { fact: cut(text), rest: null };
  return { fact: cut(text.slice(0, stop + 1)), rest: cut(text.slice(stop + 1)) || null };
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export type HeadlineSize = "large" | "medium" | "small";

/** How large a fact may be set: the longer, the smaller, so that it holds in two to four lines and
 * leaves the rounds and the button on the first screen of a phone. */
export function headlineSize(fact: string): HeadlineSize {
  return fact.length <= 26 ? "large" : fact.length <= 52 ? "medium" : "small";
}
