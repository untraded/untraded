// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// One collection round: for each followed player, walk the share-code chain from the last
// known code, ask the Game Coordinator for each new match's demo URL, and record the match with
// its `download` job (the worker takes it from there).
//
// A source has at most `maxInFlight` matches on their way (recorded, not yet parsed): a new
// player's past month comes a few matches per round instead of flooding the queue, and the
// rest waits in the chain for the next rounds, which then come sooner (`catchUpSeconds`).

import { decodeMatchShareCode } from "csgo-sharecode";
import type { MatchInfo } from "globaloffensive";
import type { FoundMatch, Source, Store } from "./db.js";
import type { NextCodeResult } from "./share-codes.js";

export const WEB_API_DELAY_MS = 1_500;
export const GC_DELAY_MS = 2_000;

export interface GcSession {
  requestMatch(shareCode: string): Promise<MatchInfo>;
}

export interface Deps {
  store: Store;
  nextShareCode(params: {
    steamId: string;
    authCode: string;
    knownCode: string;
  }): Promise<NextCodeResult>;
  /** Opened on the first new match of the round, then reused. */
  gc(): Promise<GcSession>;
  sleep(ms: number): Promise<void>;
  log(message: string): void;
}

export interface Limits {
  /** New matches recorded per source and round. */
  maxMatches: number;
  /** Matches of a source between recorded and parsed; the round records only up to it. */
  maxInFlight: number;
}

export interface SourceReport {
  source: string;
  recorded: number;
  /** The source had `maxInFlight` matches on their way: its chain was not walked this round. */
  full?: true;
  /** The round stopped at a limit with more of the chain likely left: come back soon. */
  more?: true;
  /** The Game Coordinator failed on a match: its session may be broken. */
  gcFailed?: true;
  error?: string;
}

/**
 * Whether the Game Coordinator's answer is about `matchId`: by its matchid, or, when the GC left
 * it out (null), by the demo URL, which names the match (`/730/<matchid>_<n>.dem.bz2`). An answer
 * with neither cannot be told apart, and is taken.
 */
export function answersMatch(info: MatchInfo, matchId: string): boolean {
  if (info.matchid != null) return String(info.matchid) === matchId;
  const named = info.roundstatsall?.at(-1)?.map?.match(/\/730\/(\d+)_\d+\.dem/)?.[1];
  return named === undefined || named === matchId;
}

/** What the Game Coordinator tells about a match. Throws if it answered about another one. */
export function foundMatch(shareCode: string, info: MatchInfo): FoundMatch {
  const matchId = decodeMatchShareCode(shareCode).matchId.toString();
  if (!answersMatch(info, matchId)) {
    throw new Error(`the Game Coordinator answered about another match, not ${matchId}`);
  }
  const lastRound = info.roundstatsall?.at(-1);
  const playedAt = info.matchtime ? new Date(info.matchtime * 1000) : undefined;
  const duration = lastRound?.match_duration;
  return {
    shareCode,
    matchId,
    url: lastRound?.map || undefined,
    playedAt,
    // The last round's match_duration (seconds) runs from the match start to its end.
    endedAt: playedAt && duration ? new Date(playedAt.getTime() + duration * 1000) : undefined,
  };
}

/** New share codes after the source's known one, oldest first; at most `max`. */
async function newCodes(
  source: Source,
  deps: Deps,
  max: number,
): Promise<{ codes: string[]; error?: string }> {
  const codes: string[] = [];
  let known = source.knownShareCode;
  if (!known) return { codes, error: "no known share code: add one to the source" };
  while (codes.length < max) {
    const result = await deps.nextShareCode({
      steamId: source.steamId,
      authCode: source.authCode,
      knownCode: known,
    });
    if (result.kind === "none") break;
    if (result.kind === "fatal") return { codes, error: `${result.status}: ${result.reason}` };
    if (result.kind === "retry") {
      deps.log(`${source.id}: Steam Web API answered ${result.status}, next round`);
      break;
    }
    codes.push(result.code);
    known = result.code;
    await deps.sleep(WEB_API_DELAY_MS);
  }
  return { codes };
}

export async function collectSource(
  source: Source,
  deps: Deps,
  limits: Limits,
): Promise<SourceReport> {
  const report: SourceReport = { source: source.id, recorded: 0 };
  const room = limits.maxInFlight - (await deps.store.inFlight(source));
  if (room <= 0) {
    // Nothing is recorded, so the source's last success and last error stay as they are.
    deps.log(`${source.id}: ${limits.maxInFlight} match(es) on their way, next round`);
    return { ...report, full: true, more: true };
  }
  const budget = Math.min(limits.maxMatches, room);
  const { codes, error } = await newCodes(source, deps, budget);
  for (const shareCode of codes) {
    const matchId = decodeMatchShareCode(shareCode).matchId.toString();
    if (await deps.store.hasMatch(matchId)) {
      await deps.store.advance(source, shareCode); // brought by another followed player
      continue;
    }
    try {
      const session = await deps.gc();
      const match = foundMatch(shareCode, await session.requestMatch(shareCode));
      await deps.store.recordMatch(source, match);
      report.recorded++;
      deps.log(`${source.id}: match ${matchId} ${match.url ? "queued" : "has no demo"}`);
    } catch (failure) {
      // The known code stays before this match, so the next round retries it.
      report.error = `match ${matchId}: ${String(failure)}`;
      report.gcFailed = true;
      break;
    }
    await deps.sleep(GC_DELAY_MS);
  }
  if (error && !report.error) report.error = error;
  // Stopped at a limit, not by a failure (retried at the normal pace): more of the chain waits.
  if (codes.length === budget && !report.error) report.more = true;
  await deps.store.sourceDone(source, report.error);
  return report;
}

export async function collect(deps: Deps, limits: Limits): Promise<SourceReport[]> {
  const reports: SourceReport[] = [];
  for (const source of await deps.store.sources()) {
    reports.push(await collectSource(source, deps, limits));
  }
  return reports;
}
