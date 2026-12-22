# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The player's choice to count in the level references, or not (`/me/settings/references`),
against PostgreSQL (UNTRADED_TEST_DATABASE_URL; skipped otherwise)."""

from __future__ import annotations

import os
from collections.abc import Iterator

import psycopg
import pytest
from fastapi.testclient import TestClient
from helpers import add_user

from untraded_api.app import COOKIE, create_app
from untraded_api.settings import Settings

URL = os.environ.get("UNTRADED_TEST_DATABASE_URL", "").replace(
    "postgresql+psycopg://", "postgresql://", 1
)
pytestmark = [
    pytest.mark.db,
    pytest.mark.skipif(not URL, reason="UNTRADED_TEST_DATABASE_URL is not set"),
]
PLAYED, NEW, OTHER, DEMO, GONE = 11, 12, 13, 77, 14
PATH = "/me/settings/references"


@pytest.fixture
def tokens() -> dict[int, str]:
    with psycopg.connect(URL, autocommit=True) as conn:
        conn.execute("TRUNCATE match, app_user, player CASCADE")
        # PLAYED has a player row (a match of theirs was loaded), NEW none yet.
        conn.execute("INSERT INTO player (steam_id, last_name) VALUES (%s, 'Played')", (PLAYED,))
        conn.execute("INSERT INTO player (steam_id, last_name) VALUES (%s, 'Other')", (OTHER,))
        conn.execute(
            "INSERT INTO player (steam_id, last_name, benchmark_opt_out) VALUES (%s, 'd', true)",
            (DEMO,),
        )
        made = {steam: add_user(conn, steam) for steam in (PLAYED, NEW, OTHER, DEMO, GONE)}
        conn.execute("UPDATE app_user SET deleted_at = now() WHERE steam_id = %s", (GONE,))
    return made


@pytest.fixture
def client(tokens: dict[int, str]) -> Iterator[TestClient]:
    settings = Settings(
        database_url=URL,
        public_url="http://testserver",
        web_url="http://web",
        cookie_secure=False,
        demo_steam_id=DEMO,
    )
    with TestClient(create_app(settings)) as client:
        yield client


def as_player(client: TestClient, tokens: dict[int, str], steam_id: int) -> TestClient:
    client.cookies.set(COOKIE, tokens[steam_id])
    return client


def opted_out(steam_id: int) -> tuple[str, bool] | None:
    with psycopg.connect(URL) as conn:
        row = conn.execute(
            "SELECT last_name, benchmark_opt_out FROM player WHERE steam_id = %s", (steam_id,)
        ).fetchone()
    return (row[0], row[1]) if row else None


def test_counts_by_default(client: TestClient, tokens: dict[int, str]) -> None:
    for steam in (PLAYED, NEW):
        assert as_player(client, tokens, steam).get(PATH).json() == {"opt_out": False}
    assert opted_out(NEW) is None  # reading writes nothing


def test_opt_out_and_back(client: TestClient, tokens: dict[int, str]) -> None:
    me = as_player(client, tokens, PLAYED)
    assert me.put(PATH, json={"opt_out": True}).status_code == 204
    assert me.get(PATH).json() == {"opt_out": True}
    assert opted_out(PLAYED) == ("Played", True)  # the name stays: only the choice changes
    assert opted_out(OTHER) == ("Other", False)  # nobody else's
    assert me.put(PATH, json={"opt_out": False}).status_code == 204
    assert me.get(PATH).json() == {"opt_out": False}
    assert opted_out(PLAYED) == ("Played", False)


def test_opt_out_before_any_match(client: TestClient, tokens: dict[int, str]) -> None:
    """No player row yet: it is made, so the first match loaded later is left out already."""
    me = as_player(client, tokens, NEW)
    assert me.put(PATH, json={"opt_out": True}).status_code == 204
    assert opted_out(NEW) == ("", True)
    assert me.get(PATH).json() == {"opt_out": True}


def test_refused(client: TestClient, tokens: dict[int, str]) -> None:
    client.cookies.clear()
    assert client.get(PATH).status_code == 401
    assert client.put(PATH, json={"opt_out": True}).status_code == 401
    # The demo account reads, and writes nothing.
    demo = as_player(client, tokens, DEMO)
    assert demo.get(PATH).json() == {"opt_out": True}
    assert demo.put(PATH, json={"opt_out": False}).status_code == 403
    assert opted_out(DEMO) == ("d", True)
    # A closed account (erasure under way) neither reads nor counts again.
    gone = as_player(client, tokens, GONE)
    assert gone.get(PATH).status_code == 401
    assert gone.put(PATH, json={"opt_out": False}).status_code == 401
    assert opted_out(GONE) is None
    me = as_player(client, tokens, PLAYED)
    assert me.put(PATH, json={}).status_code == 422
    assert me.put(PATH, json={"opt_out": None}).status_code == 422
