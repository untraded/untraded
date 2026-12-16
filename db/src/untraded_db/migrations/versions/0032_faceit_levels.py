# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""FACEIT levels (lot G2): the check of each FACEIT match against FACEIT's statistics
(`faceit_match_check`), each player's FACEIT ELO in a verified match (`match_player.faceit_elo`,
`faceit_elo_at`, hidden from the API), the worker's cache of FACEIT's answers (`faceit_elo`), the
user's own ELO (`my_faceit_elo()`), and the habits' mode settings; details in
`0032_faceit_levels.sql`.

`match_player` gains two nullable columns without a default (nothing is rewritten) under a short
lock. The downgrade drops everything added: the checks and ELOs are lost (the worker checks the
matches again after an upgrade), and the API reads the whole of `match_player` again.

Revision ID: 0032
Revises: 0031
"""

from __future__ import annotations

from pathlib import Path

from untraded_db.migrations.script import run_script

revision = "0032"
down_revision = "0031"
branch_labels = None
depends_on = None

SQL = Path(__file__).with_name("0032_faceit_levels.sql")

DOWNGRADE = """
SET LOCAL lock_timeout = '5s';
ALTER TABLE habits_setting DROP COLUMN mode, DROP COLUMN faceit_band;
DROP FUNCTION my_faceit_elo();
DROP TABLE faceit_elo;
ALTER TABLE match_player DROP COLUMN faceit_elo, DROP COLUMN faceit_elo_at;
GRANT SELECT ON match_player TO untraded_api;
DROP TABLE faceit_match_check;
"""


def upgrade() -> None:
    run_script(SQL.read_text(encoding="utf-8"))


def downgrade() -> None:
    run_script(DOWNGRADE)
