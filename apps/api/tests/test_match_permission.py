# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A match is read only through a workspace where the user may read matches (`matches.read`,
migration 0021), against PostgreSQL (UNTRADED_TEST_DATABASE_URL; skipped otherwise): the match
routes and the match tables, as the API role (row-level security, no BYPASSRLS)."""

from __future__ import annotations

import gzip
import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import httpx
import psycopg
import pytest
import test_team_routes as base
from fastapi.testclient import TestClient
from test_team_matches import STRANGERS, VIEWER, add_match, setup_team
from test_team_routes import ADMIN, MEMBER, NEWCOMER, OWNER, URL, People

from untraded_api.app import create_app
from untraded_api.db import Database
from untraded_api.settings import Settings

db, people = base.db, base.people

pytestmark = [
    pytest.mark.db,
    pytest.mark.skipif(not URL, reason="UNTRADED_TEST_DATABASE_URL is not set"),
]

MATCH_TABLES = [
    "match_player",
    "round",
    "kill",
    "damage",
    "blind",
    "grenade",
    "economy",
    "round_player",
    "metric_value",
    "metric_table_value",
    "team_metric_value",
    "workspace_match",
    "match_source",
]
"""Every table whose policy is `visible_match(match_id)`, besides `match` itself."""


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    """The teams' client, with a store for the replays."""
    settings = Settings(
        database_url=URL,
        public_url="http://testserver",
        web_url="http://web",
        cookie_secure=False,
        admins=frozenset({ADMIN}),
        consent_version="2",
        backups_dir=str(tmp_path),
        teams=True,
        store_dir=str(tmp_path / "store"),
    )
    steam = httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(500)))
    with TestClient(create_app(settings, steam_client=steam)) as test_client:
        yield test_client


def with_replay(people: People, store: Path, match_id: str) -> None:
    """A stored replay of round 1 (its content does not matter here)."""
    prefix = f"matches/{match_id}"
    (store / prefix / "replay").mkdir(parents=True)
    (store / prefix / "replay" / "1.json.gz").write_bytes(gzip.compress(b'{"version":1}'))
    people.db.execute("UPDATE match SET parquet_prefix = %s WHERE id = %s", (prefix, match_id))


def paths(match_id: str, steam_id: int) -> list[str]:
    return [
        f"/matches/{match_id}",
        f"/matches/{match_id}/players/{steam_id}",
        f"/matches/{match_id}/players/{steam_id}/rating",
        f"/matches/{match_id}/rounds/1/replay",
    ]


def statuses(people: People, steam_id: int, match_id: str, player: int) -> list[int]:
    return [people.call(steam_id, "GET", path).status_code for path in paths(match_id, player)]


def without_matches_read(people: People, team: dict[str, Any], steam_id: int) -> None:
    """Gives the member a role of the team that does not grant `matches.read` (as configurable
    roles will allow)."""
    people.db.execute(
        "WITH r AS (INSERT INTO workspace_role (workspace_id, name, permissions) "
        "VALUES (%s, 'commenter', '{review.comment,matches.upload}') "
        "ON CONFLICT (workspace_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id) "
        "UPDATE membership SET role_id = (SELECT id FROM r) "
        "WHERE workspace_id = %s AND user_id = %s",
        (team["id"], team["id"], people.user_id(steam_id)),
    )


def rows_seen(people: People, steam_id: int, match_id: str) -> dict[str, int]:
    """How many rows of the match each match table shows the user, read as the API role."""
    database = Database(URL, max_size=1)
    database.open()
    try:
        with database.transaction(uuid.UUID(people.user_id(steam_id))) as conn:
            seen = {"match": _count(conn, "SELECT count(*) FROM match WHERE id = %s", match_id)}
            for table in MATCH_TABLES:
                seen[table] = _count(
                    conn, f"SELECT count(*) FROM {table} WHERE match_id = %s", match_id
                )
            seen["player"] = _count(
                conn,
                "SELECT count(*) FROM player WHERE steam_id = ANY (%s)",
                STRANGERS,
            )
    finally:
        database.close()
    return seen


def _count(conn: psycopg.Connection[Any], sql: str, value: object) -> int:
    row = conn.execute(sql, (value,)).fetchone()
    assert row is not None
    return int(row[0])


