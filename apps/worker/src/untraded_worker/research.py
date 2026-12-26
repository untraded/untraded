# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The demos the research corpus may keep (box 2 of the consent text): those of the matches Valve
served, or a player sent, that count for a player who agrees to it now. `untraded-worker
research-demos` prints them; it copies and deletes nothing.

Which matches count is `credit.vouched`, never a second copy of the rule: a match a team sent for
itself, or one whose upload was refused, counts for nobody and is not listed. A FACEIT match another
player sent is not either, even confirmed: it counts for the others, but its demo stays its sender's
to give, who may have agreed to a text that does not say it could be kept. A demo that leaves the
list (box 2 unticked, consent withdrawn, account erased) leaves the corpus: whoever keeps the files
deletes what the list no longer holds."""

from __future__ import annotations

import csv
from collections.abc import Iterable
from typing import IO, Any

import psycopg

from untraded_worker.credit import vouched

COLUMNS = (
    "match_id",
    "played_on",
    "map",
    "demo_file",
    "on_server",
    "consenting_players",
    "text_version",
    "valve_served",
)
"""`demo_file` is the file's name in the store (`demos/`), `on_server` whether the retention left it
there. `consenting_players` holds Steam IDs: the output is personal data. `valve_served` tells the
demos Valve gave from those a player sent, who may have edited theirs. `map` is empty when what the
demo says is not a map's name, so that nothing a player sends needs quotes."""

DEMOS = f"""
SELECT m.id, m.played_at::date,
       CASE WHEN m.map ~ '^[a-z0-9_]{{1,64}}$' THEN m.map END,
       regexp_replace(m.demo_key, '^.*/', ''),
       m.demo_deleted_at IS NULL,
       string_agg(u.steam_id::text, ' ' ORDER BY u.steam_id),
       max(c.text_version),
       EXISTS (SELECT 1 FROM match_source served
               WHERE served.match_id = m.id AND served.kind = 'valve_bot'
                 AND served.rejected IS NULL)
FROM match m
JOIN match_player mp ON mp.match_id = m.id
JOIN app_user u ON u.steam_id = mp.steam_id AND u.deleted_at IS NULL
JOIN consent_current c ON c.user_id = u.id AND c.analysis AND c.research_corpus
WHERE m.status = 'ready' AND m.demo_key IS NOT NULL
  AND {vouched("mp.match_id", "mp.steam_id")}
GROUP BY m.id
ORDER BY m.played_at, m.id
"""


def demos(conn: psycopg.Connection[Any]) -> list[tuple[Any, ...]]:
    """One row per match, in the order of `COLUMNS`."""
    return conn.execute(DEMOS).fetchall()


def write(rows: Iterable[tuple[Any, ...]], out: IO[str]) -> None:
    """The rows as CSV, the header first even when there are none; booleans are `t` or `f`."""
    lines = csv.writer(out, lineterminator="\n")
    lines.writerow(COLUMNS)
    for row in rows:
        lines.writerow("tf"[not value] if isinstance(value, bool) else value for value in row)
