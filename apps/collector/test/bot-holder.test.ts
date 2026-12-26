// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { encodeMatch } from "csgo-sharecode";
import type { MatchInfo } from "globaloffensive";
import { describe, expect, it } from "vitest";
import { BotHolder, type HeldSession, LogonNotTried, logonDelayMs } from "../src/bot-holder.js";
import { collect, type Deps } from "../src/collect.js";
import type { FoundMatch, Source, Store } from "../src/db.js";

const code = (n: number) =>
  encodeMatch({
    matchId: 3_000_000_000_000_000_000n + BigInt(n),
    reservationId: 3_712_345_678_901_234_999n,
    tvPort: 1,
  });

/** The matches of the codes the sources start from, below. */
const START_IDS = new Set([0n, 10n].map((n) => (3_000_000_000_000_000_000n + n).toString()));

class FakeSession implements HeldSession {
  dead = false;
  closed = false;
  requests: string[] = [];
  constructor(private readonly failing = false) {}
  async requestMatch(shareCode: string): Promise<MatchInfo> {
    this.requests.push(shareCode);
    if (this.failing) throw new Error("timeout after 30000 ms: match info");
    return { matchtime: 1_760_000_000, roundstatsall: [{ map: "http://replay/730/1.dem.bz2" }] };
  }
  close() {
    this.closed = true;
    this.dead = true;
  }
}

/** Opens the sessions given in turn, or throws `logonError`; counts the logons. */
function opener(sessions: FakeSession[], logonError?: Error) {
  let logons = 0;
  return {
    open: async () => {
      logons++;
      if (logonError) throw logonError;
      const next = sessions.shift();
      if (!next) throw new Error("no more sessions");
      return next;
    },
    logons: () => logons,
  };
}

