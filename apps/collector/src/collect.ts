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
//
// Valve does not always have a match's demo when it is asked, soon after the match above all. A
// match without a link is recorded all the same, so the chain goes on, and asked for again later,
// at growing intervals, for 48 hours (`next_demo_ask`, migration 0034). A link the worker found dead
// comes back here the same way.

import { decodeMatchShareCode } from "csgo-sharecode";
import type { MatchInfo } from "globaloffensive";
import {
  type FoundMatch,
  type Joined,
  type Source,
  SourceChangedError,
  type StartCode,
  type Store,
} from "./db.js";
import type { NextCodeResult } from "./share-codes.js";

export const WEB_API_DELAY_MS = 1_500;
export const GC_DELAY_MS = 2_000;
/** Matches asked for again in one round, all players together. */
export const MAX_ASKS_PER_ROUND = 20;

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
  /** Whether it is open already: asking again then costs no logon. */
  gcOpen(): boolean;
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
  /** Steam limits our requests (429): the round stopped at this source. */
  limited?: true;
  error?: string;
}

/** Where the rounds of everyone stand, from one to the next. */
export interface Progress {
  /** Where Steam's limit stopped the last round: the next one starts there, so that the same
   * players are not left out each time. */
  resumeAt?: string | undefined;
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

const MATCH_FIELDS = ["matchid", "matchtime", "watchablematchinfo", "roundstats_legacy"] as const;
const ROUND_FIELDS = ["map", "match_duration", "reservation"] as const;

/**
 * The shape of the Game Coordinator's answer, for the logs: which fields came, never what is in
 * them (they hold the players' accounts). `map` is the demo's link. It tells an answer that came
 * too early (a match just played) from a match Valve has no demo for.
 */
export function answerShape(
  info: MatchInfo,
  ask: number,
  playedAt: Date | undefined,
  now: number = Date.now(),
): string {
  const rounds = info.roundstatsall ?? [];
  const last = rounds.at(-1);
  const has = (value: unknown) => value !== undefined && value !== null && value !== "";
  const fields = [
    ...MATCH_FIELDS.map((name) => [name, has(info[name])] as const),
    ["roundstatsall", rounds.length > 0] as const,
    ...ROUND_FIELDS.map((name) => [`last.${name}`, has(last?.[name])] as const),
  ];
  const names = (present: boolean) =>
    fields.flatMap(([name, is]) => (is === present ? [name] : [])).join(" ") || "none";
  const age = playedAt ? `${((now - playedAt.getTime()) / 3_600_000).toFixed(1)} h` : "unknown";
  return (
    `ask ${ask}, link ${last?.map ? "yes" : "no"}, match age ${age}, ${rounds.length} round(s), ` +
    `present: ${names(true)}, absent: ${names(false)}`
  );
}

const FIRST_STEAM_ID = 76_561_197_960_265_728n;

function accountsOf(info: MatchInfo): number[] {
  return (info.roundstatsall ?? []).flatMap((r) => r.reservation?.account_ids ?? []);
}

/**
 * Whether the player is in the match, by the Game Coordinator's list of its players. A match
 * without that list is taken: Steam accepted the code with the player's own authentication code.
 */
export function playedBy(info: MatchInfo, steamId: string): boolean {
  const accounts = accountsOf(info);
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

/** For a new player whose own code is a match known already, or just collected (no change then). */
async function joinStart(source: Source, store: Store): Promise<Joined> {
  const shareCode = source.knownShareCode;
  if (!shareCode || shareCode === source.refusedShareCode) return "unknown";
  const matchId = matchIdOf(shareCode);
  return matchId === undefined ? "unknown" : store.joinMatch(source, shareCode, matchId, true);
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
    // From the player, not from their chain: an answer that says nothing may be a wrong code.
    if (!info.matchtime && !info.roundstatsall?.length) throw new Error("an empty answer");
    match = { ...foundMatch(shareCode, info), checkPlayer: accountsOf(info).length === 0 };
  } catch (failure) {
    await deps.sleep(GC_DELAY_MS);
    const over = await deps.store.startFailed(source, shareCode);
    deps.log(`${source.id}: first match ${matchId}: ${String(failure)}${over ? ", given up" : ""}`);
    return over;
  }
  if (playedBy(info, source.steamId)) {
    await deps.store.recordMatch(source, match);
    report.recorded++;
    logRecorded(deps, source, "first match", match, info);
  } else {
    await deps.store.refuseStart(source, shareCode);
    deps.log(`${source.id}: the start code is not a match of the player, only what follows it`);
  }
  await deps.sleep(GC_DELAY_MS);
  return true;
}

function logRecorded(
  deps: Deps,
  source: Source,
  what: string,
  match: FoundMatch,
  info: MatchInfo,
): void {
  const outcome = match.url ? "queued" : "has no demo yet";
  deps.log(
    `${source.id}: ${what} ${match.matchId} ${outcome} (${answerShape(info, 1, match.playedAt)})`,
  );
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

/**
 * New share codes after the source's known one, oldest first; at most `max`. A pause follows every
 * request, so there is one between two players too.
 */
async function newCodes(
  source: Source,
  deps: Deps,
  max: number,
): Promise<{ codes: string[]; error?: string; limited?: true }> {
  const codes: string[] = [];
  let known = source.knownShareCode;
  if (!known) return { codes, error: "no known share code: add one to the source" };
  while (codes.length < max) {
    let result: NextCodeResult;
    try {
      result = await deps.nextShareCode({
        steamId: source.steamId,
        authCode: source.authCode,
        knownCode: known,
      });
    } finally {
      await deps.sleep(WEB_API_DELAY_MS);
    }
    if (result.kind === "none") break;
    if (result.kind === "fatal") return { codes, error: `${result.status}: ${result.reason}` };
    if (result.kind === "retry") {
      deps.log(`${source.id}: Steam Web API answered ${result.status}, next round`);
      if (result.status === 429) return { codes, limited: true };
      break;
    }
    codes.push(result.code);
    known = result.code;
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
  // The match of their code may be a friend's, still on its way: they wait for it too.
  if (source.fresh && (await joinStart(source, deps.store)) === "busy") return report;
  const budget = Math.min(limits.maxMatches, room) - report.recorded;
  const { codes, error, limited } = await newCodes(source, deps, budget);
  if (limited) report.limited = true;
  let unanswered = limited === true;
  for (const shareCode of codes) {
    const matchId = decodeMatchShareCode(shareCode).matchId.toString();
    try {
      const joined = await deps.store.joinMatch(source, shareCode, matchId);
      if (joined === "joined") continue; // brought by another followed player
      if (joined === "busy") {
        unanswered = true; // as when Steam does not answer: this match again, next round
        break;
      }
      const session = await deps.gc();
      const info = await session.requestMatch(shareCode);
      const match = foundMatch(shareCode, info);
      await deps.store.recordMatch(source, match);
      report.recorded++;
      logRecorded(deps, source, "match", match, info);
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
 * Asks again for the matches whose demo Valve did not give, when they are due. With `openOnly`,
 * only when the bot is logged in already. Stops at the first request without an answer: the
 * session is then gone. The other matches stay due, and that one goes after them from now on.
 */
async function askAgain(deps: Deps, openOnly: boolean): Promise<void> {
  const { store } = deps;
  if (openOnly && !deps.gcOpen()) return;
  for (const waiting of await store.demosToAsk(MAX_ASKS_PER_ROUND)) {
    let session: GcSession;
    try {
      session = await deps.gc();
    } catch (failure) {
      deps.log(`no bot session to ask again for a demo: ${String(failure)}`);
      return; // not the match's fault: it stays due
    }
    const matchId = matchIdOf(waiting.shareCode);
    let info: MatchInfo;
    let match: FoundMatch;
    try {
      info = await session.requestMatch(waiting.shareCode);
      match = foundMatch(waiting.shareCode, info);
    } catch (failure) {
      await store.demoNotAnswered(waiting);
      deps.log(`match ${matchId}: ask ${waiting.asks + 1}: ${String(failure)}`);
      return;
    }
    let outcome: string;
    if (waiting.checkPlayer && !playedBy(info, waiting.steamId)) {
      await store.refuseDemo(waiting);
      outcome = "not a match of the player";
    } else {
      outcome = await store.demoAnswered(waiting, match);
    }
    const shape = answerShape(info, waiting.asks + 1, match.playedAt ?? waiting.playedAt);
    deps.log(`match ${matchId} asked again: ${outcome} (${shape})`);
    await deps.sleep(GC_DELAY_MS);
  }
}

/**
 * Every source, or only those of `only`. The players whose first match waits go last: a code the
 * Game Coordinator never answers costs the round its logons, never another player's matches. Then
 * the matches whose demo is still awaited, in the same bot session.
 *
 * A 429 of the Steam Web API stops the round: its limit is on our key, not on a player.
 */
export async function collect(
  deps: Deps,
  limits: Limits,
  only?: ReadonlySet<string>,
  progress: Progress = {},
): Promise<SourceReport[]> {
  // First, and whatever happens next: no share code is kept for a player who withdrew.
  try {
    const over = await deps.store.settleDemos();
    if (over > 0) deps.log(`${over} match(es) given up: no demo`);
  } catch (failure) {
    deps.log(`settling the demos asked for failed: ${String(failure)}`);
  }
  let followed: Source[] = [];
  const starting: Source[] = [];
  for (const source of await deps.store.sources()) {
    if (only && !only.has(source.id)) continue;
    ((await startWaits(source, deps.store)) ? starting : followed).push(source);
  }
  if (!only) {
    const from = followed.findIndex((source) => source.id === progress.resumeAt);
    if (from > 0) followed = [...followed.slice(from), ...followed.slice(0, from)];
    progress.resumeAt = undefined;
  }
  const queue = [...followed, ...starting];
  const reports: SourceReport[] = [];
  let limited = false;
  for (const [i, source] of queue.entries()) {
    try {
      const report = await collectSource(source, deps, limits);
      reports.push(report);
      if (report.limited) {
        limited = true;
        // The next one if this one was the first: nobody holds the others back.
        if (!only) progress.resumeAt = (i === 0 ? (queue[1] ?? source) : source).id;
        break;
      }
    } catch (failure) {
      // One source's trouble is not the others'.
      const error = failure instanceof Error ? failure.message : String(failure);
      reports.push({ source: source.id, recorded: 0, error: `${error}, next round` });
    }
  }
  try {
    await askAgain(deps, only !== undefined || limited);
  } catch (failure) {
    deps.log(`asking again for the demos failed: ${String(failure)}`);
  }
  return reports;
}