def fill(people: People, match_id: str) -> None:
    """A round and a metric value, which the tests' matches do not have."""
    db = people.db
    db.execute(
        "INSERT INTO round (match_id, round, start_tick, freeze_end_tick, end_tick, reason, "
        "ct_team, score_a, score_b, is_overtime) "
        "VALUES (%s, 1, 0, 10, 100, 'ct_win', 'A', 1, 0, false)",
        (match_id,),
    )
    db.execute(
        "INSERT INTO metric_definition (metric_id, version, kind, name, unit, params, doc, "
        "better) VALUES ('base.kills', '1.0.0', 'value', 'Kills', 'count', '{}', '', 'higher') "
        "ON CONFLICT DO NOTHING"
    )
    db.execute(
        "INSERT INTO metric_value (match_id, steam_id, scope, metric_id, version, params_hash, "
        "value) VALUES (%s, %s, 'match', 'base.kills', '1.0.0', 'default', 20)",
        (match_id, OWNER),
    )


def test_a_role_without_matches_read_reads_none_of_the_teams_match(
    people: People, tmp_path: Path
) -> None:
    team = setup_team(people)
    # VIEWER is a member of the team who did not play: the team's space is their only way in.
    together = add_match(
        people.db, {"A": [OWNER, MEMBER, NEWCOMER], "B": []}, days_ago=1, score=(13, 4)
    )
    with_replay(people, tmp_path / "store", together)
    fill(people, together)

    # The default roles read it: `viewer` (matches.read) and the players' own spaces (`*`). The
    # personal match page is the player's own matches only: VIEWER reads it on the team's route.
    assert statuses(people, VIEWER, together, OWNER) == [404, 200, 200, 200]
    assert statuses(people, MEMBER, together, OWNER) == [200, 200, 200, 200]
    before = rows_seen(people, VIEWER, together)
    assert (before["match"], before["match_player"], before["round"]) == (1, 10, 1)
    assert before["player"] == 7  # the strangers who played it

    without_matches_read(people, team, VIEWER)
    assert statuses(people, VIEWER, together, OWNER) == [404, 404, 404, 404]
    seen = rows_seen(people, VIEWER, together)
    assert seen == dict.fromkeys(seen, 0), seen
    # The team's own routes refuse them too (403, ADR 0012).
    listed = people.call(VIEWER, "GET", "/teams/team-one/matches")
    assert (listed.status_code, listed.json()["detail"]) == (403, "forbidden")
    # Nothing changed for the others.
    assert statuses(people, OWNER, together, OWNER) == [200, 200, 200, 200]
    assert statuses(people, MEMBER, together, OWNER) == [200, 200, 200, 200]


def test_the_personal_space_still_reads_a_match_the_team_role_does_not(
    people: People, tmp_path: Path
) -> None:
    team = setup_team(people)
    # MEMBER played it: their personal workspace sees it (`own`), the team too (`roster`).
    together = add_match(
        people.db, {"A": [OWNER, MEMBER, NEWCOMER], "B": []}, days_ago=1, score=(13, 4)
    )
    # VIEWER shares their solo matches with the team: their own space and the team see it.
    shared = add_match(people.db, {"A": [VIEWER], "B": []}, days_ago=2, score=(13, 5))
    with_replay(people, tmp_path / "store", together)
    with_replay(people, tmp_path / "store", shared)

    assert statuses(people, MEMBER, shared, VIEWER) == [404, 200, 200, 200]  # `player` reads it
    without_matches_read(people, team, MEMBER)
    without_matches_read(people, team, VIEWER)
    assert statuses(people, MEMBER, together, MEMBER) == [200, 200, 200, 200]
    assert statuses(people, VIEWER, shared, VIEWER) == [200, 200, 200, 200]
    assert rows_seen(people, MEMBER, together)["match_player"] == 10
    # Their own list is their personal space's, unchanged.
    mine = people.call(MEMBER, "GET", "/matches").json()
    assert [m["id"] for m in mine["items"]] == [together]
    # A team match they did not play is closed to them: VIEWER's shared match for MEMBER.
    assert statuses(people, MEMBER, shared, VIEWER) == [404, 404, 404, 404]
    assert statuses(people, OWNER, shared, VIEWER) == [404, 200, 200, 200]  # the owner's `*`
