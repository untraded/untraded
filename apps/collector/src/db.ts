// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// What the collector reads and writes in the database (ADR 0011). It connects with the
// services role, which bypasses row-level security, like the worker.

import { randomUUID } from "node:crypto";
import type pg from "pg";
import { decrypt, encrypt } from "./secrets.js";

/** A player whose Valve matches the bot follows (`ingest_source` of kind `valve_bot`). */
export interface Source {
  id: string;
  steamId: string;
  authCode: string;
  knownShareCode: string | undefined;
  /** A start code not to ask for again: not a match of the player, or never answered. */
  refusedShareCode: string | undefined;
  /** No round has succeeded yet: the player just gave their codes. */
  fresh: boolean;
}

/** A source as `sources` lists it: everything but its authentication code. */
export interface SourceInfo {
  id: string;
  steamId: string;
  name: string;
  enabled: boolean;
  knownShareCode: string | undefined;
  lastSuccessAt: Date | undefined;
  lastError: string | undefined;
  createdAt: Date;
  /** The player's current consent, if one was recorded. */
  consent: Consent | undefined;
}

/** What a player agreed to (`consent`): the text's version and its two boxes. */
export interface Consent {
  /** Withdrawing without naming a version keeps the version of the current consent. */
  textVersion: string;
  /** Box 1: collect and analyse their matches. Required to follow them. */
  analysis: boolean;
  /** Box 2: keep their raw demos in the research corpus. */
  researchCorpus: boolean;
}

/** What `update-source` can change. A new code clears the last error: the next round tries it. */
export interface SourceChange {
  shareCode?: string | undefined;
  authCode?: string | undefined;
  enabled?: boolean | undefined;
}

/** A source named by its id, or by its player's SteamID64. */
export interface SourceRef {
  id?: string | undefined;
  steamId?: string | undefined;
}

export interface FoundMatch {
  shareCode: string;
  /** Valve match id, the `external_id` of the match source. */
  matchId: string;
  /** Demo URL from the Game Coordinator; missing when Valve has no demo. */
  url: string | undefined;
  playedAt: Date | undefined;
  /** When the match ended: play sessions are cut on the time between two matches. */
  endedAt: Date | undefined;
  /** Valve did not say who played, and the code came from the player: to check once it does. */
  checkPlayer?: boolean;
}

/** A match whose demo Valve did not give yet, due to be asked for again (`demo_request`). */
export interface WaitingMatch {
  /** The match's row, not Valve's id. */
  id: string;
  /** The player's source it is asked for. */
  sourceId: string;
  shareCode: string;
  steamId: string;
  checkPlayer: boolean;
  /** The requests already made: the next one is `asks + 1`. */
  asks: number;
  playedAt: Date | undefined;
}

/** What became of a match asked for again; `changed`: no longer ours to write, nothing was. */
export type AskOutcome = "queued" | "waiting" | "over" | "changed";

/** What became of a match of a source's chain that may be known already. */
export type Joined = "joined" | "unknown" | "busy";

export interface Store {
  sources(): Promise<Source[]>;
  hasMatch(matchId: string): Promise<boolean>;
  /** The source's matches still on their way: recorded, not yet parsed (nor given up). */
  inFlight(source: Source): Promise<number>;
  /**
   * Records a new match and its source, and advances the chain: with its `download` job when Valve
   * gave a link, else waiting to be asked for again.
   */
  recordMatch(source: Source, match: FoundMatch): Promise<void>;
  /**
   * The matches due to be asked for again, at most `limit`: the last played first, after them those
   * the Game Coordinator did not answer for the last time.
   */
  demosToAsk(limit: number): Promise<WaitingMatch[]>;
  /** Valve's answer about one of them: its `download` job, or the next date, or given up. */
  demoAnswered(waiting: WaitingMatch, match: FoundMatch): Promise<AskOutcome>;
  /** The Game Coordinator did not answer: asked again later, never given up for that alone. */
  demoNotAnswered(waiting: WaitingMatch): Promise<void>;
  /**
   * The match is not one of the player's, after all: forgotten, so that the chain of a player who
   * was in it may still bring it. Its code, if it is still the player's, is then refused as usual.
   */
  refuseDemo(waiting: WaitingMatch): Promise<void>;
  /** Drops the requests nothing is waiting for any more; the matches given up, how many. */
  settleDemos(): Promise<number>;
  /** Remembers not to ask for the source's start code again. */
  refuseStart(source: Source, shareCode: string): Promise<void>;
  /** Counts a start code the Game Coordinator did not answer; true once it is given up. */
  startFailed(source: Source, shareCode: string): Promise<boolean>;
  /** For a new player: queues the report of their matches other players already brought. */
  joinKnownMatches(source: Source): Promise<number>;
  /**
   * For a match of the source's chain that is known already: moves the known share code past it,
   * and remembers that this player waits for it too, or takes it over when nobody does any more.
   * `unknown`: no such match, it is this source's to bring. `busy`: another service is at work on
   * it, the next round will tell. Neither writes anything. `checkPlayer`: the code is the one the
   * player gave, not one of their chain.
   */
  joinMatch(
    source: Source,
    shareCode: string,
    matchId: string,
    checkPlayer?: boolean,
  ): Promise<Joined>;
  sourceDone(source: Source, error: string | undefined): Promise<void>;
}

