# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The report that comes to the player (lot N): their notification switches
(`notification_setting`), their browsers' push subscriptions (`push_subscription`,
`save_push_subscription()`) and what the worker sent (`notification_sent`); details in
`0033_notifications.sql`.

New tables only. The downgrade drops them: the switches, the devices and the Discord links are
lost (players turn them on again), and so is the record of what was sent.

Revision ID: 0033
Revises: 0032
"""

from __future__ import annotations

from pathlib import Path

from untraded_db.migrations.script import run_script

revision = "0033"
down_revision = "0032"
branch_labels = None
depends_on = None

SQL = Path(__file__).with_name("0033_notifications.sql")

DOWNGRADE = """
SET LOCAL lock_timeout = '5s';
DROP TABLE notification_sent;
DROP FUNCTION save_push_subscription(text, text, text, text, integer);
DROP TABLE push_subscription;
DROP TABLE notification_setting;
"""


def upgrade() -> None:
    run_script(SQL.read_text(encoding="utf-8"))


def downgrade() -> None:
    run_script(DOWNGRADE)
