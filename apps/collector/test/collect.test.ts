// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { encodeMatch } from "csgo-sharecode";
import type { MatchInfo } from "globaloffensive";
import { describe, expect, it } from "vitest";
import { collect, type Deps, foundMatch, NewStarts, playedBy } from "../src/collect.js";
import { type FoundMatch, type Source, SourceChangedError, type Store } from "../src/db.js";
import type { NextCodeResult } from "../src/share-codes.js";

const code = (n: number) =>
  encodeMatch({
    matchId: 3_000_000_000_000_000_000n + BigInt(n),
    reservationId: 3_712_345_678_901_234_999n,
    tvPort: 1,
  });
const matchId = (n: number) => (3_000_000_000_000_000_000n + BigInt(n)).toString();

const limits = (maxMatches: number, maxInFlight = 100) => ({ maxMatches, maxInFlight });

class FakeStore implements Store {
  recorded: FoundMatch[] = [];
  known = new Set<string>();
  done: (string | undefined)[] = [];
  /** Matches of the source already on their way, before this round. */
  onTheirWay = 0;
  /** The player's matches other players already brought. */
  brought = 0;
  joined = 0;
  constructor(readonly list: Source[]) {}
  async sources() {
    return this.list;
  }
  async hasMatch(id: string) {
    return this.known.has(id);
  }
  async inFlight() {
    return this.onTheirWay + this.recorded.length;
  }
  async recordMatch(source: Source, match: FoundMatch) {
    this.recorded.push(match);
    this.known.add(match.matchId);
    source.knownShareCode = match.shareCode;
  }
  failures = 0;
  async startFailed(source: Source, shareCode: string) {
    this.failures++;
    if (this.failures < 3) return false;
    await this.refuseStart(source, shareCode);
    return true;
  }
  async refuseStart(source: Source, shareCode: string) {
    source.refusedShareCode = shareCode;
  }
  async joinKnownMatches() {
    this.joined++;
    return this.brought;
  }
  async advance(source: Source, shareCode: string) {
    source.knownShareCode = shareCode;
  }
  async sourceDone(_: Source, error: string | undefined) {
    this.done.push(error);
  }
}

function setup(options: {
  chain: number[];
  end?: NextCodeResult;
  gcFails?: number;
  noDemo?: number;
  /** The player just gave code 0: its match is not known yet. */
  newPlayer?: boolean;
  /** The accounts the Game Coordinator names in match 0. */
  accounts?: number[];
}) {
  const source: Source = {
    id: "s1",
    steamId: "76561198000000001",
    authCode: "x",
    knownShareCode: code(0),
    refusedShareCode: undefined,
    fresh: options.newPlayer === true,
  };
  const store = new FakeStore([source]);
  if (!options.newPlayer) store.known.add(matchId(0));
  let gcOpened = 0;
  let walked = 0;
  const deps: Deps = {
    store,
    async nextShareCode({ knownCode }) {
      walked++;
      const index = options.chain.findIndex((n) => code(n) === knownCode);
      const next = options.chain[index + 1];
      if (next !== undefined) return { kind: "next", code: code(next) };
      return options.end ?? { kind: "none" };
    },
    async gc() {
      gcOpened++;
      return {
        async requestMatch(shareCode: string): Promise<MatchInfo> {
          const n = options.chain.find((m) => code(m) === shareCode);
          if (n === options.gcFails) throw new Error("GC timeout");
          return {
            matchtime: 1_760_000_000,
            roundstatsall: [
              n === 0 && options.accounts ? { reservation: { account_ids: options.accounts } } : {},
              {
                map: n === options.noDemo ? "" : `http://replay/730/${n}.dem.bz2`,
                match_duration: 2_400,
              },
            ],
          };
        },
      };
    },
    sleep: async () => undefined,
    log: () => undefined,
  };
  return { source, store, deps, gcOpened: () => gcOpened, walked: () => walked };
}

