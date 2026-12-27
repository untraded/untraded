// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Against PostgreSQL with the migrations applied (UNTRADED_TEST_DATABASE_URL, set in CI);
// skipped otherwise. Empties the tables it uses.

import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  connectionString,
  type FoundMatch,
  PgStore,
  type Source,
  SourceChangedError,
  UNREADABLE,
  type WaitingMatch,
} from "../src/db.js";

const url = process.env.UNTRADED_TEST_DATABASE_URL;
const pool = url ? new pg.Pool({ connectionString: connectionString(url) }) : undefined;
const key = randomBytes(32);
const store = pool ? new PgStore(pool, key) : undefined;

describe.skipIf(!pool)("PgStore", () => {
  const db = pool as pg.Pool;
  const s = store as PgStore;
  const player = { steamId: "76561198000000001", name: "p1", authCode: "AAAA-11111-BBBB" };

  beforeEach(async () => {
    await db.query("TRUNCATE job, match, app_user CASCADE");
  });
  afterAll(async () => {
    await pool?.end();
  });

  it("adds a followed player with a personal workspace, and reads the source back", async () => {
    const id = await s.addSource({ ...player, shareCode: "CSGO-a" });
    await s.addSource({ ...player, shareCode: "CSGO-b" }); // same user, second source
    const sources = await s.sources();
    expect(sources).toHaveLength(2);
    expect(sources[0]).toEqual({
      id,
      steamId: player.steamId,
      authCode: player.authCode,
      knownShareCode: "CSGO-a",
      refusedShareCode: undefined,
      fresh: true,
    });
    const { rows } = await db.query(
      `SELECT count(*)::int AS n FROM workspace w JOIN membership m ON m.workspace_id = w.id
       WHERE w.kind = 'personal'`,
    );
    expect(rows[0].n).toBe(1);
    const secret = await db.query("SELECT secret FROM ingest_source WHERE id = $1", [id]);
    expect(String(secret.rows[0].secret)).not.toContain(player.authCode);
  });

  it("records a match with its source and download job, and advances the chain", async () => {
    await s.addSource({ ...player, shareCode: "CSGO-a" });
    const [source] = await s.sources();
    if (!source) throw new Error("no source");
    const playedAt = new Date("2026-10-19T20:00:00Z");
    await s.recordMatch(source, {
      shareCode: "CSGO-b",
      matchId: "3000000000000000001",
      url: "http://replay/730/1.dem.bz2",
      playedAt,
      endedAt: new Date("2026-10-19T20:40:00Z"),
    });
    expect(await s.hasMatch("3000000000000000001")).toBe(true);
    expect(await s.hasMatch("3000000000000000002")).toBe(false);
    const match = await db.query(
      "SELECT id, status::text, mode::text, played_at, ended_at FROM match",
    );
    expect(match.rows[0]).toMatchObject({
      status: "downloading",
      mode: "premier",
      played_at: playedAt,
      ended_at: new Date("2026-10-19T20:40:00Z"),
    });
    const job = await db.query("SELECT kind, payload FROM job");
    expect(job.rows).toEqual([
      {
        kind: "download",
        payload: { match_id: match.rows[0].id, url: "http://replay/730/1.dem.bz2" },
      },
    ]);
    expect((await s.sources())[0]?.knownShareCode).toBe("CSGO-b");
  });

  it("records a match without a demo as waiting, with no job", async () => {
    await s.addSource({ ...player, shareCode: "CSGO-a" });
    const [source] = await s.sources();
    if (!source) throw new Error("no source");
    await s.recordMatch(source, {
      shareCode: "CSGO-b",
      matchId: "3000000000000000001",
      url: undefined,
      playedAt: undefined,
      endedAt: undefined,
    });
    const match = await db.query("SELECT status::text FROM match");
    expect(match.rows[0].status).toBe("pending");
    expect((await db.query("SELECT 1 FROM job")).rowCount).toBe(0);
    expect(await s.inFlight(source)).toBe(0); // it does not hold back the player's other matches
  });

  describe("a match whose demo Valve did not give", () => {
    const found = (url?: string, playedAt?: Date): FoundMatch => ({
      shareCode: "CSGO-b",
      matchId: "3000000000000000001",
      url,
      playedAt,
      endedAt: undefined,
    });
    const LINK = "http://replay/730/1.dem.bz2";
    const state = async () => {
      const { rows } = await db.query(
        `SELECT m.status::text, r.asks,
                round(extract(epoch FROM r.next_ask_at - now()) / 60)::int AS minutes,
                (SELECT count(*)::int FROM job WHERE kind = 'download') AS jobs
         FROM match m LEFT JOIN demo_request r ON r.match_id = m.id`,
      );
      return rows[0];
    };
    /** Records the match without a link, and makes it due. */
    const waiting = async (match = found()): Promise<WaitingMatch> => {
      await s.addSource({ ...player, shareCode: "CSGO-a" });
      const [source] = await s.sources();
      if (!source) throw new Error("no source");
      await s.recordMatch(source, match);
      // As recorded: a date to ask again without a link, none while the worker tries one.
      expect(await state()).toEqual(
        match.url
          ? { status: "downloading", asks: 1, minutes: null, jobs: 1 }
          : { status: "pending", asks: 1, minutes: 10, jobs: 0 },
      );
      expect(await s.demosToAsk(10)).toEqual([]);
      if (match.url) return undefined as never;
      return due();
    };
    const due = async (): Promise<WaitingMatch> => {
      await db.query("UPDATE demo_request SET next_ask_at = now() - interval '1 minute'");
      const [one] = await s.demosToAsk(10);
      if (!one) throw new Error("nothing due");
      return one;
    };
    const findLater = (hours: number) =>
      db.query("UPDATE demo_request SET found_at = now() - $1 * interval '1 hour'", [hours]);

    it("keeps its code sealed", async () => {
      const one = await waiting();
      expect(one).toEqual({
        id: expect.any(String),
        sourceId: expect.any(String),
        shareCode: "CSGO-b",
        steamId: player.steamId,
        checkPlayer: false,
        asks: 1,
        playedAt: undefined,
      });
      const { rows } = await db.query("SELECT sealed_code FROM demo_request");
      expect(rows[0].sealed_code.toString("latin1")).not.toContain("CSGO-");
    });

    it("comes back with its code when the worker finds the link dead", async () => {
      await waiting(found(LINK));
      // What the worker writes (`jobs.ask_again`).
      await db.query("UPDATE match SET status = 'pending'");
      expect(await due()).toMatchObject({ shareCode: "CSGO-b", asks: 1 });
    });

    it("is asked for less and less often, then given up after 48 hours", async () => {
      const first = await waiting();
      expect(await s.demoAnswered(first, found())).toBe("waiting");
      expect(await state()).toMatchObject({ status: "pending", asks: 2, minutes: 20 });
      expect(await s.demoAnswered(await due(), found())).toBe("waiting");
      expect(await state()).toMatchObject({ asks: 3, minutes: 40 });
      await findLater(47.5);
      expect(await s.demoAnswered(await due(), found())).toBe("waiting");
      expect(await state()).toMatchObject({ asks: 4, minutes: 30 }); // the last time
      await findLater(48);
      expect(await s.demoAnswered(await due(), found())).toBe("over");
      expect(await state()).toEqual({ status: "unavailable", asks: null, minutes: null, jobs: 0 });
    });

    it("gets one download job once Valve gives its link, ranked by the date it brings", async () => {
      const one = await waiting();
      const answers = await Promise.all([
        s.demoAnswered(one, found(LINK, new Date())),
        s.demoAnswered(one, found(LINK, new Date())),
      ]);
      expect(answers.sort()).toEqual(["changed", "queued"]);
      expect(await s.demoAnswered(one, found(LINK))).toBe("changed");
      expect(await state()).toEqual({ status: "downloading", asks: 2, minutes: null, jobs: 1 });
      expect((await db.query("SELECT priority FROM job")).rows).toEqual([{ priority: 10 }]);
      expect(await s.settleDemos()).toBe(0); // the request stays until the download is over
      expect(await state()).toMatchObject({ status: "downloading", asks: 2 });
    });

    it("writes nothing for a player who paused, withdrew or left meanwhile", async () => {
      const one = await waiting();
      const before = await state();
      const refused = async () => {
        expect(await s.demosToAsk(10)).toEqual([]);
        expect(await s.demoAnswered(one, found(LINK))).toBe("changed");
        await s.demoNotAnswered(one);
        await s.refuseDemo(one);
        expect(await state()).toEqual(before);
      };
      await db.query("UPDATE ingest_source SET enabled = false");
      await refused();
      expect(await s.settleDemos()).toBe(0); // a pause may end
      await db.query("UPDATE ingest_source SET enabled = true");
      await db.query("UPDATE app_user SET deleted_at = now()");
      await refused();
      await db.query("UPDATE app_user SET deleted_at = NULL");
      await s.recordConsent(player.steamId, {
        textVersion: "1",
        analysis: false,
        researchCorpus: false,
      });
      await refused();
      expect(await s.settleDemos()).toBe(1);
      expect(await state()).toMatchObject({ status: "unavailable", asks: null });
    });

    it("is asked again later when the Game Coordinator did not answer, a day more at most", async () => {
      const one = await waiting();
      await s.demoNotAnswered(one);
      expect(await state()).toMatchObject({ status: "pending", asks: 2, minutes: 20 });
      await findLater(50);
      await s.demoNotAnswered(await due());
      expect(await state()).toMatchObject({ status: "pending", asks: 3, minutes: 60 });
      expect(await s.settleDemos()).toBe(0);
      await findLater(73);
      expect(await s.settleDemos()).toBe(1);
      expect(await state()).toMatchObject({ status: "unavailable", asks: null });
    });

    it("is forgotten when it is not the player's: another player's chain may bring it", async () => {
      const one = await waiting({ ...found(), checkPlayer: true });
      expect(one.checkPlayer).toBe(true);
      await s.refuseDemo(one);
      expect(await s.hasMatch(found().matchId)).toBe(false);
      expect((await db.query("SELECT 1 FROM match")).rowCount).toBe(0);
      expect((await s.sources())[0]?.refusedShareCode).toBe("CSGO-b"); // not asked for again
    });

    it("stays to be checked while Valve does not say who played", async () => {
      const one = await waiting({ ...found(), checkPlayer: true });
      expect(await s.demoAnswered(one, found(LINK))).toBe("queued");
      await db.query("UPDATE match SET status = 'pending'"); // the link was dead
      expect((await due()).checkPlayer).toBe(true);
    });

    it("is given up with the source that brought it", async () => {
      await waiting();
      const [source] = await s.sources();
      await s.removeSource((source as { id: string }).id);
      expect(await state()).toMatchObject({ status: "pending", asks: null });
      expect(await s.settleDemos()).toBe(1);
      expect(await state()).toMatchObject({ status: "unavailable" });
    });

    describe("found by another followed player too", () => {
      const other = { steamId: "76561198000000002", name: "p2", authCode: "CCCC-22222-DDDD" };
      /** The other player's chain reaches the match. */
      const reach = async (checkPlayer = false) => {
        await s.addSource({ ...other, shareCode: "CSGO-x" });
        const theirs = (await s.sources()).find((one) => one.steamId === other.steamId);
        if (!theirs) throw new Error("no source");
        return s.joinMatch(theirs, "CSGO-theirs", found().matchId, checkPlayer);
      };
      const withdraw = (steamId: string) =>
        s.recordConsent(steamId, { textVersion: "1", analysis: false, researchCorpus: false });
      const followers = async () =>
        (await db.query("SELECT count(*)::int AS n FROM match_follower")).rows[0].n;
      const owner = async () =>
        (
          await db.query(
            `SELECT u.steam_id::text AS id FROM match_source ms
             JOIN ingest_source s ON s.id = ms.source_id JOIN app_user u ON u.id = s.user_id`,
          )
        ).rows[0]?.id;

      it("stays the first one's while they are followed", async () => {
        await waiting();
        expect(await reach()).toBe("joined");
        expect((await s.sources()).map((one) => one.knownShareCode)).toContain("CSGO-theirs");
        const { rows } = await db.query("SELECT sealed_code FROM match_follower");
        expect(rows).toHaveLength(1);
        expect(rows[0].sealed_code.toString("latin1")).not.toContain("CSGO-");
        expect(await s.settleDemos()).toBe(0);
        expect(await due()).toMatchObject({ steamId: player.steamId });
        expect(await followers()).toBe(1);
      });

      it.each([
        ["withdraws", () => withdraw(player.steamId)],
        ["pauses", () => db.query("UPDATE ingest_source SET enabled = false")],
        ["asks for erasure", () => db.query("SELECT request_erasure($1)", [player.steamId])],
        [
          "is removed",
          async () => {
            const one = (await s.sources()).find((two) => two.steamId === player.steamId);
            await s.removeSource((one as { id: string }).id);
          },
        ],
      ])("goes to the other when the first one %s", async (what, leaves) => {
        await waiting({ ...found(), checkPlayer: true });
        if (what === "pauses") {
          await leaves(); // before the other's source exists
          await reach();
        } else {
          await reach();
          await leaves();
        }
        expect(await s.settleDemos()).toBe(0);
        const theirs = await due();
        expect(theirs).toMatchObject({
          steamId: other.steamId,
          shareCode: "CSGO-theirs",
          checkPlayer: false,
        });
        expect(await owner()).toBe(other.steamId);
        expect(await followers()).toBe(what === "pauses" ? 1 : 0);
        expect(await s.demoAnswered(theirs, found(LINK))).toBe("queued");
      });

      it("goes to the other while its link is tried, and is asked for again if it is dead", async () => {
        await waiting(found(LINK));
        await reach();
        await withdraw(player.steamId);
        expect(await s.settleDemos()).toBe(0);
        expect(await state()).toEqual({ status: "downloading", asks: 1, minutes: null, jobs: 1 });
        await db.query("UPDATE match SET status = 'pending'"); // `jobs.ask_again`
        expect(await due()).toMatchObject({ steamId: other.steamId });
      });

      it("waits for the worker to let the match go", async () => {
        await waiting();
        await reach();
        await withdraw(player.steamId);
        const worker = await db.connect();
        try {
          await worker.query("BEGIN");
          await worker.query("SELECT 1 FROM match FOR UPDATE");
          expect(await s.settleDemos()).toBe(0);
          expect(await state()).toMatchObject({ status: "pending", asks: null }); // the code is gone
        } finally {
          await worker.query("ROLLBACK");
          worker.release();
        }
        expect(await s.settleDemos()).toBe(0);
        expect(await due()).toMatchObject({ steamId: other.steamId });
      });

      it("is not held up by a match the worker is at work on", async () => {
        await waiting();
        const worker = await db.connect();
        try {
          await worker.query("BEGIN");
          await worker.query("SELECT 1 FROM match FOR UPDATE");
          expect(await reach()).toBe("busy");
        } finally {
          await worker.query("ROLLBACK");
          worker.release();
        }
        expect((await s.sources()).map((one) => one.knownShareCode)).toContain("CSGO-x");
        expect(await followers()).toBe(0);
      });

      it("comes back to a player who paused when the other leaves in turn", async () => {
        await waiting();
        await db.query("UPDATE ingest_source SET enabled = false");
        await reach();
        expect(await s.settleDemos()).toBe(0);
        expect(await owner()).toBe(other.steamId);
        await db.query("UPDATE ingest_source SET enabled = true");
        await withdraw(other.steamId);
        expect(await s.settleDemos()).toBe(0);
        expect(await due()).toMatchObject({ steamId: player.steamId, shareCode: "CSGO-b" });
        expect(await followers()).toBe(0);
      });

      it("stays to be checked for a player who gave its code themselves", async () => {
        await waiting();
        await reach(true);
        await withdraw(player.steamId);
        await s.settleDemos();
        expect(await due()).toMatchObject({ steamId: other.steamId, checkPlayer: true });
      });

      it("stays the first one's when only its request is gone", async () => {
        await waiting(found(LINK));
        await reach();
        await db.query("DELETE FROM demo_request"); // `untraded-worker retry-failed`
        expect(await s.settleDemos()).toBe(0);
        expect(await owner()).toBe(player.steamId);
        expect(await followers()).toBe(1);
      });

      it("does not hold up the other's chain while its demo is analysed", async () => {
        await waiting();
        await db.query("UPDATE match SET status = 'parsing'");
        const worker = await db.connect();
        try {
          await worker.query("BEGIN");
          await worker.query("SELECT 1 FROM match FOR UPDATE");
          expect(await reach()).toBe("joined");
          // Their erasure may be what holds it, then.
          await withdraw(player.steamId);
          const [theirs] = await s.sources();
          const again = s.joinMatch(theirs as Source, "CSGO-later", found().matchId);
          expect(await again).toBe("busy");
        } finally {
          await worker.query("ROLLBACK");
          worker.release();
        }
        expect((await s.sources()).map((one) => one.knownShareCode)).toContain("CSGO-theirs");
      });

      it("stays refused when its demo was a Competitive match", async () => {
        await waiting();
        // What the worker writes (`jobs.ParseJob`).
        await db.query("UPDATE match SET status = 'unavailable', demo_key = 'demos/x.dem.bz2'");
        await withdraw(player.steamId);
        expect(await reach()).toBe("joined");
        expect(await s.settleDemos()).toBe(0);
        expect(await state()).toMatchObject({ status: "unavailable", asks: null });
        expect(await followers()).toBe(0);
      });

      it("is not refused for the first one once it is the other's", async () => {
        const one = await waiting({ ...found(), checkPlayer: true });
        await reach();
        await db.query("SELECT hand_over_match(id) FROM match"); // an erasure, meanwhile
        await s.refuseDemo(one);
        expect(await s.demoAnswered(one, found(LINK))).toBe("changed");
        expect(await due()).toMatchObject({ steamId: other.steamId });
      });

      it("is given up when the other left too", async () => {
        await waiting();
        await reach();
        await withdraw(player.steamId);
        await withdraw(other.steamId);
        expect(await s.settleDemos()).toBe(1);
        expect(await followers()).toBe(0);
        expect(await state()).toMatchObject({ status: "unavailable", asks: null });
      });

      it("is asked for again when the other reaches it after it was given up for the first one", async () => {
        await waiting();
        await withdraw(player.steamId);
        expect(await s.settleDemos()).toBe(1);
        expect(await reach()).toBe("joined");
        expect(await state()).toMatchObject({ status: "pending", asks: 1 });
        expect(await due()).toMatchObject({ steamId: other.steamId, shareCode: "CSGO-theirs" });
        expect(await owner()).toBe(other.steamId);
      });

      it("stays given up when Valve never had its demo", async () => {
        await waiting();
        await findLater(73);
        expect(await s.settleDemos()).toBe(1);
        expect(await reach()).toBe("joined");
        expect(await state()).toMatchObject({ status: "unavailable", asks: null });
        expect(await followers()).toBe(0);
      });

      it("stays when it was not the first one's", async () => {
        const one = await waiting({ ...found(), checkPlayer: true });
        await reach();
        await s.refuseDemo(one);
        expect(await due()).toMatchObject({ steamId: other.steamId, checkPlayer: false });
      });

      it("keeps no code once the match is analysed", async () => {
        await waiting();
        await reach();
        await db.query("UPDATE match SET status = 'ready'");
        expect(await s.settleDemos()).toBe(0);
        expect(await followers()).toBe(0);
      });

      it("is the other's to bring when it is not known", async () => {
        await waiting();
        await db.query("DELETE FROM match");
        expect(await reach()).toBe("unknown");
        expect((await s.sources()).map((one) => one.knownShareCode)).toContain("CSGO-x");
      });
    });

    it("leaves alone the demos players send, and the matches given up before", async () => {
      await db.query(
        `WITH m AS (INSERT INTO match (mode, status) VALUES ('faceit', 'pending') RETURNING id)
         INSERT INTO match_source (match_id, kind, external_id) SELECT id, 'upload', 'x' FROM m`,
      );
      await db.query(
        `WITH m AS (INSERT INTO match (mode, status, error)
                    VALUES ('premier', 'unavailable', 'before') RETURNING id)
         INSERT INTO match_source (match_id, kind, external_id) SELECT id, 'valve_bot', 'y' FROM m`,
      );
      expect(await s.settleDemos()).toBe(0);
      expect(await s.demosToAsk(10)).toEqual([]);
      const { rows } = await db.query("SELECT status::text, error FROM match ORDER BY status");
      expect(rows).toEqual([
        { status: "pending", error: null },
        { status: "unavailable", error: "before" },
      ]);
    });

    it("forgets the code of a match another version of the worker settled", async () => {
      await waiting(found(LINK));
      await db.query("UPDATE match SET status = 'unavailable', error = 'demo gone'");
      expect(await s.settleDemos()).toBe(0);
      expect(await state()).toMatchObject({ status: "unavailable", asks: null });
    });

    it("asks for the matches just played first, those left unanswered last", async () => {
      await s.addSource({ ...player, shareCode: "CSGO-a" });
      const [source] = await s.sources();
      if (!source) throw new Error("no source");
      const days = (n: number) => new Date(Date.now() - n * 86_400_000);
      for (const [n, playedAt] of [days(20), days(0.1), days(3)].entries()) {
        await s.recordMatch(source, { ...found(undefined, playedAt), matchId: `${n}` });
      }
      await db.query("UPDATE demo_request SET next_ask_at = now()");
      const asked = await s.demosToAsk(2);
      expect(asked).toHaveLength(2);
      expect((asked[0]?.playedAt as Date) > (asked[1]?.playedAt as Date)).toBe(true);
      expect((asked[1]?.playedAt as Date) > days(4)).toBe(true);
      await s.demoNotAnswered(asked[0] as WaitingMatch);
      await db.query("UPDATE demo_request SET next_ask_at = now()");
      const again = await s.demosToAsk(3);
      expect(again.map((w) => w.id).at(-1)).toBe(asked[0]?.id);
      // Among those left unanswered, the one due for the longest first, not the last played.
      await s.demoNotAnswered(again[0] as WaitingMatch);
      await db.query(
        `UPDATE demo_request SET next_ask_at = now() - interval '1 minute'
           * (CASE match_id WHEN $1 THEN 1 WHEN $2 THEN 2 ELSE 0 END)`,
        [asked[0]?.id, again[0]?.id],
      );
      const turns = await s.demosToAsk(3);
      expect(turns.slice(1).map((w) => w.id)).toEqual([again[0]?.id, asked[0]?.id]);
    });
  });

  it("queues a match just played before the backfill, and counts the matches on their way", async () => {
    await s.addSource({ ...player, shareCode: "CSGO-a" });
    const [source] = await s.sources();
    if (!source) throw new Error("no source");
    const hours = (h: number) => new Date(Date.now() - h * 3_600_000);
    const found = (n: number, playedAt: Date | undefined) => ({
      shareCode: `CSGO-${n}`,
      matchId: `300000000000000000${n}`,
      url: `http://replay/730/${n}.dem.bz2`,
      playedAt,
      endedAt: undefined,
    });
    await s.recordMatch(source, found(1, hours(24 * 20))); // a new player's past month
    await s.recordMatch(source, found(2, undefined)); // undated: cannot tell it is recent
    await s.recordMatch(source, found(3, hours(2))); // just played
    const jobs = await db.query("SELECT priority FROM job ORDER BY id");
    expect(jobs.rows.map((r) => r.priority)).toEqual([0, 0, 10]);
    expect(await s.inFlight(source)).toBe(3);
    await db.query(
      `UPDATE match SET status = CASE played_at IS NULL WHEN true THEN 'failed'
                                ELSE 'parsing' END::match_status`,
    );
    expect(await s.inFlight(source)).toBe(2);
    await db.query("UPDATE match SET status = 'ready' WHERE status = 'parsing'");
    expect(await s.inFlight(source)).toBe(0);
  });

  it("queues the reports of the matches another player already brought, once", async () => {
    await s.addSource({ ...player, shareCode: "CSGO-a" });
    const [source] = await s.sources();
    if (!source) throw new Error("no source");
    const add = async (kind: string, status: string, steamId = player.steamId) => {
      const { rows } = await db.query(
        `INSERT INTO match (mode, played_at, status) VALUES ('premier', now(), $1) RETURNING id`,
        [status],
      );
      const id = rows[0].id as string;
      await db.query("INSERT INTO match_source (match_id, kind, external_id) VALUES ($1, $2, $3)", [
        id,
        kind,
        id,
      ]);
      await db.query(
        `INSERT INTO player (steam_id, last_name) VALUES ($1, 'x') ON CONFLICT DO NOTHING`,
        [steamId],
      );
      await db.query(
        `INSERT INTO match_player (match_id, steam_id, team, name, rounds_on_team)
         VALUES ($1, $2, 'A', 'x', 20)`,
        [id, steamId],
      );
      return id;
    };
    const mine = await add("valve_bot", "ready");
    await add("upload", "ready"); // someone else's demo: it counts for its sender only
    await add("valve_bot", "parsing"); // its analysis queues the report
    await add("valve_bot", "ready", "76561198000000002");
    expect(await s.joinKnownMatches(source)).toBe(1);
    expect(await s.joinKnownMatches(source)).toBe(0);
    const { rows } = await db.query("SELECT kind, payload, priority FROM job ORDER BY priority");
    expect(rows).toEqual([
      {
        kind: "session",
        payload: { steam_id: player.steamId, match_id: mine, follow: false },
        priority: 12,
      },
      { kind: "refresh_team_access", payload: { steam_id: player.steamId }, priority: 13 },
    ]);
    const earlier = await add("valve_bot", "ready");
    const later = await add("valve_bot", "ready");
    await db.query("UPDATE match SET played_at = now() - interval '2 days' WHERE id = $1", [
      earlier,
    ]);
    const old = await add("valve_bot", "ready");
    await db.query("UPDATE match SET played_at = now() - interval '31 days' WHERE id = $1", [old]);
    expect(await s.joinKnownMatches(source)).toBe(2);
    const jobs = await db.query(
      `SELECT payload ->> 'match_id' AS id, priority FROM job
       WHERE payload ->> 'match_id' <> $1 ORDER BY priority`,
      [mine],
    );
    expect(jobs.rows).toEqual([
      { id: earlier, priority: -1 },
      { id: later, priority: 12 },
    ]);
  });

  it("writes nothing for a player who changed codes, withdrew or left meanwhile", async () => {
    const id = await s.addSource({ ...player, shareCode: "CSGO-a" });
    const found = {
      shareCode: "CSGO-b",
      matchId: "3000000000000000001",
      url: "http://replay/730/1.dem.bz2",
      playedAt: new Date(),
      endedAt: undefined,
    };
    const refused = async (change: string, undo: string) => {
      const [source] = await s.sources();
      if (!source) throw new Error("no source");
      await db.query(change);
      await expect(s.recordMatch(source, found)).rejects.toThrow(SourceChangedError);
      await expect(s.advance(source, "CSGO-b")).rejects.toThrow(SourceChangedError);
      expect((await db.query("SELECT 1 FROM match UNION ALL SELECT 1 FROM job")).rowCount).toBe(0);
      if (undo) await expect(s.joinKnownMatches(source)).rejects.toThrow(SourceChangedError);
      if (undo) await db.query(undo);
      return source;
    };
    await refused(
      "UPDATE ingest_source SET enabled = false",
      "UPDATE ingest_source SET enabled = true",
    );
    await refused(
      "UPDATE app_user SET deleted_at = now()",
      "UPDATE app_user SET deleted_at = NULL",
    );
    const stale = await refused(
      `UPDATE ingest_source SET config = config || '{"known_share_code": "CSGO-older"}'`,
      "",
    );
    await s.sourceDone(stale, "412: about the previous code");
    const [info] = await s.listSources();
    expect(info).toMatchObject({ id, knownShareCode: "CSGO-older", lastError: undefined });
  });

  it("gives a start code up after three failures, and counts a new one afresh", async () => {
    await s.addSource({ ...player, shareCode: "CSGO-a" });
    const [source] = await s.sources();
    if (!source) throw new Error("no source");
    expect(await s.startFailed(source, "CSGO-a")).toBe(false);
    expect(await s.startFailed(source, "CSGO-a")).toBe(false);
    expect(await s.startFailed(source, "CSGO-b")).toBe(false);
    expect(await s.startFailed(source, "CSGO-b")).toBe(false);
    expect(await s.startFailed(source, "CSGO-b")).toBe(true);
    expect((await s.sources())[0]?.refusedShareCode).toBe("CSGO-b");
  });

  it("remembers a refused start code, and lists the others", async () => {
    await s.addSource({ ...player, shareCode: "CSGO-a" });
    const [source] = await s.sources();
    if (!source) throw new Error("no source");
    expect(await s.startCodes()).toEqual([{ id: source.id, code: "CSGO-a", fresh: true }]);
    await s.refuseStart(source, "CSGO-a");
    expect(await s.startCodes()).toEqual([]);
    expect((await s.sources())[0]?.refusedShareCode).toBe("CSGO-a");
    await s.updateSource(source.id, { shareCode: "CSGO-b" });
    expect(await s.startCodes()).toEqual([{ id: source.id, code: "CSGO-b", fresh: true }]);
    await s.refuseStart(source, "CSGO-b");
    await s.updateSource(source.id, { shareCode: "CSGO-b" }); // given again: tried again
    expect(await s.startCodes()).toHaveLength(1);
    const [changed] = await s.sources();
    await s.sourceDone(changed as typeof source, undefined);
    expect((await s.sources())[0]?.fresh).toBe(false);
  });

  it("records the outcome of a round on the source", async () => {
    await s.addSource({ ...player, shareCode: "CSGO-a" });
    const [source] = await s.sources();
    if (!source) throw new Error("no source");
    await s.sourceDone(source, "412: fresh code needed");
    await s.advance(source, "CSGO-c");
    let row = (await db.query("SELECT last_error, last_success_at, config FROM ingest_source"))
      .rows[0];
    expect(row).toMatchObject({ last_error: "412: fresh code needed", last_success_at: null });
    expect(row.config.known_share_code).toBe("CSGO-c");
    await s.sourceDone(source, undefined);
    row = (await db.query("SELECT last_error, last_success_at FROM ingest_source")).rows[0];
    expect(row.last_error).toBeNull();
    expect(row.last_success_at).not.toBeNull();
  });

  it("lists, finds, changes, pauses and removes a source", async () => {
    const id = await s.addSource({ ...player, shareCode: "CSGO-a" });
    await db.query("UPDATE ingest_source SET last_error = '403' WHERE id = $1", [id]);
    const [listed] = await s.listSources();
    expect(listed).toMatchObject({ id, steamId: player.steamId, name: "p1", enabled: true });
    expect(JSON.stringify(listed)).not.toContain(player.authCode);
    expect(await s.findSource({ steamId: player.steamId })).toBe(id);
    expect(await s.findSource({ id })).toBe(id);

    // A new code clears the error, and the collector reads the new values.
    await s.updateSource(id, { shareCode: "CSGO-z", authCode: "CCCC-22222-DDDD" });
    expect(await s.sources()).toEqual([
      {
        id,
        steamId: player.steamId,
        authCode: "CCCC-22222-DDDD",
        knownShareCode: "CSGO-z",
        refusedShareCode: undefined,
        fresh: true,
      },
    ]);
    expect((await s.listSources())[0]?.lastError).toBeUndefined();

    await s.updateSource(id, { enabled: false });
    expect(await s.sources()).toEqual([]);
    await s.updateSource(id, { enabled: true });
    expect(await s.sources()).toHaveLength(1);

    // A second source makes the SteamID ambiguous.
    const other = await s.addSource({ ...player, shareCode: "CSGO-b" });
    await expect(s.findSource({ steamId: player.steamId })).rejects.toThrow(/several sources/);

    // Removing keeps the player's matches, without their source.
    const [source] = await s.sources();
    if (!source) throw new Error("no source");
    await s.recordMatch(source, {
      shareCode: "CSGO-y",
      matchId: "3000000000000000009",
      url: "http://replay/730/9.dem.bz2",
      playedAt: undefined,
      endedAt: undefined,
    });
    await s.removeSource(id);
    await s.removeSource(other);
    expect(await s.listSources()).toEqual([]);
    const kept = await db.query(
      "SELECT source_id FROM match_source WHERE external_id = '3000000000000000009'",
    );
    expect(kept.rows).toEqual([{ source_id: null }]);
    await expect(s.removeSource(id)).rejects.toThrow(/no such source/);
    await expect(s.findSource({ id })).rejects.toThrow(/no such source/);
  });

  describe("a code UNTRADED_SECRET_KEY does not open", () => {
    const logs: string[] = [];
    /** The collector restarted with another key. */
    const changed = new PgStore(db, randomBytes(32), (line) => logs.push(line));
    const same = new PgStore(db, key, (line) => logs.push(line));
    const authCode = (n: number) => `AAAA-1111${n}-BBBB`;
    let ids: string[];

    beforeEach(async () => {
      logs.length = 0;
      ids = [];
      for (const n of [1, 2, 3]) {
        const steamId = `7656119800000000${n}`;
        ids.push(
          await s.addSource({
            steamId,
            name: `p${n}`,
            authCode: authCode(n),
            shareCode: `CSGO-${n}`,
          }),
        );
      }
    });
    const errors = async () =>
      (await db.query("SELECT last_error FROM ingest_source ORDER BY created_at")).rows.map(
        (row) => row.last_error,
      );
    const secrets = async () =>
      (await db.query("SELECT secret FROM ingest_source ORDER BY created_at")).rows.map((row) =>
        row.secret.toString("hex"),
      );
    const damage = (id: string | undefined) =>
      db.query(
        "UPDATE ingest_source SET secret = set_byte(secret, 14, 255 - get_byte(secret, 14)) WHERE id = $1",
        [id],
      );
    const read = (sources: Source[]) => sources.map((source) => source.authCode);
    /** No code, share code or Steam ID in the logs. */
    const discreet = () => expect(logs.join()).not.toMatch(/AAAA|CSGO|7656119/);

    it("is skipped, and the other players are still followed", async () => {
      await damage(ids[1]);
      expect(read(await same.sources())).toEqual([authCode(1), authCode(3)]);
      expect(await errors()).toEqual([null, UNREADABLE, null]);
      expect(logs).toEqual([expect.stringMatching(/^1 source\(s\) skipped/)]);
      expect(logs[0]).toContain(ids[1]);
      discreet();
      // Never hurried between two rounds: it would use up the new players' share.
      expect((await same.startCodes()).map((start) => start.id)).toEqual([ids[0], ids[2]]);
      // The others' rounds do not touch it.
      for (const source of await same.sources()) await same.sourceDone(source, undefined);
      expect(await errors()).toEqual([null, UNREADABLE, null]);
    });

    it("works again once its player gives their codes again", async () => {
      expect(await changed.sources()).toEqual([]);
      await changed.updateSource(ids[1] as string, {
        shareCode: "CSGO-z",
        authCode: "CCCC-22222-DDDD",
      });
      expect(await errors()).toEqual([UNREADABLE, null, UNREADABLE]);
      expect(await changed.startCodes()).toEqual([{ id: ids[1], code: "CSGO-z", fresh: true }]);
      const sources = await changed.sources();
      expect(read(sources)).toEqual(["CCCC-22222-DDDD"]);
      const [source] = sources;
      if (!source) throw new Error("no source");
      await changed.recordMatch(source, {
        shareCode: "CSGO-y",
        matchId: "3000000000000000001",
        url: "http://replay/730/1.dem.bz2",
        playedAt: undefined,
        endedAt: undefined,
      });
      await changed.sourceDone(source, undefined);
      expect(await errors()).toEqual([UNREADABLE, null, UNREADABLE]);
    });

    it("says once a round that the key is wrong when it opens none, and changes no code", async () => {
      const before = await secrets();
      expect(await changed.sources()).toEqual([]);
      expect(logs).toEqual([expect.stringMatching(/opens none of the 3 .*probably not the key/)]);
      discreet();
      await changed.sources();
      expect(logs).toHaveLength(2);
      expect(await errors()).toEqual([UNREADABLE, UNREADABLE, UNREADABLE]);
      expect(await secrets()).toEqual(before);
    });

    it("works again by itself with the former key, on a paused source too", async () => {
      await changed.sources();
      await db.query("UPDATE ingest_source SET enabled = false WHERE id = $1", [ids[2]]);
      logs.length = 0;
      expect(read(await same.sources())).toEqual([authCode(1), authCode(2)]);
      expect(await errors()).toEqual([null, null, null]);
      expect(logs).toEqual([]);
    });

    it("leaves Steam's own errors alone", async () => {
      await db.query("UPDATE ingest_source SET last_error = '403' WHERE id = $1", [ids[0]]);
      await same.sources();
      expect(await errors()).toEqual(["403", null, null]);
    });

    it("does not mark a player who gives their codes meanwhile", async () => {
      let given = false;
      const racing = {
        query: async (text: string, values: unknown[]) => {
          const result = await db.query(text, values);
          if (!given) {
            given = true;
            await changed.updateSource(ids[0] as string, { authCode: "CCCC-22222-DDDD" });
          }
          return result;
        },
      } as unknown as pg.Pool;
      const late = new PgStore(racing, randomBytes(32), () => {});
      expect(await late.sources()).toEqual([]);
      expect(await errors()).toEqual([null, UNREADABLE, UNREADABLE]);
    });

    it("does not hold back the demos asked for again, and is asked for with the former key", async () => {
      const [first, second] = await s.sources();
      if (!first || !second) throw new Error("no source");
      const match = (n: number, days: number): FoundMatch => ({
        shareCode: `CSGO-m${n}`,
        matchId: `${n}`,
        url: undefined,
        playedAt: new Date(Date.now() - days * 86_400_000),
        endedAt: undefined,
      });
      await s.recordMatch(first, match(1, 1)); // the last played: it would go first
      await s.recordMatch(second, match(2, 2));
      await db.query("UPDATE demo_request SET next_ask_at = now() - interval '1 minute'");
      await db.query(
        "UPDATE demo_request SET sealed_code = set_byte(sealed_code, 14, 255 - get_byte(sealed_code, 14)) WHERE source_id = $1",
        [first.id],
      );
      expect((await same.demosToAsk(1)).map((w) => w.shareCode)).toEqual(["CSGO-m2"]);
      expect(logs).toEqual([expect.stringMatching(/^1 match\(es\) not asked for again/)]);
      discreet();
      expect(await changed.demosToAsk(5)).toEqual([]);
      expect((await same.demosToAsk(5)).map((w) => w.shareCode)).toEqual(["CSGO-m2"]);
      // Given up like the others when its time is over.
      await db.query("UPDATE demo_request SET found_at = now() - interval '73 hours'");
      expect(await changed.settleDemos()).toBe(2);
    });
  });

  it("records consent with the source, then each change as a new row", async () => {
    await s.addSource({
      ...player,
      shareCode: "CSGO-a",
      consent: { textVersion: "1", analysis: true, researchCorpus: false },
    });
    expect((await s.listSources())[0]?.consent).toEqual({
      textVersion: "1",
      analysis: true,
      researchCorpus: false,
    });

    await s.recordConsent(player.steamId, {
      textVersion: "2",
      analysis: true,
      researchCorpus: true,
    });
    expect((await s.listSources())[0]?.consent?.researchCorpus).toBe(true);

    // Withdrawing keeps the version, and never leaves box 2 ticked.
    await s.recordConsent(player.steamId, {
      textVersion: undefined,
      analysis: false,
      researchCorpus: true,
    });
    expect((await s.listSources())[0]?.consent).toEqual({
      textVersion: "2",
      analysis: false,
      researchCorpus: false,
    });
    const history = await db.query("SELECT text_version FROM consent ORDER BY id");
    expect(history.rows.map((r) => r.text_version)).toEqual(["1", "2", "2"]);

    await expect(
      s.recordConsent("76561198000000099", {
        textVersion: "1",
        analysis: true,
        researchCorpus: false,
      }),
    ).rejects.toThrow(/no such player/);
  });

  it("stops following a player whose consent is withdrawn, until they agree again", async () => {
    const id = await s.addSource({ ...player, shareCode: "CSGO-a" }); // never answered: followed
    await s.updateSource(id, { enabled: false });
    await s.updateSource(id, { enabled: true });
    const [source] = await s.sources();
    if (!source) throw new Error("no source");
    const withdrawn = { textVersion: "1", analysis: false, researchCorpus: false };
    const jobs = async () =>
      (await db.query("SELECT payload FROM job WHERE kind = 'refresh_team_access'")).rows;

    await s.recordConsent(player.steamId, withdrawn);
    expect((await s.listSources())[0]?.enabled).toBe(false);
    expect(await jobs()).toEqual([{ payload: { steam_id: player.steamId } }]);
    await expect(s.updateSource(id, { enabled: true })).rejects.toThrow(/withdrew/);
    await expect(s.addSource({ ...player, shareCode: "CSGO-b" })).rejects.toThrow(/withdrew/);
    expect(await s.listSources()).toHaveLength(1);

    // Whatever turned it on again, and in the middle of a round.
    await db.query("UPDATE ingest_source SET enabled = true");
    expect(await s.sources()).toEqual([]);
    expect(await s.startCodes()).toEqual([]);
    await expect(s.advance(source, "CSGO-b")).rejects.toThrow(SourceChangedError);
    await expect(s.joinKnownMatches(source)).rejects.toThrow(SourceChangedError);

    await s.updateSource(id, { enabled: false });
    await s.recordConsent(player.steamId, { ...withdrawn, analysis: true });
    expect(await s.sources()).toEqual([]); // paused still
    await expect(s.addSource({ ...player, shareCode: "CSGO-b" })).rejects.toThrow(/paused/);
    await s.updateSource(id, { enabled: true });
    expect(await s.sources()).toHaveLength(1);
  });

  it("leaves the teams of a player who withdraws, unless they are the last owner of one", async () => {
    const mate = { ...player, steamId: "76561198000000002", name: "p2" };
    const id = await s.addSource({ ...player, shareCode: "CSGO-a" });
    await s.addSource({ ...mate, shareCode: "CSGO-b" });
    const withdrawn = { textVersion: "1", analysis: false, researchCorpus: false };
    await db.query(
      `WITH team AS (INSERT INTO workspace (kind, name, slug, created_by)
                     SELECT 'team', 't', 'team-withdraw', id FROM app_user WHERE steam_id = $1
                     RETURNING id),
            role AS (INSERT INTO workspace_role (workspace_id, name, permissions)
                     SELECT id, r.name, r.permissions FROM team,
                       (VALUES ('owner', ARRAY['*']), ('player', ARRAY['matches.read']))
                         AS r (name, permissions)
                     RETURNING id, workspace_id, name)
       INSERT INTO membership (workspace_id, user_id, role_id)
       SELECT role.workspace_id, u.id, role.id FROM role
       JOIN app_user u ON u.steam_id = CASE role.name WHEN 'owner' THEN $1::bigint ELSE $2 END`,
      [player.steamId, mate.steamId],
    );
    const members = async () =>
      (
        await db.query(
          `SELECT u.steam_id::text FROM membership m JOIN app_user u ON u.id = m.user_id
           JOIN workspace w ON w.id = m.workspace_id AND w.kind = 'team' ORDER BY 1`,
        )
      ).rows.map((r) => r.steam_id);
    expect(await members()).toEqual([player.steamId, mate.steamId]);

    // As on the site: the owner hands the team over first, and nothing is recorded until then.
    await expect(s.recordConsent(player.steamId, withdrawn)).rejects.toThrow(/owns a team/);
    const owner = (await s.listSources()).find((source) => source.id === id);
    expect(owner).toMatchObject({ enabled: true, consent: undefined });

    await s.recordConsent(mate.steamId, withdrawn);
    expect(await members()).toEqual([player.steamId]);
    expect((await s.sources()).map((source) => source.steamId)).toEqual([player.steamId]);
    // The end of their agreement to the team is kept, as when they leave it on the site.
    const ended = await db.query(
      `SELECT u.steam_id::text, a.accepted, a.recorded_by FROM team_agreement a
       JOIN app_user u ON u.id = a.user_id`,
    );
    expect(ended.rows).toEqual([
      { steam_id: mate.steamId, accepted: false, recorded_by: "consent withdrawn" },
    ]);
  });

  it("refuses a withdrawal with no version to keep", async () => {
    await s.addSource({ ...player, shareCode: "CSGO-a" });
    await expect(
      s.recordConsent(player.steamId, {
        textVersion: undefined,
        analysis: false,
        researchCorpus: false,
      }),
    ).rejects.toThrow(/--text-version/);
  });
});
