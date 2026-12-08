# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A team's own roles (ADR 0012): the `roles.manage` permission, the functions that create, change
and delete a role (`create_team_role`, `update_team_role`, `delete_team_role`), and two rules the
table now keeps for every row: writing takes reading (`workspace_role_reads_matches`), and one
name per team whatever the case (`workspace_role_name_lower`). Details in `0028_team_roles.sql`.

`workspace_role` is small (a few rows per workspace): the constraint and the index read it once,
under a short exclusive lock. A role that breaks the new constraint loses the permissions it could
not use; no role the product ever made does. The upgrade fails, changing nothing, if a team has
two roles whose names differ by case only: rename one first.

`team_invitation.role_id` becomes optional: the links of a deleted role stay without one (they
work no more), so that the accounts they opened still count against the team's 20.

The downgrade drops the functions, the constraint and the index, takes `roles.manage` back from
the roles that got it, and deletes the links left without a role (the column is required again).
The roles a team made stay, as plain rows.

Revision ID: 0028
Revises: 0026
"""

from __future__ import annotations

from pathlib import Path

from untraded_db.migrations.script import run_script

revision = "0028"
down_revision = "0026"
branch_labels = None
depends_on = None

SQL = Path(__file__).with_name("0028_team_roles.sql")

DOWNGRADE = """
SET LOCAL lock_timeout = '5s';
DROP FUNCTION delete_team_role(uuid, uuid), update_team_role(uuid, uuid, text, text[]),
    create_team_role(uuid, text, text[]), team_role_within_reach(uuid, uuid, uuid),
    team_role_name(uuid, text, uuid), team_role_permissions(text[]);
DELETE FROM team_invitation WHERE role_id IS NULL;
ALTER TABLE team_invitation ALTER COLUMN role_id SET NOT NULL;
DROP INDEX workspace_role_name_lower;
ALTER TABLE workspace_role DROP CONSTRAINT workspace_role_reads_matches;
UPDATE workspace_role SET permissions = array_remove(permissions, 'roles.manage')
WHERE 'roles.manage' = ANY (permissions);
"""


def upgrade() -> None:
    run_script(SQL.read_text(encoding="utf-8"))


def downgrade() -> None:
    run_script(DOWNGRADE)
