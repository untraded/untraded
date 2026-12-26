# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Invitations, what an invited player gives on the site, and the admin's routes, against
PostgreSQL (UNTRADED_TEST_DATABASE_URL; skipped otherwise)."""

from __future__ import annotations

import dataclasses
import os
import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import httpx
import psycopg
import pytest
from fastapi.testclient import TestClient
from helpers import add_user

from untraded_api.app import COOKIE, create_app
from untraded_api.deps import token_hash
from untraded_api.secrets_box import decrypt, encrypt
from untraded_api.settings import Settings

URL = os.environ.get("UNTRADED_TEST_DATABASE_URL", "").replace(
    "postgresql+psycopg://", "postgresql://", 1
)
pytestmark = [
    pytest.mark.db,
    pytest.mark.skipif(not URL, reason="UNTRADED_TEST_DATABASE_URL is not set"),
]
ADMIN, GUEST, PLAYER = 76561198000000001, 76561198000000002, 76561198000000003
KEY = bytes(range(32))
AUTH_CODE, SHARE_CODE = "AAAA-BBBBB-CCCC", "CSGO-aaaaa-bbbbb-ccccc-ddddd-eeeee"


@pytest.fixture
def db() -> Iterator[psycopg.Connection[Any]]:
    with psycopg.connect(URL, autocommit=True) as conn:
        conn.execute(
            "TRUNCATE match, app_user, player, invitation, invitation_request, job CASCADE"
        )
        yield conn


def steam(status: int) -> httpx.Client:
    """Steam's share-code endpoint, answering `status`."""
    return httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(status, json={})))


def app(tmp_path: Path, steam_status: int = 200, **overrides: Any) -> TestClient:
    settings = Settings(
        database_url=URL,
        public_url="http://testserver",
        web_url="http://web",
        cookie_secure=False,
        admins=frozenset({ADMIN}),
        consent_version="3",
        secret_key=KEY,
        steam_api_key="key",
        backups_dir=str(tmp_path),
    )
    settings = dataclasses.replace(settings, **overrides)
    return TestClient(create_app(settings, steam_client=steam(steam_status)))


def sign_in(conn: psycopg.Connection[Any], client: TestClient, steam_id: int) -> object:
    """What the Steam callback does: returns the user, or None when refused."""
    token = f"token-{steam_id}"
    row = conn.execute(
        "SELECT open_auth_session(%s, %s, interval '1 day')", (steam_id, token_hash(token))
    ).fetchone()
    client.cookies.set(COOKIE, token)
    return row[0] if row else None


