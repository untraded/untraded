// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The bot's refresh token: which one to log on with, its renewal, and its keeping.
//
// Steam's refresh tokens expire (after about 200 days), and logging in again takes someone with a
// Steam Guard code. Steam can renew one instead; the former is then refused, even before its
// expiry. So a renewed token that is lost loses the bot: it is written at once, kept in memory
// until it is, and the most recently issued token always wins over the others.
//
// Tokens are JWTs. Their dates are read without checking the signature: they are our own secrets,
// and Steam is the judge. Nothing of them but the expiry date ever goes to a log or an error.

import { createHash } from "node:crypto";
import { LogonNotTried } from "./bot-holder.js";
import type { BotCredentials, BotSession } from "./gc.js";
import {
  errorCode,
  historyPath,
  loadHistory,
  loadState,
  removeStale,
  replaceFile,
  saveState,
  Unreadable,
} from "./state.js";

const DAY_MS = 24 * 3_600_000;
/**
 * A renewal is asked for from this long before the expiry, once a day at most. Steam alone decides
 * when it grants one, and neither steam-user nor its documentation says when: this leaves a month of
 * tries before the warning. Not earlier: each renewal is a moment when a crash can lose the bot.
 */
export const RENEW_BEFORE_MS = 60 * DAY_MS;
/** The operator is warned, once a day, from this long before the expiry. */
export const WARN_BEFORE_MS = 30 * DAY_MS;
const SAVE_TRIES = 3;
const SAVE_RETRY_MS = 1000;

const HOW_TO_LOG_IN =
  "log the bot in again (the `login` command), or set BOT_REFRESH_TOKEN to a newer token";

/** Steam's answers to a logon whose token it does not accept (EResult). */
const TOKEN_REFUSED: Record<number, string> = {
  5: "InvalidPassword",
  15: "AccessDenied",
  26: "Revoked",
  27: "Expired",
};

/** Steam does not accept the token the bot logged on with. */
export class TokenRefused extends Error {}

/** The refusal of a token, when that is what a failed logon says. */
export function tokenRefused(error: unknown): TokenRefused | undefined {
  const reason = TOKEN_REFUSED[(error as { eresult?: number } | null)?.eresult ?? 0];
  return reason === undefined ? undefined : new TokenRefused(reason);
}

export interface TokenClaims {
  /** The SteamID64 the token belongs to. */
  account: string;
  issuedAtMs: number | undefined;
  expiresAtMs: number | undefined;
}

/**
 * What a token says of itself, or undefined when it cannot be used. steam-user checks the same
 * things, but by throwing where nothing can catch it: such a token would stop the collector.
 */
