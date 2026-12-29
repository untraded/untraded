// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The landing page, the parts that do not render (tested): its note on how the beta lets people
// in, the round of its first screen, and the invented priority it shows as an example.

import type { Signup } from "@/lib/api";

/** The note under the ways in: the demo (when there is one), then how the beta lets people in. When
 * that is not known, the demo alone, or no note (`null`). */
export function betaNote(signup: Pick<Signup, "mode" | "full">, demo: boolean) {
  if (signup.mode === null) return demo ? "demoNote" : null;
  if (signup.mode === "open") {
    if (signup.full) return demo ? "betaFullNote" : "betaFull";
    return demo ? "betaOpenNote" : "betaOpen";
  }
  return demo ? "betaNote" : "betaOnly";
}

/** The answer to "Does it cost anything?", which says how the beta lets people in when known. */
export function freeAnswer(mode: Signup["mode"]) {
  if (mode === null) return "faq.freeAnswerUnknown";
  return mode === "open" ? "faq.freeAnswerOpen" : "faq.freeAnswer";
}

/**
 * The round of the first screen: a real one, its names invented, cut to the seconds around one
 * death (`src`, made by `dev/sample_round.py`). What the still picture says of it is written here, so
 * that the page needs neither the replay nor a script; a test works it out again from the replay and
 * the camera.
 */
export const HERO = {
  map: "de_cache",
  round: 12,
  src: "/relief/sample-round.json",
  /** The player who dies, where the playback starts and their death, in ticks. */
  me: "1",
  start: 192,
  event: 576,
  /** Who kills them, and how many each team still had: theirs loses the round all the same. */
  killer: "Pike",
  mine: 5,
  theirs: 3,
  /** Their closest teammate, and how far. */
  mate: "Kestrel",
  metres: 44,
  /** Where they both stand on the picture of the whole map (`stillSrc`), in percent of it. */
  at: [44.9, 76.8],
  mateAt: [60.2, 51],
} as const;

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