describe("collect", () => {
  it("records each new match in chain order and advances the known code", async () => {
    const { source, store, deps } = setup({ chain: [0, 1, 2, 3] });
    const [report] = await collect(deps, limits(20));
    expect(report).toEqual({ source: "s1", recorded: 3 });
    expect(store.recorded.map((m) => m.matchId)).toEqual([1, 2, 3].map(matchId));
    expect(store.recorded[0]?.url).toBe("http://replay/730/1.dem.bz2");
    expect(store.recorded[0]?.playedAt).toEqual(new Date(1_760_000_000_000));
    expect(store.recorded[0]?.endedAt).toEqual(new Date(1_760_002_400_000));
    expect(source.knownShareCode).toBe(code(3));
    expect(store.done).toEqual([undefined]);
  });

  it("stops at the per-round limit", async () => {
    const { store, deps } = setup({ chain: [0, 1, 2, 3] });
    await collect(deps, limits(2));
    expect(store.recorded).toHaveLength(2);
  });

  it("records no more than the room left under the in-flight limit", async () => {
    const { source, store, deps } = setup({ chain: [0, 1, 2, 3, 4] });
    store.onTheirWay = 2;
    const [report] = await collect(deps, limits(20, 4));
    expect(report).toEqual({ source: "s1", recorded: 2, more: true });
    expect(store.recorded.map((m) => m.matchId)).toEqual([1, 2].map(matchId));
    expect(source.knownShareCode).toBe(code(2)); // the rest waits in the chain
  });

  it("does not hurry the next round after a failure at the limit", async () => {
    const { store, deps } = setup({ chain: [0, 1, 2, 3], gcFails: 2 });
    const [report] = await collect(deps, limits(2));
    expect(report?.recorded).toBe(1);
    expect(report?.error).toContain("GC timeout");
    expect(report?.more).toBeUndefined();
    expect(store.done).toEqual([]); // not a fault of the player's codes
  });

  it("leaves a source alone while its limit of matches is on their way", async () => {
    const { source, store, deps, walked, gcOpened } = setup({ chain: [0, 1, 2] });
    store.onTheirWay = 4;
    const [report] = await collect(deps, limits(20, 4));
    expect(report).toEqual({ source: "s1", recorded: 0, full: true, more: true });
    expect(walked()).toBe(0);
    expect(gcOpened()).toBe(0);
    expect(source.knownShareCode).toBe(code(0));
    expect(store.done).toEqual([]); // its last success and last error stay
  });

  it("skips a match another player already brought, without asking the GC", async () => {
    const { source, store, deps, gcOpened } = setup({ chain: [0, 1] });
    store.known.add(matchId(1));
    await collect(deps, limits(20));
    expect(store.recorded).toEqual([]);
    expect(source.knownShareCode).toBe(code(1));
    expect(gcOpened()).toBe(0);
  });

  it("keeps the known code before a match the GC failed on", async () => {
    const { source, store, deps } = setup({ chain: [0, 1, 2, 3], gcFails: 2 });
    const [report] = await collect(deps, limits(20));
    expect(report?.recorded).toBe(1);
    expect(report?.error).toContain("GC timeout");
    expect(source.knownShareCode).toBe(code(1));
    expect(store.done).toEqual([]);
  });

  it("records a match without a demo", async () => {
    const { store, deps } = setup({ chain: [0, 1], noDemo: 1 });
    await collect(deps, limits(20));
    expect(store.recorded[0]?.url).toBeUndefined();
  });

  it("reports a broken chain (412) after recording what came before", async () => {
    const end: NextCodeResult = { kind: "fatal", status: 412, reason: "fresh code needed" };
    const { store, deps } = setup({ chain: [0, 1], end });
    const [report] = await collect(deps, limits(20));
    expect(report?.recorded).toBe(1);
    expect(report?.error).toBe("412: fresh code needed");
    expect(store.done).toEqual(["412: fresh code needed"]);
  });

  it("needs a known share code", async () => {
    const { source, deps } = setup({ chain: [0] });
    source.knownShareCode = undefined;
    const [report] = await collect(deps, limits(20));
    expect(report?.error).toMatch(/no known share code/);
  });
});

