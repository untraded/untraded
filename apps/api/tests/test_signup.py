# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Open sign-up and its cap (`UNTRADED_SIGNUP`, `UNTRADED_MAX_USERS`, migration 0023), through
the Steam callback, against PostgreSQL (UNTRADED_TEST_DATABASE_URL; skipped otherwise). Steam's
answer is stood in for: `steam.verify` returns the account the test names."""

from __future__ import annotations

import os
from collections.abc import Iterator
from typing import Any

import httpx
import psycopg
import pytest
from fastapi.testclient import TestClient
from helpers import add_user

from untraded_api import steam
from untraded_api.app import COOKIE, create_app
from untraded_api.auth import GO_COOKIE, REQUEST_COOKIE
from untraded_api.settings import FIRST_REAL_STEAM_ID, Settings

URL = os.environ.get("UNTRADED_TEST_DATABASE_URL", "").replace(
    "postgresql+psycopg://", "postgresql://", 1
)
pytestmark = [
    pytest.mark.db,
    pytest.mark.skipif(not URL, reason="UNTRADED_TEST_DATABASE_URL is not set"),
]
ADMIN = 76561198000000001
FIRST, SECOND, THIRD = 76561198000000011, 76561198000000012, 76561198000000013
FAKE = FIRST_REAL_STEAM_ID - 5


@pytest.fixture
def db() -> Iterator[psycopg.Connection[Any]]:
    with psycopg.connect(URL, autocommit=True) as conn:
        conn.execute(
            "TRUNCATE match, app_user, player, invitation, invitation_request, job CASCADE"
        )
        yield conn


def steam_names() -> httpx.Client:
    """Steam's player summaries: every account is called "Newcomer"."""
    body = {"response": {"players": [{"personaname": "Newcomer"}]}}
    return httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(200, json=body)))


def app(*, open_signup: bool, max_users: int | None = None) -> TestClient:
    settings = Settings(
        database_url=URL,
        public_url="http://testserver",
        web_url="http://web",
        cookie_secure=False,
        admins=frozenset({ADMIN}),
        steam_api_key="key",
        signup_open=open_signup,
        max_users=max_users,
    )
    return TestClient(create_app(settings, steam_client=steam_names()), follow_redirects=False)


def sign_in(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, steam_id: int, go: str | None = None
) -> httpx.Response:
    """Signs in through `/auth/steam` and its callback, as `steam_id` (Steam stood in for). `go`:
    where the web said to go on (`GO_COOKIE`)."""
    client.cookies.clear()
    if go is not None:
        client.cookies.set(GO_COOKIE, go)
    started = client.get("/auth/steam")
    state = started.cookies["untraded_signin"]
    monkeypatch.setattr(steam, "verify", lambda *_: steam_id)
    response: httpx.Response = client.get("/auth/steam/callback", params={"state": state})
    return response


def outcome(response: httpx.Response) -> str:
    return response.headers["location"].removeprefix("http://web/")


def users(db: psycopg.Connection[Any]) -> list[tuple[int, str]]:
    return db.execute(
        "SELECT steam_id, display_name FROM app_user WHERE deleted_at IS NULL ORDER BY steam_id"
    ).fetchall()


def consent(db: psycopg.Connection[Any], steam_id: int, analysis: bool = True) -> None:
    db.execute(
        "INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by) "
        "SELECT id, '2', %s, false, 'test' FROM app_user WHERE steam_id = %s",
        (analysis, steam_id),
    )