/** The Game Coordinator requests a start code gets, over as many rounds. */
export const START_TRIES = 3;

/**
 * The source is no longer what the round read: the player gave other codes, withdrew their
 * consent or left. Nothing is written for them; the next round reads it again.
 */
export class SourceChangedError extends Error {
  constructor() {
    super("the source changed meanwhile");
  }
}

const NO_DEMO = "Valve has no demo for this match";

/**
 * The `last_error` of a source whose authentication code UNTRADED_SECRET_KEY does not open: the
 * key changed, or the row is damaged. The site asks its player for their codes again.
 */
export const UNREADABLE = "unreadable";

/**
 * SQL: the player `u` did not withdraw their consent. One added on the command line without any
 * is followed: a self-hosted instance's owner, for one.
 */
const CONSENTS = `NOT EXISTS (SELECT 1 FROM consent_current c
                              WHERE c.user_id = u.id AND NOT c.analysis)`;

/** SQL: the bot follows the source `s` of the player `u`. */
const FOLLOWED = `s.enabled AND u.deleted_at IS NULL AND ${CONSENTS}`;

/**
 * SQL: the player who brought the match `m` is no longer followed, and one who is waits for it too.
 */
const TO_HAND_OVER = `EXISTS (SELECT 1 FROM match_follower f
                              JOIN ingest_source s ON s.id = f.source_id
                              JOIN app_user u ON u.id = s.user_id
                              WHERE f.match_id = m.id AND ${FOLLOWED})
                      AND NOT EXISTS (SELECT 1 FROM match_source ms
                                      JOIN ingest_source s ON s.id = ms.source_id
                                      JOIN app_user u ON u.id = s.user_id
                                      WHERE ms.match_id = m.id AND ms.kind = 'valve_bot'
                                        AND ${FOLLOWED})`;

const WITHDREW =
  "this player withdrew their consent: record that they agree again first (consent --text-version)";

const PAUSED =
  "this player has a paused source already: update-source changes its codes, resume-source " +
  "follows them again (record their consent first if they withdrew it)";

/** Where a source's chain stands, for `hasNewStart`. */
export interface StartCode {
  id: string;
  code: string;
  /** No round has gone through yet, for better or worse. */
  fresh: boolean;
}

/** `postgresql+psycopg://` (the Python services' form) is accepted too. */
export function connectionString(url: string | undefined): string {
  return (url ?? "postgresql://untraded:untraded@localhost:5432/untraded").replace(
    /^postgresql\+psycopg:/,
    "postgresql:",
  );
}

interface SourceRow {
  id: string;
  steam_id: string;
  config: { known_share_code?: string; refused_share_code?: string };
  secret: Buffer | null;
  last_success_at: Date | null;
  last_error: string | null;
  enabled: boolean;
}

export class PgStore implements Store {
  constructor(
    private readonly pool: pg.Pool,
    private readonly key: Buffer,
    private readonly log: (message: string) => void = console.error,
  ) {}

  /**
   * The enabled sources of the players who did not withdraw their consent. One whose code cannot
   * be read is left out and marked `UNREADABLE`, its code kept as it is: the mark goes once the
   * code can be read again, on a paused source too.
   */
  async sources(): Promise<Source[]> {
    const { rows } = await this.pool.query<SourceRow>(
      `SELECT s.id, u.steam_id::text AS steam_id, s.config, s.secret, s.last_success_at,
              s.last_error, s.enabled AND ${CONSENTS} AS enabled
       FROM ingest_source s JOIN app_user u ON u.id = s.user_id
       WHERE s.kind = 'valve_bot' AND (s.enabled OR s.last_error = $1) AND u.deleted_at IS NULL
       ORDER BY s.created_at`,
      [UNREADABLE],
    );
    const sources: Source[] = [];
    const unreadable: string[] = [];
    for (const row of rows) {
      if (!row.secret) continue;
      const authCode = this.open(row.secret, row.id);
      if ((authCode === undefined) !== (row.last_error === UNREADABLE)) {
        // Not when the player gave other codes meanwhile: this is about the previous ones.
        await this.pool.query(
          "UPDATE ingest_source SET last_error = $2 WHERE id = $1 AND secret = $3",
          [row.id, authCode === undefined ? UNREADABLE : null, row.secret],
        );
      }
      if (!row.enabled) continue;
      if (authCode === undefined) {
        unreadable.push(row.id);
        continue;
      }
      sources.push({
        id: row.id,
        steamId: row.steam_id,
        authCode,
        knownShareCode: row.config.known_share_code,
        refusedShareCode: row.config.refused_share_code,
        fresh: row.last_success_at === null,
      });
    }
    if (unreadable.length > 0) {
      this.log(
        sources.length === 0
          ? `NO PLAYER IS FOLLOWED: UNTRADED_SECRET_KEY opens none of the ${unreadable.length} ` +
              "authentication code(s) in the database. It is probably not the key they were " +
              "stored with: put that key back and they work again, or, after a change of key, move " +
              "them to the new one with `untraded-worker change-secret-key` " +
              '(docs/self-hosting.md, "Changing the secret key")'
          : `${unreadable.length} source(s) skipped, their authentication code cannot be read ` +
              `with UNTRADED_SECRET_KEY: ${unreadable.join(", ")}`,
      );
    }
    return sources;
  }

