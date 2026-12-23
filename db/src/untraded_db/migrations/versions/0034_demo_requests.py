# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The demos Valve does not give yet are asked for again, for 48 hours: what the collector keeps to
do it (`demo_request`), and the schedule (`next_demo_ask()`); details in `0034_demo_requests.sql`.

A new table and a new function only: the previous version of the services runs on this schema. It
leaves the matches that wait as they are (`pending`, their sealed share code kept) until this
version comes back and settles them, or the downgrade runs. The downgrade gives up the matches that
wait, which nothing would ask for any more.

Revision ID: 0034
Revises: 0033
"""

from __future__ import annotations

from pathlib import Path

from untraded_db.migrations.script import run_script

revision = "0034"
down_revision = "0033"
branch_labels = None
depends_on = None

SQL = Path(__file__).with_name("0034_demo_requests.sql")

DOWNGRADE = """
SET LOCAL lock_timeout = '5s';
UPDATE match m SET status = 'unavailable', error = 'Valve has no demo for this match'
FROM demo_request r WHERE r.match_id = m.id AND m.status = 'pending';
DROP FUNCTION next_demo_ask(integer, timestamptz);
DROP TABLE demo_request;
"""


def upgrade() -> None:
    run_script(SQL.read_text(encoding="utf-8"))


def downgrade() -> None:
    run_script(DOWNGRADE)
