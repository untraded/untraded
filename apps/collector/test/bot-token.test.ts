// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LogonNotTried } from "../src/bot-holder.js";
import {
  BotTokens,
  latestToken,
  logInByHand,
  openForService,
  readToken,
  TokenRefused,
  tokenRefused,
} from "../src/bot-token.js";
import type { BotCredentials, BotSession } from "../src/gc.js";
import { historyPath, loadHistory, loadState, replaceFile, saveState } from "../src/state.js";
import { BOT, DAY_MS, fakeToken, OTHER_BOT, TODAY } from "./fake-token.js";

// Restarts are simulated on real files, up to a hundred operations a test: 0.1 s, but more than the
// default 5 s on a machine whose disk and processor are busy.
vi.setConfig({ testTimeout: 30_000 });

let directory: string;
let path: string;
let now: number;
let logs: string[];
let warnings: string[];
/** Writes fail while it is set. */
let disk: { full: boolean; tokens: number };

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "collector-token-"));
  path = join(directory, ".state.json");
  now = TODAY;
  logs = [];
  warnings = [];
  disk = { full: false, tokens: 0 };
});
afterEach(() => rm(directory, { recursive: true, force: true }));

const checkDisk = () => {
  if (disk.full) throw Object.assign(new Error("no space left"), { code: "ENOSPC" });
};

const tokens = (fromEnv?: string) =>
  new BotTokens({
    path,
    fromEnv,
    log: (message) => logs.push(message),
    warn: (message) => warnings.push(message),
    now: () => now,
    save: async (...args) => {
      disk.tokens++;
      checkDisk();
      await saveState(...args);
    },
    saveHistory: async (...args) => {
      checkDisk();
      await replaceFile(...args);
    },
    sleep: async () => undefined,
  });

const keepInFile = (token: string) => saveState(path, { botRefreshToken: token });
const inFile = async () => (await loadState(path)).botRefreshToken;

/** A fake Steam: each logon takes the next answer, and a renewal gives `renewed`. */
function steam({
  renewed,
  fails,
  refuses = [],
  onRenew,
}: {
  renewed?: string | Error;
  fails?: Error;
  refuses?: string[];
  onRenew?: () => void;
} = {}) {
  const logons: BotCredentials[] = [];
  let renewals = 0;
  const open = async (
    credentials: BotCredentials,
    onRefreshToken: (token: string) => Promise<unknown>,
  ): Promise<BotSession> => {
    logons.push(credentials);
    if (fails) throw fails;
    if (refuses.includes(credentials.refreshToken ?? "")) throw new TokenRefused("Revoked");
    return {
      dead: false,
      requestMatch: async () => ({}),
      close: async () => undefined,
      renewToken: async () => {
        renewals++;
        onRenew?.();
        if (renewed instanceof Error) throw renewed;
        if (renewed) await onRefreshToken(renewed);
        return renewed !== undefined;
      },
    };
  };
  return { open, logons, renewals: () => renewals };
}

const account = { accountName: "bot", password: "" };

describe("readToken", () => {
  it("reads whose token it is and its dates", () => {
    expect(readToken(fakeToken(-10, 190))).toEqual({
      account: BOT,
      issuedAtMs: TODAY - 10 * DAY_MS,
      expiresAtMs: TODAY + 190 * DAY_MS,
    });
  });

  it("refuses what steam-user would throw at, and dates that are not", () => {
    for (const wrong of [
      "",
      "not a token",
      "a.b.c",
      `x.${Buffer.from("null").toString("base64url")}.y`,
      fakeToken(0, 200, { iss: "r:0001" }),
      fakeToken(0, 200, { aud: ["web"] }),
      fakeToken(0, 200, { aud: undefined }),
      fakeToken(0, 200, { sub: "someone" }),
    ]) {
      expect(readToken(wrong), wrong).toBeUndefined();
    }
    expect(readToken(fakeToken(0, 0, { exp: 1e300, iat: "now" }))).toEqual({
      account: BOT,
      issuedAtMs: undefined,
      expiresAtMs: undefined,
    });
  });
});