  /** What `encrypt` sealed for this row, or undefined when this key does not open it. */
  private open(sealed: Buffer, id: string): string | undefined {
    try {
      return decrypt(this.key, sealed, id);
    } catch {
      return undefined; // a wrong key, a damaged value: none says more
    }
  }

  /** The enabled sources' codes, without their secrets: read often, between rounds. */
  async startCodes(): Promise<StartCode[]> {
    const { rows } = await this.pool.query<StartCode>(
      `SELECT s.id, s.config ->> 'known_share_code' AS code,
              s.last_success_at IS NULL AND s.last_error IS NULL AS fresh
       FROM ingest_source s JOIN app_user u ON u.id = s.user_id
       WHERE s.kind = 'valve_bot' AND s.enabled AND u.deleted_at IS NULL AND ${CONSENTS}
         AND s.secret IS NOT NULL AND s.last_error IS DISTINCT FROM $1
         AND s.config ->> 'known_share_code' IS NOT NULL
         AND s.config ->> 'known_share_code' IS DISTINCT FROM s.config ->> 'refused_share_code'
       ORDER BY s.created_at`,
      [UNREADABLE],
    );
    return rows;
  }

  async hasMatch(matchId: string): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      "SELECT 1 FROM match_source WHERE kind = 'valve_bot' AND external_id = $1",
      [matchId],
    );
    return (rowCount ?? 0) > 0;
  }

  async inFlight(source: Source): Promise<number> {
    // `downloading` and `parsing` always have a live job (the match and its job are written
    // together); a job that dies turns its match `failed`, so the count always comes down.
    const { rows } = await this.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM match_source ms JOIN match m ON m.id = ms.match_id
       WHERE ms.source_id = $1 AND ms.kind = 'valve_bot'
         AND m.status IN ('downloading', 'parsing')`,
      [source.id],
    );
    return rows[0]?.n ?? 0;
  }

  async recordMatch(source: Source, match: FoundMatch): Promise<void> {
    await this.transaction(async (client) => {
      // First: it also checks that the player still wants to be followed.
      await this.setKnownCode(client, source, match.shareCode);
      // The share-code chain also holds Competitive and Wingman matches: the mode is only
      // known from the demo, so the worker checks it when parsing. The job's priority comes
      // from the match (migration 0024): played less than 12 hours ago, it goes first.
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO match (mode, played_at, ended_at, status)
         VALUES ('premier', $1, $2, $3) RETURNING id`,
        [match.playedAt ?? null, match.endedAt ?? null, match.url ? "downloading" : "pending"],
      );
      const id = rows[0]?.id as string;
      await client.query(
        `INSERT INTO match_source (match_id, kind, external_id, source_id)
         VALUES ($1, 'valve_bot', $2, $3)`,
        [id, match.matchId, source.id],
      );
      // Kept with a link too: it may be dead, and the worker then sets the next date.
      await client.query(
        `INSERT INTO demo_request (match_id, source_id, sealed_code, check_player, next_ask_at)
         VALUES ($1, $2, $3, $4, CASE WHEN $5 THEN NULL ELSE next_demo_ask(1, now()) END)`,
        [
          id,
          source.id,
          encrypt(this.key, match.shareCode, id),
          match.checkPlayer === true,
          match.url !== undefined,
        ],
      );
      if (match.url) await queueDownload(client, id, match.url);
    });
    source.knownShareCode = match.shareCode;
  }

  async demosToAsk(limit: number): Promise<WaitingMatch[]> {
    const { rows } = await this.pool.query<{
      match_id: string;
      source_id: string;
      sealed_code: Buffer;
      steam_id: string;
      check_player: boolean;
      asks: number;
      played_at: Date | null;
    }>(
      `SELECT r.match_id, r.source_id, r.sealed_code, u.steam_id::text AS steam_id, r.check_player, r.asks,
              m.played_at
       FROM demo_request r
       JOIN match m ON m.id = r.match_id
       JOIN ingest_source s ON s.id = r.source_id
       JOIN app_user u ON u.id = s.user_id
       WHERE r.next_ask_at <= now() AND m.status = 'pending'
         AND s.enabled AND u.deleted_at IS NULL AND ${CONSENTS}
       -- Those left unanswered go last, each in turn: a round stops at the first failure.
       ORDER BY r.unanswered, CASE WHEN r.unanswered THEN r.next_ask_at END,
                coalesce(m.played_at, r.found_at) DESC`,
    );
    // The limit counts the codes that can be read: the others must not take the places. They stay
    // due, for the former key to come back, until `settleDemos` ends them.
    const waiting: WaitingMatch[] = [];
    let unreadable = 0;
    for (const row of rows) {
      if (waiting.length === limit) break;
      const shareCode = this.open(row.sealed_code, row.match_id);
      if (shareCode === undefined) {
        unreadable++;
        continue;
      }
      waiting.push({
        id: row.match_id,
        sourceId: row.source_id,
        shareCode,
        steamId: row.steam_id,
        checkPlayer: row.check_player,
        asks: row.asks,
        playedAt: row.played_at ?? undefined,
      });
    }
    if (unreadable > 0) {
      this.log(
        `${unreadable} match(es) not asked for again: UNTRADED_SECRET_KEY does not open their code`,
      );
    }
    return waiting;
  }

  async demoAnswered(waiting: WaitingMatch, match: FoundMatch): Promise<AskOutcome> {
    return this.transaction(async (client) => {
      if (!(await stillWaiting(client, waiting))) return "changed";
      // Before the job: its priority comes from the match's date, unknown until now perhaps.
      await client.query(
        `UPDATE match SET played_at = coalesce(played_at, $2), ended_at = coalesce(ended_at, $3)
         WHERE id = $1`,
        [waiting.id, match.playedAt ?? null, match.endedAt ?? null],
      );
      if (match.url) {
        await client.query(
          `UPDATE demo_request SET asks = asks + 1, next_ask_at = NULL, unanswered = false
           WHERE match_id = $1`,
          [waiting.id],
        );
        await client.query("UPDATE match SET status = 'downloading' WHERE id = $1", [waiting.id]);
        await queueDownload(client, waiting.id, match.url);
        return "queued";
      }
      const { rows } = await client.query<{ next_ask_at: Date | null }>(
        `UPDATE demo_request SET asks = asks + 1, unanswered = false,
                next_ask_at = next_demo_ask(asks + 1, found_at)
         WHERE match_id = $1 RETURNING next_ask_at`,
        [waiting.id],
      );
      if (rows[0]?.next_ask_at) return "waiting";
      await client.query("DELETE FROM demo_request WHERE match_id = $1", [waiting.id]);
      await client.query("UPDATE match SET status = 'unavailable', error = $2 WHERE id = $1", [
        waiting.id,
        NO_DEMO,
      ]);
      return "over";
    });
  }

  async demoNotAnswered(waiting: WaitingMatch): Promise<void> {
    // Past its last date, once an hour, until `settleDemos` ends it.
    await this.transaction(async (client) => {
      if (!(await stillWaiting(client, waiting))) return;
      await client.query(
        `UPDATE demo_request
         SET asks = asks + 1, unanswered = true,
             next_ask_at = coalesce(next_demo_ask(asks + 1, found_at), now() + interval '1 hour')
         WHERE match_id = $1`,
        [waiting.id],
      );
    });
  }

  async refuseDemo(waiting: WaitingMatch): Promise<void> {
    const refused = await this.transaction(async (client) => {
      if (!(await stillWaiting(client, waiting))) return false;
      // Another player's chain may have reached it: it is theirs then.
      await client.query("SELECT 1 FROM match WHERE id = $1 FOR UPDATE", [waiting.id]);
      await client.query("DELETE FROM match WHERE id = $1 AND NOT hand_over_match(id)", [
        waiting.id,
      ]);
      return true;
    });
    if (!refused) return;
    // Still the player's last known code: refused like a start code, or the next round would ask
    // for it again. Apart, since the transaction shares its lock on the source.
    await this.pool.query(
      `UPDATE ingest_source s
       SET config = jsonb_set(s.config, '{refused_share_code}', to_jsonb($2::text))
       FROM app_user u
       WHERE u.id = s.user_id AND u.steam_id = $1 AND s.config ->> 'known_share_code' = $2`,
      [waiting.steamId, waiting.shareCode],
    );
  }

  async settleDemos(): Promise<number> {
    // The followers first: those of a match that is settled, or who left or withdrew, wait for
    // nothing. Then a match whose player is no longer followed goes to one who is.
    await this.pool.query(
      `DELETE FROM match_follower f USING match m, ingest_source s, app_user u
       WHERE m.id = f.match_id AND s.id = f.source_id AND u.id = s.user_id
         AND (m.status NOT IN ('pending', 'downloading', 'parsing')
              OR u.deleted_at IS NOT NULL OR NOT (${CONSENTS})
              OR (m.status = 'pending' AND f.found_at < now() - interval '72 hours'))`,
    );
    await this.pool.query(
      `SELECT hand_over_match(o.id) FROM (
         SELECT m.id FROM match m
         WHERE m.status IN ('pending', 'downloading') AND ${TO_HAND_OVER}
         ORDER BY m.id FOR UPDATE OF m SKIP LOCKED) o`,
    );
    // The request's last date is 48 hours after the match was found (`next_demo_ask`); a day more
    // for a bot that could not log in, or a player on pause. The other cases: the player left or
    // withdrew, or the match was settled by a version of the worker that knows no request.
    await this.pool.query(
      `DELETE FROM demo_request r USING match m, ingest_source s, app_user u
       WHERE m.id = r.match_id AND s.id = r.source_id AND u.id = s.user_id
         AND (m.status NOT IN ('pending', 'downloading')
              OR u.deleted_at IS NOT NULL OR NOT (${CONSENTS})
              OR (m.status = 'pending' AND r.found_at < now() - interval '72 hours'))`,
    );
    // Also a match whose request went with its source, unless another player waits for it: one the
    // worker held just now, theirs at the next round. A demo a player sent is `pending` too, on its
    // way to the worker: not ours.
    const { rowCount } = await this.pool.query(
      `UPDATE match m SET status = 'unavailable', error = $1
       WHERE m.status = 'pending'
         AND EXISTS (SELECT 1 FROM match_source ms
                     WHERE ms.match_id = m.id AND ms.kind = 'valve_bot')
         AND NOT EXISTS (SELECT 1 FROM match_source ms
                         WHERE ms.match_id = m.id AND ms.kind <> 'valve_bot')
         AND NOT EXISTS (SELECT 1 FROM demo_request r WHERE r.match_id = m.id)
         AND NOT (${TO_HAND_OVER})`,
      [NO_DEMO],
    );
    return rowCount ?? 0;
  }

  async refuseStart(source: Source, shareCode: string): Promise<void> {
    await this.pool.query(
      `UPDATE ingest_source
       SET config = jsonb_set(config, '{refused_share_code}', to_jsonb($2::text))
       WHERE id = $1`,
      [source.id, shareCode],
    );
    source.refusedShareCode = shareCode;
  }

  async startFailed(source: Source, shareCode: string): Promise<boolean> {
    const { rows } = await this.pool.query<{ tries: number }>(
      `UPDATE ingest_source
       SET config = jsonb_set(config, '{start_failed}', jsonb_build_object(
             'code', $2::text,
             'tries', 1 + CASE WHEN config #>> '{start_failed,code}' = $2::text
                               THEN (config #>> '{start_failed,tries}')::int ELSE 0 END))
       WHERE id = $1
       RETURNING (config #>> '{start_failed,tries}')::int AS tries`,
      [source.id, shareCode],
    );
    if ((rows[0]?.tries ?? START_TRIES) < START_TRIES) return false;
    await this.refuseStart(source, shareCode);
    return true;
  }

  async joinKnownMatches(source: Source): Promise<number> {
    // A `session` job follows each analysis, for the players who had an account then. A player
    // who signs up later gets theirs here, once each. Only matches Valve served: a demo someone
    // else sent never counts for them (the worker's `credit`).
    // The latest match goes first (12, as a match just played; who sees them, 13, before it), the
    // others after everyone's work (-1: the backfill starts at 0). `follow` false: every session is queued here already.
    return this.transaction(async (client) => {
      const current = await client.query(
        `SELECT 1 FROM ingest_source s JOIN app_user u ON u.id = s.user_id
         WHERE s.id = $1 AND s.enabled AND u.deleted_at IS NULL AND ${CONSENTS}
         FOR SHARE OF u, s`,
        [source.id],
      );
      if (current.rowCount === 0) throw new SourceChangedError();
      const { rowCount } = await client.query(
        `INSERT INTO job (kind, payload, priority)
         SELECT 'session',
                jsonb_build_object('steam_id', $1::text, 'match_id', m.id::text, 'follow', false),
                CASE row_number() OVER (ORDER BY m.played_at DESC) WHEN 1 THEN 12 ELSE -1 END
         FROM match_player mp JOIN match m ON m.id = mp.match_id
         WHERE mp.steam_id = $1::bigint AND m.status = 'ready'
           AND m.played_at > now() - interval '30 days'
           AND EXISTS (SELECT 1 FROM match_source ms
                       WHERE ms.match_id = m.id AND ms.kind = 'valve_bot' AND ms.rejected IS NULL)
           AND NOT EXISTS (SELECT 1 FROM job j
                           WHERE j.kind = 'session' AND j.payload ->> 'steam_id' = $1::text
                             AND j.payload ->> 'match_id' = m.id::text)`,
        [source.steamId],
      );
      const joined = rowCount ?? 0;
      if (joined > 0) {
        // Who sees a match is written at its analysis too: this job writes it again.
        await client.query(
          "INSERT INTO job (kind, payload, priority) VALUES ('refresh_team_access', $1, 13)",
          [{ steam_id: source.steamId }],
        );
      }
      return joined;
    });
  }

  async joinMatch(
    source: Source,
    shareCode: string,
    matchId: string,
    checkPlayer = false,
  ): Promise<Joined> {
    // Still on its way, or given up although its player is no longer followed: the demo may be
    // there, and nobody asked to the end perhaps. Not when there was one: the worker refused it.
    const read = `SELECT m.id, o.followed AND m.status = 'parsing' AS parsing,
                         m.status IN ('pending', 'downloading', 'parsing') AS waits,
                         m.status = 'unavailable' AND m.demo_key IS NULL AND NOT o.followed
                           AS dropped
                  FROM match_source ms
                  JOIN match m ON m.id = ms.match_id
                  CROSS JOIN LATERAL (SELECT EXISTS (
                    SELECT 1 FROM ingest_source s JOIN app_user u ON u.id = s.user_id
                    WHERE s.id = ms.source_id AND ${FOLLOWED}) AS followed) o
                  WHERE ms.kind = 'valve_bot' AND ms.external_id = $1`;
    type Known = { id: string; waits: boolean; parsing: boolean; dropped: boolean };
    const known = (await this.pool.query<Known>(read, [matchId])).rows[0];
    if (!known) return "unknown";
    if (!known.waits && !known.dropped) {
      await this.advance(source, shareCode);
      return "joined";
    }
    const joined = await this.transaction(async (client) => {
      // Never waits for whoever holds it: it may be an erasure, about to delete it.
      const { rows } = await client.query<Known>(`${read} FOR UPDATE OF m SKIP LOCKED`, [matchId]);
      const match = rows[0];
      if (!match) return false;
      await this.setKnownCode(client, source, shareCode);
      if (match.waits || match.dropped) {
        await client.query(
          `INSERT INTO match_follower (match_id, source_id, sealed_code, check_player)
           SELECT $1, $2, $3, $4
           WHERE NOT EXISTS (SELECT 1 FROM match_source WHERE match_id = $1 AND source_id = $2)
           ON CONFLICT (match_id, source_id) DO NOTHING`,
          [match.id, source.id, encrypt(this.key, shareCode, match.id), checkPlayer],
        );
      }
      if (match.dropped) {
        await client.query("UPDATE match SET status = 'pending', error = NULL WHERE id = $1", [
          match.id,
        ]);
        await client.query("SELECT hand_over_match($1)", [match.id]);
      }
      return true;
    });
    if (!joined) {
      // A parse holds its match for minutes, and its demo is there: the chain goes on. Not when the
      // player who brought it left: their erasure may be what holds it.
      if (!known.parsing) return "busy";
      await this.advance(source, shareCode);
    }
    source.knownShareCode = shareCode;
    return "joined";
  }

  async advance(source: Source, shareCode: string): Promise<void> {
    await this.setKnownCode(this.pool, source, shareCode);
    source.knownShareCode = shareCode;
  }

  async sourceDone(source: Source, error: string | undefined): Promise<void> {
    // Not when the player gave another code meanwhile: this outcome is about the previous one.
    await this.pool.query(
      `UPDATE ingest_source
       SET last_error = $3, last_success_at = CASE WHEN $3::text IS NULL THEN now()
                                                   ELSE last_success_at END
       WHERE id = $1 AND enabled AND config ->> 'known_share_code' IS NOT DISTINCT FROM $2::text`,
      [source.id, source.knownShareCode ?? null, error ?? null],
    );
  }

  /** Every bot source, oldest first, with its player's name. */
  async listSources(): Promise<SourceInfo[]> {
    const { rows } = await this.pool.query<{
      id: string;
      steam_id: string;
      display_name: string;
      enabled: boolean;
      config: { known_share_code?: string };
      last_success_at: Date | null;
      last_error: string | null;
      created_at: Date;
      text_version: string | null;
      analysis: boolean | null;
      research_corpus: boolean | null;
    }>(
      `SELECT s.id, u.steam_id::text AS steam_id, u.display_name, s.enabled, s.config,
              s.last_success_at, s.last_error, s.created_at,
              c.text_version, c.analysis, c.research_corpus
       FROM ingest_source s JOIN app_user u ON u.id = s.user_id
       LEFT JOIN consent_current c ON c.user_id = u.id
       WHERE s.kind = 'valve_bot'
       ORDER BY s.created_at`,
    );
    return rows.map((row) => ({
      id: row.id,
      steamId: row.steam_id,
      name: row.display_name,
      enabled: row.enabled,
      knownShareCode: row.config.known_share_code,
      lastSuccessAt: row.last_success_at ?? undefined,
      lastError: row.last_error ?? undefined,
      createdAt: row.created_at,
      consent:
        row.text_version === null
          ? undefined
          : {
              textVersion: row.text_version,
              analysis: row.analysis === true,
              researchCorpus: row.research_corpus === true,
            },
    }));
  }

  /**
   * The source a command acts on: by its id, or by its player's SteamID64 when that player has
   * a single bot source.
   */
  async findSource(ref: SourceRef): Promise<string> {
    const { rows } = await this.pool.query<{ id: string }>(
      `SELECT s.id FROM ingest_source s JOIN app_user u ON u.id = s.user_id
       WHERE s.kind = 'valve_bot' AND ($1::uuid IS NULL OR s.id = $1::uuid)
         AND ($2::bigint IS NULL OR u.steam_id = $2::bigint)`,
      [ref.id ?? null, ref.steamId ?? null],
    );
    if (rows.length === 0) throw new Error("no such source");
    if (rows.length > 1) {
      throw new Error(
        `several sources for this player, pick one with --source: ${rows.map((r) => r.id).join(", ")}`,
      );
    }
    return (rows[0] as { id: string }).id;
  }

  async updateSource(id: string, change: SourceChange): Promise<void> {
    const sets: string[] = [];
    const values: unknown[] = [id];
    if (change.shareCode !== undefined) {
      values.push(change.shareCode);
      sets.push(
        `config = jsonb_set(config - 'refused_share_code' - 'start_failed',
                            '{known_share_code}', to_jsonb($${values.length}::text))`,
      );
    }
    if (change.authCode !== undefined) {
      values.push(encrypt(this.key, change.authCode, id));
      sets.push(`secret = $${values.length}`);
    }
    if (change.shareCode !== undefined || change.authCode !== undefined) {
      sets.push("last_error = NULL");
    }
    if (change.enabled !== undefined) {
      values.push(change.enabled);
      sets.push(`enabled = $${values.length}`);
    }
    if (sets.length === 0) throw new Error("nothing to change");
    await this.transaction(async (client) => {
      if (change.enabled) {
        const { rows } = await client.query<{ user_id: string }>(
          "SELECT user_id FROM ingest_source WHERE id = $1 AND kind = 'valve_bot'",
          [id],
        );
        if (rows[0]) await refuseWithdrawn(client, rows[0].user_id);
      }
      const { rowCount } = await client.query(
        `UPDATE ingest_source SET ${sets.join(", ")} WHERE id = $1 AND kind = 'valve_bot'`,
        values,
      );
      if (rowCount === 0) throw new Error("no such source");
    });
  }

  /**
   * Stops following a player for good: the source and its encrypted authentication code are
   * deleted. Their matches, their user and their access to the site stay.
   */
  async removeSource(id: string): Promise<void> {
    const { rowCount } = await this.pool.query(
      "DELETE FROM ingest_source WHERE id = $1 AND kind = 'valve_bot'",
      [id],
    );
    if (rowCount === 0) throw new Error("no such source");
  }

  /**
   * Registers a player followed by the bot: their user (with a personal workspace, so they
   * see their matches) and the source. Refused for a player who withdrew their consent, unless
   * `consent` says they agree again, and for one whose source is paused: it resumes instead, or
   * the site would show the paused one. Returns the source id.
   */
  async addSource(params: {
    steamId: string;
    name: string;
    authCode: string;
    shareCode: string;
    /** Recorded with the source, in the same transaction. */
    consent?: Consent | undefined;
  }): Promise<string> {
    return this.transaction(async (client) => {
      const user = await client.query<{ id: string }>(
        `INSERT INTO app_user (steam_id, display_name) VALUES ($1, $2)
         ON CONFLICT (steam_id) DO UPDATE SET display_name = app_user.display_name
         RETURNING id`,
        [params.steamId, params.name],
      );
      const userId = user.rows[0]?.id;
      if (params.consent) await insertConsent(client, userId as string, params.consent);
      else await refuseWithdrawn(client, userId as string);
      const paused = await client.query(
        "SELECT 1 FROM ingest_source WHERE user_id = $1 AND kind = 'valve_bot' AND NOT enabled",
        [userId],
      );
      if (paused.rowCount) throw new Error(PAUSED);
      const personal = await client.query(
        "SELECT 1 FROM workspace WHERE kind = 'personal' AND created_by = $1",
        [userId],
      );
      if (personal.rowCount === 0) {
        const workspace = await client.query<{ id: string }>(
          `INSERT INTO workspace (kind, name, slug, created_by)
           VALUES ('personal', $1, $2, $3) RETURNING id`,
          [params.name, `u-${params.steamId}`, userId],
        );
        const workspaceId = workspace.rows[0]?.id;
        const role = await client.query<{ id: string }>(
          `INSERT INTO workspace_role (workspace_id, name, permissions)
           VALUES ($1, 'owner', ARRAY['*']) RETURNING id`,
          [workspaceId],
        );
        await client.query(
          "INSERT INTO membership (workspace_id, user_id, role_id) VALUES ($1, $2, $3)",
          [workspaceId, userId, role.rows[0]?.id],
        );
      }
      const id = randomUUID();
      await client.query(
        `INSERT INTO ingest_source (id, user_id, kind, config, secret)
         VALUES ($1, $2, 'valve_bot', $3, $4)`,
        [
          id,
          userId,
          { known_share_code: params.shareCode },
          encrypt(this.key, params.authCode, id),
        ],
      );
      return id;
    });
  }

  /**
   * Records a player's consent, as a new row: the previous ones stay, as history. Withdrawing
   * box 1 also withdraws box 2, leaves the player's teams and pauses their sources, as on the
   * site: refused, with nothing recorded, for a team's last owner. Agreeing again leaves the
   * sources paused (`resume-source`).
   */
  async recordConsent(
    steamId: string,
    consent: Omit<Consent, "textVersion"> & { textVersion: string | undefined },
  ): Promise<void> {
    const { rows } = await this.pool.query<{ id: string }>(
      "SELECT id FROM app_user WHERE steam_id = $1::bigint AND deleted_at IS NULL",
      [steamId],
    );
    const userId = rows[0]?.id;
    if (!userId) throw new Error("no such player: add them first with add-source");
    // The site's own functions (`onboarding.give_consent`), in the same order, for this player.
    await this.transaction(async (client) => {
      await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
      await lockConsent(client, userId);
      if (!consent.analysis) await leaveTeams(client);
      await insertConsent(client, userId, consent);
      if (!consent.analysis) await client.query("SELECT pause_my_sources()");
      await client.query("SELECT queue_my_team_access()");
    });
  }

  /** Only from the code the round read, for a player still followed: else SourceChangedError. */
  private async setKnownCode(
    client: pg.Pool | pg.PoolClient,
    source: Source,
    shareCode: string,
  ): Promise<void> {
    const { rowCount } = await client.query(
      `UPDATE ingest_source s
       SET config = jsonb_set(s.config, '{known_share_code}', to_jsonb($2::text))
       FROM app_user u
       WHERE s.id = $1 AND s.enabled AND u.id = s.user_id AND u.deleted_at IS NULL
         AND ${CONSENTS}
         AND s.config ->> 'known_share_code' IS NOT DISTINCT FROM $3::text`,
      [source.id, shareCode, source.knownShareCode ?? null],
    );
    if (rowCount === 0) throw new SourceChangedError();
  }

  private async transaction<T>(work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}

