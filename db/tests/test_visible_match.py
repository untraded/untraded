# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""`visible_match` and `matches.read` (migrations 0021 and 0037) against PostgreSQL
(UNTRADED_TEST_DATABASE_URL; skipped otherwise): its plan on tables of a realistic size, and the
migration down and up again. The tests empty the database's users, workspaces and matches."""

from __future__ import annotations

import json
import os
import uuid
from collections.abc import Iterator
from typing import Any

import psycopg
import pytest
from alembic import command

from untraded_db.cli import config

TEST_URL = os.environ.get("UNTRADED_TEST_DATABASE_URL", "")
URL = TEST_URL.replace("postgresql+psycopg://", "postgresql://", 1)
pytestmark = [
    pytest.mark.db,
    pytest.mark.skipif(not TEST_URL, reason="UNTRADED_TEST_DATABASE_URL is not set"),
]

EMPTY = (
    "TRUNCATE match, app_user, player, invitation, invitation_request, job, workspace, "
    "metric_definition CASCADE"
)

# 2,000 users with their personal workspace (`*`), 50 teams of 8 members (`player`), 20,000
# matches each seen by 4 personal workspaces, one in five by a team too: 84,000 rows of
# `workspace_match`. The hosted beta is far smaller; the plan does not change with the size.
DATA = """
INSERT INTO app_user (steam_id, display_name)
SELECT 76561190000000000 + g, 'u' FROM generate_series(1, 2000) g;
INSERT INTO workspace (kind, name, slug, created_by)
SELECT 'personal', 'w', 'u-' || steam_id, id FROM app_user;
INSERT INTO workspace (kind, name, slug)
SELECT 'team', 't', 'team-' || g FROM generate_series(1, 50) g;
INSERT INTO workspace_role (workspace_id, name, permissions)
SELECT id, 'owner', ARRAY['*'] FROM workspace;
INSERT INTO workspace_role (workspace_id, name, permissions)
SELECT id, 'player', ARRAY['matches.read', 'matches.upload', 'review.comment']
FROM workspace WHERE kind = 'team';
INSERT INTO membership (workspace_id, user_id, role_id)
SELECT w.id, w.created_by, r.id FROM workspace w JOIN workspace_role r ON r.workspace_id = w.id
WHERE w.kind = 'personal';
INSERT INTO membership (workspace_id, user_id, role_id, agreed_version)
SELECT t.id, u.id, r.id, '1' FROM app_user u
JOIN workspace t ON t.slug::text = 'team-' || ((u.steam_id - 76561190000000001) / 8 + 1)
JOIN workspace_role r ON r.workspace_id = t.id AND r.name = 'player'
WHERE u.steam_id - 76561190000000000 <= 400;
CREATE TEMPORARY TABLE numbered_match (i integer, id uuid);
WITH made AS (INSERT INTO match (mode, status)
              SELECT 'premier', 'ready' FROM generate_series(1, 20000) RETURNING id)
INSERT INTO numbered_match SELECT row_number() OVER (ORDER BY id), id FROM made;
INSERT INTO workspace_match (workspace_id, match_id, reason)
SELECT DISTINCT w.id, m.id, 'own'::access_reason
FROM numbered_match m CROSS JOIN generate_series(0, 3) k
JOIN app_user u ON u.steam_id = 76561190000000001 + (m.i * 7 + k * 503) % 2000
JOIN workspace w ON w.created_by = u.id AND w.kind = 'personal';
INSERT INTO workspace_match (workspace_id, match_id, reason)
SELECT t.id, m.id, 'roster' FROM numbered_match m
JOIN workspace t ON t.slug::text = 'team-' || ((m.i / 5) % 50 + 1)
WHERE m.i % 5 = 0;
ANALYZE app_user, workspace, workspace_role, membership, match, workspace_match;
"""

BODY = """
SELECT EXISTS (
    SELECT 1
    FROM workspace_match wm
    JOIN membership ms ON ms.workspace_id = wm.workspace_id
    JOIN workspace_role r ON r.id = ms.role_id
    WHERE wm.match_id = $1 AND ms.user_id = current_app_user() AND ms.active
      AND r.permissions && ARRAY['*', 'matches.read']
)
"""


@pytest.fixture
def conn() -> Iterator[psycopg.Connection[Any]]:
    with psycopg.connect(URL, autocommit=True) as connection:
        connection.execute(EMPTY)
        try:
            yield connection
        finally:
            connection.execute(EMPTY)


def nodes(plan: dict[str, Any]) -> Iterator[dict[str, Any]]:
    yield plan
    for child in plan.get("Plans", []):
        yield from nodes(child)


def _bitmap_index(node: dict[str, Any]) -> str | None:
    """The index under a bitmap heap scan (its child names it)."""
    return next((n["Index Name"] for n in nodes(node) if "Index Name" in n), None)