describe("BotHolder", () => {
  it("drops a session at once when a request fails, so the next one logs in afresh", async () => {
    const broken = new FakeSession(true);
    const fresh = new FakeSession();
    const { open, logons } = opener([broken, fresh]);
    const held = new BotHolder(open);
    await expect((await held.gc()).requestMatch(code(1))).rejects.toThrow(/timeout/);
    expect(broken.closed).toBe(true);
    await (await held.gc()).requestMatch(code(2));
    expect(fresh.requests).toEqual([code(2)]);
    expect(logons()).toBe(2);
  });

  it("logs in at most twice a round, and a stale session's failure leaves the new one", async () => {
    const sessions = [new FakeSession(true), new FakeSession(true), new FakeSession()];
    const { open, logons } = opener([...sessions]);
    const held = new BotHolder(open);
    const first = await held.gc();
    await expect(first.requestMatch(code(1))).rejects.toThrow(/timeout/);
    const second = await held.gc();
    await expect(first.requestMatch(code(2))).rejects.toThrow(/timeout/); // stale: no drop
    expect(sessions[1]?.closed).toBe(false);
    await expect(second.requestMatch(code(3))).rejects.toThrow(/timeout/);
    await expect(held.gc()).rejects.toThrow(/2 times this round/);
    expect(logons()).toBe(2);
    held.endRound(false);
    await (await held.gc()).requestMatch(code(4));
    expect(sessions[2]?.requests).toEqual([code(4)]);
  });

  it("logs in again when the kept session died between rounds", async () => {
    const first = new FakeSession();
    const second = new FakeSession();
    const { open, logons } = opener([first, second]);
    const held = new BotHolder(open);
    await (await held.gc()).requestMatch(code(1));
    held.endRound(true); // a catch-up round follows: kept
    expect(first.closed).toBe(false);
    first.dead = true; // Steam dropped it during the pause
    await (await held.gc()).requestMatch(code(2));
    expect(first.requests).toEqual([code(1)]); // never asked once dead
    expect(second.requests).toEqual([code(2)]);
    expect(logons()).toBe(2);
  });

  it("keeps the session for a catch-up round only", async () => {
    const session = new FakeSession();
    const held = new BotHolder(opener([session]).open);
    await held.gc();
    held.endRound(true);
    expect(session.closed).toBe(false);
    held.endRound(false);
    expect(session.closed).toBe(true);
  });

  it("tries a failed logon once per round, and later each time it fails again", async () => {
    let now = 0;
    const { open, logons } = opener([], new Error("Steam Guard code needed"));
    const held = new BotHolder(open, () => now);
    await expect(held.gc()).rejects.toThrow(/Steam Guard/);
    await expect(held.gc()).rejects.toThrow(/Steam Guard/);
    expect(logons()).toBe(1);
    held.endRound(true);
    await expect(held.gc()).rejects.toThrow(/next try in 5 min/);
    expect(logons()).toBe(1);
    now = logonDelayMs(1);
    held.endRound(true);
    await expect(held.gc()).rejects.toThrow(/Steam Guard/);
    expect(logons()).toBe(2);
    held.endRound(true);
    now += logonDelayMs(1);
    await expect(held.gc()).rejects.toThrow(/next try in 5 min/); // 10 this time
    expect([1, 2, 3, 6, 50].map((n) => logonDelayMs(n) / 60_000)).toEqual([5, 10, 20, 120, 120]);
  });

  it("forgets the failed logons after one that works", async () => {
    let now = 0;
    let failing = true;
    const held = new BotHolder(
      async () => {
        if (failing) throw new Error("Steam is down");
        return new FakeSession();
      },
      () => now,
    );
    const fails = async () => {
      await expect(held.gc()).rejects.toThrow(/Steam is down/);
      held.endRound(false);
    };
    await fails();
    now += logonDelayMs(1);
    await fails();
    now += logonDelayMs(2);
    failing = false;
    expect(held.isOpen).toBe(false);
    await held.gc();
    expect(held.isOpen).toBe(true);
    held.endRound(false);
    expect(held.isOpen).toBe(false);
    failing = true;
    await fails();
    now += logonDelayMs(1);
    await fails(); // the first delay again
  });

  it("does not delay the next logon when nothing was sent to Steam", async () => {
    let failure: Error | undefined = new Error("Steam is down");
    const held = new BotHolder(
      async () => {
        if (failure) throw failure;
        return new FakeSession();
      },
      () => now,
    );
    let now = 0;
    await expect(held.gc()).rejects.toThrow(/Steam is down/);
    held.endRound(false);
    now += logonDelayMs(1);
    failure = new LogonNotTried("no usable token");
    for (let round = 0; round < 5; round++) {
      await expect(held.gc()).rejects.toThrow(/no usable token/);
      held.endRound(false);
    }
    failure = undefined; // `login` was run meanwhile
    await held.gc();
    expect(held.isOpen).toBe(true);
  });

  it("waits for a session to be closed before it opens another", async () => {
    let close = () => {};
    const first = new FakeSession();
    const slow: HeldSession = {
      dead: false,
      requestMatch: (shareCode) => first.requestMatch(shareCode),
      close: () =>
        new Promise((resolve) => {
          close = resolve;
        }),
    };
    const sessions: HeldSession[] = [slow, new FakeSession()];
    let logons = 0;
    const held = new BotHolder(async () => sessions[logons++] as HeldSession);
    await held.closed(); // nothing to wait for
    await held.gc();
    held.endRound(false);
    let left = false;
    void held.closed().then(() => {
      left = true;
    });
    const next = held.gc();
    await new Promise((later) => setTimeout(later, 10));
    expect([logons, left]).toEqual([1, false]);
    close();
    await next;
    expect([logons, left]).toEqual([2, true]);
  });

  it("in a round, a source after a Game Coordinator failure gets a new session", async () => {
    const sources: Source[] = ["a", "b"].map((id) => ({
      id,
      steamId: "765",
      authCode: "x",
      knownShareCode: code(id === "a" ? 0 : 10),
      refusedShareCode: undefined,
      fresh: false,
    }));
    const recorded: FoundMatch[] = [];
    const store: Store = {
      sources: async () => sources,
      // The start codes' matches are known: only the chain is collected.
      hasMatch: async (id) => START_IDS.has(id),
      refuseStart: async () => undefined,
      startFailed: async () => false,
      joinKnownMatches: async () => 0,
      inFlight: async () => 0,
      recordMatch: async (source, match) => {
        recorded.push(match);
        source.knownShareCode = match.shareCode;
      },
      joinMatch: async () => "unknown",
      sourceDone: async () => undefined,
      demosToAsk: async () => [],
      demoAnswered: async () => "changed",
      demoNotAnswered: async () => undefined,
      refuseDemo: async () => undefined,
      settleDemos: async () => 0,
    };
    const broken = new FakeSession(true);
    const fresh = new FakeSession();
    const held = new BotHolder(opener([broken, fresh]).open);
    const next: Record<string, string> = { [code(0)]: code(1), [code(10)]: code(11) };
    const deps: Deps = {
      store,
      nextShareCode: async ({ knownCode }) => {
        const following = next[knownCode];
        return following ? { kind: "next", code: following } : { kind: "none" };
      },
      gc: () => held.gc(),
      gcOpen: () => held.isOpen,
      sleep: async () => undefined,
      log: () => undefined,
    };
    // Source b stops at its limit (1 per round): the round asks for a catch-up round.
    const reports = await collect(deps, { maxMatches: 1, maxInFlight: 5 });
    expect(reports[0]?.error).toMatch(/timeout/);
    expect(reports[1]?.more).toBe(true);
    expect(broken.requests).toEqual([code(1)]); // b never waited on the dead session
    expect(fresh.requests).toEqual([code(11)]);
    held.endRound(true);
    expect(broken.closed).toBe(true);
    expect(fresh.closed).toBe(false);
  });
});
