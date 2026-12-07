# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""FACEIT matches sent by the browser extension: its token (`extension_token`), the FACEIT match of
each upload (`upload_faceit`), and their functions, details in `0026_faceit_links.sql`.

Two new tables and new functions: nothing existing changes. The downgrade drops them, after it
fails the downloads under way (nothing would finish them).

Revision ID: 0026
Revises: 0025
"""

from __future__ import annotations

from pathlib import Path

from untraded_db.migrations.script import run_script

revision = "0026"
down_revision = "0025"
branch_labels = None
depends_on = None

SQL = Path(__file__).with_name("0026_faceit_links.sql")

DOWNGRADE = """
UPDATE upload_faceit SET fetch_until = now() - interval '1 second' WHERE fetch_until IS NOT NULL;
SELECT settle_faceit_links();
DROP FUNCTION my_faceit_link(uuid), fail_my_faceit_link(uuid, text),
    finish_my_faceit_link(uuid, text, timestamptz),
    begin_my_faceit_link(uuid, text, smallint, interval, integer, integer),
    settle_faceit_links(), note_my_faceit_upload(uuid, text, smallint), my_faceit_imports(),
    extension_token_user(bytea), drop_my_extension_token(), my_extension_token(),
    set_my_extension_token(bytea);
DROP TABLE upload_faceit, extension_token;
"""


def upgrade() -> None:
    run_script(SQL.read_text(encoding="utf-8"))


def downgrade() -> None:
    run_script(DOWNGRADE)
