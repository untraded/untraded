// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Against PostgreSQL with the migrations applied (UNTRADED_TEST_DATABASE_URL, set in CI);
// skipped otherwise. Empties the tables it uses.

import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { connectionString, PgStore, SourceChangedError } from "../src/db.js";

const url = process.env.UNTRADED_TEST_DATABASE_URL;
const pool = url ? new pg.Pool({ connectionString: connectionString(url) }) : undefined;
const store = pool ? new PgStore(pool, randomBytes(32)) : undefined;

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

  it("records a match without a demo as unavailable, with no job", async () => {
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
    expect(match.rows[0].status).toBe("unavailable");
    expect((await db.query("SELECT 1 FROM job")).rowCount).toBe(0);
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