async function queueDownload(client: pg.PoolClient, matchId: string, url: string): Promise<void> {
  await client.query("INSERT INTO job (kind, payload) VALUES ('download', $1)", [
    { match_id: matchId, url },
  ]);
}

/**
 * Locks a match asked for again, if it is still as it was read: nobody else asked meanwhile, and
 * its player is still the same, followed, and consents. Their account is locked first, as an erasure does.
 */
async function stillWaiting(client: pg.PoolClient, waiting: WaitingMatch): Promise<boolean> {
  const player = await client.query(
    `SELECT 1 FROM ingest_source s JOIN app_user u ON u.id = s.user_id
     WHERE s.id = $1 AND ${FOLLOWED}
     FOR SHARE OF u, s`,
    [waiting.sourceId],
  );
  if (player.rowCount === 0) return false;
  const request = await client.query(
    `SELECT 1 FROM demo_request r JOIN match m ON m.id = r.match_id
     WHERE r.match_id = $1 AND r.source_id = $3 AND r.asks = $2 AND r.next_ask_at IS NOT NULL
       AND m.status = 'pending'
     FOR UPDATE OF r`,
    [waiting.id, waiting.asks, waiting.sourceId],
  );
  return request.rowCount === 1;
}

/**
 * A player's consent and what depends on it change one after the other, until the transaction
 * ends: the same lock as the site's (`onboarding.py`).
 */
