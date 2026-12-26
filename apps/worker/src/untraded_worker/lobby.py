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

A match Valve served, which the bot found for someone else while a player did not consent
(`credit.SERVED`), is settled the same way: out of their account, and in it once they agree.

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

from untraded_worker import load, queue, sessions
from untraded_worker.credit import CONSENTS, credited

log = logging.getLogger("untraded.worker")

BATCH = 20
"""Matches settled per idle turn of the worker, at most."""

BEFORE_ANSWER = """EXISTS (
    SELECT 1 FROM match_source early_ms
    WHERE early_ms.match_id = {match} AND early_ms.kind = 'valve_bot'
      AND early_ms.rejected IS NULL AND early_ms.received_at >= u.created_at
      AND early_ms.received_at < (SELECT min(early_c.recorded_at) FROM consent early_c
                                  WHERE early_c.user_id = u.id AND early_c.analysis))"""
"""A SQL condition (`match`, and the player's `app_user u`): Valve served the match, and the bot
found it after they signed up, before they first agreed."""


def _step(players: str, where: str) -> str:
    return f"""
    SELECT m.id, m.played_at, {credited("mp.match_id", "mp.steam_id")} AS counts,
           EXISTS (SELECT 1 FROM workspace_match wm
                   WHERE wm.workspace_id = w.id AND wm.match_id = m.id
                     AND wm.reason = 'own') AS held
    FROM {players}
    JOIN workspace w ON w.created_by = u.id AND w.kind = 'personal'
    WHERE {where}"""


_FACEIT = _step(
    """faceit_match_check c
    JOIN match m ON m.id = c.match_id AND m.status = 'ready'
    JOIN match_player mp ON mp.match_id = m.id
    JOIN app_user u ON u.steam_id = mp.steam_id AND u.deleted_at IS NULL""",
    "c.verified",
)
_LEFT_ONCE = _step(
    """(SELECT DISTINCT user_id FROM consent WHERE NOT analysis) left_once
    JOIN app_user u ON u.id = left_once.user_id AND u.deleted_at IS NULL
    JOIN match_player mp ON mp.steam_id = u.steam_id
    JOIN match m ON m.id = mp.match_id AND m.status = 'ready'""",
    """EXISTS (SELECT 1 FROM match_source ms
                  WHERE ms.match_id = m.id AND ms.kind = 'valve_bot' AND ms.rejected IS NULL)""",
)
_ANSWERED_LATE = _step(
    """app_user u
    JOIN match_player mp ON mp.steam_id = u.steam_id
    JOIN match m ON m.id = mp.match_id AND m.status = 'ready'""",
    f"u.deleted_at IS NULL AND {BEFORE_ANSWER.format(match='m.id')}",
)

OUT_OF_STEP = f"""
SELECT q.id FROM ({_FACEIT}
    UNION ALL{_LEFT_ONCE}
    UNION ALL{_ANSWERED_LATE}
) q
WHERE q.counts <> q.held
GROUP BY q.id, q.played_at
ORDER BY q.played_at DESC NULLS LAST, q.id
LIMIT %s
"""
"""The matches FACEIT confirmed that count for a player without being in their list, or the
reverse; and those Valve served (`credit.SERVED`):
- for the players who withdrew their consent once: those added to their list before this was the
  rule leave it, and those found meanwhile come in when they agree again;
- for those who first agreed some time after they signed up: the ones found in between."""

CAME_BACK = f"""
SELECT u.steam_id FROM app_user u
WHERE u.steam_id = ANY(%(players)s) AND {CONSENTS.format(steam_id="u.steam_id")} AND (
    EXISTS (SELECT 1 FROM consent c WHERE c.user_id = u.id AND NOT c.analysis)
    OR {BEFORE_ANSWER.format(match="%(match)s")})
"""
"""Of these players, those who agreed again after they withdrew their consent once, or first agreed
after the bot found the match."""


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
    and, for those FACEIT confirmed or Valve served, the sessions of the players who gain or lose
    one; returns how many still exist. A served match gives sessions here only to a player who
    agreed to the analysis after it was found, or again (`CAME_BACK`): a new player's are computed
    when they are followed (the collector's `joinKnownMatches`). Runs in the caller's
    transaction."""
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
    served = {
        row[0]
        for row in conn.execute(
            "SELECT match_id FROM match_source WHERE kind = 'valve_bot' AND rejected IS NULL "
            "AND match_id = ANY(%s)",
            (list(match_ids),),
        ).fetchall()
    }
    gained: dict[int, list[str]] = {}
    lost: list[tuple[int, uuid.UUID]] = []
    unheld: list[str] = []
    for (match_id,) in locked:
        watched = match_id in confirmed or match_id in served
        before = _holders(conn, match_id) if watched else set()
        load.refresh_access(conn, match_id)
        if not watched:
            continue
        now = _holders(conn, match_id)
        lost += [(steam_id, match_id) for steam_id in sorted(before - now)]
        new = now - before
        if new and match_id not in confirmed:
            back = conn.execute(CAME_BACK, {"players": sorted(new), "match": match_id})
            new = {int(row[0]) for row in back.fetchall()}
        for steam_id in sorted(new):
            gained.setdefault(steam_id, []).append(str(match_id))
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
        log.info("%d match(es) settled for their players", len(found))
