# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Habits (lot G): a random-effects model of each level reference (`level_reference.mean`,
`within_var`, `between_var`, `variance_players`), and the player's habit settings
(`habits_setting`), details in `0031_habits.sql`.

New columns on `level_reference` (a few thousand rows: their checks read them once, under a short
lock; the default is a constant, so nothing is rewritten), filled by the worker's next
recomputation, and a new table. The downgrade drops both: the settings are lost, the references
keep `p10` and `p90`.

Revision ID: 0031
Revises: 0030
"""

from __future__ import annotations

from pathlib import Path

from untraded_db.migrations.script import run_script

revision = "0031"
down_revision = "0030"
branch_labels = None
depends_on = None

SQL = Path(__file__).with_name("0031_habits.sql")

DOWNGRADE = """
SET LOCAL lock_timeout = '5s';
DROP TABLE habits_setting;
ALTER TABLE level_reference
    DROP COLUMN mean, DROP COLUMN within_var, DROP COLUMN between_var,
    DROP COLUMN variance_players;
"""


def upgrade() -> None:
    run_script(SQL.read_text(encoding="utf-8"))


def downgrade() -> None:
    run_script(DOWNGRADE)