describe("tokenRefused", () => {
  it("knows Steam's refusals of a token from its other answers", () => {
    const answer = (eresult: number) => tokenRefused(Object.assign(new Error("x"), { eresult }));
    expect([5, 15, 26, 27].map((code) => answer(code)?.message)).toEqual([
      "InvalidPassword",
      "AccessDenied",
      "Revoked",
      "Expired",
    ]);
    expect(answer(20)).toBeUndefined();
    expect(tokenRefused(new Error("timeout"))).toBeUndefined();
    expect(tokenRefused(undefined)).toBeUndefined();
  });
});

describe("latestToken", () => {
  const old = fakeToken(-150, 50);
  const recent = fakeToken(-1, 199);

  it("takes the last one issued, whichever side it is on", () => {
    expect(latestToken([recent, old], TODAY)).toBe(recent); // kept: renewed from the other
    expect(latestToken([old, recent], TODAY)).toBe(recent); // the environment's: typed since
    const other = fakeToken(-1, 199, { sub: OTHER_BOT });
    expect(latestToken([old, other], TODAY)).toBe(other);
  });

  it("takes the first one when nothing tells them apart", () => {
    const twin = fakeToken(-1, 180);
    expect(latestToken([recent, twin], TODAY)).toBe(recent);
    const undated = fakeToken(0, 100, { iat: undefined });
    expect(latestToken([undated, recent], TODAY)).toBe(undated);
    expect(latestToken([recent, undated], TODAY)).toBe(recent);
  });

  it("never takes one that expired or cannot be read", () => {
    const expired = fakeToken(-1, 0); // at this very instant
    expect(latestToken([expired, old], TODAY)).toBe(old);
    expect(latestToken(["garbage", old], TODAY)).toBe(old);
    expect(latestToken([old, "garbage"], TODAY)).toBe(old);
    expect(latestToken([expired, "garbage", undefined], TODAY)).toBeUndefined();
  });
});

