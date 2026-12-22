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
//
// The chain gives the matches *after* a code. The code a player gives is one of their matches
// too, usually the last one: it is collected first, so that their first report does not wait for
// their next match. It is recognised by its match, not recorded yet: once the chain has moved,
// the known code is always a recorded match.

import { decodeMatchShareCode } from "csgo-sharecode";
import type { MatchInfo } from "globaloffensive";
import {
  type FoundMatch,
  type Source,
  SourceChangedError,
  type StartCode,
  type Store,
} from "./db.js";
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

const FIRST_STEAM_ID = 76_561_197_960_265_728n;

/**
 * Whether the player is in the match, by the Game Coordinator's list of its players. A match
 * without that list is taken: Steam accepted the code with the player's own authentication code.
 */
export function playedBy(info: MatchInfo, steamId: string): boolean {
  const accounts = (info.roundstatsall ?? []).flatMap((r) => r.reservation?.account_ids ?? []);
  return accounts.length === 0 || accounts.includes(Number(BigInt(steamId) - FIRST_STEAM_ID));
}

/** The match id of a share code, or undefined when it is not one. */
function matchIdOf(shareCode: string): string | undefined {
  try {
    return decodeMatchShareCode(shareCode).matchId.toString();
  } catch {
    return undefined;
  }
}

/** Whether the source starts from a match not known yet, still worth asking for. */
async function startWaits(source: Source, store: Store): Promise<boolean> {
  if (!source.knownShareCode || source.knownShareCode === source.refusedShareCode) return false;
  const matchId = matchIdOf(source.knownShareCode);
  return matchId !== undefined && !(await store.hasMatch(matchId));
}

/**
 * Collects the match of the code the player gave. False when the Game Coordinator did not answer
 * and the code keeps some of its tries: the chain then waits, or its next match would pass for
 * the start. Such a failure is not the player's: it never reaches `last_error`, which the site
 * shows as "your codes no longer work".
 */
async function collectStart(source: Source, deps: Deps, report: SourceReport): Promise<boolean> {
  const shareCode = source.knownShareCode as string;
  const matchId = matchIdOf(shareCode);
  let session: GcSession;
  try {
    session = await deps.gc();
  } catch (failure) {
    deps.log(`${source.id}: no bot session for the first match: ${String(failure)}`);
    return false; // not the code's fault: it keeps its tries
  }
  let info: MatchInfo;
  let match: FoundMatch;
  try {
    info = await session.requestMatch(shareCode);
    match = foundMatch(shareCode, info);
  } catch (failure) {
    const over = await deps.store.startFailed(source, shareCode);
    deps.log(`${source.id}: first match ${matchId}: ${String(failure)}${over ? ", given up" : ""}`);
    return over;
  }
  if (playedBy(info, source.steamId)) {
    await deps.store.recordMatch(source, match);
    report.recorded++;
    deps.log(`${source.id}: first match ${matchId} ${match.url ? "queued" : "has no demo"}`);
  } else {
    await deps.store.refuseStart(source, shareCode);
    deps.log(`${source.id}: the start code is not a match of the player, only what follows it`);
  }
  await deps.sleep(GC_DELAY_MS);
  return true;
}

const HOUR_MS = 3_600_000;

export interface NewStartLimits {
  /** Before the same code of the same player is hurried again. */
  retryMs: number;
  /** Different codes of one player hurried in an hour. */
  perSource: number;
  /** Hurried rounds in an hour, all players together: each may log the bot in, and Steam
   * limits logons. Beyond it, new players wait for the next round of everyone. */
  rounds: number;
}

/**
 * The sources whose player just gave their codes, within limits: the match of their code is not
 * known yet, or a friend brought it and their report only waits for their first round.
 */
export class NewStarts {
  private tries: { source: string; code: string; at: number }[] = [];
  private rounds: number[] = [];

  constructor(
    private readonly hasMatch: (matchId: string) => Promise<boolean>,
    private readonly limits: NewStartLimits,
    private readonly now: () => number = Date.now,
  ) {}

  async among(codes: StartCode[]): Promise<Set<string>> {
    const now = this.now();
    this.tries = this.tries.filter((t) => now - t.at < HOUR_MS);
    this.rounds = this.rounds.filter((at) => now - at < HOUR_MS);
    const found = new Set<string>();
    if (this.rounds.length >= this.limits.rounds) return found;
    for (const { id, code, fresh } of codes) {
      const tries = this.tries.filter((t) => t.source === id);
      if (tries.length >= this.limits.perSource) continue;
      if (tries.some((t) => t.code === code && now - t.at < this.limits.retryMs)) continue;
      const matchId = matchIdOf(code);
      if (!matchId || (!fresh && (await this.hasMatch(matchId)))) continue;
      found.add(id);
      this.tries.push({ source: id, code, at: now });
    }
    if (found.size > 0) this.rounds.push(now);
    return found;
  }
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

async function collectSource(source: Source, deps: Deps, limits: Limits): Promise<SourceReport> {
  const report: SourceReport = { source: source.id, recorded: 0 };
  const room = limits.maxInFlight - (await deps.store.inFlight(source));
  if (room <= 0) {
    // Nothing is recorded, so the source's last success and last error stay as they are.
    deps.log(`${source.id}: ${limits.maxInFlight} match(es) on their way, next round`);
    return { ...report, full: true, more: true };
  }
  if (source.fresh) {
    const joined = await deps.store.joinKnownMatches(source);
    if (joined > 0) deps.log(`${source.id}: ${joined} match(es) already analysed, report queued`);
  }
  // Its last success and last error stay as they are while its first match is retried.
  if ((await startWaits(source, deps.store)) && !(await collectStart(source, deps, report))) {
    return report;
  }
  const budget = Math.min(limits.maxMatches, room) - report.recorded;
  const { codes, error } = await newCodes(source, deps, budget);
  let unanswered = false;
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
      if (failure instanceof SourceChangedError) throw failure;
      // The known code stays before this match, so the next round retries it.
      unanswered = true;
      report.error = `match ${matchId}: ${String(failure)}`;
      break;
    }
    await deps.sleep(GC_DELAY_MS);
  }
  if (error && !report.error) report.error = error;
  // Stopped at a limit, not by a failure (retried at the normal pace): more of the chain waits.
  if (codes.length === budget && !report.error) report.more = true;
  // The player only hears about their codes: a match Steam did not answer for is not their
  // fault, and leaves the last success and last error as they are.
  if (error || !unanswered) await deps.store.sourceDone(source, error);
  return report;
}

/**
 * Every source, or only those of `only`. The players whose first match waits go last: a code the
 * Game Coordinator never answers costs the round its logons, never another player's matches.
 */
export async function collect(
  deps: Deps,
  limits: Limits,
  only?: ReadonlySet<string>,
): Promise<SourceReport[]> {
  const followed: Source[] = [];
  const starting: Source[] = [];
  for (const source of await deps.store.sources()) {
    if (only && !only.has(source.id)) continue;
    ((await startWaits(source, deps.store)) ? starting : followed).push(source);
  }
  const reports: SourceReport[] = [];
  for (const source of [...followed, ...starting]) {
    try {
      reports.push(await collectSource(source, deps, limits));
    } catch (failure) {
      // One source's trouble is not the others'.
      const error = failure instanceof Error ? failure.message : String(failure);
      reports.push({ source: source.id, recorded: 0, error: `${error}, next round` });
    }
  }
  return reports;
}
