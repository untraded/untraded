// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { encodeMatch } from "csgo-sharecode";
import type { MatchInfo } from "globaloffensive";
import { describe, expect, it } from "vitest";
import {
  answerShape,
  collect,
  type Deps,
  foundMatch,
  NewStarts,
  type Progress,
  playedBy,
  WEB_API_DELAY_MS,
} from "../src/collect.js";
import {
  type AskOutcome,
  type FoundMatch,
  type Joined,
  type Source,
  SourceChangedError,
  type Store,
  type WaitingMatch,
} from "../src/db.js";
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
  /** Matches another service holds. */
  busy = new Set<string>();
  /** The codes players gave themselves, among the matches joined. */
  toCheck: string[] = [];
  async joinMatch(
    source: Source,
    shareCode: string,
    id: string,
    checkPlayer = false,
  ): Promise<Joined> {
    if (this.busy.has(id)) return "busy";
    if (checkPlayer) this.toCheck.push(id);
    if (!this.known.has(id)) return "unknown";
    source.knownShareCode = shareCode;
    return "joined";
  }
  async sourceDone(_: Source, error: string | undefined) {
    this.done.push(error);
  }
  /** Matches due to be asked for again, and what was written about them. */
  due: WaitingMatch[] = [];
  answered: { id: string; url: string | undefined }[] = [];
  notAnswered: string[] = [];
  refused: string[] = [];
  settled = 0;
  async demosToAsk(limit: number) {
    return this.due.slice(0, limit);
  }
  async demoAnswered(waiting: WaitingMatch, match: FoundMatch): Promise<AskOutcome> {
    this.answered.push({ id: waiting.id, url: match.url });
    return match.url ? "queued" : "waiting";
  }
  async demoNotAnswered(waiting: WaitingMatch) {
    this.notAnswered.push(waiting.id);
  }
  async refuseDemo(waiting: WaitingMatch) {
    this.refused.push(waiting.id);
  }
  async settleDemos() {
    this.settled++;
    return 0;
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
  const slept: number[] = [];
  const logs: string[] = [];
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
          if (n !== undefined && n === options.gcFails) throw new Error("GC timeout");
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
    gcOpen: () => gcOpened > 0,
    sleep: async (ms) => {
      slept.push(ms);
    },
    log: (message) => {
      logs.push(message);
    },
  };
  return { source, store, deps, slept, logs, gcOpened: () => gcOpened, walked: () => walked };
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

  it("comes back next round to a match another service holds", async () => {
    const { source, store, deps } = setup({ chain: [0, 1, 2, 3] });
    store.known.add(matchId(2));
    store.busy.add(matchId(2));
    const [report] = await collect(deps, limits(20));
    expect(report).toEqual({ source: "s1", recorded: 1 });
    expect(source.knownShareCode).toBe(code(1));
    expect(store.done).toEqual([]);
    store.busy.clear();
    await collect(deps, limits(20));
    expect(store.recorded.map((m) => m.matchId)).toEqual([1, 3].map(matchId));
  });

  it("has a new player wait for the match of their code that a friend brought", async () => {
    const { source, store, deps } = setup({ chain: [0, 1], newPlayer: true });
    store.known.add(matchId(0));
    store.busy.add(matchId(0));
    await collect(deps, limits(20));
    expect(store.recorded).toEqual([]); // the chain would leave it behind
    expect(source.knownShareCode).toBe(code(0));
    expect(store.done).toEqual([]);
    store.busy.clear();
    await collect(deps, limits(20));
    expect(store.toCheck).toEqual([matchId(0)]);
    expect(store.recorded.map((m) => m.matchId)).toEqual([matchId(1)]);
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

  it("records a match without a demo, and goes on with the chain", async () => {
    const { source, store, deps } = setup({ chain: [0, 1, 2], noDemo: 1 });
    await collect(deps, limits(20));
    expect(store.recorded.map((m) => m.url)).toEqual([undefined, "http://replay/730/2.dem.bz2"]);
    expect(source.knownShareCode).toBe(code(2));
  });

  it("pauses after every request to the Steam Web API, between two players too", async () => {
    const { source, store, deps, slept } = setup({ chain: [0] });
    store.list.push({ ...source, id: "s2" });
    await collect(deps, limits(20));
    expect(slept).toEqual([WEB_API_DELAY_MS, WEB_API_DELAY_MS]);
  });

  it("stops the round on a 429, and starts the next one there", async () => {
    const { source, store, deps } = setup({ chain: [0] });
    store.list.push({ ...source, id: "s2" }, { ...source, id: "s3" });
    const progress: Progress = {};
    const working = deps.nextShareCode;
    let calls = 0;
    let limitedAt = 2;
    deps.nextShareCode = async (params) =>
      ++calls === limitedAt ? { kind: "retry", status: 429 } : working(params);
    const round = async () =>
      (await collect(deps, limits(20), undefined, progress)).map((r) => r.source);
    expect(await round()).toEqual(["s1", "s2"]);
    expect(store.done).toEqual([undefined]); // not a success of the second, nor its fault
    calls = 0;
    limitedAt = 1;
    expect(await round()).toEqual(["s2"]);
    calls = 0;
    expect(await round()).toEqual(["s3"]); // refused at once: the others get their turn
    calls = 0;
    limitedAt = 0;
    expect(await round()).toEqual(["s1", "s2", "s3"]);
    expect(await round()).toEqual(["s1", "s2", "s3"]);
    // The player whose first match waits still goes last.
    store.list.push({ ...source, id: "new", knownShareCode: code(9) });
    expect(await collect(deps, limits(20), undefined, { resumeAt: "s3" })).toMatchObject(
      ["s3", "s1", "s2", "new"].map((id) => ({ source: id })),
    );
  });

  it("does not stop the round on another error of the Steam Web API", async () => {
    const { source, store, deps } = setup({ chain: [0], end: { kind: "retry", status: 503 } });
    store.list.push({ ...source, id: "s2" });
    expect(await collect(deps, limits(20))).toHaveLength(2);
  });

  it("reports a broken chain (412) after recording what came before", async () => {
    const end: NextCodeResult = { kind: "fatal", status: 412, reason: "fresh code needed" };
    const { store, deps } = setup({ chain: [0, 1], end });
    const [report] = await collect(deps, limits(20));
    expect(report?.recorded).toBe(1);
    expect(report?.error).toBe("412: fresh code needed");
    expect(store.done).toEqual(["412: fresh code needed"]);
  });

  it.each([403, 412])("stores Steam's %s first, which the API tells the player", async (status) => {
    // `last_error_code` (apps/api/src/untraded_api/auth.py) reads what comes before the colon.
    const end: NextCodeResult = { kind: "fatal", status, reason: "why: for the operator" };
    const { store, deps } = setup({ chain: [0], end });
    await collect(deps, limits(20));
    expect(store.done.map((error) => error?.split(":")[0])).toEqual([String(status)]);
  });

  it("needs a known share code", async () => {
    const { source, deps } = setup({ chain: [0] });
    source.knownShareCode = undefined;
    const [report] = await collect(deps, limits(20));
    expect(report?.error).toMatch(/no known share code/);
  });
});