describe("the token to log on with", () => {
  it("is the kept one after a renewal, though the environment still has the first", async () => {
    await keepInFile(fakeToken(-5, 195));
    const { open, logons } = steam();
    await openForService(tokens(fakeToken(-150, 50)), account, open);
    expect(logons[0]?.refreshToken).toBe(fakeToken(-5, 195));
    expect(logons[0]?.interactive).toBe(false);
    expect(warnings).toEqual([]);
  });

  it("is the environment's when it was put there since, or when nothing is kept", async () => {
    const fresh = fakeToken(-1, 199);
    expect(await tokens(` ${fresh}\n`).current()).toEqual({ token: fresh });
    await keepInFile(fakeToken(-150, 50));
    expect(await tokens(fresh).current()).toEqual({ token: fresh });
  });

  it("says when the environment's is for another account and is not used", async () => {
    await keepInFile(fakeToken(-5, 195));
    const both = tokens(fakeToken(-9, 191, { sub: OTHER_BOT }));
    expect(await both.current()).toEqual({ token: fakeToken(-5, 195) });
    expect(warnings).toEqual([expect.stringMatching(/another account/)]);
    expect(warnings.join()).not.toMatch(/7656119/);
  });

  it("says when the environment's is for another account and is used", async () => {
    await keepInFile(fakeToken(-9, 191));
    const fresh = fakeToken(-1, 199, { sub: OTHER_BOT });
    expect(await tokens(fresh).current()).toEqual({ token: fresh });
    expect(warnings).toEqual([expect.stringMatching(/BOT_REFRESH_TOKEN is used: .*another acc/)]);
    expect(warnings.join()).not.toMatch(/7656119/);
  });

  it("goes on with the other one, and says so, when one cannot be read", async () => {
    const good = fakeToken(-5, 195);
    await keepInFile(good);
    expect(await tokens("garbage").current()).toEqual({ token: good });
    expect(warnings).toEqual([expect.stringMatching(/BOT_REFRESH_TOKEN is not/)]);
    warnings = [];
    await keepInFile("garbage");
    expect(await tokens(good).current()).toEqual({ token: good });
    expect(warnings).toEqual([expect.stringMatching(/in .*state\.json is not/)]);
    warnings = [];
    await writeFile(path, '{"botRefreshToken": "garb');
    expect(await tokens(good).current()).toEqual({ token: good });
    expect(warnings).toEqual([expect.stringMatching(/CANNOT BE READ: .* is damaged/)]);
    expect(warnings.join()).not.toMatch(/garb/);
  });

  it("does not log on at all with expired ones, and says what to do", async () => {
    await keepInFile(fakeToken(-203, -3));
    const { open, logons } = steam();
    const both = tokens(fakeToken(-350, -150));
    await expect(openForService(both, account, open)).rejects.toThrow(
      /expired on 2025-12-29: log the bot in again .*`login`.*BOT_REFRESH_TOKEN/,
    );
    expect(logons).toEqual([]);
    await both.check();
    expect(warnings).toEqual([expect.stringMatching(/NO PREMIER MATCH .*2025-12-29/)]);
    // Nothing went to Steam: the next logon does not have to wait.
    await expect(openForService(both, account, open)).rejects.toBeInstanceOf(LogonNotTried);
  });

  it("says when there is none, or only a damaged file", async () => {
    const { open } = steam();
    await expect(openForService(tokens(), account, open)).rejects.toThrow(/no usable .*`login`/);
    await writeFile(path, "{");
    await expect(openForService(tokens(), account, open)).rejects.toThrow(/damaged.*`login`/);
  });

  it("leaves the password to an account without a token, as before", async () => {
    const { open, logons } = steam();
    await openForService(tokens(), { ...account, password: "p" }, open);
    expect(logons[0]).toMatchObject({ refreshToken: undefined, password: "p" });
    await tokens().check(true);
    expect(warnings).toEqual([expect.stringMatching(/will try BOT_PASSWORD/)]);
  });

  it("explains a token Steam refuses, and passes the other failures on", async () => {
    await keepInFile(fakeToken(-5, 195));
    const refused = new TokenRefused("AccessDenied");
    await expect(openForService(tokens(), account, steam({ fails: refused }).open)).rejects.toThrow(
      /Steam refused .*\(AccessDenied\).*log the bot in again/,
    );
    // The same code, but not about the token: `openBotSession` says when it is.
    const other = Object.assign(new Error("AccessDenied"), { eresult: 15 });
    await expect(openForService(tokens(), account, steam({ fails: other }).open)).rejects.toBe(
      other,
    );
  });

  it("is the other one once Steam refused the latest, after a restart too", async () => {
    const kept = fakeToken(-50, 150);
    const revoked = fakeToken(-5, 195);
    await keepInFile(kept);
    const { open, logons } = steam({ refuses: [revoked] });
    const bot = tokens(revoked);
    await expect(openForService(bot, account, open)).rejects.toThrow(/next logon tries the other/);
    await openForService(bot, account, open);
    await openForService(tokens(revoked), account, open); // restarted
    expect(logons.map((logon) => logon.refreshToken)).toEqual([revoked, kept, kept]);
    const { refused } = await loadHistory(historyPath(path));
    expect(Object.keys(refused ?? {})).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/)]);
    expect(disk.tokens).toBe(0); // the token's file is left to `login`
    // One typed since is tried.
    const fresh = fakeToken(-1, 199);
    expect(await tokens(fresh).current()).toEqual({ token: fresh });
  });

  it("is each in turn while Steam refuses both, restarts included", async () => {
    const older = fakeToken(-50, 150);
    const latest = fakeToken(-5, 195);
    await keepInFile(older);
    const refuses = [older, latest];
    const { open, logons } = steam({ refuses });
    for (let i = 0; i < 4; i++) {
      now += 60_000;
      await expect(openForService(tokens(latest), account, open)).rejects.toThrow(/refused/);
    }
    // A passing refusal of the good one, and a dead later one: the good one gets its turn.
    refuses.splice(0, 1);
    now += 60_000;
    await expect(openForService(tokens(latest), account, open)).rejects.toThrow(/refused/);
    for (let i = 0; i < 2; i++) {
      now += 60_000;
      await openForService(tokens(latest), account, open);
    }
    const order = [latest, older, latest, older, latest, older, older];
    expect(logons.map((logon) => logon.refreshToken)).toEqual(order);
    // It works again: only the other one is still marked.
    const { refused } = await loadHistory(historyPath(path));
    expect(Object.keys(refused ?? {})).toHaveLength(1);
  });

  it("is the refused one again a day later, once another one has worked", async () => {
    const older = fakeToken(-50, 150);
    const latest = fakeToken(-5, 195);
    await keepInFile(older);
    const refuses = [latest];
    const { open, logons } = steam({ refuses });
    // A collector run once a day: the dead token does not take every turn.
    for (const works of [false, true, false, true]) {
      const logon = openForService(tokens(latest), account, open);
      if (works) await logon;
      else await expect(logon).rejects.toThrow(/tries the other/);
      now += DAY_MS;
    }
    expect(logons.map((logon) => logon.refreshToken)).toEqual([latest, older, latest, older]);
    refuses.pop();
    await openForService(tokens(latest), account, open);
    expect(logons.at(-1)?.refreshToken).toBe(latest);
  });

  it("remembers a refusal it cannot write", async () => {
    const kept = fakeToken(-50, 150);
    const revoked = fakeToken(-5, 195);
    await keepInFile(kept);
    disk.full = true;
    const bot = tokens(revoked);
    const { open } = steam({ refuses: [revoked] });
    await expect(openForService(bot, account, open)).rejects.toThrow(/tries the other/);
    expect(await bot.current()).toEqual({ token: kept });
  });
});

