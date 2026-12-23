// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The way to a player's first priorities, for the home page: what is still being analysed, and how
// far their matches are from a reference of their own. Pure (tested without a browser).

import type { MatchStatus, MatchSummary, UploadLine } from "./api";

const IN_PROGRESS: readonly MatchStatus[] = ["pending", "downloading", "parsing"];

/** The matches still being analysed, in the list's order. */
export function pendingOf<T extends Pick<MatchSummary, "status">>(matches: readonly T[]): T[] {
  return matches.filter((m) => IN_PROGRESS.includes(m.status));
}

/**
 * How many matches are on their way: those being analysed, and the demos sent, which join the
 * list once analysed only. A match in both counts once.
 */
export function onTheWay(
  matches: readonly Pick<MatchSummary, "id" | "status">[],
  uploads: readonly Pick<UploadLine, "match_id" | "state">[],
): number {
  const listed = new Set(matches.map((m) => m.id));
  const sent = new Set(
    uploads
      .filter((u) => u.state === "fetching" || u.state === "processing")
      .map((u) => u.match_id)
      .filter((id) => !listed.has(id)),
  );
  return pendingOf(matches).length + sent.size;
}

/** What a session's own reference needs before its first day, as `untraded.reference` sets it
 * (`WINDOW_DAYS`, `MIN_MATCHES`, `MIN_ROUNDS`): used when no report gives its own limits. */
export const REFERENCE = { days: 30, matches: 5, rounds: 100 } as const;

export interface Countdown {
  /** The newest counted match's mode: what brings the next ones. */
  mode: string;
  matches: number;
  rounds: number;
  needMatches: number;
  needRounds: number;
  /** Enough for the next session to have a reference. */
  reached: boolean;
}

/**
 * How far the player is from their first reference: their analysed matches of the last 30 days,
 * every mode together, since those make a reference when one mode alone is not enough. `null`
 * without any. A session is compared with the matches of the days before it, so the count holds
 * for the next session, not for the latest one. `matches` is newest first.
 */
export function countdown(
  matches: readonly Pick<MatchSummary, "status" | "mode" | "played_at" | "rounds_played">[],
  now: Date,
  limits: { matches: number; rounds: number } = REFERENCE,
): Countdown | null {
  const since = now.getTime() - REFERENCE.days * 86_400_000;
  const counted = matches.filter(
    (m) => m.status === "ready" && m.played_at !== null && Date.parse(m.played_at) >= since,
  );
  const [newest] = counted;
  if (!newest) return null;
  const rounds = counted.reduce((sum, m) => sum + (m.rounds_played ?? 0), 0);
  // A report from an API without its limits says 0: the usual ones then.
  const needMatches = limits.matches || REFERENCE.matches;
  const needRounds = limits.rounds || REFERENCE.rounds;
  return {
    mode: newest.mode,
    matches: counted.length,
    rounds,
    needMatches,
    needRounds,
    reached: counted.length >= needMatches && rounds >= needRounds,
  };
}

/** A demo's report follows its analysis within minutes: past this, it is not "on its way". */
const SOON_MS = 60 * 60_000;

/** Whether a demo sent within the hour is analysed: its session's report is being put together. */
export function justAnalysed(
  uploads: readonly Pick<UploadLine, "received_at" | "state">[],
  now: Date,
): boolean {
  return uploads.some(
    (u) => u.state === "ready" && now.getTime() - Date.parse(u.received_at) < SOON_MS,
  );
}