async function lockConsent(client: pg.PoolClient, userId: string): Promise<void> {
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('consent:' || $1::uuid::text, 0))",
    [userId],
  );
}

/** Fails when the player withdrew their consent; one who never answered is let through. */
async function refuseWithdrawn(client: pg.PoolClient, userId: string): Promise<void> {
  await lockConsent(client, userId);
  const { rowCount } = await client.query(
    "SELECT 1 FROM consent_current WHERE user_id = $1 AND NOT analysis",
    [userId],
  );
  if (rowCount) throw new Error(WITHDREW);
}

/** The player of `app.user_id` leaves every team; fails for the last owner of one. */
async function leaveTeams(client: pg.PoolClient): Promise<void> {
  try {
    await client.query("SELECT leave_my_teams()");
  } catch (error) {
    if ((error as Error).message !== "owner_must_hand_over") throw error;
    throw new Error(
      "this player owns a team: they hand it over to another member, or delete it, first; " +
        "nothing was recorded",
    );
  }
}

async function insertConsent(
  client: pg.PoolClient,
  userId: string,
  consent: Omit<Consent, "textVersion"> & { textVersion: string | undefined },
): Promise<void> {
  await lockConsent(client, userId);
  const { rowCount } = await client.query(
    `INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by,
                          recorded_at)
     SELECT $1, v, $3, $4, 'collector cli', clock_timestamp()
     FROM (SELECT coalesce($2::text, (SELECT text_version FROM consent_current
                                      WHERE user_id = $1)) AS v) version
     WHERE v IS NOT NULL`,
    [
      userId,
      consent.textVersion ?? null,
      consent.analysis,
      consent.analysis && consent.researchCorpus,
    ],
  );
  if (rowCount === 0) throw new Error("name the text's version: --text-version");
}
