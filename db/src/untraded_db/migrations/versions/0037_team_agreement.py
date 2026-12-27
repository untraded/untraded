# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""An agreement of its own for each team (`team_agreement`): a member who has not given it has no
access to the team and counts for none of its matches. Details in `0037_team_agreement.sql`.

Two columns on `membership` (a small table), and functions replaced. The members of the teams that
exist are asked at their next visit; until they agree, their matches are not the team's and their
solo matches are not shared. Only the public demo's invented members get their agreement here. The
teams make new invitation links, and the rosters hold only players who consent to the analysis.

The downgrade puts the functions back as migrations 0001, 0016, 0018, 0021, 0025, 0029 and 0035
wrote them, copied from there rather than retyped, and drops the agreements. It leaves the data as
it is: the matches of a team come back with `untraded-worker refresh-access`; a revoked link, a
roster's rows and a sharing choice do not.

Revision ID: 0037
Revises: 0040
"""

from __future__ import annotations

from pathlib import Path

from untraded_db.migrations.script import run_script

revision = "0037"
down_revision = "0040"
branch_labels = None
depends_on = None

HERE = Path(__file__).parent
SQL = HERE / "0037_team_agreement.sql"

BEFORE = """
SET LOCAL lock_timeout = '5s';
DROP FUNCTION accept_team_invitation(bytea, text, text);
"""

PREVIOUS = (
    ("0001_initial.sql", "is_member"),
    ("0021_matches_read.py", "visible_match"),
    ("0016_teams.sql", "has_permission"),
    ("0016_teams.sql", "my_permissions"),
    ("0016_teams.sql", "team_caller"),
    ("0016_teams.sql", "owners_besides"),
    ("0016_teams.sql", "remove_member"),
    ("0016_teams.sql", "transfer_team_ownership"),
    ("0016_teams.sql", "team_invitation_live"),
    ("0016_teams.sql", "accept_team_invitation"),
    ("0016_teams.sql", "set_roster_member"),
    ("0016_teams.sql", "leave_my_teams"),
    ("0016_teams.sql", "set_my_share_solo"),
    ("0018_team_uploads.sql", "team_uploads"),
    ("0025_team_side.sql", "delete_team"),
    ("0029_team_stratbook.sql", "team_stratbook_who"),
    ("0035_faceit_lobby.sql", "team_upload_refusal"),
)

AFTER = """
REVOKE ALL ON FUNCTION accept_team_invitation(bytea, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION accept_team_invitation(bytea, text) TO untraded_api;
DROP FUNCTION my_workspaces(), agreed_players(uuid), agree_to_team(uuid, text, text),
    record_team_agreement(uuid, uuid, text, text), end_team_membership(uuid, uuid, text),
    team_member_caller(uuid);
DROP TRIGGER membership_set_active ON membership;
DROP FUNCTION membership_set_active();
ALTER TABLE membership DROP COLUMN active, DROP COLUMN agreed_version;
DROP TABLE team_agreement;

-- Migrations 0001 and 0016 wrote theirs before the end of 0016 put `pg_temp` last.
DO $$
DECLARE
    f regprocedure;
BEGIN
    FOR f IN
        SELECT p.oid::regprocedure FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.prosecdef
    LOOP
        EXECUTE format('ALTER FUNCTION %s SET search_path = pg_catalog, public, pg_temp', f);
    END LOOP;
END;
$$;
"""


def previous(script: str, function: str) -> str:
    """`function` as an earlier migration wrote it (its first mention there: the upgrade's)."""
    text = (HERE / script).read_text(encoding="utf-8")
    start = text.index(f"FUNCTION {function}(")
    end = text.index("$$;", text.index("AS $$", start) + 5) + 3
    return f"CREATE OR REPLACE {text[start:end]}\n"


def upgrade() -> None:
    run_script(SQL.read_text(encoding="utf-8"))


def downgrade() -> None:
    run_script(BEFORE + "".join(previous(*found) for found in PREVIOUS) + AFTER)
