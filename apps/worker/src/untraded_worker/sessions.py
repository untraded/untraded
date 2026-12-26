# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Play sessions and their report (`play_session`, migration 0002).

A player's matches form one session as long as there is at most `GAP` between the end of one
and the start of the next. The report compares the session with the player's own 30 days before
it (`untraded.reference.compare_to_self`), recomputed from the matches' Parquet tables, never
averaged from per-match values (metrics-v1 § 0).

The `session` job (payload `{"steam_id": "...", "match_id": "<uuid>"}`) runs after each parse,
for every invited player the match counts for (`credit`): it recomputes the session holding that
match. A match that joins two sessions merges them; the sessions it replaces are deleted, and it
keeps the id of one of them (`SessionJob._save`), so a link to its report still works. A match
is also in the reference of the sessions of the `window_days` that follow it: when it arrives late
(a demo sent days after it was played), the job queues a `session` job for each of those sessions
too (payload `"follow": false`, so they do not queue others in turn).

A player who gains FACEIT matches another player sent (`lobby`, payload `{"steam_id": "...",
"gained": ["<uuid>", ...]}`) may gain a month of them at once: that job computes nothing itself, it
queues one job per session they change, among the sessions of the last `REPORTED`: the latest first,
the others after every match just played (`BACKFILL`).

A session whose matches are all of one mode is compared with the player's own matches **of that
mode** when they are enough; else, and for a session that mixes modes, with those of every mode
(`params.reference_modes` says which the reference holds, and the report names them). Without
enough history of their own, the player is compared with players of the same level in the session's
mode (`levels`): the Premier rating band for a Premier session, the FACEIT ELO band for a FACEIT
one, never one for the other, and no level for another mode or a mix. Failing that, with nothing:
the report then shows the session alone. A FACEIT ELO is only read once FACEIT confirmed the match
(`faceit_check`), often after the report: the session is then computed again
(`faceit_check.queue_leveled`).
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
REPORTED = dt.timedelta(days=30)
"""Matches gained from others make or change the reports of the sessions this recent only: an older
match is in the player's list, without a report."""
BACKFILL = -1
"""The priority of the sessions computed again behind the scenes: after every match just played
(`job_default_priority`, migration 0024; the collector does the same for a new Steam account)."""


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
    modes: tuple[str, ...] = ()
    """The modes of the reference's matches, sorted: several when it mixes them, none without a
    reference."""


@dataclass(frozen=True)
class PlayedMatch:
    id: uuid.UUID
    sha256: str
    started_at: dt.datetime
    ended_at: dt.datetime
    prefix: str
    mode: str
    """`match.mode`: `premier`, `faceit`, `esea`, `scrim`..."""


def one_mode(matches: Sequence[PlayedMatch]) -> str | None:
    """The mode of a session's matches when they all share one, else None."""
    modes = {m.mode for m in matches}
    return modes.pop() if len(modes) == 1 else None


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


def session_elo(
    conn: psycopg.Connection[Any], steam_id: int, match_ids: Sequence[uuid.UUID]
) -> int | None:
    """The player's FACEIT ELO in the most recent match of `match_ids` that FACEIT confirmed. It
    only picks their band: the report never holds it."""
    known = conn.execute(
        """
        SELECT mp.faceit_elo FROM match_player mp JOIN match m ON m.id = mp.match_id
        WHERE mp.steam_id = %s AND mp.match_id = ANY(%s) AND mp.faceit_elo IS NOT NULL
        ORDER BY m.played_at DESC LIMIT 1
        """,
        (steam_id, list(match_ids)),
    ).fetchone()
    return int(known[0]) if known else None


def session_level(
    conn: psycopg.Connection[Any], steam_id: int, match_ids: Sequence[uuid.UUID], mode: str | None
) -> pl.DataFrame:
    """The level reference of a session of `mode` (`levels.level_reference`): by the Premier rating
    or by the FACEIT ELO. Empty for another mode or a mix: no level is published for them, and a
    FACEIT match is not judged against Premier players."""
    level = None
    if mode == "premier":
        level = session_rank(conn, steam_id, match_ids)
    elif mode == "faceit":
        level = session_elo(conn, steam_id, match_ids)
    return levels.level_reference(conn, level, "faceit" if mode == "faceit" else "premier")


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


