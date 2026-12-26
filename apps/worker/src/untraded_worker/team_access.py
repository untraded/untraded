# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Which teams see a player's matches, again (`refresh_team_access` job, payload
`{"steam_id": "<steam id>"}`).

`workspace_match` is computed when a match is analysed (`load.refresh_access`). A team's roster,
its members, a player's sharing choice or consent can change afterwards: the database functions
behind those changes (migration 0016) queue this job for the player concerned, and it recomputes
every match of theirs. An erasure does the same within its own transaction (`erase`). For a
FACEIT match another player sent, or one Valve served while they did not consent, a consent given or
withdrawn also changes the player's own list and sessions (`lobby`).

Matches are locked in the order of their ids, as one statement, before any is recomputed: the
analysis holds a match's row while it writes, so two jobs never wait on each other in a circle.
`untraded-worker refresh-access` recomputes every match, one transaction each. The worker queues
the job itself as it starts, for the players of a team's matches who have not agreed to it
(`settle_unagreed`).
"""

from __future__ import annotations

import logging
import uuid
from collections.abc import Sequence
from typing import Any

import psycopg

from untraded_worker import lobby
from untraded_worker.queue import Job

log = logging.getLogger("untraded.worker")


def refresh_matches(conn: psycopg.Connection[Any], match_ids: Sequence[uuid.UUID]) -> int:
    """Locks the matches in a stable order, then recomputes who sees each; returns how many
    still exist. Runs in the caller's transaction."""
    return lobby.settle(conn, match_ids)


def player_matches(conn: psycopg.Connection[Any], steam_id: int) -> list[uuid.UUID]:
    rows = conn.execute(
        "SELECT match_id FROM match_player WHERE steam_id = %s ORDER BY match_id", (steam_id,)
    ).fetchall()
    return [row[0] for row in rows]


def refresh_player(conn: psycopg.Connection[Any], steam_id: int) -> int:
    """Recomputes who sees each match of the player; returns how many."""
    return refresh_matches(conn, player_matches(conn, steam_id))


def refresh_team_access(conn: psycopg.Connection[Any], job: Job) -> None:
    done = refresh_player(conn, int(job.payload["steam_id"]))
    log.info("access to %s match(es) recomputed", done)


UNAGREED = """
SELECT DISTINCT p.steam_id
FROM (SELECT r.workspace_id, rm.steam_id
      FROM roster r JOIN roster_member rm ON rm.roster_id = r.id
      UNION
      SELECT workspace_id, steam_id FROM workspace_player) p
JOIN workspace w ON w.id = p.workspace_id AND w.kind = 'team'
WHERE EXISTS (SELECT 1 FROM workspace_match wm
              JOIN match_player mp ON mp.match_id = wm.match_id AND mp.steam_id = p.steam_id
              WHERE wm.workspace_id = w.id AND wm.reason IN ('roster', 'shared'))
  AND NOT EXISTS (SELECT 1 FROM team_agreement a JOIN app_user u ON u.id = a.user_id
                  WHERE a.workspace_id = w.id AND a.accepted AND u.steam_id = p.steam_id)
  AND NOT EXISTS (SELECT 1 FROM job
                  WHERE kind = 'refresh_team_access' AND status = 'queued'
                    AND payload->>'steam_id' = p.steam_id::text)"""
"""The players of a team's roster (past or present) or followed by it who never agreed to it, and
are in a match it sees through its players; but for those whose job is queued already."""


def settle_unagreed(conn: psycopg.Connection[Any]) -> int:
    """Queues `refresh_team_access` for the players a team follows without their agreement; returns
    how many. Run as the worker starts: whatever wrote the rows, a team sees a match only by the
    rule of now. A match may well rest on three others who agreed: it then stays, and its player is
    looked at again at the next start."""
    return conn.execute(f"SELECT queue_team_access(late.steam_id) FROM ({UNAGREED}) late").rowcount


def refresh_all(conn: psycopg.Connection[Any]) -> int:
    """Every match, one transaction each (`conn` in autocommit); returns how many."""
    done = 0
    for (match_id,) in conn.execute("SELECT id FROM match ORDER BY id").fetchall():
        with conn.transaction():
            done += refresh_matches(conn, [match_id])
    return done
