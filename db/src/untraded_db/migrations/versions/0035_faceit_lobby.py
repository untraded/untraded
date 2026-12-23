# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""One FACEIT import for the whole lobby: a confirmed match leaves the list of those to import of
every player it counts for (`my_faceit_imports`); and the daily limit of uploads no longer counts
what failed (`uploads_left`, `my_uploads_left`, `team_uploads_left`); and a consent withdrawn takes
effect at once, in a team or not (`queue_my_team_access`). Details in `0035_faceit_lobby.sql`.

Functions only, added or replaced with the same signature: no table is touched, and the previous
version of the services runs on this schema. The downgrade puts the replaced ones back as migrations
0010, 0016, 0018 and 0026 wrote them, copied from there rather than retyped.

Revision ID: 0035
Revises: 0034
"""

from __future__ import annotations

from pathlib import Path

from untraded_db.migrations.script import run_script

revision = "0035"
down_revision = "0034"
branch_labels = None
depends_on = None

HERE = Path(__file__).parent
SQL = HERE / "0035_faceit_lobby.sql"

DOWNGRADE_AFTER = """
ALTER FUNCTION my_upload_refusal(integer, integer) SET search_path = pg_catalog, public, pg_temp;
ALTER FUNCTION queue_my_team_access() SET search_path = pg_catalog, public, pg_temp;
DROP FUNCTION my_uploads_left(integer), team_uploads_left(uuid, integer),
    uploads_left(uuid, integer);
"""
"""Migrations 0010 and 0016 wrote theirs before the end of 0016 put `pg_temp` last in every search
path."""


def previous(script: str, function: str) -> str:
    """`function` as an earlier migration's script wrote it, to replace the one of now."""
    text = (HERE / script).read_text(encoding="utf-8")
    start = text.index(f"CREATE FUNCTION {function}(")
    end = text.index("$$;", text.index("AS $$", start) + 5) + 3
    return text[start:end].replace("CREATE FUNCTION", "CREATE OR REPLACE FUNCTION", 1) + "\n"


def upgrade() -> None:
    run_script(SQL.read_text(encoding="utf-8"))


def downgrade() -> None:
    run_script(
        "SET LOCAL lock_timeout = '5s';\n"
        + previous("0010_uploads.sql", "my_upload_refusal")
        + previous("0016_teams.sql", "queue_my_team_access")
        + previous("0018_team_uploads.sql", "team_upload_refusal")
        + previous("0026_faceit_links.sql", "my_faceit_imports")
        + DOWNGRADE_AFTER
    )
