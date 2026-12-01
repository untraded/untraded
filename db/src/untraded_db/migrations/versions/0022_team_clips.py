# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A team's video clips (stratbook, E11a): the clips and the day's uploads, read by the members who
read the team's matches (`matches.read`, as since migration 0021),
sent and deleted with the new `stratbook.edit` permission (given to coaches), their files deleted
with their rows (cadrage des clips, ADR 0012).

Two new tables, empty; the coaches' roles of the existing teams gain `stratbook.edit` (a few
rows), and `create_team` gives it to the new ones. Nothing else is rewritten.

Revision ID: 0022
Revises: 0021
"""

from __future__ import annotations

from pathlib import Path

from untraded_db.migrations.script import run_script

revision = "0022"
down_revision = "0021"
branch_labels = None
depends_on = None

HERE = Path(__file__).parent
SQL = HERE / "0022_team_clips.sql"
COACH = "'roster.edit', 'members.manage']"
"""How migration 0016 ends the coach's permissions in `create_team`."""


def create_team(coach_extra: str) -> str:
    """`create_team` as migration 0016 wrote it, with `coach_extra` added to the coach's
    permissions, as a `CREATE OR REPLACE`: copied from 0016 rather than retyped, so the two
    cannot drift."""
    text = (HERE / "0016_teams.sql").read_text(encoding="utf-8")
    start = text.index("CREATE FUNCTION create_team(")
    end = text.index("$$;", text.index("AS $$", start) + 5) + 3
    function = text[start:end]
    if function.count(COACH) != 1:
        raise RuntimeError("create_team of migration 0016 changed: update migration 0022")
    function = function.replace(COACH, COACH[:-1] + coach_extra + "]")
    # 0016 set every definer function's path to end with `pg_temp` afterwards (ALTER FUNCTION):
    # a replaced function takes the path it is written with.
    path = "SET search_path = pg_catalog, public AS $$"
    if function.count(path) != 1:
        raise RuntimeError("create_team of migration 0016 changed: update migration 0022")
    function = function.replace(path, "SET search_path = pg_catalog, public, pg_temp AS $$")
    return function.replace("CREATE FUNCTION", "CREATE OR REPLACE FUNCTION", 1) + "\n"


DOWNGRADE = """
SET LOCAL lock_timeout = '5s';
DELETE FROM job WHERE kind IN ('ingest_clip', 'delete_clip_files');
DROP TRIGGER team_clip_files_gone ON team_clip;
DROP FUNCTION team_clip_files_gone(), delete_team_clip(uuid, uuid),
    add_team_clip(uuid, uuid, text, text, bigint, text, integer, integer, integer, bigint),
    team_clip_refusal(uuid, bigint, integer, integer, integer, bigint);
DROP TABLE team_clip_sent, team_clip;
UPDATE workspace_role SET permissions = array_remove(permissions, 'stratbook.edit')
WHERE 'stratbook.edit' = ANY (permissions);
"""


def upgrade() -> None:
    run_script(SQL.read_text(encoding="utf-8") + create_team(", 'stratbook.edit'"))


def downgrade() -> None:
    # The clips' files stay in the store: the downgrade only forgets them.
    run_script(DOWNGRADE + create_team(""))
