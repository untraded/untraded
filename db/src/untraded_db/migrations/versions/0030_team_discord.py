# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A team's report in a Discord channel (E12, ADR 0012): the `discord.manage` permission, the
team's link to a webhook of its channel (`team_discord`, the address sealed), what was published
there (`team_discord_message`), and the functions that link, test and unlink. Details in
`0030_team_discord.sql`.

Four new tables, empty. `workspace_role` is small (a few rows per workspace): its constraint is
written again under a short exclusive lock, and the coaches' roles of the existing teams gain
`discord.manage` when they still read the matches. `create_team` gives it to the new teams'
coach, and `drop_team` takes a deleted team's link away first, so that the worker deletes its
messages in Discord.

The downgrade drops the functions and the tables: the links are lost, and the messages already
published stay in Discord. It takes `discord.manage` back from every role and puts
`team_role_permissions`, `create_team` and `drop_team` back as migrations 0028, 0022 and 0025
wrote them.

Revision ID: 0030
Revises: 0029
"""

from __future__ import annotations

from pathlib import Path

from untraded_db.migrations.script import run_script

revision = "0030"
down_revision = "0029"
branch_labels = None
depends_on = None

HERE = Path(__file__).parent
SQL = HERE / "0030_team_discord.sql"
DEFINER_PATH = "SET search_path = pg_catalog, public AS $$"
"""How migration 0016 wrote its definer functions' path; it then set them all to end with
`pg_temp` (ALTER FUNCTION), and a replaced function takes the path it is written with."""
COACH = "'roster.edit', 'members.manage']"
"""How migration 0016 ends the coach's permissions in `create_team`."""
DROP = "    DELETE FROM workspace WHERE id = w AND kind = 'team';\n"
"""Where migration 0025 deletes the team in `drop_team`."""


def function(script: str, name: str) -> str:
    """The function `name` as the migration `script` wrote it, as a `CREATE OR REPLACE`: copied
    from that migration rather than retyped, so the two cannot drift."""
    text = (HERE / script).read_text(encoding="utf-8")
    start = text.index(f"CREATE FUNCTION {name}(")
    end = text.index("$$;", text.index("AS $$", start) + 5) + 3
    return text[start:end].replace("CREATE FUNCTION", "CREATE OR REPLACE FUNCTION", 1) + "\n"


def changed(body: str, old: str, new: str, script: str) -> str:
    if body.count(old) != 1:
        raise RuntimeError(f"a function of migration {script} changed: update migration 0030")
    return body.replace(old, new)


def create_team(coach_extra: str) -> str:
    """`create_team` of migration 0016, with `coach_extra` added to the coach's permissions (as
    migration 0022 does for `stratbook.edit`)."""
    body = function("0016_teams.sql", "create_team")
    body = changed(body, COACH, COACH[:-1] + coach_extra + "]", "0016")
    return changed(body, DEFINER_PATH, DEFINER_PATH.replace("public", "public, pg_temp"), "0016")


def drop_team(before: str) -> str:
    """`drop_team` of migration 0025, with `before` run just before the team is deleted."""
    return changed(function("0025_team_side.sql", "drop_team"), DROP, before + DROP, "0025")


DOWNGRADE = """
SET LOCAL lock_timeout = '5s';
DELETE FROM job WHERE kind IN ('discord_post', 'discord_remove');
DROP FUNCTION unlink_team_discord(uuid), team_discord_detach(uuid),
    team_discord_tested(uuid, text, bytea, text, text),
    link_team_discord(uuid, bytea, text, text, text), team_discord_secret(uuid),
    count_team_discord_call(uuid, integer), team_discord_caller(uuid), team_discord_state(uuid);
DROP TABLE team_discord_call, team_discord_removal, team_discord_message, team_discord;
UPDATE workspace_role SET permissions = array_remove(permissions, 'discord.manage')
WHERE 'discord.manage' = ANY (permissions);
ALTER TABLE workspace_role DROP CONSTRAINT workspace_role_reads_matches;
ALTER TABLE workspace_role ADD CONSTRAINT workspace_role_reads_matches CHECK (
    NOT permissions && ARRAY['matches.upload', 'review.comment', 'review.manage', 'stratbook.edit']
    OR permissions && ARRAY['*', 'matches.read']
);
"""


def upgrade() -> None:
    run_script(
        SQL.read_text(encoding="utf-8")
        + create_team(", 'stratbook.edit', 'discord.manage'")
        + drop_team("    PERFORM team_discord_detach(w);\n")
    )


def downgrade() -> None:
    # `drop_team` first: it calls a function dropped below.
    run_script(
        drop_team("")
        + DOWNGRADE
        + function("0028_team_roles.sql", "team_role_permissions")
        + create_team(", 'stratbook.edit'")
    )