def test_the_function_reads_three_indexes_and_no_table_whole(
    conn: psycopg.Connection[Any],
) -> None:
    conn.execute(DATA)
    function = conn.execute(
        "SELECT prosrc, proconfig FROM pg_proc WHERE proname = 'visible_match'"
    ).fetchone()
    assert function is not None
    assert " ".join(BODY.replace("$1", "m").split()) == " ".join(function[0].split())
    # The caller's temporary tables are searched last (migration 0016).
    assert function[1] == ["search_path=pg_catalog, public, pg_temp"]

    row = conn.execute(
        "SELECT wm.match_id, ms.user_id FROM workspace_match wm "
        "JOIN membership ms ON ms.workspace_id = wm.workspace_id "
        "JOIN workspace w ON w.id = wm.workspace_id AND w.kind = 'team' LIMIT 1"
    ).fetchone()
    assert row is not None
    match_id, user_id = row
    with conn.transaction():
        # A SQL function plans its body once for every call of a query, with its argument as a
        # parameter: the generic plan is the one each row of a policy runs.
        conn.execute("SET LOCAL plan_cache_mode = force_generic_plan")
        conn.execute("SELECT set_config('app.user_id', %s, true)", (str(user_id),))
        conn.execute(f"PREPARE body(uuid) AS {BODY}")
        explained = conn.execute(
            f"EXPLAIN (ANALYZE, FORMAT JSON) EXECUTE body('{uuid.UUID(str(match_id))}')"
        ).fetchone()
        conn.execute("DEALLOCATE body")
    assert explained is not None
    plan = explained[0] if isinstance(explained[0], list) else json.loads(explained[0])
    scans = {
        (n["Node Type"], n["Relation Name"], n.get("Index Name") or _bitmap_index(n))
        for n in nodes(plan[0]["Plan"])
        if "Relation Name" in n
    }
    # Each table through an index: the match's rows, the user's membership in each, and its
    # role (by id: the primary key, or the unique (id, workspace_id) of migration 0016).
    by_relation = {relation: index for _, relation, index in scans}
    assert by_relation.keys() == {"workspace_match", "membership", "workspace_role"}, scans
    assert by_relation["workspace_match"] == "workspace_match_match", scans
    assert by_relation["membership"] == "membership_pkey", scans
    assert all(
        kind in ("Index Scan", "Index Only Scan", "Bitmap Heap Scan") for kind, _, _ in scans
    ), scans


def test_the_migration_goes_down_and_up_again(conn: psycopg.Connection[Any]) -> None:
    """Down to 0020, a team role without `matches.read` reads the team's match again; up again,
    it does not, a role with it does, and a personal workspace's role is `*` whatever it said. The
    matches are the teams' own (`team`), which the migrations keep."""
    user = conn.execute(
        "INSERT INTO app_user (steam_id, display_name) VALUES (1, 'u') RETURNING id"
    ).fetchone()
    assert user is not None
    conn.execute(
        """
        WITH personal AS (
            INSERT INTO workspace (kind, name, slug, created_by)
            VALUES ('personal', 'w', 'u-1', %(user)s) RETURNING id),
        team AS (INSERT INTO workspace (kind, name, slug)
                 VALUES ('team', 't', 'team-x'), ('team', 't', 'team-reads')
                 RETURNING id, slug),
        roles AS (
            INSERT INTO workspace_role (workspace_id, name, permissions)
            SELECT id, 'owner', '{}'::text[] FROM personal
            UNION ALL SELECT id, 'scheduler', ARRAY['roster.edit'] FROM team
                WHERE slug = 'team-x'
            UNION ALL SELECT id, 'reader', ARRAY['matches.read'] FROM team
                WHERE slug = 'team-reads'
            RETURNING id, workspace_id)
        INSERT INTO membership (workspace_id, user_id, role_id)
        SELECT workspace_id, %(user)s, id FROM roles
        """,
        {"user": user[0]},
    )
    matches: dict[Any, str] = {}
    for slug in ("team-x", "team-reads"):
        match = conn.execute(
            "INSERT INTO match (mode, status) VALUES ('scrim', 'ready') RETURNING id"
        ).fetchone()
        assert match is not None
        matches[match[0]] = slug
        conn.execute(
            "INSERT INTO workspace_match (workspace_id, match_id, reason) "
            "SELECT id, %s, 'team' FROM workspace WHERE slug = %s",
            (match[0], slug),
        )

    def seen() -> set[str]:
        """The teams whose match the user reads."""
        with conn.transaction():
            conn.execute("SET LOCAL ROLE untraded_api")
            conn.execute("SELECT set_config('app.user_id', %s, true)", (str(user[0]),))
            return {matches[row[0]] for row in conn.execute("SELECT id FROM match").fetchall()}

    agreed = "UPDATE membership SET agreed_version = '1'"
    conn.execute(agreed)
    assert seen() == {"team-reads"}
    cfg = config(TEST_URL.replace("postgresql://", "postgresql+psycopg://", 1))
    command.downgrade(cfg, "0020")
    try:
        assert seen() == {"team-x", "team-reads"}
        config_row = conn.execute(
            "SELECT proconfig FROM pg_proc WHERE proname = 'visible_match'"
        ).fetchone()
        assert config_row == (["search_path=pg_catalog, public, pg_temp"],)
    finally:
        command.upgrade(cfg, "head")
    assert seen() == set()  # nobody has agreed yet
    conn.execute(agreed)
    assert seen() == {"team-reads"}
    personal = conn.execute(
        "SELECT r.permissions FROM workspace_role r JOIN workspace w ON w.id = r.workspace_id "
        "WHERE w.kind = 'personal'"
    ).fetchone()
    assert personal == (["*"],)