describe("the renewal", () => {
  const near = fakeToken(-150, 50);
  const renewed = fakeToken(0, 200);

  it("is not asked for far from the expiry", async () => {
    await keepInFile(fakeToken(-140, 60));
    const { open, renewals } = steam({ renewed });
    await openForService(tokens(), account, open);
    expect(renewals()).toBe(0);
  });

  it("replaces the kept token, and the next logon uses the new one", async () => {
    await keepInFile(near);
    const { open, logons } = steam({ renewed });
    const bot = tokens(near); // the environment still has the one Steam now refuses
    await openForService(bot, account, open);
    expect(await inFile()).toBe(renewed);
    expect(logs).toEqual([expect.stringMatching(/kept: it expires on 2026-07-20/)]);
    await openForService(bot, account, open);
    await openForService(tokens(near), account, open); // restarted
    expect(logons.map((logon) => logon.refreshToken)).toEqual([near, renewed, renewed]);
    await bot.check(); // the date was just said
    expect(logs).toHaveLength(1);
  });

  it("is asked for once a day at most, whatever Steam answers", async () => {
    await keepInFile(near);
    const refusing = steam({ renewed: new Error("Steam answered AccessDenied") });
    const bot = tokens();
    await openForService(bot, account, refusing.open);
    await openForService(bot, account, refusing.open);
    expect(refusing.renewals()).toBe(1);
    expect(warnings).toEqual([expect.stringMatching(/not be renewed: Steam answered AccessDen/)]);
    await openForService(tokens(), account, refusing.open); // restarted
    expect(refusing.renewals()).toBe(1);
    now += DAY_MS;
    const waiting = steam();
    await openForService(bot, account, waiting.open);
    await openForService(bot, account, waiting.open);
    expect(waiting.renewals()).toBe(1);
    expect(logs).toEqual([expect.stringMatching(/did not renew .* yet .*2026-02-20/)]);
    expect(await inFile()).toBe(near);
  });

  it("is asked for again when the clock was set back", async () => {
    await keepInFile(near);
    const ahead = new Date(TODAY + 3 * DAY_MS).toISOString();
    await replaceFile(historyPath(path), { renewalAskedAt: ahead });
    const { open, renewals } = steam();
    await openForService(tokens(), account, open);
    expect(renewals()).toBe(1);
  });

  it("is not asked for when the new token could not be written", async () => {
    await keepInFile(near);
    disk.full = true;
    const { open, renewals } = steam({ renewed });
    await openForService(tokens(), account, open);
    expect(renewals()).toBe(0);
    expect(warnings).toEqual([expect.stringMatching(/IS NOT RENEWED: .*\(ENOSPC\)/)]);
    // Nor with a state file nobody can read.
    await writeFile(path, "{");
    await openForService(tokens(near), account, open);
    expect(renewals()).toBe(0);
    disk.full = false;
    await openForService(tokens(near), account, open);
    expect(await inFile()).toBe(renewed);
  });

  it("does not write over a good token of another account", async () => {
    const kept = fakeToken(-160, 40);
    const other = fakeToken(-150, 50, { sub: OTHER_BOT });
    const otherRenewed = fakeToken(0, 200, { sub: OTHER_BOT });
    await keepInFile(kept);
    const { open, renewals } = steam({ renewed: otherRenewed });
    await openForService(tokens(other), account, open);
    expect(renewals()).toBe(0);
    expect(await inFile()).toBe(kept);
    expect(warnings).toContainEqual(expect.stringMatching(/is not renewed: .*another account/));
    // Once Steam refuses the kept one, there is nothing to spare.
    const bot = tokens(other);
    await bot.refuse(kept);
    await openForService(bot, account, open);
    expect(await inFile()).toBe(otherRenewed);
  });

  it("is asked for though a dead token of another account is kept, run once a day", async () => {
    const dead = fakeToken(-5, 195, { sub: OTHER_BOT });
    await keepInFile(dead);
    const { open, renewals } = steam({ renewed, refuses: [dead] });
    await expect(openForService(tokens(near), account, open)).rejects.toThrow(/tries the other/);
    now += DAY_MS;
    await openForService(tokens(near), account, open);
    expect(renewals()).toBe(1);
    expect(await inFile()).toBe(renewed);
  });

  it("is not asked for while the state file cannot be read", async () => {
    await mkdir(path); // the system refuses to read it as a file, on every platform
    const { open, renewals } = steam({ renewed });
    await openForService(tokens(near), account, open);
    expect(renewals()).toBe(0);
    expect(warnings).toContainEqual(expect.stringMatching(/IS NOT RENEWED: cannot read .*EISDIR/));
  });

  it("does not undo a `login` with another account made while Steam answers", async () => {
    await keepInFile(near);
    const byHand = fakeToken(-1, 199, { sub: OTHER_BOT });
    const { open } = steam({ renewed });
    const bot = tokens();
    await openForService(bot, account, async (credentials, onRefreshToken) => {
      const session = await open(credentials, onRefreshToken);
      return {
        ...session,
        renewToken: async () => {
          await keepInFile(byHand);
          return session.renewToken();
        },
      };
    });
    expect(await inFile()).toBe(byHand);
    expect(bot.atRisk).toBe(false);
    expect(await bot.current()).toEqual({ token: byHand });
  });

  it("still replaces a dead token of another account when the disk refused it at first", async () => {
    const dead = fakeToken(1, 201, { sub: OTHER_BOT });
    await keepInFile(dead);
    const { open } = steam({
      renewed,
      refuses: [dead],
      onRenew: () => {
        disk.full = true;
      },
    });
    const bot = tokens(near);
    await expect(openForService(bot, account, open)).rejects.toThrow(/tries the other/);
    now += DAY_MS;
    await openForService(bot, account, open);
    expect(bot.atRisk).toBe(true);
    disk.full = false;
    await bot.check();
    expect(await inFile()).toBe(renewed);
  });

  it("is written over a kept token that Steam refused, even one issued later", async () => {
    const refusedOne = fakeToken(1, 201);
    await keepInFile(refusedOne);
    const { open } = steam({ renewed, refuses: [refusedOne] });
    const bot = tokens(near);
    await expect(openForService(bot, account, open)).rejects.toThrow(/tries the other/);
    await openForService(bot, account, open);
    expect(await inFile()).toBe(renewed);
  });

  it("is waited for, with its writing, before the collector stops", async () => {
    await keepInFile(near);
    let answer = () => {};
    const asked = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const bot = tokens();
    const renewing = bot.renew(near, {
      renewToken: async () => {
        await asked;
        return bot.keep(renewed);
      },
    });
    let settled = false;
    const settling = bot.settled().then(() => {
      settled = true;
    });
    await new Promise((later) => setTimeout(later, 30));
    expect(settled).toBe(false);
    answer();
    await settling;
    expect(await inFile()).toBe(renewed);
    await renewing;
  });

  it("is waited for with what the logon changes in the history", async () => {
    // Else the collector leaves while the session is on its way to its holder, which would have
    // waited for a late answer of Steam.
    const dead = fakeToken(-5, 195, { sub: OTHER_BOT });
    await keepInFile(dead);
    const { open } = steam({ refuses: [dead] });
    await expect(openForService(tokens(near), account, open)).rejects.toThrow(/tries the other/);
    now += DAY_MS;
    const bot = tokens(near);
    let settling: Promise<void> | undefined;
    let opened = false;
    const opening = openForService(bot, account, async () => ({
      dead: false,
      requestMatch: async () => ({}),
      close: async () => undefined,
      renewToken: () => {
        settling = bot.settled().then(() => new Promise((next) => setImmediate(next)));
        return new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 20));
      },
    })).then(() => {
      opened = true;
    });
    while (!settling) await new Promise((later) => setTimeout(later, 5));
    await settling;
    expect(opened).toBe(true);
    await opening;
    expect((await loadHistory(historyPath(path))).refused).toEqual({});
  });

  it("holds the new token in memory while it cannot be written, and writes it later", async () => {
    await keepInFile(near);
    const fills = () => {
      disk.full = true;
    };
    const { open, logons } = steam({ renewed, onRenew: fills });
    const bot = tokens(near);
    await openForService(bot, account, open);
    expect(disk.tokens).toBe(3);
    expect(warnings).toEqual([expect.stringMatching(/NOT SAVED \(ENOSPC, .*restart.* lose it/)]);
    expect(bot.atRisk).toBe(true);
    await openForService(bot, account, open);
    expect(logons[1]?.refreshToken).toBe(renewed);
    await bot.check();
    expect(warnings).toHaveLength(3); // at each logon and each round, not once a day
    expect(await inFile()).toBe(near);
    disk.full = false;
    await bot.check();
    expect(await inFile()).toBe(renewed);
    expect(bot.atRisk).toBe(false);
  });

  it("does not write over a later token that `login` kept meanwhile", async () => {
    const bot = tokens();
    disk.full = true;
    expect(await bot.keep(renewed)).toBe(false);
    disk.full = false;
    const byHand = fakeToken(1, 201);
    await keepInFile(byHand);
    expect(await bot.current()).toEqual({ token: byHand });
    expect(await inFile()).toBe(byHand);
    expect(bot.atRisk).toBe(false);
  });
});

