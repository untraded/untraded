// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The bot's Game Coordinator session across rounds. It is opened on the first new match and kept
// only between catch-up rounds (one Steam logon, not one every few minutes). It is dropped at once
// when a request to the Game Coordinator fails or Steam drops it, so the next source logs in
// afresh instead of waiting on a dead session. Steam limits logons: a logon that fails is not tried
// again in the same round, nor before a delay that doubles with each failure in a row (unless
// nothing was sent to Steam: `LogonNotTried`), and a round
// logs in at most `MAX_LOGONS_PER_ROUND` times (a match the Game Coordinator never answers must not
// cost a logon per source).

import type { MatchInfo } from "globaloffensive";
import type { GcSession } from "./collect.js";

export interface HeldSession {
  requestMatch(shareCode: string): Promise<MatchInfo>;
  readonly dead: boolean;
  /** Resolves once it is over: a session may wait a little for an answer it must not miss. */
  close(): void | Promise<void>;
}

/** The logon failed before anything was sent to Steam: there is no reason to leave it alone. */
export class LogonNotTried extends Error {}

export const MAX_LOGONS_PER_ROUND = 2;

const LOGON_DELAY_MS = 5 * 60_000;
const LOGON_DELAY_MAX_MS = 2 * 3_600_000;

/** How long to leave Steam alone after `failures` failed logons in a row: 5 min, 10... up to 2 h. */
export function logonDelayMs(failures: number): number {
  return Math.min(LOGON_DELAY_MS * 2 ** (failures - 1), LOGON_DELAY_MAX_MS);
}

export class BotHolder {
  private session: HeldSession | undefined;
  private logonError: unknown;
  private logons = 0;
  /** Failed logons in a row, over the rounds, and when the next one may be tried. */
  private failures = 0;
  private notBefore = 0;
  private closing: void | Promise<void> = undefined;

  constructor(
    private readonly open: () => Promise<HeldSession>,
    private readonly now: () => number = Date.now,
  ) {}

  /** Whether a live session is there already: using it costs no logon. */
  get isOpen(): boolean {
    return this.session !== undefined && !this.session.dead;
  }

  /** For `Deps.gc`: a live session, logging in when there is none (or it died). */
  async gc(): Promise<GcSession> {
    if (this.session?.dead) this.drop();
    if (!this.session) {
      if (this.logonError !== undefined) throw this.logonError;
      if (this.logons >= MAX_LOGONS_PER_ROUND) {
        throw new Error(`the bot logged in ${this.logons} times this round: next round`);
      }
      const wait = this.notBefore - this.now();
      if (wait > 0) {
        const minutes = Math.ceil(wait / 60_000);
        throw new Error(`the bot's last logon failed: next try in ${minutes} min`);
      }
      // Two logons of one account from one place: Steam drops the first.
      await this.closing;
      this.logons++;
      try {
        this.session = await this.open();
        this.failures = 0;
      } catch (error) {
        this.logonError = error;
        if (!(error instanceof LogonNotTried)) {
          this.failures++;
          this.notBefore = this.now() + logonDelayMs(this.failures);
        }
        throw error;
      }
    }
    const session = this.session;
    return {
      requestMatch: async (shareCode: string) => {
        try {
          return await session.requestMatch(shareCode);
        } catch (error) {
          if (this.session === session) this.drop();
          throw error;
        }
      },
    };
  }

  /** After a round: the session is kept for a catch-up round (`keep`), else closed. */
  endRound(keep: boolean): void {
    this.logonError = undefined;
    this.logons = 0;
    if (!keep) this.drop();
  }

  /** Resolves when the last session dropped is closed: to wait for before leaving the process. */
  async closed(): Promise<void> {
    await this.closing;
  }

  private drop(): void {
    if (this.session) this.closing = this.session.close();
    this.session = undefined;
  }
}
