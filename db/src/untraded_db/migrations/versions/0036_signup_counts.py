# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""How many visits reach each step before an account exists: one total per day and step
(`signup_count`), and the one function the API adds to them with (`count_signup_step`); details in
`0036_signup_counts.sql`.

A new table and a new function only: the previous version of the services runs on this schema. The
downgrade drops the totals: nothing else holds them.

Revision ID: 0036
Revises: 0035
"""

from __future__ import annotations

from pathlib import Path

from untraded_db.migrations.script import run_script

revision = "0036"
down_revision = "0035"
branch_labels = None
depends_on = None

SQL = Path(__file__).with_name("0036_signup_counts.sql")

DOWNGRADE = """
SET LOCAL lock_timeout = '5s';
DROP FUNCTION count_signup_step(text, bytea);
DROP TABLE signup_count;
"""


def upgrade() -> None:
    run_script(SQL.read_text(encoding="utf-8"))


def downgrade() -> None:
    run_script(DOWNGRADE)
