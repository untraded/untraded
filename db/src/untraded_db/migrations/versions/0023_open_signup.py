# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Open sign-up: `open_auth_session` may let any Steam account in (`UNTRADED_SIGNUP=open`), up to
a number of accounts (`UNTRADED_MAX_USERS`), counted by the new `signup_accounts()`.

Only functions change: no table is rewritten or locked. The downgrade puts back the function of
migration 0016, copied from it rather than retyped.

Revision ID: 0023
Revises: 0022
"""

from __future__ import annotations

from pathlib import Path

from untraded_db.migrations.script import run_script

revision = "0023"
down_revision = "0022"
branch_labels = None
depends_on = None

HERE = Path(__file__).parent
SQL = HERE / "0023_open_signup.sql"
SIGNATURE = "open_auth_session(bigint, bytea, interval, bytea, text)"


def previous_open_auth_session() -> str:
    """`open_auth_session` as migration 0016 wrote it, with its grants."""
    text = (HERE / "0016_teams.sql").read_text(encoding="utf-8")
    start = text.index("CREATE FUNCTION open_auth_session(")
    end = text.index("$$;", text.index("AS $$", start) + 5) + 3
    function = text[start:end]
    # 0016 set every definer function's path to end with `pg_temp` afterwards (ALTER FUNCTION).
    path = "SET search_path = pg_catalog, public AS $$"
    if function.count(path) != 1:
        raise RuntimeError("open_auth_session of migration 0016 changed: update migration 0023")
    function = function.replace(path, "SET search_path = pg_catalog, public, pg_temp AS $$")
    return (
        f"{function}\n"
        f"REVOKE ALL ON FUNCTION {SIGNATURE} FROM PUBLIC;\n"
        f"GRANT EXECUTE ON FUNCTION {SIGNATURE} TO untraded_api;\n"
    )


DOWNGRADE = """
DROP FUNCTION open_auth_session(bigint, bytea, interval, bytea, text, boolean, integer);
DROP FUNCTION signup_accounts();
"""


def upgrade() -> None:
    run_script(SQL.read_text(encoding="utf-8"))


def downgrade() -> None:
    run_script(DOWNGRADE + previous_open_auth_session())
