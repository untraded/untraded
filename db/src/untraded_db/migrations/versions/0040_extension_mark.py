# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A mark of the extension's link, in what `my_extension_token()` returns; details in
`0040_extension_mark.sql`.

One column more at the end of a function's answer, and nothing stored: the previous version of the
services, which names the columns it reads, runs on this schema. The downgrade puts the function of
migration 0026 back.

Revision ID: 0040
Revises: 0042
"""

from __future__ import annotations

from pathlib import Path

from untraded_db.migrations.script import run_script

revision = "0040"
down_revision = "0042"
branch_labels = None
depends_on = None

SQL = Path(__file__).with_name("0040_extension_mark.sql")

DOWNGRADE = """
SET LOCAL lock_timeout = '5s';
DROP FUNCTION my_extension_token();
CREATE FUNCTION my_extension_token()
RETURNS TABLE (created_at timestamptz, last_used_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    SELECT t.created_at, t.last_used_at FROM extension_token t WHERE t.user_id = current_app_user()
$$;
REVOKE ALL ON FUNCTION my_extension_token() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION my_extension_token() TO untraded_api;
"""


def upgrade() -> None:
    run_script(SQL.read_text(encoding="utf-8"))


def downgrade() -> None:
    run_script(DOWNGRADE)