def queue_level_sessions(conn: psycopg.Connection[Any]) -> int:
    """Queues, behind every match just played, the sessions compared with a level
    (`level_reference`), once each and without the sessions after them; returns how many. For when
    the references by level were computed again as a whole."""
    rows = conn.execute(
        """
        SELECT s.steam_id, (SELECT o.match_id FROM play_session_match o WHERE o.session_id = s.id
                            ORDER BY o.match_id LIMIT 1)
        FROM play_session s
        JOIN app_user u ON u.steam_id = s.steam_id AND u.deleted_at IS NULL
        WHERE s.reference_kind = 'level'
        """
    ).fetchall()
    found = [(steam_id, match_id) for steam_id, match_id in rows if match_id is not None]
    for steam_id, match_id in found:
        queue.enqueue(
            conn,
            "session",
            {"steam_id": str(steam_id), "match_id": str(match_id), "follow": False},
            priority=BACKFILL,
        )
    return len(found)


def withdraw_sessions(
    conn: psycopg.Connection[Any],
    *match_ids: uuid.UUID,
    lost: Sequence[tuple[int, uuid.UUID]] = (),
) -> int:
    """Deletes the sessions holding one of the matches of players it does not count for; returns
    how many went. Queues, once each, the sessions of their other matches, and the later ones
    whose reference held the match. A session job alone would not do it: it never sees a match that
    no longer counts. `lost` (player, match): who just lost which. A match older than `REPORTED`
    may be in their references without a session of its own."""
    stale = conn.execute(
        f"""
        SELECT s.id, s.steam_id, s.started_at, array(
            SELECT o.match_id FROM play_session_match o
            WHERE o.session_id = s.id AND {credited("o.match_id", "s.steam_id")})
        FROM play_session s
        JOIN app_user u ON u.steam_id = s.steam_id AND u.deleted_at IS NULL
        WHERE EXISTS (
            SELECT 1 FROM play_session_match sm
            WHERE sm.session_id = s.id AND sm.match_id = ANY(%s)
              AND NOT {credited("sm.match_id", "s.steam_id")})
        """,
        (list(match_ids),),
    ).fetchall()
    conn.execute("DELETE FROM play_session WHERE id = ANY(%s)", ([row[0] for row in stale],))
    unreported = conn.execute(
        "SELECT l.steam_id, m.played_at, '{}'::uuid[] "
        "FROM unnest(%s::bigint[], %s::uuid[]) l (steam_id, match_id) "
        "JOIN match m ON m.id = l.match_id WHERE m.played_at IS NOT NULL",
        ([steam_id for steam_id, _ in lost], [match_id for _, match_id in lost]),
    ).fetchall()
    _queue_without(conn, [*(row[1:] for row in stale), *unreported])
    return len(stale)


def move_match(conn: psycopg.Connection[Any], match_id: uuid.UUID, started: dt.datetime) -> bool:
    """Gives the match its true start (FACEIT's, `faceit_check`, or Valve's, `jobs`), when the one
    its sender gave is more than a minute away; returns whether it did. Who sees it is read again
    (a roster's players are those of its date), and so are the sessions it leaves, those whose
    reference held it, and the one it joins. The caller holds the match's row."""
    moved = conn.execute(
        "SELECT 1 FROM match WHERE id = %(id)s AND (played_at IS NULL "
        "OR abs(extract(epoch FROM played_at - %(started)s)) > 60)",
        {"id": match_id, "started": started},
    ).fetchone()
    if moved is None:
        return False
    left = conn.execute(
        """
        SELECT s.steam_id, s.started_at, array(
            SELECT o.match_id FROM play_session_match o
            WHERE o.session_id = s.id AND o.match_id <> sm.match_id)
        FROM play_session s
        JOIN play_session_match sm ON sm.session_id = s.id AND sm.match_id = %s
        JOIN app_user u ON u.steam_id = s.steam_id AND u.deleted_at IS NULL
        """,
        (match_id,),
    ).fetchall()
    conn.execute(
        "UPDATE match SET played_at = %(started)s, "
        "ended_at = %(started)s + (ended_at - played_at) WHERE id = %(id)s",
        {"id": match_id, "started": started},
    )
    load.refresh_access(conn, match_id)
    _queue_without(conn, left)
    queue_sessions(conn, match_id)
    return True


