# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A team's stratbook (E11b, ADR 0012): lineups, strats with their steps, execs with their tasks.
A member who reads the team's matches (`matches.read`) reads it; `stratbook.edit` writes it,
through functions that check the caller, the texts, the caps and who a step is for. Details in
`0029_team_stratbook.sql`.

Five new tables, empty, and their functions: nothing that exists is rewritten or locked beyond
the foreign keys' short locks on `workspace`, `app_user` and `team_clip`.

The downgrade drops the functions and the tables: the stratbook is lost. The clips its elements
carried stay the team's, as plain clips.

Revision ID: 0029
Revises: 0028
"""

from __future__ import annotations

from pathlib import Path

from untraded_db.migrations.script import run_script

revision = "0029"
down_revision = "0028"
branch_labels = None
depends_on = None

SQL = Path(__file__).with_name("0029_team_stratbook.sql")

DOWNGRADE = """
SET LOCAL lock_timeout = '5s';
DROP FUNCTION delete_team_exec(uuid, uuid),
    save_team_exec(uuid, uuid, text, text, text, text, text, jsonb, text[], text, uuid, text),
    delete_team_strat(uuid, uuid),
    save_team_strat(uuid, uuid, text, text, text, text, jsonb, text, text[], uuid, text),
    delete_team_lineup(uuid, uuid),
    save_team_lineup(uuid, uuid, text, text, text, text, text, text, text, text, text, uuid, text),
    team_stratbook_who(uuid, jsonb, uuid[], text[]), team_stratbook_clip(uuid, uuid, uuid),
    team_stratbook_leaving_clip(uuid, uuid, uuid),
    team_stratbook_url(text), team_stratbook_setpos(text), team_stratbook_notes(text),
    team_stratbook_choice(text, text[]), team_stratbook_place(text, text, text, boolean);
DROP TABLE team_exec_task, team_exec, team_strat_step, team_strat, team_lineup;
DROP FUNCTION team_stratbook_url_ok(text), team_stratbook_setpos_ok(text), team_stratbook_maps();
"""


def upgrade() -> None:
    run_script(SQL.read_text(encoding="utf-8"))


def downgrade() -> None:
    run_script(DOWNGRADE)
