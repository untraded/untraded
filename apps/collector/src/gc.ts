// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only

import { createInterface } from "node:readline/promises";
import { decodeMatchShareCode } from "csgo-sharecode";
import GlobalOffensive, { type MatchInfo } from "globaloffensive";
import SteamUser from "steam-user";
import { tokenRefused } from "./bot-token.js";
import { answersMatch } from "./collect.js";

const CS2_APP_ID = 730;
const GC_CONNECT_TIMEOUT_MS = 60_000;
const MATCH_REQUEST_TIMEOUT_MS = 30_000;
const RENEWAL_TIMEOUT_MS = 30_000;
/** How long a session being closed waits for the answer: steam-user forgets the request then. */
const RENEWAL_LINGER_MS = 120_000;

export interface BotCredentials {
  refreshToken?: string | undefined;
  accountName: string;
  password: string;
  /** Asks for a Steam Guard code on the terminal (`login`); a service fails instead. */
  interactive: boolean;
}

export interface BotSession {
  /** Asks the Game Coordinator for the full info of one match. */
  requestMatch(shareCode: string): Promise<MatchInfo>;
  /** Steam or the Game Coordinator dropped it (or it was closed): log in again instead. */
  readonly dead: boolean;
  /**
   * Asks Steam to renew the token the session logged on with; returns whether it did. The new
   * token goes to `onRefreshToken` and the former one is refused from then on. Rejects with a
   * message that is safe to log. An answer that comes later still goes to `onRefreshToken`.
   */
  renewToken(): Promise<boolean>;
  /** Resolves once it is logged off: at once, or after the answer to a renewal, 2 min at most. */
  close(): Promise<void>;
}

/** Steam's clients, replaced in the tests. */
export interface SteamClients {
  user(): SteamUser;
  gc(user: SteamUser): GlobalOffensive;
}

const STEAM: SteamClients = {
  user: () => new SteamUser({ autoRelogin: false }),
  gc: (user) => new GlobalOffensive(user),
};

/**
 * The part of steam-user that sends a renewal over the bot's connection. It is internal, and used
 * on purpose instead of the `renewRefreshTokens` option: with the option, a refusal by Steam rejects
 * a promise of the library that nobody can catch, which stops the process, and a restarted
 * collector would log on and stop again, in a loop. The version of steam-user is pinned, and
 * test/gc.test.ts runs the real one.
 */
interface RenewingUser {
  _getLoginSession?(): { refreshToken: string; renewRefreshToken(): Promise<boolean> };
  /** What the library logs on to the web with, again and again until it works. */
  _logOnDetails?: { access_token?: string } | null;
}

/** Resolves when `promise` is settled, either way, or after `ms`. */
function settled(promise: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    promise.then(done, done);
  });
}

/** Rejects after `ms`, except while `paused()` is true (the deadline is pushed back meanwhile). */
function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  what: string,
  paused: () => boolean = () => false,
): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      const check = () => {
        if (paused()) setTimeout(check, ms).unref();
        else reject(new Error(`timeout after ${ms} ms: ${what}`));
      };
      setTimeout(check, ms).unref();
    }),
  ]);
}

async function askSteamGuardCode(domain: string | null, lastCodeWrong: boolean): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const where = domain ? `e-mail (${domain})` : "mobile authenticator";
  const prefix = lastCodeWrong ? "Wrong code. " : "";
  const code = await rl.question(`${prefix}Steam Guard code from ${where}: `);
  rl.close();
  return code.trim();
}

/**
 * Logs the bot in, launches CS2 and waits for a Game Coordinator session.
 * `onRefreshToken` receives the token to persist, so later runs need no password or Steam Guard
 * code. It must not reject, and the session (or the failure) waits for it: the caller may stop the
 * process as soon as it has its answer.
 */