def test_an_invited_player_joins_consents_and_gives_their_codes(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    with app(tmp_path) as client:
        client.cookies.set(COOKIE, add_user(db, ADMIN))
        invited = client.post(
            "/admin/invitations", json={"steam_id": str(PLAYER), "display_name": "p3"}
        )
        assert invited.status_code == 201
        assert invited.json()["state"] == "invited"
        again = {"steam_id": str(PLAYER), "display_name": "p3"}
        assert client.post("/admin/invitations", json=again).status_code == 409

        # Not invited: no account. Invited: the first sign-in creates it.
        assert sign_in(db, client, GUEST) is None
        assert sign_in(db, client, PLAYER) is not None
        me = client.get("/me").json()
        assert (me["display_name"], me["admin"], me["consent"], me["source"]) == (
            "p3",
            False,
            None,
            None,
        )
        assert me["consent_version"] == "3"
        workspace = db.execute(
            "SELECT count(*) FROM workspace w JOIN membership m ON m.workspace_id = w.id "
            "JOIN app_user u ON u.id = m.user_id WHERE u.steam_id = %s AND w.kind = 'personal'",
            (PLAYER,),
        ).fetchone()
        assert workspace == (1,)

        # Codes before consent are refused; an old text is refused.
        codes = {"auth_code": AUTH_CODE.lower(), "share_code": SHARE_CODE}
        assert client.put("/me/source", json=codes).status_code == 409
        old = {"text_version": "2", "analysis": True, "research_corpus": True}
        assert client.post("/me/consent", json=old).status_code == 409
        consent = {"text_version": "3", "analysis": True, "research_corpus": True}
        assert client.post("/me/consent", json=consent).status_code == 204

        bad = {"auth_code": "nope", "share_code": SHARE_CODE}
        assert client.put("/me/source", json=bad).json()["detail"] == {"field": "auth_code"}
        assert client.put("/me/source", json=codes).status_code == 204
        me = client.get("/me").json()
        assert me["consent"]["research_corpus"] is True
        assert me["source"]["enabled"] is True

    source = db.execute(
        "SELECT s.id, s.secret, s.config->>'known_share_code' FROM ingest_source s "
        "JOIN app_user u ON u.id = s.user_id WHERE u.steam_id = %s",
        (PLAYER,),
    ).fetchone()
    assert source is not None
    assert decrypt(KEY, bytes(source[1]), str(source[0])) == AUTH_CODE  # upper-cased
    assert source[2] == SHARE_CODE


def test_steam_refusing_the_codes_names_the_field(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    for status, field in ((403, "auth_code"), (412, "share_code")):
        with app(tmp_path, steam_status=status) as client:
            client.cookies.set(COOKIE, add_user(db, PLAYER + status))
            consent = {"text_version": "3", "analysis": True, "research_corpus": False}
            client.post("/me/consent", json=consent)
            answer = client.put(
                "/me/source", json={"auth_code": AUTH_CODE, "share_code": SHARE_CODE}
            )
            assert (answer.status_code, answer.json()["detail"]) == (422, {"field": field})


def test_codes_given_again_replace_a_code_the_key_no_longer_opens(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    codes = {"auth_code": AUTH_CODE, "share_code": SHARE_CODE}
    with app(tmp_path) as client:
        client.cookies.set(COOKIE, add_user(db, PLAYER))
        client.post(
            "/me/consent", json={"text_version": "3", "analysis": True, "research_corpus": False}
        )
        client.put("/me/source", json=codes)
        # Stored with a former key, and marked by the collector (`PgStore.sources`).
        row = db.execute("SELECT id FROM ingest_source").fetchone()
        assert row is not None
        db.execute(
            "UPDATE ingest_source SET secret = %s, last_error = 'unreadable'",
            (encrypt(bytes(32), AUTH_CODE, str(row[0])),),
        )
        assert client.get("/me").json()["source"]["last_error"] == "unreadable"
        assert client.put("/me/source", json=codes).status_code == 204
        assert client.get("/me").json()["source"]["last_error"] is None
    again = db.execute("SELECT id, secret, enabled FROM ingest_source").fetchall()
    assert [(r[0], r[2]) for r in again] == [(row[0], True)]
    assert decrypt(KEY, bytes(again[0][1]), str(row[0])) == AUTH_CODE


@pytest.mark.parametrize(
    ("stored", "given"),
    [
        # As `apps/collector/src/collect.ts` writes Steam's refusals.
        ("403: invalid auth code (steamidkey)", "403"),
        ("412: known share code invalid or older than one month", "412"),
        ("403", "403"),
        ("unreadable", "unreadable"),
        (
            "no known share code: add one to the source",
            "no known share code: add one to the source",
        ),
        (None, None),
    ],
)
def test_the_player_and_the_admin_read_why_steam_refused(
    db: psycopg.Connection[Any], tmp_path: Path, stored: str | None, given: str | None
) -> None:
    with app(tmp_path) as client:
        admin, player = add_user(db, ADMIN), add_user(db, PLAYER)
        db.execute(
            "INSERT INTO ingest_source (user_id, kind, config, secret, last_error) "
            "SELECT id, 'valve_bot', '{}', 'x', %s FROM app_user WHERE steam_id = %s",
            (stored, PLAYER),
        )
        client.cookies.set(COOKIE, player)
        assert client.get("/me").json()["source"]["last_error"] == given
        client.cookies.set(COOKIE, admin)
        listed = {p["steam_id"]: p for p in client.get("/admin/players").json()["items"]}
        assert listed[str(PLAYER)]["source"]["last_error"] == given


def test_a_withdrawal_stops_the_source(db: psycopg.Connection[Any], tmp_path: Path) -> None:
    with app(tmp_path) as client:
        client.cookies.set(COOKIE, add_user(db, PLAYER))
        client.post(
            "/me/consent", json={"text_version": "3", "analysis": True, "research_corpus": True}
        )
        client.put("/me/source", json={"auth_code": AUTH_CODE, "share_code": SHARE_CODE})
        access = "SELECT count(*) FROM job WHERE kind = 'refresh_team_access'"
        before = db.execute(access).fetchone()
        assert before is not None
        withdraw = {"text_version": "3", "analysis": False, "research_corpus": True}
        assert client.post("/me/consent", json=withdraw).status_code == 204
        # In no team: the matches others sent leave their account at once all the same.
        assert db.execute(access).fetchone() == (before[0] + 1,)
        me = client.get("/me").json()
        assert me["consent"]["analysis"] is False
        assert me["consent"]["research_corpus"] is False
        assert me["source"]["enabled"] is False


def test_an_admin_resumes_only_those_who_consent(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    def source(steam_id: int) -> str:
        row = db.execute(
            "INSERT INTO ingest_source (user_id, kind, enabled) "
            "SELECT id, 'valve_bot', false FROM app_user WHERE steam_id = %s RETURNING id",
            (steam_id,),
        ).fetchone()
        assert row is not None
        return f"/admin/sources/{row[0]}/resume"

    def answers(steam_id: int, analysis: bool) -> None:
        db.execute(
            "INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by, "
            "recorded_at) SELECT id, '3', %s, false, 'test', clock_timestamp() FROM app_user "
            "WHERE steam_id = %s",
            (analysis, steam_id),
        )

    def enabled() -> list[tuple[int]]:
        return db.execute(
            "SELECT u.steam_id FROM ingest_source s JOIN app_user u ON u.id = s.user_id "
            "WHERE s.enabled ORDER BY 1"
        ).fetchall()

    with app(tmp_path) as client:
        add_user(db, PLAYER)
        client.cookies.set(COOKIE, add_user(db, ADMIN))
        theirs, own = source(PLAYER), source(ADMIN)
        # Never answered: the admin decides for themself only.
        refused = client.post(theirs)
        assert (refused.status_code, refused.json()["detail"]) == (409, "no_consent")
        assert client.post(own).status_code == 204
        assert enabled() == [(ADMIN,)]

        answers(PLAYER, True)
        assert client.post(theirs).status_code == 204
        db.execute("UPDATE ingest_source SET enabled = false")
        for steam_id, url in ((PLAYER, theirs), (ADMIN, own)):
            answers(steam_id, False)
            assert client.post(url).status_code == 409
        assert enabled() == []
        assert client.post(f"/admin/sources/{uuid.uuid4()}/resume").status_code == 404


def test_an_earlier_text_can_be_withdrawn_without_agreeing_to_the_new_one(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    with app(tmp_path) as client:
        client.cookies.set(COOKIE, add_user(db, PLAYER))
        db.execute(
            "INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by) "
            "SELECT id, '2', true, true, 'site' FROM app_user WHERE steam_id = %s",
            (PLAYER,),
        )
        me = client.get("/me").json()
        assert (me["consent"]["text_version"], me["consent_version"]) == ("2", "3")
        # Box 2 alone cannot be given under the earlier text.
        again = {"text_version": "2", "analysis": True, "research_corpus": True}
        assert client.post("/me/consent", json=again).status_code == 409
        withdraw = {"text_version": "2", "analysis": False, "research_corpus": False}
        assert client.post("/me/consent", json=withdraw).status_code == 204
        consent = client.get("/me").json()["consent"]
        assert (consent["text_version"], consent["analysis"]) == ("2", False)
        assert consent["research_corpus"] is False


def test_the_admin_lists_and_manages_players(db: psycopg.Connection[Any], tmp_path: Path) -> None:
    (tmp_path / "daily").mkdir()
    (tmp_path / "daily" / "untraded-2026-10-21.dump").write_bytes(b"dump")
    (tmp_path / "offsite.json").write_text('{"ok": true, "at": "2026-10-21T04:00:00Z"}')
    with app(tmp_path) as client:
        player = add_user(db, PLAYER)
        client.cookies.set(COOKIE, player)
        client.post(
            "/me/consent", json={"text_version": "3", "analysis": True, "research_corpus": False}
        )
        client.put("/me/source", json={"auth_code": AUTH_CODE, "share_code": SHARE_CODE})
        assert client.get("/admin/players").status_code == 403  # not an admin

        client.cookies.set(COOKIE, add_user(db, ADMIN))
        client.post("/admin/invitations", json={"steam_id": str(GUEST), "display_name": "g"})
        items = {p["steam_id"]: p for p in client.get("/admin/players").json()["items"]}
        assert items[str(GUEST)]["state"] == "invited"
        assert items[str(ADMIN)]["state"] == "joined"
        followed = items[str(PLAYER)]
        assert followed["state"] == "followed"
        assert "secret" not in str(followed)
        assert AUTH_CODE not in str(followed)

        source = followed["source"]["id"]
        assert client.post(f"/admin/sources/{source}/pause").status_code == 204
        states = {p["steam_id"]: p["state"] for p in client.get("/admin/players").json()["items"]}
        assert states[str(PLAYER)] == "paused"
        assert client.post(f"/admin/sources/{source}/resume").status_code == 204
        assert client.delete(f"/admin/sources/{source}").status_code == 204
        assert client.delete(f"/admin/sources/{source}").status_code == 404

        assert client.delete(f"/admin/invitations/{GUEST}").status_code == 204
        assert client.delete(f"/admin/invitations/{GUEST}").status_code == 404
        listed = [p["steam_id"] for p in client.get("/admin/players").json()["items"]]
        assert str(GUEST) not in listed

        # A dead job and one waiting to retry after an error are failures; a job done is not.
        db.execute(
            "INSERT INTO job (kind, status, attempts, last_error) VALUES ('parse', 'dead', 5, "
            "'boom'), ('session', 'queued', 1, 'oops'), ('parse', 'done', 1, NULL)"
        )
        health = client.get("/admin/health").json()
        assert [(j["kind"], j["error"]) for j in health["failed_jobs"]] == [
            ("session", "oops"),
            ("parse", "boom"),
        ]
        assert health["backups"]["last"]["name"] == "untraded-2026-10-21.dump"
        assert health["backups"]["offsite"]["ok"] is True
        assert health["sources"]["total"] == 0
        assert health["disk"]["total"] > 0
        assert health["store_disk"] is None  # no store here


def test_the_health_page_shows_the_workers_free_space_threshold(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    store = tmp_path / "store"
    store.mkdir()
    with app(tmp_path, store_dir=str(store), worker_min_free_bytes=7_000_000_000) as client:
        client.cookies.set(COOKIE, add_user(db, ADMIN))
        disk = client.get("/admin/health").json()["store_disk"]
        assert disk["min_free"] == 7_000_000_000
        assert disk["parse_min_free"] == 2_500_000_000
        assert 0 <= disk["free"] <= disk["total"]


def test_a_player_erases_themselves(db: psycopg.Connection[Any], tmp_path: Path) -> None:
    with app(tmp_path) as client:
        client.cookies.set(COOKIE, add_user(db, PLAYER))
        assert client.post("/me/erase", json={"confirm": False}).status_code == 422
        erased = client.post("/me/erase", json={"confirm": True})
        assert erased.status_code == 202
        assert erased.headers["clear-site-data"] == '"cache"'
        assert client.get("/me").status_code == 401  # signed out, for good
    assert sign_in(db, client, PLAYER) is None
    assert db.execute("SELECT kind, payload->>'steam_id' FROM job").fetchall() == [
        ("erase_player", str(PLAYER))
    ]


def test_the_admin_erases_a_player(db: psycopg.Connection[Any], tmp_path: Path) -> None:
    with app(tmp_path) as client:
        add_user(db, PLAYER)
        client.cookies.set(COOKIE, add_user(db, ADMIN))
        assert client.delete(f"/admin/players/{ADMIN}").status_code == 409  # not oneself
        assert client.delete(f"/admin/players/{GUEST}").status_code == 404
        assert client.delete(f"/admin/players/{PLAYER}").status_code == 202
        listed = [p["steam_id"] for p in client.get("/admin/players").json()["items"]]
        assert str(PLAYER) not in listed
        assert client.delete(f"/admin/players/{PLAYER}").status_code == 404


def test_the_demo_accounts_are_hidden_unless_asked(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    """The demo's invented accounts (`import-demo`: the demo user, the demo team's members)
    are counted, not listed, unless `demo=true`; the admin can still erase the demo user."""
    demo_user, team_member = 76561190000100001, 76561190000150001
    with app(tmp_path) as client:
        add_user(db, PLAYER)
        add_user(db, demo_user)
        add_user(db, team_member)
        client.cookies.set(COOKIE, add_user(db, ADMIN))
        # An invitation to a fake id, made before the route refused them: hidden, and counted.
        db.execute(
            "INSERT INTO invitation (steam_id, display_name) VALUES (76561190000100098, 'old')"
        )

        listed = client.get("/admin/players").json()
        assert sorted(p["steam_id"] for p in listed["items"]) == [str(ADMIN), str(PLAYER)]
        assert all(p["demo"] is False for p in listed["items"])
        assert listed["demo_hidden"] == 3

        every = client.get("/admin/players", params={"demo": "true"}).json()
        demo = {p["steam_id"] for p in every["items"] if p["demo"]}
        assert demo == {str(demo_user), str(team_member), "76561190000100098"}
        assert len(every["items"]) == 5
        assert every["demo_hidden"] == 0

        # No one could use an invitation for a fake id.
        body = {"steam_id": "76561190000100099", "display_name": "fake"}
        refused = client.post("/admin/invitations", json=body)
        assert refused.status_code == 422
        assert refused.json()["detail"] == {"field": "steam_id"}

        assert client.delete(f"/admin/players/{demo_user}").status_code == 202
        assert client.get("/admin/players").json()["demo_hidden"] == 2
        every = client.get("/admin/players", params={"demo": "true"}).json()["items"]
        assert str(demo_user) not in [p["steam_id"] for p in every]


def test_requests_are_listed_then_invited_or_dismissed(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    db.execute("SELECT request_invitation(%s, 'Guest on Steam')", (GUEST,))
    db.execute("SELECT request_invitation(%s, NULL)", (PLAYER,))
    with app(tmp_path) as client:
        client.cookies.set(COOKIE, add_user(db, ADMIN))
        listed = client.get("/admin/invitation-requests").json()["items"]
        assert [(r["steam_id"], r["persona_name"]) for r in listed] == [
            (str(GUEST), "Guest on Steam"),
            (str(PLAYER), None),
        ]
        # Inviting an account removes its request; dismissing removes the other.
        body = {"steam_id": str(GUEST), "display_name": "Guest"}
        assert client.post("/admin/invitations", json=body).status_code == 201
        assert client.delete(f"/admin/invitation-requests/{PLAYER}").status_code == 204
        assert client.delete(f"/admin/invitation-requests/{PLAYER}").status_code == 404
        assert client.get("/admin/invitation-requests").json()["items"] == []
    # An invited account cannot ask again.
    assert db.execute("SELECT request_invitation(%s, NULL)", (GUEST,)).fetchone() == (False,)
    # Only admins see the requests.
    with app(tmp_path) as client:
        client.cookies.set(COOKIE, add_user(db, PLAYER))
        assert client.get("/admin/invitation-requests").status_code == 403