def test_invite_mode_lets_no_one_in_without_an_invitation(
    db: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    with app(open_signup=False) as client:
        assert client.get("/signup").json() == {"mode": "invite", "full": False, "counted": False}
        refused = sign_in(client, monkeypatch, FIRST)
        assert outcome(refused) == "?signin=not_invited"
        assert COOKIE not in refused.cookies
        assert REQUEST_COOKIE in refused.cookies  # they may ask for an invitation
        assert users(db) == []


def test_open_mode_creates_the_account_which_must_consent_first(
    db: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    db.execute("INSERT INTO invitation_request (steam_id) VALUES (%s)", (FIRST,))
    with app(open_signup=True) as client:
        assert client.get("/signup").json() == {"mode": "open", "full": False, "counted": False}
        joined = sign_in(client, monkeypatch, FIRST)
        assert outcome(joined) == ""
        assert COOKIE in joined.cookies
        assert users(db) == [(FIRST, "Newcomer")]
        # Their old request goes: they are in.
        assert db.execute("SELECT count(*) FROM invitation_request").fetchone() == (0,)
        me = client.get("/me").json()
        # No consent yet: the web sends them to the consent before anything else.
        assert me["consent"] is None
        assert me["source"] is None
        # Signing in again opens a session on the same account.
        again = sign_in(client, monkeypatch, FIRST)
        assert COOKIE in again.cookies
        assert users(db) == [(FIRST, "Newcomer")]


def test_the_faceit_steps_go_on_after_signing_in(
    db: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    with app(open_signup=True) as client:
        # A new account and one that comes back.
        for _ in range(2):
            joined = sign_in(client, monkeypatch, FIRST, go="faceit")
            assert joined.status_code == 303
            assert joined.headers["location"] == "http://web/faceit"
            assert COOKIE in joined.cookies
        # One known value: nothing else moves the destination.
        for other in ("", "FACEIT", "settings", "//evil.test", "https://evil.test/faceit"):
            assert outcome(sign_in(client, monkeypatch, FIRST, go=other)) == ""
    # Not let in: the reason first, as for anyone.
    with app(open_signup=False) as client:
        refused = sign_in(client, monkeypatch, SECOND, go="faceit")
        assert outcome(refused) == "?signin=not_invited"
        assert COOKIE not in refused.cookies


def test_open_mode_refuses_an_account_being_erased_and_a_fake_id(
    db: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    add_user(db, FIRST)
    db.execute("UPDATE app_user SET deleted_at = now() WHERE steam_id = %s", (FIRST,))
    with app(open_signup=True) as client:
        assert outcome(sign_in(client, monkeypatch, FIRST)) == "?signin=not_invited"
        assert outcome(sign_in(client, monkeypatch, FAKE)) == "?signin=not_invited"
    assert users(db) == []


def test_the_cap_turns_newcomers_to_the_request_but_lets_invitations_in(
    db: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    add_user(db, ADMIN)
    consent(db, ADMIN)
    with app(open_signup=True, max_users=2) as client:
        assert outcome(sign_in(client, monkeypatch, FIRST)) == ""
        assert client.get("/signup").json() == {"mode": "open", "full": True, "counted": False}
        full = sign_in(client, monkeypatch, SECOND)
        assert outcome(full) == "?signin=full"
        assert COOKIE not in full.cookies
        # They may ask for a place, with the request the invite mode has.
        asked = client.post("/auth/invitation-request")
        assert outcome(asked) == "?signin=requested"
        assert db.execute("SELECT steam_id FROM invitation_request").fetchall() == [(SECOND,)]
        # An existing account still signs in, and an admin's invitation still lets one in.
        assert COOKIE in sign_in(client, monkeypatch, FIRST).cookies
        db.execute("INSERT INTO invitation (steam_id, display_name) VALUES (%s, 'p3')", (THIRD,))
        assert outcome(sign_in(client, monkeypatch, THIRD)) == ""
        assert (THIRD, "p3") in users(db)


def test_who_holds_a_place_under_the_cap(db: psycopg.Connection[Any]) -> None:
    def counted() -> int:
        row = db.execute("SELECT signup_accounts()").fetchone()
        assert row is not None
        return int(row[0])

    add_user(db, FIRST)  # no consent yet: holds its place, or it could pass the cap later
    assert counted() == 1
    db.execute("UPDATE app_user SET created_at = now() - interval '30 days'")
    assert counted() == 1
    consent(db, FIRST)
    assert counted() == 1
    consent(db, FIRST, analysis=False)  # withdrawn: may consent again, keeps its place
    assert counted() == 1
    db.execute("UPDATE app_user SET deleted_at = now() WHERE steam_id = %s", (FIRST,))
    assert counted() == 0  # erased: only that frees a place
    add_user(db, FAKE)  # the demo's invented accounts never count
    add_user(db, SECOND)
    db.execute("UPDATE app_user SET deleted_at = now() WHERE steam_id = %s", (SECOND,))
    assert counted() == 0


def test_two_sign_ins_cannot_both_take_the_last_place(db: psycopg.Connection[Any]) -> None:
    """The cap holds under concurrency: the second transaction waits for the first's lock."""
    with psycopg.connect(URL) as one, psycopg.connect(URL) as two:
        first = one.execute(
            "SELECT open_auth_session(%s, %s, interval '1 day', NULL, NULL, true, 1)",
            (FIRST, b"1" * 32),
        ).fetchone()
        assert first is not None
        assert first[0] is not None
        two.execute("SET lock_timeout = '200ms'")
        with pytest.raises(psycopg.errors.LockNotAvailable):
            two.execute(
                "SELECT open_auth_session(%s, %s, interval '1 day', NULL, NULL, true, 1)",
                (SECOND, b"2" * 32),
            )
        two.rollback()
        one.commit()
        second = two.execute(
            "SELECT open_auth_session(%s, %s, interval '1 day', NULL, NULL, true, 1)",
            (SECOND, b"2" * 32),
        ).fetchone()
        assert second == (None,)


def test_the_admin_sees_the_count_against_the_cap(
    db: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    admin = add_user(db, ADMIN)
    consent(db, ADMIN)
    with app(open_signup=True, max_users=200) as client:
        sign_in(client, monkeypatch, FIRST)
        client.cookies.clear()
        client.cookies.set(COOKIE, admin)
        players = client.get("/admin/players").json()
        assert (players["signup"], players["accounts"], players["max_users"]) == ("open", 2, 200)