it("removes at the start the temporary files a crash left", async () => {
  const left = [path, historyPath(path)].map(
    (one) => `${one}.0b0e1f5c-3a52-4c55-9d0c-7c1f5a1f2b3c.tmp`,
  );
  const longAgo = new Date(Date.now() - 2 * 3_600_000);
  for (const file of left) {
    await writeFile(file, "");
    await utimes(file, longAgo, longAgo);
  }
  await tokens(fakeToken(-5, 195)).check();
  expect(await readdir(directory)).toEqual([]);
});

describe("what the operator reads", () => {
  it("is the expiry date once, then a warning a day in the last 30 days", async () => {
    await keepInFile(fakeToken(-169, 31));
    const bot = tokens();
    await bot.check();
    await bot.check();
    expect(logs).toEqual(["the bot's refresh token expires on 2026-02-01"]);
    expect(warnings).toEqual([]);
    now += 2 * DAY_MS;
    await bot.check();
    await bot.check();
    expect(warnings).toEqual([expect.stringMatching(/EXPIRES ON 2026-02-01 .*`login`/)]);
    now += DAY_MS;
    await bot.check();
    expect(warnings).toHaveLength(2);
    expect(logs).toHaveLength(1);
  });

  it("never holds a token, the account's name or its SteamID", async () => {
    const near = fakeToken(-190, 10);
    const renewed = fakeToken(0, 200);
    const named = { accountName: "secret-name", password: "secret-password" };
    await keepInFile(near);
    const fills = () => {
      disk.full = true;
    };
    const bot = tokens(fakeToken(-195, 5, { sub: OTHER_BOT }));
    await bot.check();
    await openForService(bot, named, steam({ renewed, onRenew: fills }).open);
    const refused = tokenRefused(Object.assign(new Error(near), { eresult: 5 }));
    const error: Error = await openForService(
      bot,
      named,
      steam({ fails: refused as Error }).open,
    ).then(
      () => expect.fail("refused"),
      (reason) => reason,
    );
    const said = [...logs, ...warnings, error.message, error.stack, error.cause].join("\n");
    expect(warnings.length).toBeGreaterThan(2);
    for (const secret of [near, renewed, "eyJ", BOT, OTHER_BOT, "secret-"]) {
      expect(said).not.toContain(secret);
    }
  });
});