def _one_a_session(
    conn: psycopg.Connection[Any], match_ids: Sequence[uuid.UUID]
) -> list[uuid.UUID]:
    """One match of each session these make by themselves (`GAP`): its job recomputes the session
    whole."""
    rows = conn.execute(
        "SELECT id, played_at, coalesce(ended_at, played_at) FROM match "
        "WHERE id = ANY(%s) AND status = 'ready' AND played_at IS NOT NULL "
        "ORDER BY played_at, id",
        (list(match_ids),),
    ).fetchall()
    chosen: list[uuid.UUID] = []
    end: dt.datetime | None = None
    for match_id, started_at, ended_at in rows:
        if end is None or started_at - end > GAP:
            chosen.append(match_id)
            end = ended_at
        else:
            end = max(end, ended_at)
    return chosen


def _queue_without(
    conn: psycopg.Connection[Any], left: Sequence[tuple[int, dt.datetime, list[uuid.UUID]]]
) -> None:
    """Queues, once each, what a match leaves behind it: for each session that held it (player,
    start, other matches), the sessions of the others, and the later ones it was a reference of."""
    again: dict[tuple[int, uuid.UUID], int] = {}
    for steam_id, started_at, others in left:
        # One match per session after it: its job recomputes the session whole. A day more than the
        # window: a session too many is only computed again.
        later = conn.execute(
            """
            SELECT (SELECT o.match_id FROM play_session_match o WHERE o.session_id = s.id
                    ORDER BY o.match_id LIMIT 1)
            FROM play_session s
            WHERE s.steam_id = %s AND s.started_at > %s AND s.started_at <= %s
            """,
            (steam_id, started_at, started_at + dt.timedelta(days=reference.WINDOW_DAYS + 1)),
        ).fetchall()
        for (match_id,) in later:
            if match_id is not None:
                again.setdefault((steam_id, match_id), BACKFILL)
        for match_id in _one_a_session(conn, others):
            again[steam_id, match_id] = 0
    for (steam_id, match_id), priority in again.items():
        queue.enqueue(
            conn,
            "session",
            {"steam_id": str(steam_id), "match_id": str(match_id), "follow": False},
            priority=priority,
        )


