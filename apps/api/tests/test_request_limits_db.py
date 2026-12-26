# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""What a player may ask of the database and of Steam, against PostgreSQL
(UNTRADED_TEST_DATABASE_URL; skipped otherwise): the consents kept, the checks of their codes, and
the connections a request holds."""

from __future__ import annotations

import dataclasses
import uuid
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import httpx
import psycopg
import pytest
import test_team_routes as base
from fastapi.testclient import TestClient
from helpers import add_user
from test_team_matches import setup_team
from test_team_review import ONE
from test_team_routes import OWNER, URL, People

from untraded_api import onboarding
from untraded_api.app import COOKIE, create_app
from untraded_api.db import Database
from untraded_api.deps import one_at_a_time
from untraded_api.settings import Settings

client, db, people = base.client, base.db, base.people

pytestmark = [
    pytest.mark.db,
    pytest.mark.skipif(not URL, reason="UNTRADED_TEST_DATABASE_URL is not set"),
]
PLAYER = 76561198000000042
AGREE = {"text_version": "3", "analysis": True, "research_corpus": False}
WITHDRAW = {"text_version": "3", "analysis": False, "research_corpus": False}
CODES = {"auth_code": "AAAA-BBBBB-CCCC", "share_code": "CSGO-aaaaa-bbbbb-ccccc-ddddd-eeeee"}


def player(
    conn: psycopg.Connection[Any], steam: Callable[[httpx.Request], httpx.Response]
) -> TestClient:
    """The signed-in player's client, on an API where Steam answers with `steam`."""
    settings = Settings(
        database_url=URL,
        public_url="http://testserver",
        web_url="http://web",
        cookie_secure=False,
        consent_version="3",
        secret_key=bytes(range(32)),
        steam_api_key="key",
    )
    transport = httpx.Client(transport=httpx.MockTransport(steam))
    found = TestClient(create_app(settings, steam_client=transport))
    found.cookies.set(COOKIE, add_user(conn, PLAYER))
    return found


def fine(_: httpx.Request) -> httpx.Response:
    return httpx.Response(200, json={})


def consents(conn: psycopg.Connection[Any]) -> list[tuple[Any, ...]]:
    return conn.execute("SELECT analysis, research_corpus FROM consent ORDER BY id").fetchall()


def test_only_a_changed_consent_is_kept(db: psycopg.Connection[Any]) -> None:
    with player(db, fine) as api:
        for _ in range(3):
            assert api.post("/me/consent", json=AGREE).status_code == 204
        assert consents(db) == [(True, False)]
        assert api.post("/me/consent", json=AGREE | {"research_corpus": True}).status_code == 204
        for version in ("3", "2", "x"):
            again = api.post("/me/consent", json=WITHDRAW | {"text_version": version})
            assert again.status_code == 204
        assert consents(db) == [(True, False), (True, True), (False, False)]
        assert api.post("/me/consent", json=AGREE).status_code == 204
        assert consents(db)[-1] == (True, False)
        # Whatever it says it read, a withdrawal is taken; what is kept of it is short.
        assert api.post("/me/consent", json=WITHDRAW | {"text_version": "x" * 500}).is_success
        kept = db.execute("SELECT text_version FROM consent ORDER BY id DESC LIMIT 1").fetchone()
        assert kept == ("x" * onboarding.VERSION_MAX,)


