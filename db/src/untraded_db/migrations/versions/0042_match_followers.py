# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The other followed players of a match not analysed yet (`match_follower`), and
`hand_over_match()`, which gives it to one of them; details in `0042_match_followers.sql`.

A new table and a new function only: the previous version of the services runs on this schema. The
downgrade drops them: a match whose player leaves is then lost to the others again.

Revision ID: 0042
Revises: 0039
"""

from __future__ import annotations

from pathlib import Path

from untraded_db.migrations.script import run_script

revision = "0042"
down_revision = "0039"
branch_labels = None
depends_on = None

SQL = Path(__file__).with_name("0042_match_followers.sql")

DOWNGRADE = """
SET LOCAL lock_timeout = '5s';
DROP FUNCTION hand_over_match(uuid);
DROP TABLE match_follower;
"""


def upgrade() -> None:
    run_script(SQL.read_text(encoding="utf-8"))


def downgrade() -> None:
    run_script(DOWNGRADE)