export function readToken(token: string): TokenClaims | undefined {
  const parts = token.split(".");
  if (parts.length !== 3) return undefined;
  let claims: Record<string, unknown> | null;
  try {
    claims = JSON.parse(Buffer.from(parts[1] ?? "", "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
  const { sub, iss, aud, iat, exp } = claims ?? {};
  if (typeof sub !== "string" || !/^\d{17}$/.test(sub)) return undefined;
  if (iss !== "steam" || !Array.isArray(aud) || !aud.includes("client")) return undefined;
  return { account: sub, issuedAtMs: dateMs(iat), expiresAtMs: dateMs(exp) };
}

/** A JWT's date (seconds) in milliseconds, or undefined when it is not one. */
function dateMs(seconds: unknown): number | undefined {
  if (typeof seconds !== "number" || Number.isNaN(new Date(seconds * 1000).getTime())) {
    return undefined;
  }
  return seconds * 1000;
}

const day = (ms: number | undefined) =>
  ms === undefined ? "an unknown date" : new Date(ms).toISOString().slice(0, 10);

const dateOf = (iso: string | undefined) => {
  const ms = Date.parse(iso ?? "");
  return Number.isNaN(ms) ? undefined : ms;
};

const fingerprint = (token: string) => createHash("sha256").update(token).digest("hex");

/**
 * The token to log on with: of those that can be read and have not expired, the last one issued.
 * In doubt (same date, or none), the first given wins.
 */
export function latestToken(tokens: (string | undefined)[], nowMs: number): string | undefined {
  let best: { token: string; claims: TokenClaims } | undefined;
  for (const token of tokens) {
    const claims = token ? readToken(token) : undefined;
    if (!token || !claims || (claims.expiresAtMs ?? Infinity) <= nowMs) continue;
    if (!best || (claims.issuedAtMs ?? 0) > (best.claims.issuedAtMs ?? Infinity)) {
      best = { token, claims };
    }
  }
  return best?.token;
}

export interface BotTokensOptions {
  /** The state file. */
  path: string;
  /** BOT_REFRESH_TOKEN. */
  fromEnv: string | undefined;
  log?: (message: string) => void;
  warn?: (message: string) => void;
  now?: () => number;
  save?: typeof saveState;
  saveHistory?: typeof replaceFile;
  sleep?: (ms: number) => Promise<void>;
}

export class BotTokens {
  /** Received from Steam and not written yet: only this process has it. */
  private unsaved: string | undefined;
  /** The kept token when Steam was last asked for a new one: what that one may be written over. */
  private replaces: { kept: string | undefined } | undefined;
  /** Those Steam refused (their fingerprints), and when: another one is tried first. */
  private readonly refused = new Map<string, number>();
  private askedAt: number | undefined;
  private historyLoaded = false;
  /** The renewals and the writes under way. */
  private work: Promise<void> = Promise.resolve();
  private announced: string | undefined;
  /** When each warning was last given: once a day is enough. */
  private readonly warned = new Map<string, number>();

  private readonly path: string;
  private readonly fromEnv: string | undefined;
  private readonly log: (message: string) => void;
  private readonly warn: (message: string) => void;
  private readonly now: () => number;
  private readonly save: typeof saveState;
  private readonly saveHistory: typeof replaceFile;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(options: BotTokensOptions) {
    this.path = options.path;
    this.fromEnv = options.fromEnv?.trim() || undefined;
    this.log = options.log ?? ((message) => console.log(message));
    this.warn = options.warn ?? ((message) => console.error(message));
    this.now = options.now ?? Date.now;
    this.save = options.save ?? saveState;
    this.saveHistory = options.saveHistory ?? replaceFile;
    this.sleep = options.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  }

  /**
   * The token to log on with, or why there is none. The file is read each time: `login` may have
   * just written it from another process.
   */
  async current(): Promise<{ token: string } | { token: undefined; problem: string }> {
    await this.recall();
    await this.flush();
    let kept: string | undefined;
    let damaged = "";
    try {
      kept = (await loadState(this.path)).botRefreshToken;
    } catch (error) {
      damaged = (error as Error).message;
      this.warnDaily(`THE BOT'S KEPT REFRESH TOKEN CANNOT BE READ: ${damaged}`);
    }
    const all = [this.unsaved, kept, this.fromEnv];
    const usable = all.filter((one) => one !== undefined && latestToken([one], this.now()));
    // When Steam refused them all, each in turn: a refusal may have been a passing one.
    const token =
      latestToken(
        usable.filter((one) => !this.refusedAt(one)),
        this.now(),
      ) ?? usable.sort((a, b) => (this.refusedAt(a) ?? 0) - (this.refusedAt(b) ?? 0))[0];
    if (kept && !readToken(kept)) {
      this.warnDaily(`the refresh token in ${this.path} is not one of Steam's client: ignored`);
    }
    const env = this.fromEnv ? readToken(this.fromEnv) : undefined;
    if (this.fromEnv && !env) {
      this.warnDaily("BOT_REFRESH_TOKEN is not a refresh token of Steam's client: ignored");
    }
    if (token) {
      const other = token === this.fromEnv ? kept : this.fromEnv;
      const account = other && readToken(other)?.account;
      if (account && account !== readToken(token)?.account) {
        this.warnDaily(
          token === this.fromEnv
            ? "BOT_REFRESH_TOKEN is used: it is for another account than the kept token"
            : "BOT_REFRESH_TOKEN is not used: it is for another account than the kept token, and " +
                "was issued earlier or no longer works. To change accounts, log in as the other one",
        );
      }
      return { token };
    }
    const expiries = all
      .map((one) => (one ? readToken(one)?.expiresAtMs : undefined))
      .filter((ms) => ms !== undefined);
    const why = expiries.length
      ? `the bot's refresh token expired on ${day(Math.max(...expiries))}`
      : damaged || "the bot has no usable refresh token";
    return { token: undefined, problem: `${why}: ${HOW_TO_LOG_IN}` };
  }

  /**
   * Notes that Steam refused a token; returns whether there is another one to try, at the next
   * logon. The most recent is not always the good one: it may have been revoked. Written too: a
   * collector that runs once and stops would otherwise try the refused one for ever.
   */
  async refuse(token: string): Promise<boolean> {
    this.refused.set(fingerprint(token), this.now());
    await this.writeHistory().catch(() => undefined); // this process remembers it
    const next = (await this.current()).token;
    return next !== undefined && this.refusedAt(next) === undefined;
  }

  /**
   * Notes that Steam accepted a token. The refusals older than a day lapse with it, and not by
   * themselves: a collector run once a day would else try a dead token first each time.
   */
  private async accept(token: string): Promise<void> {
    const before = this.refused.size;
    this.refused.delete(fingerprint(token));
    for (const [one, at] of this.refused) {
      if (Math.abs(this.now() - at) >= DAY_MS) this.refused.delete(one);
    }
    if (this.refused.size < before) await this.writeHistory().catch(() => undefined);
  }

  private refusedAt(token: string | undefined): number | undefined {
    return token === undefined ? undefined : this.refused.get(fingerprint(token));
  }

  /** Once, at the start: what Steam answered before. Only this process writes it from then on. */
  private async recall(): Promise<void> {
    if (this.historyLoaded) return;
    this.historyLoaded = true;
    const history = await loadHistory(historyPath(this.path));
    this.askedAt = dateOf(history.renewalAskedAt);
    for (const [one, date] of Object.entries(history.refused ?? {})) {
      this.refused.set(one, dateOf(date) ?? 0);
    }
    await removeStale(this.path);
    await removeStale(historyPath(this.path));
  }

  private async writeHistory(): Promise<void> {
    const iso = (ms: number) => new Date(ms).toISOString();
    await this.saveHistory(historyPath(this.path), {
      ...(this.askedAt === undefined ? {} : { renewalAskedAt: iso(this.askedAt) }),
      refused: Object.fromEntries([...this.refused].map(([one, at]) => [one, iso(at)])),
    });
  }

  /**
   * At each round: says once when the token expires, then warns daily near the end. It cannot know
   * of a token revoked at Steam before a logon is refused.
   */
  async check(hasPassword = false): Promise<void> {
    const found = await this.current();
    if (found.token === undefined) {
      this.warnDaily(
        hasPassword
          ? `the bot will try BOT_PASSWORD, which Steam Guard may stop: ${found.problem}`
          : `NO PREMIER MATCH CAN BE COLLECTED: ${found.problem}`,
      );
      return;
    }
    const expiresAtMs = readToken(found.token)?.expiresAtMs;
    if (this.announced !== day(expiresAtMs)) {
      this.announced = day(expiresAtMs);
      this.log(`the bot's refresh token expires on ${this.announced}`);
    }
    if (expiresAtMs !== undefined && expiresAtMs - this.now() < WARN_BEFORE_MS) {
      this.warnDaily(
        `THE BOT'S REFRESH TOKEN EXPIRES ON ${day(expiresAtMs)} and Steam has not renewed it yet. ` +
          `Before that day, ${HOW_TO_LOG_IN}`,
      );
    }
  }

  /**
   * Keeps a token Steam just gave. Never rejects: a token that cannot be written stays in memory,
   * is used by the next logons, and is written again at each of them and at each round. Returns
   * whether it is on the disk.
   */
  keep(token: string): Promise<boolean> {
    return this.track(this.write(token));
  }

  private async write(token: string): Promise<boolean> {
    const claims = readToken(token);
    if (!claims) {
      this.warn("STEAM GAVE THE BOT A REFRESH TOKEN THE COLLECTOR CANNOT READ: not kept");
      return false;
    }
    this.unsaved = token;
    for (let tries = 1; !(await this.flush(tries === SAVE_TRIES)); tries++) {
      if (tries === SAVE_TRIES) return false;
      await this.sleep(SAVE_RETRY_MS);
    }
    return true;
  }

  /** Whether Steam gave a token that only this process has: stopping it would lose it. */
  get atRisk(): boolean {
    return this.unsaved !== undefined;
  }

  /** Resolves when no renewal or write is under way, after a last try at what is not written. */
  async settled(): Promise<void> {
    await this.work;
    await this.flush();
  }

  private track<T>(work: Promise<T>): Promise<T> {
    this.work = Promise.allSettled([this.work, work]).then(() => undefined);
    return work;
  }

  /**
   * Steam accepted `token`: asks for a new one when it is near its expiry, then notes the logon.
   * In this order: once noted, the old refusals lapse, and a dead token of another account would
   * pass for a good one, which a renewal must not replace. In one piece of work, for `settled`: a
   * stop must find the session at its holder's right after, to wait for a late answer. Never
   * rejects.
   */
  renew(token: string, session: Pick<BotSession, "renewToken">): Promise<void> {
    return this.track(this.ask(token, session).then(() => this.accept(token)));
  }

  private async ask(token: string, session: Pick<BotSession, "renewToken">): Promise<void> {
    const expiresAtMs = readToken(token)?.expiresAtMs;
    if (expiresAtMs === undefined || expiresAtMs - this.now() >= RENEW_BEFORE_MS) return;
    let kept: string | undefined;
    try {
      kept = (await loadState(this.path)).botRefreshToken;
    } catch (error) {
      // A damaged file holds nothing to spare. This one might: another account's good token.
      if (error instanceof Unreadable) {
        this.warnDaily(
          `THE BOT'S REFRESH TOKEN IS NOT RENEWED: ${error.message}, and the new one would be ` +
            "written over it. Repair the file or the directory",
        );
        return;
      }
    }
    if (this.isAnothers(kept, token)) {
      this.warnDaily(
        "the token in use is not renewed: its new token would replace the kept one, which is for " +
          "another account and still works. Run `login` with the account to go on with",
      );
      return;
    }
    if (!(await this.mayAsk())) return;
    this.replaces = { kept };
    try {
      if (!(await session.renewToken())) {
        this.log(
          `Steam did not renew the bot's refresh token yet (it expires on ${day(expiresAtMs)})`,
        );
      }
    } catch (error) {
      this.warn(
        `the bot's refresh token could not be renewed: ${(error as Error).message}. ` +
          "Next try in a day",
      );
    }
  }

  /** Whether the `kept` token still works, as far as we know, and is another account's. */
  private isAnothers(kept: string | undefined, token: string): boolean {
    return (
      kept !== undefined &&
      latestToken([kept], this.now()) !== undefined &&
      this.refusedAt(kept) === undefined &&
      readToken(kept)?.account !== readToken(token)?.account
    );
  }

  /**
   * Whether no renewal was asked for in the last day, and notes this one. The date is written first,
   * in the state's directory: it holds through a restart, and a disk that refuses it would refuse
   * the new token too, when the former one is dead.
   */
  private async mayAsk(): Promise<boolean> {
    const last = this.askedAt;
    const nowMs = this.now();
    // A date in the future comes from a clock set back: ignored.
    if (last !== undefined && nowMs >= last && nowMs - last < DAY_MS) return false;
    this.askedAt = nowMs;
    try {
      await this.writeHistory();
      return true;
    } catch (error) {
      this.askedAt = last;
      this.warnDaily(
        `THE BOT'S REFRESH TOKEN IS NOT RENEWED: nothing can be written beside ${this.path} ` +
          `(${errorCode(error)}), and a new token would be lost. Make room or repair the directory`,
      );
      return false;
    }
  }

  /** Writes the token not written yet, if any; returns whether none is left. */
  private async flush(loud = true): Promise<boolean> {
    const token = this.unsaved;
    if (token === undefined) return true;
    try {
      const kept = await loadState(this.path).then(
        (state) => state.botRefreshToken,
        () => undefined,
      );
      // `login`, in another process, may have written a later one meanwhile.
      const later = kept !== undefined && latestToken([token, kept], this.now()) === kept;
      // Seen before Steam was asked, and found replaceable then: nothing said since may spare it.
      const seen = this.replaces !== undefined && kept === this.replaces.kept;
      if (this.replaces !== undefined && !seen && this.isAnothers(kept, token)) {
        // Whichever was issued last: a renewal does not undo the operator's choice.
        this.log("the bot was logged in with another account meanwhile: that one is kept");
      } else if (seen || !later || this.refusedAt(kept) !== undefined) {
        await this.save(this.path, { botRefreshToken: token });
        this.announced = day(readToken(token)?.expiresAtMs);
        this.log(`new refresh token of the bot kept: it expires on ${this.announced}`);
      }
    } catch (error) {
      if (loud) {
        this.warn(
          `THE BOT'S NEW REFRESH TOKEN IS NOT SAVED (${errorCode(error)}, ${this.path}): ` +
            "stopping or restarting the collector now would lose it, and Steam may refuse the " +
            "former one. Make room or repair the directory: the collector tries again each round",
        );
      }
      return false;
    }
    if (this.unsaved === token) this.unsaved = undefined;
    return true;
  }

  private warnDaily(message: string): void {
    const last = this.warned.get(message);
    if (last !== undefined && this.now() - last < DAY_MS) return;
    this.warned.set(message, this.now());
    this.warn(message);
  }
}

type Account = Pick<BotCredentials, "accountName" | "password">;
type Open = (
  credentials: BotCredentials,
  onRefreshToken: (token: string) => Promise<unknown>,
) => Promise<BotSession>;

/** The service's logon: with the token, renewed when it is near its expiry. */
export async function openForService(
  tokens: BotTokens,
  account: Account,
  open: Open,
): Promise<BotSession> {
  const found = await tokens.current();
  // Without a token, a password may do for an account without Steam Guard.
  if (found.token === undefined && !account.password) throw new LogonNotTried(found.problem);
  let session: BotSession;
  try {
    session = await open(
      { ...account, refreshToken: found.token, interactive: false },
      (token: string) => tokens.keep(token),
    );
  } catch (error) {
    if (!found.token || !(error instanceof TokenRefused)) throw error;
    const next = (await tokens.refuse(found.token))
      ? "the next logon tries the other one (kept or BOT_REFRESH_TOKEN)"
      : HOW_TO_LOG_IN;
    throw new Error(
      `Steam refused the bot's refresh token (${error.message}), replaced or revoked: ${next}`,
    );
  }
  if (found.token) await tokens.renew(found.token, session);
  return session;
}

/**
 * `login`: always with the password, never with a token there already, so that it does replace it.
 * Throws unless the new token is on the disk.
 */
export async function logInByHand(tokens: BotTokens, account: Account, open: Open): Promise<void> {
  if (!account.password) throw new Error("missing BOT_PASSWORD: login needs it");
  let kept = false;
  const session = await open(
    { ...account, refreshToken: undefined, interactive: true },
    async (token) => {
      kept = await tokens.keep(token);
    },
  );
  await session.close();
  if (!kept) throw new Error("logged in, but the refresh token is not kept: run login again");
}