describe("login", () => {
  const typed = { accountName: "bot", password: "p" };
  /** A logon with the password: Steam gives `token` before the session opens. */
  const giving = (token: string | undefined, seen: BotCredentials[] = []) => {
    const { open } = steam();
    return async (credentials: BotCredentials, onToken: (token: string) => Promise<unknown>) => {
      seen.push(credentials);
      if (token) await onToken(token);
      return open(credentials, onToken);
    };
  };

  it("logs on with the password and replaces a kept token that is still good", async () => {
    await keepInFile(fakeToken(-5, 195));
    const seen: BotCredentials[] = [];
    const fresh = fakeToken(0, 200, { sub: OTHER_BOT });
    await logInByHand(tokens(fakeToken(-9, 191)), typed, giving(fresh, seen));
    expect(seen).toEqual([{ ...typed, refreshToken: undefined, interactive: true }]);
    expect(await inFile()).toBe(fresh);
    expect(await tokens(fakeToken(-9, 191)).current()).toEqual({ token: fresh });
  });

  it("fails when no token came, or when it is not written", async () => {
    await expect(logInByHand(tokens(), typed, giving(undefined))).rejects.toThrow(/not kept/);
    disk.full = true;
    await expect(logInByHand(tokens(), typed, giving(fakeToken(0, 200)))).rejects.toThrow(
      /not kept/,
    );
    await expect(logInByHand(tokens(), typed, giving("garbage"))).rejects.toThrow(/not kept/);
  });

  it("asks for the password before it calls Steam", async () => {
    const seen: BotCredentials[] = [];
    await expect(logInByHand(tokens(), account, giving(fakeToken(0, 200), seen))).rejects.toThrow(
      /BOT_PASSWORD/,
    );
    expect(seen).toEqual([]);
  });
});