describe("a player who just gave their codes", () => {
  const account = 39_734_273; // of 76561198000000001

  it("gets the match of their code first, then what follows it", async () => {
    const { source, store, deps } = setup({ chain: [0, 1, 2], newPlayer: true });
    const [report] = await collect(deps, limits(20));
    expect(report).toEqual({ source: "s1", recorded: 3 });
    expect(store.recorded.map((m) => m.matchId)).toEqual([0, 1, 2].map(matchId));
    expect(source.knownShareCode).toBe(code(2));
    expect(store.done).toEqual([undefined]);
  });

  it("gets it when nothing follows, and only once", async () => {
    const { store, deps, gcOpened } = setup({ chain: [0], newPlayer: true, accounts: [account] });
    await collect(deps, limits(20));
    await collect(deps, limits(20));
    expect(store.recorded.map((m) => m.matchId)).toEqual([matchId(0)]);
    expect(gcOpened()).toBe(1);
  });

  it("counts it in the limits", async () => {
    const { store, deps, walked } = setup({ chain: [0, 1, 2], newPlayer: true });
    const [report] = await collect(deps, limits(20, 1));
    expect(report).toEqual({ source: "s1", recorded: 1, more: true });
    expect(store.recorded.map((m) => m.matchId)).toEqual([matchId(0)]);
    expect(walked()).toBe(0);
  });

  it("does not take a match they did not play, nor ask for it again", async () => {
    const { source, store, deps, gcOpened } = setup({
      chain: [0],
      newPlayer: true,
      accounts: [1, 2],
    });
    await collect(deps, limits(20));
    await collect(deps, limits(20));
    expect(store.recorded).toEqual([]);
    expect(source.refusedShareCode).toBe(code(0));
    expect(gcOpened()).toBe(1);
  });

  it("keeps the chain waiting while the GC does not answer, then goes on without it", async () => {
    const { source, store, deps } = setup({ chain: [0, 1], newPlayer: true, gcFails: 0 });
    for (const _ of [1, 2]) {
      expect(await collect(deps, limits(20))).toEqual([{ source: "s1", recorded: 0 }]);
      expect(source.knownShareCode).toBe(code(0));
    }
    expect(store.done).toEqual([]); // no "your codes no longer work" for a fault of Steam's
    expect(await collect(deps, limits(20))).toEqual([{ source: "s1", recorded: 1 }]);
    expect(store.recorded.map((m) => m.matchId)).toEqual([matchId(1)]);
  });

  it("does not lose a try when the bot cannot log in", async () => {
    const { store, deps } = setup({ chain: [0], newPlayer: true });
    const working = deps.gc;
    deps.gc = async () => {
      throw new Error("Steam logon");
    };
    await collect(deps, limits(20));
    expect(store.failures).toBe(0);
    expect(store.done).toEqual([]);
    deps.gc = working;
    await collect(deps, limits(20));
    expect(store.recorded).toHaveLength(1);
  });

  it("goes after the players already followed", async () => {
    const { source, store, deps } = setup({ chain: [0, 1], newPlayer: true });
    store.known.add(matchId(5));
    store.list.push({ ...source, id: "followed", knownShareCode: code(5), fresh: false });
    expect((await collect(deps, limits(20))).map((r) => r.source)).toEqual(["followed", "s1"]);
  });

  it("is left for the next round when they change their code meanwhile", async () => {
    const { store, deps } = setup({ chain: [0], newPlayer: true });
    store.recordMatch = async () => {
      throw new SourceChangedError();
    };
    const [report] = await collect(deps, limits(20));
    expect(report).toEqual({
      source: "s1",
      recorded: 0,
      error: "the source changed meanwhile, next round",
    });
    expect(store.done).toEqual([]);
  });

  it("does not stop the round for the others when its own fails", async () => {
    const { source, store, deps } = setup({ chain: [0, 1], newPlayer: true });
    store.list.push({ ...source, id: "s2" });
    const record = store.recordMatch.bind(store);
    store.recordMatch = async (s, match) => {
      if (s.id === "s1") throw new Error("violates foreign key constraint");
      await record(s, match);
    };
    const reports = await collect(deps, limits(20));
    expect(reports[0]?.error).toContain("foreign key");
    expect(reports[1]).toEqual({ source: "s2", recorded: 2 });
  });

  it("gets the reports of the matches a friend already brought, in their first rounds only", async () => {
    const first = setup({ chain: [0], newPlayer: true });
    first.store.known.add(matchId(0));
    first.store.brought = 1;
    await collect(first.deps, limits(20));
    expect(first.store.joined).toBe(1);
    expect(first.gcOpened()).toBe(0);
    const followed = setup({ chain: [0] });
    await collect(followed.deps, limits(20));
    expect(followed.store.joined).toBe(0);
  });

  it("is collected alone", async () => {
    const { store, deps } = setup({ chain: [0], newPlayer: true });
    expect(await collect(deps, limits(20), new Set(["other"]))).toEqual([]);
    expect(await collect(deps, limits(20), new Set(["s1"]))).toHaveLength(1);
    expect(store.recorded).toHaveLength(1);
  });

  it("is found between rounds, a new code at once and the same one after a while", async () => {
    let now = 0;
    const known = new Set([matchId(1)]);
    const starts = new NewStarts(
      async (id) => known.has(id),
      { retryMs: 1_000, perSource: 3, rounds: 100 },
      () => now,
    );
    const among = (n: number) =>
      starts.among([
        { id: "new", code: code(n), fresh: false },
        { id: "followed", code: code(1), fresh: false },
        { id: "broken", code: "CSGO-nonsense", fresh: true },
      ]);
    expect(await among(0)).toEqual(new Set(["new"]));
    now = 999;
    expect(await among(0)).toEqual(new Set());
    expect(await among(2)).toEqual(new Set(["new"])); // corrected: not made to wait
    now = 1_000;
    expect(await among(0)).toEqual(new Set(["new"]));
    expect(await among(3)).toEqual(new Set()); // changing codes in a loop
    now = 3_600_000;
    expect(await among(3)).toEqual(new Set(["new"]));
    known.add(matchId(3));
    now = 9_000_000;
    expect(await among(3)).toEqual(new Set());
  });

  it("is found at once when a friend already brought their match", async () => {
    const starts = new NewStarts(async () => true, { retryMs: 1, perSource: 9, rounds: 9 });
    const codes = (fresh: boolean) => [{ id: "new", code: code(0), fresh }];
    expect(await starts.among(codes(true))).toEqual(new Set(["new"]));
    expect(await starts.among(codes(false))).toEqual(new Set());
  });

  it("is hurried a limited number of times an hour, all players together", async () => {
    let now = 0;
    const starts = new NewStarts(
      async () => false,
      { retryMs: 0, perSource: 100, rounds: 2 },
      () => now,
    );
    const among = (id: string) => starts.among([{ id, code: code(0), fresh: true }]);
    expect((await among("a")).size).toBe(1);
    expect((await among("b")).size).toBe(1);
    expect((await among("c")).size).toBe(0);
    now = 3_600_000;
    expect((await among("c")).size).toBe(1);
  });

  it("is told apart by account id", () => {
    const named = (...ids: number[]) => ({
      roundstatsall: [{}, { reservation: { account_ids: ids } }],
    });
    expect(playedBy(named(account, 5), "76561198000000001")).toBe(true);
    expect(playedBy(named(5), "76561198000000001")).toBe(false);
    expect(playedBy({ roundstatsall: [{}] }, "76561198000000001")).toBe(true);
  });
});

describe("foundMatch", () => {
  it("reads the demo URL on the last round", () => {
    const match = foundMatch(code(7), { roundstatsall: [{ map: "old" }, { map: "u" }] });
    expect(match).toEqual({
      shareCode: code(7),
      matchId: matchId(7),
      url: "u",
      playedAt: undefined,
      endedAt: undefined,
    });
  });

  it("refuses an answer about another match", () => {
    expect(foundMatch(code(7), { matchid: matchId(7) }).matchId).toBe(matchId(7));
    expect(foundMatch(code(7), { matchid: null }).matchId).toBe(matchId(7));
    const url = (n: number) => `http://replay1.valve.net/730/${matchId(n)}_1.dem.bz2`;
    expect(foundMatch(code(7), { matchid: null, roundstatsall: [{ map: url(7) }] }).url).toBe(
      url(7),
    );
    expect(() => foundMatch(code(7), { matchid: null, roundstatsall: [{ map: url(8) }] })).toThrow(
      /another match/,
    );
    expect(() => foundMatch(code(7), { matchid: matchId(8) })).toThrow(/not /);
  });
});
