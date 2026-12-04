# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A fair job queue: jobs get a priority from their match (a match just played or sent before a
new player's past month), filled in by a trigger, and workers claim by a rank that ages (the
scale is in `0024_fair_queue.sql`).

New functions, a trigger and a column (`job.queued_since`, with a constant default: no rewrite);
only the jobs still waiting are rewritten (their priority).
The downgrade drops them and leaves the priorities set: the previous claim
(`ORDER BY priority DESC, run_at`) still reads them sensibly.

Revision ID: 0024
Revises: 0023
"""

from __future__ import annotations

from pathlib import Path

from untraded_db.migrations.script import run_script

revision = "0024"
down_revision = "0023"
branch_labels = None
depends_on = None

SQL = Path(__file__).parent / "0024_fair_queue.sql"

DOWNGRADE = """
DROP TRIGGER job_priority ON job;
DROP FUNCTION job_set_priority();
DROP FUNCTION job_default_priority(text, jsonb);
DROP FUNCTION job_rank(smallint, timestamptz);
ALTER TABLE job DROP COLUMN queued_since;
"""


def upgrade() -> None:
    run_script(SQL.read_text(encoding="utf-8"))


def downgrade() -> None:
    run_script(DOWNGRADE)
