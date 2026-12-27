# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Writes an analysed match to the SQL tables of ADR 0011, and who may see it (`workspace_match`).

Loading is idempotent: the match's rows are deleted first, so a reparse (new parser, new metric
versions) replaces them. Steam ids are UInt64 in Polars and bigint in PostgreSQL: they all fit
(76561197960265728 and up, below 2^63).
"""

from __future__ import annotations

import json
import logging
import math
import uuid
from collections.abc import Iterable, Sequence
from typing import Any

import polars as pl
import psycopg
from psycopg import sql
from psycopg.types.json import Jsonb

from untraded.metrics import REGISTRY
from untraded_worker import faceit_check
from untraded_worker.analysis import Analysis
from untraded_worker.credit import agreed_to_team, credited, vouched

log = logging.getLogger("untraded.worker")

DEFAULT_PARAMS = "default"
"""`params_hash` of the values computed with every parameter at its default."""
REGISTER_LOCK = 0x756E74726164  # "untrad"
"""Advisory lock key held while the registry is written (`register_metrics`)."""

MATCH_TABLES = (
    "kill", "damage", "blind", "grenade", "economy", "round_player", "round",
    "metric_value", "metric_table_value", "team_metric_value", "match_player",
)  # fmt: skip
"""Tables holding one match's rows, deleted before a (re)load."""


def _seq() -> pl.Expr:
    """Order of the rows on the same tick, part of the primary key."""
    return pl.int_range(pl.len(), dtype=pl.Int16).over("tick").alias("seq")


def sql_frames(analysis: Analysis) -> dict[str, pl.DataFrame]:
    """The match's rows by SQL table, with the SQL column names (`match_id` excepted)."""
    t = analysis.tables
    steam = pl.col("steamid").alias("steam_id")
    xyz = ("x", "y", "z")
    return {
        "match_player": t["player"].select(steam, "team", "name", "rounds_on_team", "rank"),
        "round": t["round"].select(
            "round",
            "start_tick",
            "freeze_end_tick",
            "end_tick",
            "official_end_tick",
            "winner_side",
            "winner_team",
            "reason",
            "ct_team",
            "score_a",
            "score_b",
            "is_overtime",
            "bomb_planted_tick",
            "bomb_site",
            "bomb_planter",
            "bomb_defused_tick",
            "bomb_exploded_tick",
        ),
        "kill": t["kill"].select(
            "tick",
            "round",
            _seq(),
            "attacker",
            "victim",
            "victim_bot",
            "assister",
            "flash_assist",
            "weapon",
            "headshot",
            "wallbang",
            "through_smoke",
            "attacker_blind",
            "attacker_side",
            "victim_side",
            "is_team_kill",
            "is_suicide",
            *(f"attacker_{a}" for a in xyz),
            *(f"victim_{a}" for a in xyz),
            "attacker_place",
            "victim_place",
        ),
        "damage": t["damage"].select(
            "tick",
            _seq(),
            "round",
            "attacker",
            "victim",
            "weapon",
            "hitgroup",
            "damage",
            "dmg_armor",
            "is_team_damage",
            "grenade_id",
        ),
        "blind": t["blind"].select(
            "tick",
            _seq(),
            "round",
            "victim",
            "flasher",
            "grenade_id",
            "duration",
            "is_teammate",
            "is_self",
        ),
        "grenade": t["grenade"].select(
            "grenade_id",
            "round",
            "thrower",
            "side",
            "type",
            "throw_tick",
            *(f"throw_{a}" for a in xyz),
            "detonate_tick",
            *(f"detonate_{a}" for a in xyz),
            "end_tick",
        ),
        "economy": t["economy"].select(
            "round",
            steam,
            "side",
            "money_start",
            "spent",
            "equip_value",
            "round_start_equip_value",
            "armor",
            "has_helmet",
            "has_defuser",
        ),
        "round_player": t["round_player"]
        .join(t["team_round"].select("round", "team", "buy_type"), on=["round", "team"], how="left")
        .select(
            "round",
            steam,
            "team",
            "side",
            "kills",
            "deaths",
            "assists",
            "flash_assists",
            "damage",
            "survived",
            "death_tick",
            "death_trade_delay_s",
            "opening_kill",
            "opening_death",
            "setup_place",
            "team_won",
            "buy_type",
        ),
    }


