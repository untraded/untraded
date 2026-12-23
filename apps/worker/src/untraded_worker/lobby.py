# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""One FACEIT import for everyone who played the match.

Once FACEIT's statistics confirm a match a player sent (`faceit_check`), it counts for each
registered player of it who consents to the analysis by a text that says so (`credit.CONFIRMED`,
the only place the rule is written). That rule is read as of now, and what it opens is kept: the
match in a player's list (`workspace_match`), and their sessions. `settle` brings the second in
step with the first, for the matches FACEIT confirmed:
- a player who gains a match gets it in their list, and the sessions it changes are computed
  (`gained`, a `session` job): those of the last `sessions.REPORTED` only;
- a player who loses one (they withdrew their consent, or sent their own copy of it since) has it
  out of their list, and the sessions that held it go; those of their other matches, and the later
  ones whose reference held it, are computed again without it. A match nobody has any more, its
  sender's account erased, is deleted.

`Spread` runs when the worker is idle, `BATCH` matches at a time, the latest first. It finds what
is out of step whatever the cause: a match just confirmed, a player who signed up or consented
after it was, or agreed to the text that covers it, the matches confirmed before this existed. So a
player who joins late finds the matches their lobbies already sent, a batch a minute: the older
ones in their list and in their reference, a report for the recent ones, computed after every match
just played. What changes a player's teams settles all their matches at once instead
(`team_access`), as it always did for who sees them; the sessions computed are the same recent
ones, once each.

Nothing here says who sent a match, to anyone: the players are never told, and the logs count."""

from __future__ import annotations

import logging
import uuid
from collections.abc import Sequence
from typing import Any

import psycopg

from untraded_worker import load, queue, sessions, team_discord
from untraded_worker.credit import credited

log = logging.getLogger("untraded.worker")

BATCH = 20
"""Matches settled per idle turn of the worker, at most."""

OUT_OF_STEP = f"""
SELECT q.id FROM (
    SELECT m.id, m.played_at, {credited("mp.match_id", "mp.steam_id")} AS counts,
           EXISTS (SELECT 1 FROM workspace_match wm
                   WHERE wm.workspace_id = w.id AND wm.match_id = m.id
                     AND wm.reason = 'own') AS held
    FROM faceit_match_check c
    JOIN match m ON m.id = c.match_id AND m.status = 'ready'
    JOIN match_player mp ON mp.match_id = m.id
    JOIN app_user u ON u.steam_id = mp.steam_id AND u.deleted_at IS NULL
    JOIN workspace w ON w.created_by = u.id AND w.kind = 'personal'
    WHERE c.verified
) q
WHERE q.counts <> q.held
GROUP BY q.id, q.played_at
ORDER BY q.played_at DESC NULLS LAST, q.id
LIMIT %s
"""
"""The matches FACEIT confirmed that count for a player without being in their list, or the
reverse."""


def _holders(conn: psycopg.Connection[Any], match_id: uuid.UUID) -> set[int]:
    """The players whose own list has the match."""
    rows = conn.execute(
        "SELECT u.steam_id FROM workspace_match wm "
        "JOIN workspace w ON w.id = wm.workspace_id AND w.kind = 'personal' "
        "JOIN app_user u ON u.id = w.created_by "
        "WHERE wm.match_id = %s AND wm.reason = 'own'",
        (match_id,),
    ).fetchall()
    return {int(row[0]) for row in rows}


def settle(conn: psycopg.Connection[Any], match_ids: Sequence[uuid.UUID]) -> int:
    """Locks the matches in a stable order, then recomputes who sees each (`load.refresh_access`)
    and, for those FACEIT confirmed, the sessions of the players who gain or lose one; returns how
    many still exist. Runs in the caller's transaction."""
    locked = conn.execute(
        "SELECT id FROM match WHERE id = ANY(%s) ORDER BY id FOR UPDATE", (list(match_ids),)
    ).fetchall()
    confirmed = {
        row[0]
        for row in conn.execute(
            "SELECT match_id FROM faceit_match_check WHERE verified AND match_id = ANY(%s)",
            (list(match_ids),),
        ).fetchall()
    }
    gained: dict[int, list[str]] = {}
    lost: list[tuple[int, uuid.UUID]] = []
    unheld: list[str] = []
    for (match_id,) in locked:
        before = _holders(conn, match_id) if match_id in confirmed else set()
        load.refresh_access(conn, match_id)
        if match_id not in confirmed:
            continue
        now = _holders(conn, match_id)
        for steam_id in sorted(now - before):
            gained.setdefault(steam_id, []).append(str(match_id))
        lost += [(steam_id, match_id) for steam_id in sorted(before - now)]
        if now - before:
            # A team whose roster played it sees it from now on too.
            team_discord.queue_posts(conn, match_id)
        if before and not now:
            unheld.append(str(match_id))
    if lost:
        sessions.withdraw_sessions(conn, *{match_id for _, match_id in lost}, lost=lost)
    if unheld:
        # Nobody has it any more: it goes, unless a live source keeps it (`erase.ORPHANS`). Its
        # sender's account may be gone, and it was kept for the player who just lost it.
        queue.enqueue(conn, "drop_team_matches", {"match_ids": unheld})
    for steam_id, ids in sorted(gained.items()):
        queue.enqueue(conn, "session", {"steam_id": str(steam_id), "gained": ids})
    return len(locked)


class Spread:
    """The worker's idle task."""

    def __call__(self, conn: psycopg.Connection[Any]) -> None:
        with conn.transaction():
            found = [row[0] for row in conn.execute(OUT_OF_STEP, (BATCH,)).fetchall()]
            if not found:
                return
            settle(conn, found)
        log.info("%d confirmed FACEIT match(es) settled for their players", len(found))
