# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Play sessions and their report (`play_session`, migration 0002).

A player's matches form one session as long as there is at most `GAP` between the end of one
and the start of the next. The report compares the session with the player's own 30 days before
it (`untraded.reference.compare_to_self`), recomputed from the matches' Parquet tables, never
averaged from per-match values (metrics-v1 § 0).

The `session` job (payload `{"steam_id": "...", "match_id": "<uuid>"}`) runs after each parse,
for every invited player the match counts for (`credit`): it recomputes the session holding that
match. A match that joins two sessions merges them; the sessions it replaces are deleted. A match
is also in the reference of the sessions of the `window_days` that follow it: when it arrives late
(a demo sent days after it was played), the job queues a `session` job for each of those sessions
too (payload `"follow": false`, so they do not queue others in turn).

Without enough history of their own, the player is compared with players of the same Premier
rating band (`levels`), and failing that with nothing: the report then shows the session alone.
Its findings (`advice`) follow, against the same reference. A player who turned on the report
that comes to them gets it once the session is over (`notify.schedule`).
"""

from __future__ import annotations

import datetime as dt
import math
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

import polars as pl
import psycopg
from psycopg.types.json import Jsonb

from untraded import reference
from untraded_worker import advice, levels, load, notify, queue
from untraded_worker.credit import credited
from untraded_worker.queue import Job
from untraded_worker.store import LocalStore

GAP = dt.timedelta(hours=1)
"""More than this between the end of a match and the start of the next: a new session."""


@dataclass(frozen=True)
class ChosenReference:
    kind: str
    """`self` (the player's own 30 days), `level` (players of the same rating band) or `none`."""
    values: pl.DataFrame
    """`metric`, `version`, `basis`, `session`, `reference`, `delta`, `reference_p10`,
    `reference_p90`."""
    matches: int
    """Reference matches (`self`) or (player, match) rows pooled (`level`)."""
    rounds: int
    level_low: int | None = None
    level_high: int | None = None


@dataclass(frozen=True)
class PlayedMatch:
    id: uuid.UUID
    sha256: str
    started_at: dt.datetime
    ended_at: dt.datetime
    prefix: str


def session_rank(
    conn: psycopg.Connection[Any], steam_id: int, match_ids: Sequence[uuid.UUID]
) -> int | None:
    """The player's Premier rating in the most recent rated match among `match_ids`."""
    ranked = conn.execute(
        """
        SELECT mp.rank FROM match_player mp JOIN match m ON m.id = mp.match_id
        WHERE mp.steam_id = %s AND mp.match_id = ANY(%s) AND mp.rank > 0
        ORDER BY m.played_at DESC LIMIT 1
        """,
        (steam_id, list(match_ids)),
    ).fetchone()
    return int(ranked[0]) if ranked else None


def sessions_of(matches: Sequence[PlayedMatch]) -> list[list[PlayedMatch]]:
    """A player's matches, sorted by start, cut into sessions."""
    sessions: list[list[PlayedMatch]] = []
    for match in matches:
        if sessions and match.started_at - max(m.ended_at for m in sessions[-1]) <= GAP:
            sessions[-1].append(match)
        else:
            sessions.append([match])
    return sessions


def session_of(matches: Sequence[PlayedMatch], match_id: uuid.UUID) -> list[PlayedMatch]:
    """The session holding `match_id`, among a player's matches sorted by start."""
    return next((s for s in sessions_of(matches) if any(m.id == match_id for m in s)), [])


def later_sessions(
    matches: Sequence[PlayedMatch], session: Sequence[PlayedMatch], window_days: int
) -> list[list[PlayedMatch]]:
    """The sessions after `session` whose reference holds one of its matches: those starting
    within `window_days` days after it (the reference is the days before a session's first)."""
    days = {m.started_at.date() for m in session}
    later = []
    for other in sessions_of(matches):
        start = other[0].started_at.date()
        first_day = start - dt.timedelta(days=window_days)
        if other[0].started_at > session[-1].started_at and any(
            first_day <= day < start for day in days
        ):
            later.append(other)
    return later


def queue_sessions(conn: psycopg.Connection[Any], match_id: uuid.UUID) -> int:
    """Queues a `session` job for each invited player the match counts for; returns how many."""
    players = conn.execute(
        f"""
        SELECT mp.steam_id FROM match_player mp
        JOIN app_user u ON u.steam_id = mp.steam_id AND u.deleted_at IS NULL
        WHERE mp.match_id = %s AND {credited("mp.match_id", "mp.steam_id")}
        """,
        (match_id,),
    ).fetchall()
    for (steam_id,) in players:
        queue.enqueue(conn, "session", {"steam_id": str(steam_id), "match_id": str(match_id)})
    return len(players)


def withdraw_sessions(conn: psycopg.Connection[Any], match_id: uuid.UUID) -> int:
    """Deletes the sessions holding the match of players it does not count for, written before
    `credit` existed, and queues the sessions of their other matches; returns how many went. A
    session job alone would not do it: it never sees a match that no longer counts."""
    stale = conn.execute(
        f"""
        SELECT s.id, s.steam_id, array(
            SELECT o.match_id FROM play_session_match o
            WHERE o.session_id = s.id AND o.match_id <> sm.match_id)
        FROM play_session s JOIN play_session_match sm ON sm.session_id = s.id
        JOIN app_user u ON u.steam_id = s.steam_id AND u.deleted_at IS NULL
        WHERE sm.match_id = %s AND NOT {credited("sm.match_id", "s.steam_id")}
        """,
        (match_id,),
    ).fetchall()
    for session_id, steam_id, others in stale:
        conn.execute("DELETE FROM play_session WHERE id = %s", (session_id,))
        for other in others:
            queue.enqueue(conn, "session", {"steam_id": str(steam_id), "match_id": str(other)})
    return len(stale)


@dataclass(frozen=True)
class SessionJob:
    store: LocalStore
    window_days: int = reference.WINDOW_DAYS
    min_matches: int = reference.MIN_MATCHES
    min_rounds: int = reference.MIN_ROUNDS
    min_spread_matches: int = reference.MIN_SPREAD_MATCHES

    def __call__(self, conn: psycopg.Connection[Any], job: Job) -> None:
        steam_id = int(job.payload["steam_id"])
        match_id = uuid.UUID(str(job.payload["match_id"]))
        if not self._registered(conn, steam_id):
            # Erased while this job was queued, or running elsewhere: a shared match still names
            # them. Its row goes too, since its payload holds their Steam ID.
            conn.execute("DELETE FROM job WHERE id = %s", (job.id,))
            return
        played = self._played(conn, steam_id)
        session = session_of(played, match_id)
        if not session:
            return  # the match is gone, not ready, or undated
        start = session[0].started_at
        first_day = start.date() - dt.timedelta(days=self.window_days)
        window = [m for m in played if first_day <= m.started_at.date() < start.date()]
        tables = [self._tables(m) for m in [*session, *window]]
        comparison = reference.compare_to_self(
            tables,
            steam_id,
            {m.sha256 for m in session},
            window_days=self.window_days,
            min_matches=self.min_matches,
            min_rounds=self.min_rounds,
            min_spread_matches=self.min_spread_matches,
        )
        chosen = self._reference(conn, steam_id, session, comparison)
        # Read before `_save`: deleting the sessions it replaces deletes their votes.
        votes = advice.votes_on_sessions_of(conn, steam_id, [m.id for m in session])
        session_id = self._save(conn, steam_id, session, comparison, chosen)
        advice.advise(
            conn,
            steam_id,
            session_id,
            (session[0].started_at, max(m.ended_at for m in session)),
            tables[: len(session)],
            tables,
            {m.sha256: m.id for m in session},
            chosen.values,
            chosen.kind,
        )
        advice.restore_votes(conn, session_id, votes)
        # The report that comes to the player, once the session is over (`notify`).
        notify.schedule(conn, steam_id, max(m.ended_at for m in session))
        if job.payload.get("follow", True):
            for later in later_sessions(played, session, self.window_days):
                queue.enqueue(
                    conn,
                    "session",
                    {"steam_id": str(steam_id), "match_id": str(later[0].id), "follow": False},
                )

    def _registered(self, conn: psycopg.Connection[Any], steam_id: int) -> bool:
        """Whether the player has an account not marked deleted. The lock makes `erase_player`,
        which locks the account first, wait until this job commits: it then deletes what the job
        wrote."""
        row = conn.execute(
            "SELECT 1 FROM app_user WHERE steam_id = %s AND deleted_at IS NULL FOR KEY SHARE",
            (steam_id,),
        ).fetchone()
        return row is not None

    def _reference(
        self,
        conn: psycopg.Connection[Any],
        steam_id: int,
        session: Sequence[PlayedMatch],
        comparison: reference.SelfComparison,
    ) -> ChosenReference:
        """The player's own 30 days when they are enough; else players of the same level; else
        none (the report shows the session alone)."""
        if comparison.enough:
            return ChosenReference(
                "self",
                comparison.values,
                comparison.reference_matches,
                comparison.reference_rounds,
            )
        level = levels.level_reference(conn, session_rank(conn, steam_id, [m.id for m in session]))
        values = comparison.values.select("metric", "version", "basis", "session")
        if level.is_empty():
            return ChosenReference(
                "none",
                values.with_columns(
                    pl.lit(None, pl.Float64).alias("reference"),
                    pl.lit(None, pl.Float64).alias("delta"),
                    pl.lit(None, pl.Float64).alias("reference_p10"),
                    pl.lit(None, pl.Float64).alias("reference_p90"),
                ),
                # What the player has so far: the report says how far from enough it is.
                comparison.reference_matches,
                comparison.reference_rounds,
            )
        first = level.row(0, named=True)
        joined = values.join(
            level.select(
                pl.col("metric_id").alias("metric"),
                "basis",
                pl.col("value").alias("reference"),
                pl.col("p10").alias("reference_p10"),
                pl.col("p90").alias("reference_p90"),
            ),
            on=["metric", "basis"],
            how="left",
        ).with_columns(
            (pl.col("session") - pl.col("reference")).alias("delta"),
            # A spread without a reference to go with it is not shown.
            *(
                pl.when(pl.col("reference").is_not_null()).then(pl.col(c)).alias(c)
                for c in ("reference_p10", "reference_p90")
            ),
        )
        return ChosenReference(
            "level",
            joined,
            int(first["player_matches"]),
            int(first["rounds"]),
            int(first["used_low"]),
            int(first["used_high"]),
        )

    def _played(self, conn: psycopg.Connection[Any], steam_id: int) -> list[PlayedMatch]:
        rows = conn.execute(
            f"""
            SELECT m.id, m.sha256, m.played_at, coalesce(m.ended_at, m.played_at),
                   m.parquet_prefix
            FROM match m JOIN match_player mp ON mp.match_id = m.id AND mp.steam_id = %s
            WHERE m.status = 'ready' AND m.played_at IS NOT NULL AND m.parquet_prefix IS NOT NULL
              AND {credited("m.id", "mp.steam_id")}
            ORDER BY m.played_at, m.id
            """,
            (steam_id,),
        ).fetchall()
        return [PlayedMatch(r[0], r[1].strip(), r[2], r[3], r[4]) for r in rows]

    def _tables(self, match: PlayedMatch) -> dict[str, pl.DataFrame]:
        tables = self.store.read_tables(match.prefix)
        # The reference places matches by day: the Parquet holds the day the match was parsed
        # with, the database the current one.
        tables["match"] = tables["match"].with_columns(
            pl.lit(match.started_at.date()).alias("played_at")
        )
        return tables

    def _save(
        self,
        conn: psycopg.Connection[Any],
        steam_id: int,
        session: Sequence[PlayedMatch],
        comparison: reference.SelfComparison,
        chosen: ChosenReference,
    ) -> uuid.UUID:
        """Writes the report; returns the session's id."""
        # The report holds the deployed versions of the metrics, which no parse may have
        # recorded yet (a new version, and no match parsed since the update).
        load.register_metrics(conn)
        ids = [m.id for m in session]
        # Sessions this one replaces: any holding one of its matches (two sessions joined by a
        # match played between them, or the same session recomputed).
        conn.execute(
            """
            DELETE FROM play_session s WHERE s.steam_id = %s AND EXISTS (
                SELECT 1 FROM play_session_match sm
                WHERE sm.session_id = s.id AND sm.match_id = ANY(%s)
            )
            """,
            (steam_id, ids),
        )
        row = conn.execute(
            """
            INSERT INTO play_session (steam_id, started_at, ended_at, matches, rounds,
                                      reference_from, reference_to, reference_matches,
                                      reference_rounds, enough, params, reference_kind,
                                      reference_level_low, reference_level_high)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s) RETURNING id
            """,
            (
                steam_id,
                session[0].started_at,
                max(m.ended_at for m in session),
                comparison.session_matches,
                comparison.session_rounds,
                comparison.reference_from,
                comparison.reference_to,
                chosen.matches,
                chosen.rounds,
                chosen.kind != "none",
                Jsonb(
                    {
                        "window_days": self.window_days,
                        "min_matches": self.min_matches,
                        "min_rounds": self.min_rounds,
                        "gap_minutes": GAP.total_seconds() / 60,
                    }
                    # `backfill-spread` leaves alone a session that carries this key. A session
                    # against a level may have been written before the band's spread was
                    # computed (the first hourly recomputation after an update): it stays
                    # open to the backfill.
                    | (
                        {"min_spread_matches": self.min_spread_matches}
                        if chosen.kind != "level"
                        else {}
                    )
                ),
                chosen.kind,
                chosen.level_low,
                chosen.level_high,
            ),
        ).fetchone()
        assert row is not None
        session_id = row[0]
        conn.cursor().executemany(
            "INSERT INTO play_session_match (session_id, match_id) VALUES (%s, %s)",
            [(session_id, match_id) for match_id in ids],
        )
        values = chosen.values.select(
            "metric",
            "version",
            "basis",
            "session",
            "reference",
            "delta",
            "reference_p10",
            "reference_p90",
        )
        conn.cursor().executemany(
            "INSERT INTO play_session_metric (session_id, metric_id, version, basis, session, "
            "reference, delta, reference_p10, reference_p90) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)",
            [(session_id, *(_finite(v) for v in row)) for row in values.iter_rows()],
        )
        return uuid.UUID(str(session_id))


def _finite(value: Any) -> Any:
    return None if isinstance(value, float) and not math.isfinite(value) else value