def _finite(value: Any) -> Any:
    """JSON and `double precision` without NaN or infinities: they become null."""
    if isinstance(value, float) and not math.isfinite(value):
        return None
    if isinstance(value, dict):
        return {k: _finite(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_finite(v) for v in value]
    return value


def _copy(
    conn: psycopg.Connection[Any], table: str, columns: Sequence[str], rows: Iterable[Sequence[Any]]
) -> None:
    statement = sql.SQL("COPY {} ({}) FROM STDIN").format(
        sql.Identifier(table), sql.SQL(", ").join(map(sql.Identifier, columns))
    )
    with conn.cursor().copy(statement) as copy:
        for row in rows:
            copy.write_row(row)


def _copy_frame(
    conn: psycopg.Connection[Any], table: str, match_id: uuid.UUID, frame: pl.DataFrame
) -> None:
    rows = ((match_id, *(_finite(v) for v in row)) for row in frame.iter_rows())
    _copy(conn, table, ["match_id", *frame.columns], rows)


def register_metrics(conn: psycopg.Connection[Any]) -> None:
    """Records the deployed registry: every (metric, version) the worker computes, and makes it
    the version screens read (`metric_current`).

    Until matches are recomputed after a version change (`untraded-worker reanalyze`), older
    matches only hold the previous version. Their pages show it when only the minor version moved
    (`untraded_api.matches.READABLE`), else no value; the habits and the references by level leave
    them out.

    It runs inside every match load and every session report, so it writes only when the
    registry differs from what is recorded (after an update). Rewriting identical rows would
    lock them until the end of a long transaction, and two loads at once (a reanalysis and a
    parse job) deadlocked on them. The writes themselves take a lock of their own, so two
    workers after an update register one after the other.
    """
    recorded = {
        (metric_id, version, better, tuple(cases), signed)
        for metric_id, version, better, cases, signed in conn.execute(
            "SELECT d.metric_id, d.version, d.better, d.cases, d.signed "
            "FROM metric_current c JOIN metric_definition d USING (metric_id, version)"
        )
    }
    deployed = {(m.id, m.version, m.better, tuple(m.cases), m.signed) for m in REGISTRY.values()}
    if deployed <= recorded:
        return
    conn.execute("SELECT pg_advisory_xact_lock(%s)", (REGISTER_LOCK,))
    for m in REGISTRY.values():
        conn.execute(
            "INSERT INTO metric_definition (metric_id, version, name, unit, kind, params, doc, "
            "better, cases, signed) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s) "
            # Metadata only (the formula is the version's): it may be corrected in place.
            "ON CONFLICT (metric_id, version) DO UPDATE SET better = EXCLUDED.better, "
            "cases = EXCLUDED.cases, signed = EXCLUDED.signed",
            (
                m.id,
                m.version,
                m.name,
                m.unit,
                m.kind,
                Jsonb(dict(m.params)),
                m.doc,
                m.better,
                list(m.cases),
                m.signed,
            ),
        )
        conn.execute(
            "INSERT INTO metric_current (metric_id, version) VALUES (%s, %s) "
            "ON CONFLICT (metric_id) DO UPDATE SET version = EXCLUDED.version",
            (m.id, m.version),
        )


def forget_names(conn: psycopg.Connection[Any]) -> int:
    """Empties the names of the erased players that a load put back before `load_match` left them
    out; returns how many. Periodic. A row another transaction holds waits for the next turn. The
    demo's invented players, out of the references without an account, are not erased ones."""
    done = conn.execute(
        f"""
        UPDATE player SET last_name = '' WHERE steam_id IN (
            SELECT p.steam_id FROM player p
            WHERE p.last_name <> '' AND p.steam_id >= %s AND {faceit_check.ERASED}
            FOR NO KEY UPDATE OF p SKIP LOCKED)
        """,
        (faceit_check.FIRST_REAL_STEAM_ID,),
    ).rowcount
    if done:
        log.info("names of %d erased player(s) emptied", done)
    return done


def load_match(conn: psycopg.Connection[Any], match_id: uuid.UUID, analysis: Analysis) -> None:
    """Replaces the match's rows with `analysis`, and fills the match's own columns. The players'
    FACEIT ELO (`faceit_check`) is FACEIT's, not the demo's: it stays through a reload, but an
    erased player's (`faceit_check.ERASED`). A user who opted out of the references keeps theirs:
    `levels` leaves them out while they stay out. An erased player's name stays in the match alone
    (`match_player`), never in `player` (`forget_names`)."""
    elos = conn.execute(
        "SELECT steam_id, faceit_elo, faceit_elo_at FROM match_player "
        "WHERE match_id = %s AND faceit_elo IS NOT NULL",
        (match_id,),
    ).fetchall()
    for table in MATCH_TABLES:
        conn.execute(
            sql.SQL("DELETE FROM {} WHERE match_id = %s").format(sql.Identifier(table)),
            (match_id,),
        )
    frames = sql_frames(analysis)
    # In steam_id order: two matches of the same players, loaded at once, lock their rows in the
    # same order and cannot deadlock.
    players = frames["match_player"].select("steam_id", "name").sort("steam_id").rows()
    conn.cursor().executemany(
        "INSERT INTO player (steam_id, last_name) VALUES (%s, %s) "
        "ON CONFLICT (steam_id) DO UPDATE SET last_name = EXCLUDED.last_name",
        players,
    )
    # A statement of its own, once their rows are ours: an erasure that held one has ended and is
    # seen here, a later one waits for this load, then empties the name itself.
    conn.execute(
        f"UPDATE player p SET last_name = '' WHERE p.steam_id = ANY(%s) AND {faceit_check.ERASED}",
        ([steam_id for steam_id, _ in players],),
    )
    for table, frame in frames.items():
        _copy_frame(conn, table, match_id, frame)
    if elos:
        conn.cursor().executemany(
            "UPDATE match_player mp SET faceit_elo = %s, faceit_elo_at = %s FROM player p "
            "WHERE mp.match_id = %s AND mp.steam_id = %s AND p.steam_id = mp.steam_id "
            f"AND NOT {faceit_check.ERASED}",
            [(elo, at, match_id, steam) for steam, elo, at in elos],
        )

    register_metrics(conn)
    values = analysis.values.select(
        "steamid", "scope", "metric", "version", pl.lit(DEFAULT_PARAMS), "value"
    )
    _copy(
        conn,
        "metric_value",
        ["match_id", "steam_id", "scope", "metric_id", "version", "params_hash", "value"],
        ((match_id, *(_finite(v) for v in row)) for row in values.iter_rows()),
    )
    _copy(
        conn,
        "metric_table_value",
        ["match_id", "steam_id", "metric_id", "version", "params_hash", "rows"],
        _table_rows(match_id, analysis),
    )
    copy_team_values(conn, match_id, analysis.team_values)

    info = analysis.match
    conn.execute(
        """
        UPDATE match SET sha256 = %(sha256)s, map = %(map)s, game_build = %(game_build)s,
               tickrate = %(tickrate)s, rounds_played = %(rounds_played)s,
               first_round = %(first_round)s, score_a = %(score_a)s, score_b = %(score_b)s,
               team_a_name = %(team_a_name)s, team_b_name = %(team_b_name)s,
               schema_version = %(schema_version)s, parser_version = %(parser_version)s,
               unavailable = %(unavailable)s,
               -- The collector knows the end from the Game Coordinator; otherwise, the demo's
               -- length after the start.
               ended_at = coalesce(ended_at, played_at + %(duration)s * interval '1 second')
        WHERE id = %(id)s
        """,
        {
            **{
                k: info[k]
                for k in (
                    "map",
                    "game_build",
                    "tickrate",
                    "rounds_played",
                    "first_round",
                    "score_a",
                    "score_b",
                    "team_a_name",
                    "team_b_name",
                    "schema_version",
                    "unavailable",
                )
            },
            "sha256": info["match_id"],
            "duration": float(analysis.tables["match"]["ticks"][0])
            / float(analysis.tables["match"]["tickrate"][0]),
            "parser_version": f"{info['parser']} {info['parser_version']}",
            "id": match_id,
        },
    )


def copy_team_values(
    conn: psycopg.Connection[Any], match_id: uuid.UUID, values: pl.DataFrame
) -> None:
    """Writes the match's team metrics (`analysis.team_values`); its rows must be gone already.
    The registry must be recorded first (`register_metrics`)."""
    rows = values.select(
        "team", "metric", "version", pl.lit(DEFAULT_PARAMS), "key", "sub_key", "cases", "hits"
    )
    _copy(
        conn,
        "team_metric_value",
        [
            "match_id", "team", "metric_id", "version", "params_hash", "key", "sub_key",
            "cases", "hits",
        ],
        ((match_id, *row) for row in rows.iter_rows()),
    )  # fmt: skip


def _table_rows(match_id: uuid.UUID, analysis: Analysis) -> Iterable[tuple[Any, ...]]:
    for metric_id, frame in analysis.table_values.items():
        version = REGISTRY[metric_id].version
        for (steamid,), rows in frame.group_by("steamid", maintain_order=True):
            records = _finite(rows.drop("steamid").to_dicts())
            yield (
                match_id, steamid, metric_id, version, DEFAULT_PARAMS,
                Jsonb(records, dumps=lambda o: json.dumps(o, default=str)),
            )  # fmt: skip


SIDES = f"""
SELECT q.workspace_id, CASE WHEN count(*) = 1 THEN min(q.side) END AS side
FROM (
    SELECT r.workspace_id, mp.team AS side,
           t.sent OR bool_or({vouched("mp.match_id", "mp.steam_id")})
           OR EXISTS (
               SELECT 1 FROM workspace_player wp
               JOIN match_player shared ON shared.steam_id = wp.steam_id
                 AND shared.match_id = %(match)s
               WHERE wp.workspace_id = r.workspace_id AND wp.share_solo
                 AND {agreed_to_team("wp.workspace_id", "wp.steam_id")}
                 AND {vouched("shared.match_id", "wp.steam_id")}) AS brought
    FROM roster r
    JOIN workspace w ON w.id = r.workspace_id AND w.kind = 'team'
    CROSS JOIN LATERAL (
        SELECT EXISTS (
            SELECT 1 FROM match_source ms JOIN ingest_source s ON s.id = ms.source_id
            WHERE ms.match_id = %(match)s AND ms.rejected IS NULL
              AND s.workspace_id = r.workspace_id) AS sent
    ) t
    JOIN roster_member rm ON rm.roster_id = r.id
    JOIN match_player mp ON mp.steam_id = rm.steam_id AND mp.match_id = %(match)s
    JOIN match m ON m.id = %(match)s
    WHERE r.active
      AND rm.valid_from <= coalesce(m.played_at::date, current_date)
      AND (rm.valid_to IS NULL OR rm.valid_to >= coalesce(m.played_at::date, current_date))
      AND {agreed_to_team("r.workspace_id", "rm.steam_id")}
      AND (t.sent OR mp.rounds_on_team > 0)
    GROUP BY r.workspace_id, mp.team, t.sent
    HAVING count(DISTINCT rm.steam_id) >= 3
) q
GROUP BY q.workspace_id
HAVING bool_or(q.brought)
"""
"""Our side in the match for each team where the roster rule finds one: the side where 3 of its
roster's players on the match's date (registered, consenting, who agreed to the team) played, the
rule of `refresh_access`.
A match the team sent follows the rule of its uploads (`jobs.ROSTER_SHORT`), which also takes a
name without a round (a coach). None for a match that only FACEIT's check brings to its players
(`credit.CONFIRMED`): the team sent it, one of those players did (or Valve served it), or a member
who sent it shares it.
A team with a row whose `side` is null has 3 of them on both sides: no side. A team without a row
has no side where the rule finds 3."""

OUR_SIDES = f"""
UPDATE workspace_match wm SET our_team = s.side
FROM ({SIDES}) s
WHERE wm.match_id = %(match)s AND wm.workspace_id = s.workspace_id
"""

KEEP_SIDES = f"""
UPDATE workspace_match wm SET our_team = k.side
FROM unnest(%(teams)s::uuid[], %(sides)s::text[]) AS k(workspace_id, side)
WHERE wm.match_id = %(match)s AND wm.workspace_id = k.workspace_id AND wm.our_team IS NULL
  AND wm.reason = 'team'
  AND NOT EXISTS (SELECT 1 FROM ({SIDES}) s WHERE s.workspace_id = wm.workspace_id)
"""
"""The side written before, put back on a match the team sent itself when the rule now finds no
side with 3 of its roster (an erased player, a withdrawn consent). Not when it finds 3 on both
sides: a roster corrected since then may take a wrong side back."""


def refresh_access(conn: psycopg.Connection[Any], match_id: uuid.UUID) -> int:
    """Recomputes which workspaces see the match (see `workspace_match` in ADR 0011 and 0012);
    returns how many do. When several reasons apply, the first of own, team, roster, shared is
    kept.

    Own and shared follow whom the match counts for (`credit`). A team sees the matches it sent
    itself (`team`: its own upload source, not refused), which count for nobody's account; the
    roster rule admitted them when they were parsed (`jobs.ParseJob`), and a later change of the
    roster does not take them back. A roster sees it when 3 of its members played it on the same
    side, and one of them sent it or Valve served it: a team's scrim sent by one of its players
    reaches the team, a demo forged by an outsider naming three of them does not, and neither does
    a match where they only met (2 on one side, 1 on the other), nor one where some of them played
    no round (a name a demo adds: FACEIT confirms those who played), nor one that counts for them
    only because FACEIT confirmed what someone else sent (no version of the consent text covers
    teams for those). Only players who consent to the analysis and agreed to this team count for its
    roster or share their matches (`credit.agreed_to_team`): withdrawing the consent takes their
    matches out of their teams (`refresh_team_access` follows it); leaving a team does not take the
    roster's.

    Each team's row also gets our side (`our_team`, migration 0025), by the same roster rule
    (`OUR_SIDES`). When the rule no longer finds one (an erased player's rows of the roster are
    gone, a player withdrew their consent), the side written before stays on a match the team sent
    itself (`team`): it keeps its side, its place in the team's numbers and record. A match the
    team sees for another reason follows the rule (a shared solo match has no side).

    The caller holds the match's row (`FOR UPDATE`), as the analysis does."""
    kept = conn.execute(
        "SELECT workspace_id, our_team FROM workspace_match "
        "WHERE match_id = %s AND our_team IS NOT NULL",
        (match_id,),
    ).fetchall()
    params = {"match": match_id}
    # Read before the rows go: whom it counts for depends on who has it already (`credit.SERVED`).
    own = conn.execute(
        f"""
        SELECT w.id FROM workspace w
        JOIN app_user u ON u.id = w.created_by AND u.deleted_at IS NULL
        JOIN match_player mp ON mp.steam_id = u.steam_id AND mp.match_id = %(match)s
        WHERE w.kind = 'personal' AND {credited("mp.match_id", "mp.steam_id")}
        """,
        params,
    ).fetchall()
    conn.execute("DELETE FROM workspace_match WHERE match_id = %s", (match_id,))
    conn.execute(
        "INSERT INTO workspace_match (workspace_id, match_id, reason) "
        "SELECT id, %s, 'own'::access_reason FROM unnest(%s::uuid[]) id ON CONFLICT DO NOTHING",
        (match_id, [row[0] for row in own]),
    )
    conn.execute(
        """
        INSERT INTO workspace_match (workspace_id, match_id, reason)
        SELECT DISTINCT s.workspace_id, %(match)s, 'team'::access_reason
        FROM match_source ms
        JOIN ingest_source s ON s.id = ms.source_id
        JOIN workspace w ON w.id = s.workspace_id AND w.kind = 'team'
        JOIN match m ON m.id = ms.match_id AND m.status = 'ready'
        WHERE ms.match_id = %(match)s AND ms.rejected IS NULL
        ON CONFLICT DO NOTHING
        """,
        params,
    )
    conn.execute(
        f"""
        INSERT INTO workspace_match (workspace_id, match_id, reason)
        SELECT DISTINCT r.workspace_id, %(match)s, 'roster'::access_reason
        FROM roster r
        JOIN workspace w ON w.id = r.workspace_id AND w.kind = 'team'
        JOIN roster_member rm ON rm.roster_id = r.id
        JOIN match_player mp ON mp.steam_id = rm.steam_id AND mp.match_id = %(match)s
            AND mp.rounds_on_team > 0
        JOIN match m ON m.id = %(match)s
        WHERE r.active
          AND rm.valid_from <= coalesce(m.played_at::date, current_date)
          AND (rm.valid_to IS NULL OR rm.valid_to >= coalesce(m.played_at::date, current_date))
          AND {agreed_to_team("r.workspace_id", "rm.steam_id")}
        GROUP BY r.id, r.workspace_id, mp.team
        HAVING count(DISTINCT rm.steam_id) >= 3
           AND bool_or({vouched("mp.match_id", "mp.steam_id")})
        ON CONFLICT DO NOTHING
        """,
        params,
    )
    conn.execute(
        f"""
        INSERT INTO workspace_match (workspace_id, match_id, reason)
        SELECT DISTINCT wp.workspace_id, %(match)s, 'shared'::access_reason
        FROM workspace_player wp
        JOIN workspace w ON w.id = wp.workspace_id AND w.kind = 'team'
        JOIN match_player mp ON mp.steam_id = wp.steam_id AND mp.match_id = %(match)s
        WHERE wp.share_solo AND {agreed_to_team("wp.workspace_id", "wp.steam_id")}
          AND {credited("mp.match_id", "mp.steam_id")}
        ON CONFLICT DO NOTHING
        """,
        params,
    )
    conn.execute(OUR_SIDES, params)
    if kept:
        conn.execute(
            KEEP_SIDES,
            params | {"teams": [row[0] for row in kept], "sides": [row[1] for row in kept]},
        )
    row = conn.execute(
        "SELECT count(*) FROM workspace_match WHERE match_id = %s", (match_id,)
    ).fetchone()
    return int(row[0]) if row else 0
