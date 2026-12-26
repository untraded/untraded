# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The test message a player sends themselves from their settings (`notification_test`,
`ask_notification_test()`); details in `0039_notification_test.sql`.

A new table and a new function only: the previous version of the services runs on this schema. The
downgrade drops them, with the tests waiting in the queue.

Revision ID: 0039
Revises: 0036
"""

from __future__ import annotations

from pathlib import Path

from untraded_db.migrations.script import run_script

revision = "0039"
down_revision = "0036"
branch_labels = None
depends_on = None

SQL = Path(__file__).with_name("0039_notification_test.sql")

DOWNGRADE = """
SET LOCAL lock_timeout = '5s';
DELETE FROM job WHERE kind = 'notify_test';
DROP FUNCTION ask_notification_test(text, integer, integer);
DROP TABLE notification_test;
"""


def upgrade() -> None:
    run_script(SQL.read_text(encoding="utf-8"))


def downgrade() -> None:
    run_script(DOWNGRADE)