def test_a_withdrawal_is_never_refused(
    db: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(onboarding, "AGREEMENTS_PER_DAY", 2)
    with player(db, fine) as api:
        for _ in range(2):
            assert api.post("/me/consent", json=AGREE).status_code == 204
            assert api.post("/me/consent", json=WITHDRAW).status_code == 204
        assert api.post("/me/consent", json=AGREE).status_code == 429
        db.execute("UPDATE consent SET recorded_at = recorded_at - interval '25 hours'")
        assert api.post("/me/consent", json=AGREE).status_code == 204
        db.execute("UPDATE consent SET recorded_at = now() - interval '1 minute' WHERE analysis")
        assert api.post("/me/consent", json=WITHDRAW).status_code == 204
        assert consents(db)[-1] == (False, False)


def test_no_connection_is_held_while_steam_answers(db: psycopg.Connection[Any]) -> None:
    held: list[int] = []

    def steam(_: httpx.Request) -> httpx.Response:
        app: Any = api.app
        stats = app.state.db.pool.get_stats()
        held.append(stats["pool_size"] - stats["pool_available"])
        return httpx.Response(200, json={})

    with player(db, steam) as api:
        api.post("/me/consent", json=AGREE)
        assert api.put("/me/source", json=CODES).status_code == 204
    assert held == [0]


def test_the_checks_of_a_player_are_limited(
    db: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(onboarding, "CHECKS_PER_HOUR", 2)
    asked: list[httpx.Request] = []

    def steam(request: httpx.Request) -> httpx.Response:
        asked.append(request)
        return httpx.Response(403)

    with player(db, steam) as api:
        api.post("/me/consent", json=AGREE)
        given = [api.put("/me/source", json=CODES).status_code for _ in range(4)]
    assert given == [422, 422, 429, 429]
    assert len(asked) == 2


def test_consents_and_codes_change_one_after_the_other(db: psycopg.Connection[Any]) -> None:
    """While one of the player's requests is not over, the next one waits, then reads what it
    left; another player's does not wait."""
    with player(db, fine) as api:
        assert api.post("/me/consent", json=AGREE).status_code == 204
        app: Any = api.app
        user = db.execute("SELECT id FROM app_user WHERE steam_id = %s", (PLAYER,)).fetchone()
        assert user is not None
        with ThreadPoolExecutor(1) as other:
            with app.state.db.transaction(user[0]) as conn:
                one_at_a_time(conn, user[0])
                with app.state.db.transaction(uuid.uuid4()) as free:
                    free.execute("SET LOCAL lock_timeout = '1s'")
                    one_at_a_time(free, uuid.uuid4())
                conn.execute(
                    "INSERT INTO consent (user_id, text_version, analysis, research_corpus, "
                    "recorded_by) VALUES (%s, '3', false, false, 'site')",
                    (user[0],),
                )
                codes = other.submit(api.put, "/me/source", json=CODES)
                with pytest.raises(TimeoutError):
                    codes.result(timeout=1)
            assert codes.result(timeout=10).status_code == 409
    assert db.execute("SELECT count(*) FROM ingest_source WHERE enabled").fetchone() == (0,)


def test_a_withdrawal_follows_an_agreement_under_way(db: psycopg.Connection[Any]) -> None:
    with player(db, fine) as api:
        app: Any = api.app
        user = db.execute("SELECT id FROM app_user WHERE steam_id = %s", (PLAYER,)).fetchone()
        assert user is not None
        assert api.post("/me/consent", json=WITHDRAW).status_code == 204
        with ThreadPoolExecutor(1) as other:
            with app.state.db.transaction(user[0]) as conn:
                one_at_a_time(conn, user[0])
                conn.execute(
                    "INSERT INTO consent (user_id, text_version, analysis, research_corpus, "
                    "recorded_by) VALUES (%s, '3', true, false, 'site')",
                    (user[0],),
                )
                left = other.submit(api.post, "/me/consent", json=WITHDRAW)
                with pytest.raises(TimeoutError):
                    left.result(timeout=1)
            assert left.result(timeout=10).status_code == 204
    assert consents(db) == [(False, False), (True, False), (False, False)]


def test_an_agreement_given_here_is_kept_after_one_recorded_for_the_player(
    db: psycopg.Connection[Any],
) -> None:
    with player(db, fine) as api:
        db.execute(
            "INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by) "
            "SELECT id, '3', true, false, 'cli' FROM app_user WHERE steam_id = %s",
            (PLAYER,),
        )
        for _ in range(2):
            assert api.post("/me/consent", json=AGREE).status_code == 204
    given = db.execute("SELECT recorded_by FROM consent ORDER BY id").fetchall()
    assert given == [("cli",), ("site",)]


@pytest.mark.parametrize("path", ["/me/consent", "/me/erase"])
def test_who_leaves_while_steam_answers_is_not_followed(
    db: psycopg.Connection[Any], path: str
) -> None:
    def steam(_: httpx.Request) -> httpx.Response:
        left = api.post(path, json=WITHDRAW if path == "/me/consent" else {"confirm": True})
        assert left.is_success
        return httpx.Response(200, json={})

    with player(db, steam) as api:
        api.post("/me/consent", json=AGREE)
        assert api.put("/me/source", json=CODES).status_code in (401, 409)
    assert db.execute("SELECT count(*) FROM ingest_source WHERE enabled").fetchone() == (0,)


@pytest.mark.parametrize("route", ["stratbook", "clips", "discord"])
def test_a_team_route_needs_one_connection(people: People, route: str) -> None:
    """With the demo open, each asks whether the reader is the demo account: with the connection
    the route already has."""
    setup_team(people)
    state = people.client.app.state  # type: ignore[attr-defined]
    state.settings = dataclasses.replace(state.settings, demo_steam_id=76561190000100001)
    before, state.db = state.db, Database(URL, max_size=1)
    state.db.pool.timeout = 2
    state.db.open()
    try:
        assert people.call(OWNER, "GET", f"{ONE}/{route}").status_code == 200
    finally:
        state.db.close()
        state.db = before
