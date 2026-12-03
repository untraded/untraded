// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The bot's Game Coordinator session across rounds. It is opened on the first new match and kept
// only between catch-up rounds (one Steam logon, not one every few minutes). It is dropped at once
// when a request to the Game Coordinator fails or Steam drops it, so the next source logs in
// afresh instead of waiting on a dead session. A logon that fails is not tried again in the same
// round (Steam limits logons).

import type { MatchInfo } from "globaloffensive";
import type { GcSession } from "./collect.js";

export interface HeldSession {
  requestMatch(shareCode: string): Promise<MatchInfo>;
  readonly dead: boolean;
  close(): void;
}

export class BotHolder {
  private session: HeldSession | undefined;
  private logonError: unknown;

  constructor(private readonly open: () => Promise<HeldSession>) {}

  /** For `Deps.gc`: a live session, logging in when there is none (or it died). */
  async gc(): Promise<GcSession> {
    if (this.session?.dead) this.drop();
    if (!this.session) {
      if (this.logonError !== undefined) throw this.logonError;
      try {
        this.session = await this.open();
      } catch (error) {
        this.logonError = error;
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
    if (!keep) this.drop();
  }

  private drop(): void {
    this.session?.close();
    this.session = undefined;
  }
}
