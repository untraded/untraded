# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Our side in a team's match, kept (`workspace_match.our_team`, written by the worker), and a
team deleted by an admin (`admin_delete_team`), details in `0025_team_side.sql`.

A nullable column without a default (no rewrite), filled for the teams' rows only; new functions,
and `delete_team` now calls the deletion it shares with the admin's; the policy of
`workspace_match` asks for membership of the row's workspace. The downgrade drops them and
puts back `delete_team` as migration 0018 wrote it, copied from it rather than retyped.

Revision ID: 0025
Revises: 0024
"""

from __future__ import annotations

from pathlib import Path

from untraded_db.migrations.script import run_script

revision = "0025"
down_revision = "0024"
branch_labels = None
depends_on = None

HERE = Path(__file__).parent
SQL = HERE / "0025_team_side.sql"


def previous_delete_team() -> str:
    """`delete_team` as migration 0018 wrote it."""
    text = (HERE / "0018_team_uploads.sql").read_text(encoding="utf-8")
    start = text.index("CREATE OR REPLACE FUNCTION delete_team(")
    end = text.index("$$;", text.index("AS $$", start) + 5) + 3
    return text[start:end] + "\n"


DOWNGRADE = """
DROP POLICY visible ON workspace_match;
CREATE POLICY visible ON workspace_match USING (visible_match(match_id));
DROP FUNCTION admin_delete_team(uuid);
"""

DOWNGRADE_AFTER = """
DROP FUNCTION drop_team(uuid);
ALTER TABLE workspace_match DROP COLUMN our_team;
"""


def upgrade() -> None:
    run_script(SQL.read_text(encoding="utf-8"))


def downgrade() -> None:
    run_script(DOWNGRADE + previous_delete_team() + DOWNGRADE_AFTER)