export async function openBotSession(
  credentials: BotCredentials,
  onRefreshToken: (token: string) => Promise<unknown>,
  steam: SteamClients = STEAM,
): Promise<BotSession> {
  const user = steam.user();
  const csgo = steam.gc(user);
  // Kept for the session's life (it may outlive a round, between catch-up rounds): a drop marks
  // it dead, and a later `error` event always has a listener on both emitters (else Node would
  // crash). The Game Coordinator's emitter has one from the start: it may fail while connecting.
  let dead = false;
  const markDead = () => {
    dead = true;
  };
  csgo.on("error", markDead);

  // Time spent typing the Steam Guard code must not count against the logon timeout.
  let waitingForCode = false;
  let refused: ((error: Error) => void) | undefined;
  user.on("steamGuard", (domain, callback, lastCodeWrong) => {
    if (!credentials.interactive) {
      refused?.(new Error("Steam Guard code needed: run `untraded-collector login` once"));
      return;
    }
    waitingForCode = true;
    void askSteamGuardCode(domain, lastCodeWrong).then((code) => {
      waitingForCode = false;
      callback(code);
    });
  });
  let keeping: Promise<unknown> = Promise.resolve();
  user.on("refreshToken", (token) => {
    keeping = onRefreshToken(token);
  });

  const loggedOn = new Promise<void>((resolve, reject) => {
    refused = reject;
    user.once("loggedOn", () => resolve());
    user.once("error", reject);
  });
  user.logOn(
    credentials.refreshToken
      ? { refreshToken: credentials.refreshToken }
      : { accountName: credentials.accountName, password: credentials.password },
  );
  try {
    try {
      await withTimeout(loggedOn, GC_CONNECT_TIMEOUT_MS, "Steam logon", () => waitingForCode);
    } catch (error) {
      // Only here: later on, the same codes are about something else than the token.
      throw (credentials.refreshToken && tokenRefused(error)) || error;
    }

    // Idempotent: grants the free CS2 license if the bot does not own it yet.
    await user.requestFreeLicense([CS2_APP_ID]);

    const connected = new Promise<void>((resolve) => csgo.once("connectedToGC", resolve));
    user.gamesPlayed([CS2_APP_ID]);
    await withTimeout(connected, GC_CONNECT_TIMEOUT_MS, "Game Coordinator session");
  } catch (error) {
    user.logOff();
    await keeping;
    throw error;
  }

  user.on("error", markDead);
  user.on("disconnected", markDead);
  csgo.on("disconnectedFromGC", markDead);
  const dropped = new Promise<void>((resolve) => {
    user.once("error", () => resolve());
    user.once("disconnected", () => resolve());
  });
  /** A renewal whose answer, or the writing of its token, is awaited. */
  let renewal: Promise<void> | undefined;
  await keeping;

  return {
    get dead() {
      return dead;
    },
    async requestMatch(shareCode: string): Promise<MatchInfo> {
      const wanted = decodeMatchShareCode(shareCode).matchId.toString();
      let listener: ((matches: MatchInfo[]) => void) | undefined;
      const response = new Promise<MatchInfo>((resolve) => {
        listener = (matches) => {
          const match = matches[0];
          if (!match) {
            // An answer that says nothing (node-globaloffensive issue #121): not a failure of the
            // session. It has no link, so the match is asked for again later.
            resolve({});
          } else if (answersMatch(match, wanted)) {
            resolve(match);
          }
          // Else the late answer to an earlier request that timed out: not this match's.
        };
        csgo.on("matchList", listener);
      });
      csgo.requestGame(shareCode);
      try {
        return await withTimeout(response, MATCH_REQUEST_TIMEOUT_MS, `match info for ${wanted}`);
      } finally {
        // Also after a timeout: a listener left behind would take the next request's answer.
        if (listener) csgo.removeListener("matchList", listener);
      }
    },
    async renewToken(): Promise<boolean> {
      const client = user as unknown as RenewingUser;
      const login = client._getLoginSession?.();
      const former = credentials.refreshToken;
      if (!former || typeof login?.renewRefreshToken !== "function") {
        throw new Error("this version of steam-user cannot renew it");
      }
      let answered = false;
      try {
        login.refreshToken = former;
        const answer = login.renewRefreshToken().finally(() => {
          answered = true;
        });
        const kept = answer.then(async (renewed) => {
          if (!renewed) return;
          const fresh = login.refreshToken;
          // As the library does after its own renewals: Steam refuses the former one now.
          const details = client._logOnDetails;
          if (details?.access_token === former) details.access_token = fresh;
          await onRefreshToken(fresh);
        });
        // The former token may be dead as soon as the request is sent: the answer is worth a wait.
        renewal = settled(
          Promise.race([kept, dropped.then(() => (answered ? kept : undefined))]),
          RENEWAL_LINGER_MS,
        );
        const silence = dropped.then(() => Promise.reject(new Error("connection lost")));
        const renewed = await withTimeout(
          Promise.race([answer, silence]),
          RENEWAL_TIMEOUT_MS,
          "token renewal",
        );
        await kept;
        return renewed;
      } catch (error) {
        // Not the library's message: one about a malformed answer could quote it.
        const eresult = (error as { eresult?: unknown } | null)?.eresult;
        if (typeof eresult === "number") {
          throw new Error(`Steam answered ${SteamUser.EResult[eresult] ?? eresult}`);
        }
        throw new Error(
          answered
            ? "no usable answer from Steam"
            : "no answer from Steam, which may have renewed it all the same: the former token " +
                "may no longer work",
        );
      }
    },
    async close(): Promise<void> {
      dead = true;
      user.gamesPlayed([]);
      if (renewal) await renewal;
      user.logOff();
    },
  };
}
