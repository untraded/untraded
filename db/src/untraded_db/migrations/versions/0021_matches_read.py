# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A match is visible only through a workspace where the user may read matches (`matches.read`).

`visible_match` counted every workspace the user is a member of, whatever their role: the match
routes (`/matches/{id}`, its players, rating and replay) and the policies of the match tables
then served a team's match to a member whose role does not grant `matches.read`. Every default
role grants it, so nothing changed for anyone; configurable roles (ADR 0012) would have. The rule
now lives in the function every policy of match data calls, so no route can forget it.

A personal workspace's role is `*` (`open_auth_session`, the collector): the upgrade makes sure
of it, in case an old row says otherwise, so that nobody loses their own matches. It is expected
to change no row.

Only the function's body is replaced (and those rows updated): no table is rewritten or locked
beyond `workspace_role`'s row locks. The downgrade puts the previous body back.

Revision ID: 0021
Revises: 0020
"""

from __future__ import annotations

from untraded_db.migrations.script import run_script

revision = "0021"
down_revision = "0020"
branch_labels = None
depends_on = None

UPGRADE = """
SET LOCAL lock_timeout = '5s';

-- A personal workspace always reads its own matches.
UPDATE workspace_role r SET permissions = ARRAY['*']
FROM workspace w
WHERE w.id = r.workspace_id AND w.kind = 'personal' AND NOT ('*' = ANY (r.permissions));

-- Whether one of the user's workspaces sees the match and lets them read its matches. Each
-- call reads the match's `workspace_match` rows (index `workspace_match_match`), the user's
-- membership in each (primary key) and, for a membership found, its role (by id). The path
-- keeps `pg_temp` last, as 0016 set it for every definer function.
CREATE OR REPLACE FUNCTION visible_match(m uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    SELECT EXISTS (
        SELECT 1
        FROM workspace_match wm
        JOIN membership ms ON ms.workspace_id = wm.workspace_id
        JOIN workspace_role r ON r.id = ms.role_id
        WHERE wm.match_id = m AND ms.user_id = current_app_user()
          AND r.permissions && ARRAY['*', 'matches.read']
    )
$$;
"""

DOWNGRADE = """
SET LOCAL lock_timeout = '5s';
CREATE OR REPLACE FUNCTION visible_match(m uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    SELECT EXISTS (
        SELECT 1
        FROM workspace_match wm
        JOIN membership ms ON ms.workspace_id = wm.workspace_id
        WHERE wm.match_id = m AND ms.user_id = current_app_user()
    )
$$;
"""


def upgrade() -> None:
    run_script(UPGRADE)


def downgrade() -> None:
    run_script(DOWNGRADE)
