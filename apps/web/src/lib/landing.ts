// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The landing page, the parts that do not render (tested): its note on how the beta lets people
// in, its screenshots, and the invented priority it shows as an example.

import type { Locale, Theme } from "@/i18n/locale";
import type { Signup } from "@/lib/api";

/** The note under the ways in: the demo (when there is one), then how the beta lets people in. */
export function betaNote(signup: Pick<Signup, "mode" | "full">, demo: boolean) {
  if (signup.mode === "open") {
    if (signup.full) return demo ? "betaFullNote" : "betaFull";
    return demo ? "betaOpenNote" : "betaOpen";
  }
  return demo ? "betaNote" : "betaOnly";
}

/** Screenshots of the site on the mock API: invented names and numbers (the round of the viewer is
 * the anonymized `premier-half` fixture), our own radars, no Valve image. Each is taken in every
 * language and theme, from a 600 px wide column (with a little of the page around) at twice its
 * size, sharp on high-density screens. Their size keeps the layout still; the texts make it differ
 * from a language to the other. */
export const SHOTS = {
  viewer: { width: 1232, height: { en: 1206, fr: 1206 } },
  rating: { width: 1232, height: { en: 888, fr: 928 } },
} as const;
export type ShotName = keyof typeof SHOTS;

export function shotFile(name: ShotName, locale: Locale, theme: "light" | "dark"): string {
  return `/showcase/${name}-${locale}-${theme}.webp`;
}

/** The files of a screenshot in the visitor's language and theme: the one to show, and, when the
 * system decides the theme, the one that replaces it on a dark system. */
export function shotSources(name: ShotName, locale: Locale, theme: Theme) {
  if (theme !== "system") return { src: shotFile(name, locale, theme), dark: null };
  return { src: shotFile(name, locale, "light"), dark: shotFile(name, locale, "dark") };
}

/**
 * The example priority: nine untraded deaths in one invented match. The page says it is an
 * example; its words are the report's own (`advice.rules`, `actions`). A test holds the numbers
 * together: the score, the rounds lost and the rate all come from these rounds.
 */
export const SAMPLE = {
  rule: "trade.untraded_deaths",
  action: "adjust.trade_distance",
  map: "de_mirage",
  /** Rounds played on the starting side (CT), before the teams switch. */
  half: 12,
  rounds: 22,
  won: [1, 3, 4, 5, 8, 12, 14, 15, 18],
  /** The rounds where the player died without a trade. */
  marked: [2, 5, 6, 9, 11, 14, 16, 19, 21],
  /** Untraded deaths per round in the player's earlier matches. */
  reference: 0.29,
} as const;

export interface SampleRound {
  round: number;
  side: "CT" | "T";
  won: boolean;
  marked: boolean;
}

/** The example's rounds, one list per half. */
export function sampleHalves(): SampleRound[][] {
  const won = new Set<number>(SAMPLE.won);
  const marked = new Set<number>(SAMPLE.marked);
  const rounds = Array.from({ length: SAMPLE.rounds }, (_, i): SampleRound => {
    const round = i + 1;
    return {
      round,
      side: round <= SAMPLE.half ? "CT" : "T",
      won: won.has(round),
      marked: marked.has(round),
    };
  });
  return [rounds.slice(0, SAMPLE.half), rounds.slice(SAMPLE.half)];
}

/** What the example says of itself, counted from its rounds. */
export function sampleFacts() {
  const rounds = sampleHalves().flat();
  const marked = rounds.filter((round) => round.marked);
  const wins = rounds.filter((round) => round.won).length;
  return {
    wins,
    losses: rounds.length - wins,
    events: marked.length,
    lost: marked.filter((round) => !round.won).length,
    perRound: marked.length / rounds.length,
  };
}
