// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// A new player's first steps: their consent, then where their matches come from. Only the consent
// is required: FACEIT needs no Steam codes, and a player may decide later.

import type { ExtensionState, MatchList, Me, UploadList } from "./api";

/**
 * - `consent`: no consent yet, a consent to an older text, or a withdrawn one;
 * - `codes`: consented, but no codes yet, and this server can keep them;
 * - `operator`: consented, but this server cannot keep codes (the operator follows them);
 * - `null`: nothing left to give, or the public demo (read-only: it gives nothing).
 */
export type OnboardingStep = "consent" | "codes" | "operator" | null;

export function onboardingStep(me: Me): OnboardingStep {
  if (me.demo) return null;
  const { consent } = me;
  if (!consent?.analysis || consent.text_version !== me.consent_version) {
    return "consent";
  }
  if (me.source === null) return me.can_add_source ? "codes" : "operator";
  return null;
}

/** What is missing of a consent once given, to say it without leading away from the page: the text
 * changed since (`outdated`), or it was withdrawn. */
export function consentGap(me: Me): "outdated" | "withdrawn" | null {
  if (onboardingStep(me) !== "consent" || !me.consent) return null;
  return me.consent.analysis ? "outdated" : "withdrawn";
}

/** Where a player plays, as `/welcome?play=` and the cookie name it. */
export const PLAYS = ["faceit", "premier", "both"] as const;
export type Play = (typeof PLAYS)[number];
/** What the cookie keeps: their choice, or `later` when they skipped it. */
export type Start = Play | "later";

export function readPlay(value: unknown): Play | null {
  return PLAYS.find((play) => play === value) ?? null;
}

export function readStart(value: unknown): Start | null {
  return value === "later" ? value : readPlay(value);
}

/**
 * Whether anything of the player already comes in: a match, a demo sent, or the extension linked.
 * `null` when the API did not say and nothing else shows it.
 */
export function hasArrivals({
  matches,
  uploads,
  extension,
}: {
  matches: Pick<MatchList, "items"> | null;
  uploads: Pick<UploadList, "items"> | null;
  extension: Pick<ExtensionState, "linked_at"> | null;
}): boolean | null {
  if (matches?.items.length || uploads?.items.length || extension?.linked_at) return true;
  return matches && uploads ? false : null;
}

/**
 * Whether the home page sends the player to `/welcome`. For the consent, always. To ask where they
 * play, once: not after they answered or skipped it, not when their Premier matches are followed,
 * not a team's member, and never when something already came in or the API could not say
 * (`arrivals`, `hasArrivals`): nobody is held on a screen they do not need.
 */
export function sendsToWelcome(
  me: Me,
  { start, teams, arrivals }: { start: Start | null; teams: number; arrivals: boolean | null },
): boolean {
  const step = onboardingStep(me);
  if (step === null || step === "consent") return step === "consent";
  return start === null && teams === 0 && arrivals === false;
}