describe("a match whose demo Valve did not give", () => {
  const waiting = (n: number, checkPlayer = false): WaitingMatch => ({
    id: `row-${n}`,
    sourceId: "s1",
    shareCode: code(n),
    steamId: "76561198000000001",
    checkPlayer,
    asks: 3,
    playedAt: undefined,
  });

  it("is asked for again after the new matches", async () => {
    const { store, deps } = setup({ chain: [0, 1], noDemo: 8 });
    const order: string[] = [];
    const open = deps.gc;
    deps.gc = async () => {
      const session = await open();
      return {
        requestMatch: async (shareCode) => {
          order.push(shareCode);
          if (shareCode === code(7)) {
            return { roundstatsall: [{ map: "http://replay/730/7.dem.bz2" }] };
          }
          return shareCode === code(8) ? {} : session.requestMatch(shareCode);
        },
      };
    };
    store.due = [waiting(7), waiting(8)];
    await collect(deps, limits(20));
    expect(order).toEqual([code(1), code(7), code(8)]);
    expect(store.answered).toEqual([
      { id: "row-7", url: "http://replay/730/7.dem.bz2" },
      { id: "row-8", url: undefined },
    ]);
  });

  it("stops asking at the first request without an answer", async () => {
    const { store, deps } = setup({ chain: [0] });
    store.due = [waiting(7), waiting(8)];
    deps.gc = async () => ({
      requestMatch: async () => {
        throw new Error("GC timeout");
      },
    });
    await collect(deps, limits(20));
    expect(store.notAnswered).toEqual(["row-7"]);
    expect(store.answered).toEqual([]);
  });

  it("keeps its try when the bot cannot log in", async () => {
    const { store, deps } = setup({ chain: [0] });
    store.due = [waiting(7)];
    deps.gc = async () => {
      throw new Error("Steam logon");
    };
    await collect(deps, limits(20));
    expect(store.notAnswered).toEqual([]);
  });

  it("does not open a session in a hurried round or after a 429, but uses an open one", async () => {
    const hurried = setup({ chain: [0] });
    hurried.store.due = [waiting(7)];
    await collect(hurried.deps, limits(20), new Set(["s1"]));
    expect(hurried.gcOpened()).toBe(0);
    const limited = setup({ chain: [0], end: { kind: "retry", status: 429 } });
    limited.store.due = [waiting(7)];
    await collect(limited.deps, limits(20));
    expect(limited.gcOpened()).toBe(0);
    const open = setup({ chain: [0, 1] });
    open.store.due = [waiting(7)];
    await collect(open.deps, limits(20), new Set(["s1"]));
    expect(open.store.answered).toHaveLength(1);
  });

  it("is given up when Valve says at last that the player was not in it", async () => {
    const { store, deps } = setup({ chain: [0] });
    store.due = [waiting(7, true), waiting(8, false)];
    deps.gc = async () => ({
      requestMatch: async () => ({
        roundstatsall: [{ reservation: { account_ids: [1, 2] }, map: "u" }],
      }),
    });
    await collect(deps, limits(20));
    expect(store.refused).toEqual(["row-7"]);
    expect(store.answered.map((a) => a.id)).toEqual(["row-8"]); // Steam's own chain: no doubt
  });

  it("is to be checked when it came from the player and Valve does not say who played", async () => {
    const unnamed = setup({ chain: [0, 1], newPlayer: true });
    await collect(unnamed.deps, limits(20));
    expect(unnamed.store.recorded.map((m) => m.checkPlayer)).toEqual([true, undefined]);
    const named = setup({ chain: [0], newPlayer: true, accounts: [39_734_273] });
    await collect(named.deps, limits(20));
    expect(named.store.recorded[0]?.checkPlayer).toBe(false);
  });

  it("is not made of a start code Valve knows nothing about", async () => {
    const { store, deps } = setup({ chain: [0], newPlayer: true });
    deps.gc = async () => ({ requestMatch: async () => ({}) });
    await collect(deps, limits(20));
    expect(store.recorded).toEqual([]);
    expect(store.failures).toBe(1);
  });

  it("is settled before anything else, even when the players cannot be read", async () => {
    const { store, deps } = setup({ chain: [0] });
    store.sources = async () => {
      throw new Error("unknown secret format");
    };
    await expect(collect(deps, limits(20))).rejects.toThrow(/secret format/);
    expect(store.settled).toBe(1);
  });

  it("never holds back the players' round when the database refuses", async () => {
    const { store, deps } = setup({ chain: [0, 1] });
    store.settleDemos = async () => {
      throw new Error("deadlock detected");
    };
    expect(await collect(deps, limits(20))).toEqual([{ source: "s1", recorded: 1 }]);
  });

  it("leaves neither a share code nor a player's account in the logs", async () => {
    const account = 39_734_273;
    const { store, deps, logs } = setup({
      chain: [0, 1],
      newPlayer: true,
      accounts: [account],
      noDemo: 99,
    });
    store.due = [waiting(7)];
    await collect(deps, limits(20));
    const all = logs.join("\n");
    expect(all).toContain("asked again: queued (ask 4, link yes");
    expect(all).not.toContain("CSGO-");
    expect(all).not.toContain(String(account));
    expect(all).not.toContain("76561198000000001");
  });
});

describe("answerShape", () => {
  it("tells which fields came, the match's age and the ask, never their content", () => {
    const now = Date.parse("2026-12-23T12:00:00Z");
    const early = answerShape(
      {
        matchid: "3000000000000000001",
        matchtime: 1,
        roundstats_legacy: null,
        roundstatsall: [{}, { map: "", reservation: { account_ids: [5] } }],
      },
      2,
      new Date("2026-12-23T10:30:00Z"),
      now,
    );
    expect(early).toBe(
      "ask 2, link no, match age 1.5 h, 2 round(s), " +
        "present: matchid matchtime roundstatsall last.reservation, " +
        "absent: watchablematchinfo roundstats_legacy last.map last.match_duration",
    );
    expect(answerShape({}, 1, undefined)).toContain("match age unknown, 0 round(s), present: none");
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