@dataclass(frozen=True)
class SessionJob:
    store: LocalStore
    window_days: int = reference.WINDOW_DAYS
    min_matches: int = reference.MIN_MATCHES
    min_rounds: int = reference.MIN_ROUNDS
    min_spread_matches: int = reference.MIN_SPREAD_MATCHES

    def __call__(self, conn: psycopg.Connection[Any], job: Job) -> None:
        steam_id = int(job.payload["steam_id"])
        if not self._registered(conn, steam_id):
            # Erased while this job was queued, or running elsewhere: a shared match still names
            # them. Its row goes too, since its payload holds their Steam ID.
            conn.execute("DELETE FROM job WHERE id = %s", (job.id,))
            return
        played = self._played(conn, steam_id)
        if "gained" in job.payload:
            gained = {uuid.UUID(str(i)) for i in job.payload["gained"]}
            self._queue_changed(conn, steam_id, played, gained)
            return
        match_id = uuid.UUID(str(job.payload["match_id"]))
        session = session_of(played, match_id)
        if not session:
            return  # the match is gone, not ready, or undated
        start = session[0].started_at
        first_day = start.date() - dt.timedelta(days=self.window_days)
        window = [m for m in played if first_day <= m.started_at.date() < start.date()]
        tables = [self._tables(m) for m in [*session, *window]]
        comparison, modes = self._compare(steam_id, session, window, tables)
        chosen = self._reference(conn, steam_id, session, comparison, modes)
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
        notify.schedule(conn, steam_id, session_id)
        if job.payload.get("follow", True):
            for later in later_sessions(played, session, self.window_days):
                queue.enqueue(
                    conn,
                    "session",
                    {"steam_id": str(steam_id), "match_id": str(later[0].id), "follow": False},
                )

    def _queue_changed(
        self,
        conn: psycopg.Connection[Any],
        steam_id: int,
        played: Sequence[PlayedMatch],
        gained: set[uuid.UUID],
    ) -> None:
        """Queues each recent session that holds a match of `gained`, or whose reference does,
        once."""
        changed: dict[uuid.UUID, PlayedMatch] = {}
        for session in sessions_of(played):
            if any(m.id in gained for m in session):
                for other in [session, *later_sessions(played, session, self.window_days)]:
                    changed[other[0].id] = other[-1]
        since = dt.datetime.now(dt.UTC) - REPORTED
        recent = [(last.started_at, i) for i, last in changed.items() if last.started_at >= since]
        for n, (_, match_id) in enumerate(sorted(recent, reverse=True)):
            queue.enqueue(
                conn,
                "session",
                {"steam_id": str(steam_id), "match_id": str(match_id), "follow": False},
                priority=0 if n == 0 else BACKFILL,
            )

    def _compare(
        self,
        steam_id: int,
        session: Sequence[PlayedMatch],
        window: Sequence[PlayedMatch],
        tables: Sequence[dict[str, pl.DataFrame]],
    ) -> tuple[reference.SelfComparison, tuple[str, ...]]:
        """The session against the player's own matches of `window`, and the modes of those: the
        session's mode alone when it has one and holds enough of them, else every mode. `tables`
        are those of `session`, then of `window`."""

        def against(kept: Sequence[bool]) -> reference.SelfComparison:
            before = [t for t, keep in zip(tables[len(session) :], kept, strict=True) if keep]
            return reference.compare_to_self(
                [*tables[: len(session)], *before],
                steam_id,
                {m.sha256 for m in session},
                window_days=self.window_days,
                min_matches=self.min_matches,
                min_rounds=self.min_rounds,
                min_spread_matches=self.min_spread_matches,
            )

        mode = one_mode(session)
        same = [m.mode == mode for m in window]
        if self.min_matches <= sum(same) < len(window):
            comparison = against(same)
            if comparison.enough:
                return comparison, (str(mode),)
        return against([True] * len(window)), tuple(sorted({m.mode for m in window}))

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
        modes: tuple[str, ...],
    ) -> ChosenReference:
        """The player's own 30 days when they are enough (`modes`: those `comparison` holds); else
        players of the same level in the session's mode; else none (the report shows the session
        alone)."""
        if comparison.enough:
            return ChosenReference(
                "self",
                comparison.values,
                comparison.reference_matches,
                comparison.reference_rounds,
                modes=modes,
            )
        mode = one_mode(session)
        level = session_level(conn, steam_id, [m.id for m in session], mode)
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
                "version",  # another version's reference is no reference
                "basis",
                pl.col("value").alias("reference"),
                pl.col("p10").alias("reference_p10"),
                pl.col("p90").alias("reference_p90"),
            ),
            on=["metric", "version", "basis"],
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
            modes=(str(mode),),
        )

    def _played(self, conn: psycopg.Connection[Any], steam_id: int) -> list[PlayedMatch]:
        rows = conn.execute(
            f"""
            SELECT m.id, m.sha256, m.played_at, coalesce(m.ended_at, m.played_at),
                   m.parquet_prefix, m.mode::text
            FROM match m JOIN match_player mp ON mp.match_id = m.id AND mp.steam_id = %s
            WHERE m.status = 'ready' AND m.played_at IS NOT NULL AND m.parquet_prefix IS NOT NULL
              AND {credited("m.id", "mp.steam_id")}
            ORDER BY m.played_at, m.id
            """,
            (steam_id,),
        ).fetchall()
        return [PlayedMatch(r[0], r[1].strip(), r[2], r[3], r[4], r[5]) for r in rows]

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
        # A session keeps the id of the one it replaces, computed again or grown by a late match: a
        # link to its report (a notification, a Discord message, a bookmark) still leads to it.
        # When it joins several, the one whose link was sent to the player, else the earliest. Not
        # when it holds half of that one's matches or fewer (a match whose date moved leaves its
        # session alone, or takes part of it along): the link would lead to another evening. Only
        # the id: the report, its findings and their votes (`advice.restore_votes`) are as for a
        # new session. Two workers computing it at once: the second fails on the id, and tries
        # again.
        known = conn.execute(
            """
            SELECT s.id FROM play_session s
            WHERE s.steam_id = %s AND (
                SELECT 2 * count(*) FILTER (WHERE sm.match_id = ANY(%s)) > count(*)
                FROM play_session_match sm WHERE sm.session_id = s.id
            )
            ORDER BY EXISTS (SELECT 1 FROM notification_sent n
                             WHERE n.session_id = s.id AND n.outcome = 'sent') DESC,
                     s.started_at, s.id
            LIMIT 1
            """,
            (steam_id, ids),
        ).fetchone()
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
            INSERT INTO play_session (id, steam_id, started_at, ended_at, matches, rounds,
                                      reference_from, reference_to, reference_matches,
                                      reference_rounds, enough, params, reference_kind,
                                      reference_level_low, reference_level_high)
            VALUES (coalesce(%s, gen_random_uuid()), %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s,
                    %s, %s, %s) RETURNING id
            """,
            (
                known[0] if known else None,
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
                        "reference_modes": list(chosen.modes),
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
