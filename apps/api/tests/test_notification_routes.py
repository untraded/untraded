# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The report that comes to the player: the switches, the devices and the Discord link, against
PostgreSQL (UNTRADED_TEST_DATABASE_URL; skipped otherwise) as the API role, and the OAuth2
`state` without it. No test calls Discord: the app's transport is replaced."""

from __future__ import annotations

import json
import urllib.parse
import uuid
from collections.abc import Iterator, Mapping
from pathlib import Path
from typing import Any

import httpx
import psycopg
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi.testclient import TestClient
from test_team_routes import URL, People

from untraded_api import notifications
from untraded_api.app import COOKIE, create_app
from untraded_api.notifications import link_state, read_state
from untraded_api.settings import Settings, discord_oauth, vapid_public_key
from untraded_store import webpush
from untraded_store.discord import Reply
from untraded_store.discord_user import OAuthApp
from untraded_store.webpush import Vapid, b64url

ME, OTHER, DEMO = 76561198000000200, 76561198000000201, 1000
VAPID = Vapid.generate("mailto:admin@example.org")
APP = OAuthApp("123456789012345678", "client-secret")
DISCORD_ID = "987654321098765432"
FIREFOX = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0"

NEEDS_DB = pytest.mark.skipif(not URL, reason="UNTRADED_TEST_DATABASE_URL is not set")


def settings_of(**changes: Any) -> Settings:
    base: dict[str, Any] = {
        "database_url": URL,
        "public_url": "http://testserver",
        "web_url": "http://web",
        "cookie_secure": False,
        "consent_version": "3",
        "secret_key": bytes(range(32)),
        "vapid_public_key": VAPID.public_key,
        "discord_oauth": APP,
        "discord_url": "https://discord.gg/untraded",
        "demo_steam_id": DEMO,
    }
    return Settings(**(base | changes))


# ===========================================================================================
# Without a database
# ===========================================================================================


def test_the_state_names_its_account_and_browser_and_expires() -> None:
    settings = settings_of()
    me, other = uuid.uuid4(), uuid.uuid4()
    state = link_state(settings, me, "fr", "nonce-1", now=1000)
    assert read_state(settings, state, me, "nonce-1", now=1000) == "fr"
    assert read_state(settings, state, other, "nonce-1", now=1000) is None  # another account
    assert read_state(settings, state, me, "nonce-2", now=1000) is None  # another browser
    assert read_state(settings, state, me, None, now=1000) is None
    late = 1000 + notifications.STATE_SECONDS + 1
    assert read_state(settings, state, me, "nonce-1", now=late) is None
    forged = state[:-1] + ("0" if state[-1] != "0" else "1")
    assert read_state(settings, forged, me, "nonce-1", now=1000) is None
    assert read_state(settings_of(secret_key=bytes(32)), state, me, "nonce-1", now=1000) is None
    for broken in (None, "", "a.b.c", "x" * 300, "é.b.c.d.e", state[:-1] + "é"):
        assert read_state(settings, broken, me, "nonce-1") is None
    assert read_state(settings, state, me, "nonce-é", now=1000) is None


def test_the_settings_of_the_channels() -> None:
    assert vapid_public_key(" ") is None
    assert vapid_public_key(VAPID.public_key) == VAPID.public_key
    with pytest.raises(ValueError, match="VAPID"):
        vapid_public_key("not-a-key")
    assert discord_oauth(None, "") is None
    assert discord_oauth(" 123456789012345678 ", "s") == OAuthApp("123456789012345678", "s")
    with pytest.raises(ValueError, match="together"):
        discord_oauth("123456789012345678", None)


# ===========================================================================================
# Against PostgreSQL
# ===========================================================================================


class FakeDiscord:
    def __init__(self, *replies: Reply) -> None:
        self.replies = list(replies) or [
            Reply(200, b'{"access_token": "tok", "scope": "identify"}'),
            Reply(200, json.dumps({"id": DISCORD_ID}).encode()),
            Reply(200, b"{}"),
        ]
        self.calls: list[tuple[str, str]] = []

    def __call__(
        self, method: str, path: str, headers: Mapping[str, str], body: bytes | None
    ) -> Reply:
        self.calls.append((method, path))
        return self.replies.pop(0) if len(self.replies) > 1 else self.replies[0]


def client_of(tmp_path: Path, settings: Settings) -> Iterator[TestClient]:
    steam = httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(500)))
    with TestClient(
        create_app(settings, steam_client=steam),
        follow_redirects=False,
    ) as test_client:
        test_client.app.state.discord_user = FakeDiscord()  # type: ignore[attr-defined]
        yield test_client


@pytest.fixture
def db() -> Iterator[psycopg.Connection[Any]]:
    with psycopg.connect(URL, autocommit=True) as conn:
        conn.execute("TRUNCATE match, app_user, player, job, workspace CASCADE")
        yield conn


@pytest.fixture
def people(db: psycopg.Connection[Any], tmp_path: Path) -> Iterator[People]:
    for client in client_of(tmp_path, settings_of()):
        found = People(db, client)
        for steam_id in (ME, OTHER, DEMO):
            found.add(steam_id)
        yield found


def subscription(endpoint: str = "https://fcm.googleapis.com/fcm/send/a") -> dict[str, Any]:
    key = ec.generate_private_key(ec.SECP256R1())
    return {
        "endpoint": endpoint,
        "expirationTime": None,
        "keys": {"p256dh": b64url(webpush._point(key.public_key())), "auth": b64url(bytes(16))},
    }


def start_link(people: People, steam_id: int, query: str = "") -> tuple[str, str]:
    """Starts a link as `steam_id`: the state sent to Discord, and the browser's link cookie."""
    started = people.call(steam_id, "GET", f"/me/notifications/discord/link{query}")
    assert started.status_code == 303, started.text
    state = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(started.headers["location"]).query))
    return state["state"], started.cookies[notifications.LINK_COOKIE]


def back_from_discord(
    people: People, steam_id: int, params: dict[str, str], nonce: str | None
) -> str:
    """Discord's redirect to the callback, in the browser of `steam_id` holding `nonce`."""
    people.client.cookies.clear()
    people.client.cookies.set(COOKIE, people.tokens[steam_id])
    if nonce is not None:
        people.client.cookies.set(notifications.LINK_COOKIE, nonce)
    back = people.client.get("/me/notifications/discord/callback", params=params)
    assert back.status_code == 303, back.text
    return str(back.headers["location"])


def state_of(people: People, steam_id: int) -> dict[str, Any]:
    found = people.call(steam_id, "GET", "/me/notifications")
    assert found.status_code == 200, found.text
    body: dict[str, Any] = found.json()
    return body


@pytest.mark.db
@NEEDS_DB
def test_everything_is_off_by_default_and_offered(people: People) -> None:
    assert state_of(people, ME) == {
        "locale": "en",
        "push": {
            "available": True,
            "enabled": False,
            "public_key": VAPID.public_key,
            "devices": [],
        },
        "discord": {
            "available": True,
            "enabled": False,
            "linked": False,
            "linked_at": None,
            "unreachable": False,
            "server_url": "https://discord.gg/untraded",
        },
    }


@pytest.mark.db
@NEEDS_DB
def test_the_switches(people: People) -> None:
    turned = people.call(ME, "PUT", "/me/notifications", json={"push": True, "locale": "fr"})
    assert turned.status_code == 204, turned.text
    found = state_of(people, ME)
    assert (found["locale"], found["push"]["enabled"]) == ("fr", True)
    kept = people.call(ME, "PUT", "/me/notifications", json={"locale": "en"})
    assert kept.status_code == 204
    assert state_of(people, ME)["push"]["enabled"] is True
    refused = people.call(ME, "PUT", "/me/notifications", json={"discord": True})
    assert (refused.status_code, refused.json()["detail"]) == (409, "discord_not_linked")
    assert people.call(ME, "PUT", "/me/notifications", json={"other": 1}).status_code == 422
    assert people.call(ME, "PUT", "/me/notifications", json={"locale": "de"}).status_code == 422
    # Someone else's switches are theirs.
    assert state_of(people, OTHER)["push"]["enabled"] is False


@pytest.mark.db
@NEEDS_DB
def test_a_channel_this_instance_does_not_offer(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    for client in client_of(tmp_path, settings_of(vapid_public_key=None, discord_oauth=None)):
        people = People(db, client)
        people.add(ME)
        found = state_of(people, ME)
        assert found["push"]["available"] is False
        assert found["push"]["public_key"] is None
        assert found["discord"]["available"] is False
        for body, code in (
            ({"push": True}, "push_unavailable"),
            ({"discord": True}, "discord_unavailable"),
        ):
            refused = people.call(ME, "PUT", "/me/notifications", json=body)
            assert (refused.status_code, refused.json()["detail"]) == (409, code)
        posted = people.call(ME, "POST", "/me/notifications/push", json=subscription())
        assert (posted.status_code, posted.json()["detail"]) == (409, "push_unavailable")
        link = people.call(ME, "GET", "/me/notifications/discord/link")
        assert link.headers["location"] == "http://web/settings?discord=unavailable"


@pytest.mark.db
@NEEDS_DB
def test_devices(people: People, db: psycopg.Connection[Any]) -> None:
    added = people.call(
        ME, "POST", "/me/notifications/push", json=subscription(), headers={"User-Agent": FIREFOX}
    )
    assert added.status_code == 201, added.text
    [device] = state_of(people, ME)["push"]["devices"]
    assert device["id"] == added.json()["id"]
    assert device["label"] == "Firefox · Windows"
    assert set(device) == {"id", "label", "created_at", "last_ok_at"}  # no address, no keys
    # The API role cannot read the keys or the address back.
    with db.transaction():
        db.execute("SET LOCAL ROLE untraded_api")
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            db.execute("SELECT endpoint FROM push_subscription")
    # Another account cannot remove it; its owner can.
    assert people.call(OTHER, "DELETE", f"/me/notifications/push/{device['id']}").status_code == 404
    assert people.call(ME, "DELETE", f"/me/notifications/push/{device['id']}").status_code == 204
    assert state_of(people, ME)["push"]["devices"] == []


@pytest.mark.db
@NEEDS_DB
def test_a_browser_belongs_to_the_account_that_subscribed_it_last(people: People) -> None:
    shared = subscription()
    assert people.call(ME, "POST", "/me/notifications/push", json=shared).status_code == 201
    assert people.call(OTHER, "POST", "/me/notifications/push", json=shared).status_code == 201
    assert state_of(people, ME)["push"]["devices"] == []
    assert len(state_of(people, OTHER)["push"]["devices"]) == 1


@pytest.mark.db
@NEEDS_DB
def test_the_oldest_devices_go_past_the_limit(people: People) -> None:
    for n in range(notifications.MAX_DEVICES + 2):
        endpoint = f"https://fcm.googleapis.com/fcm/send/{n}"
        added = people.call(ME, "POST", "/me/notifications/push", json=subscription(endpoint))
        assert added.status_code == 201
    assert len(state_of(people, ME)["push"]["devices"]) == notifications.MAX_DEVICES


@pytest.mark.db
@NEEDS_DB
def test_a_subscription_to_another_host_is_refused(people: People) -> None:
    for endpoint, code in (
        ("https://169.254.169.254/latest", "push_service_unknown"),
        ("http://fcm.googleapis.com/fcm/send/a", "endpoint_invalid"),
    ):
        refused = people.call(ME, "POST", "/me/notifications/push", json=subscription(endpoint))
        assert (refused.status_code, refused.json()["detail"]) == (422, code)
    broken = subscription()
    broken["keys"]["auth"] = "AAAA"
    refused = people.call(ME, "POST", "/me/notifications/push", json=broken)
    assert (refused.status_code, refused.json()["detail"]) == (422, "keys_invalid")


@pytest.mark.db
@NEEDS_DB
def test_linking_discord(people: People) -> None:
    started = people.call(ME, "GET", "/me/notifications/discord/link?locale=fr")
    assert started.status_code == 303
    authorize = urllib.parse.urlsplit(started.headers["location"])
    query = dict(urllib.parse.parse_qsl(authorize.query))
    assert authorize.netloc == "discord.com"
    assert query["scope"] == "identify"
    assert query["redirect_uri"] == "http://testserver/me/notifications/discord/callback"
    nonce = started.cookies[notifications.LINK_COOKIE]
    params = {"code": "the-code", "state": query["state"]}
    # Another account cannot finish it, nor another browser of the same account.
    assert back_from_discord(people, OTHER, params, nonce).endswith("?discord=expired")
    assert back_from_discord(people, ME, params, None).endswith("?discord=expired")
    assert back_from_discord(people, ME, params, "other").endswith("?discord=expired")
    assert back_from_discord(people, ME, params, nonce) == "http://web/settings?discord=linked"
    fake: FakeDiscord = people.client.app.state.discord_user  # type: ignore[attr-defined]
    assert [path for _, path in fake.calls] == [
        "/api/v10/oauth2/token",
        "/api/v10/users/@me",
        "/api/v10/oauth2/token/revoke",
    ]
    found = state_of(people, ME)
    assert found["locale"] == "fr"
    assert (found["discord"]["linked"], found["discord"]["enabled"]) == (True, True)
    assert DISCORD_ID not in json.dumps(found)  # the id is not shown back
    # Unlinking erases the id.
    assert people.call(ME, "DELETE", "/me/notifications/discord").status_code == 204
    row = people.db.execute(
        "SELECT discord_user_id, discord FROM notification_setting s JOIN app_user u "
        "ON u.id = s.user_id WHERE u.steam_id = %s",
        (ME,),
    ).fetchone()
    assert row == (None, False)


@pytest.mark.db
@NEEDS_DB
def test_a_link_refused_or_failed(people: People) -> None:
    state, nonce = start_link(people, ME)
    denied = back_from_discord(people, ME, {"error": "access_denied", "state": state}, nonce)
    assert denied == "http://web/settings?discord=denied"
    people.client.app.state.discord_user = FakeDiscord(  # type: ignore[attr-defined]
        Reply(400, b'{"error": "invalid_grant"}')
    )
    failed = back_from_discord(people, ME, {"code": "c", "state": state}, nonce)
    assert failed == "http://web/settings?discord=error"
    assert state_of(people, ME)["discord"]["linked"] is False


@pytest.mark.db
@NEEDS_DB
def test_the_demo_account_changes_nothing(people: People) -> None:
    assert people.call(DEMO, "PUT", "/me/notifications", json={"push": True}).status_code == 403
    posted = people.call(DEMO, "POST", "/me/notifications/push", json=subscription())
    assert posted.status_code == 403
    link = people.call(DEMO, "GET", "/me/notifications/discord/link")
    assert link.headers["location"] == "http://web/settings?discord=unavailable"


@pytest.mark.db
@NEEDS_DB
def test_signed_out(people: People) -> None:
    people.client.cookies.clear()
    assert people.client.get("/me/notifications").status_code == 401
    assert people.client.get("/me/notifications/discord/link").status_code == 401


@pytest.mark.db
@NEEDS_DB
def test_the_link_cookie_over_https(db: psycopg.Connection[Any], tmp_path: Path) -> None:
    for client in client_of(tmp_path, settings_of(cookie_secure=True)):
        people = People(db, client)
        people.add(ME)
        started = people.call(ME, "GET", "/me/notifications/discord/link")
        cookie = started.headers["set-cookie"]
        assert cookie.startswith(f"__Host-{notifications.LINK_COOKIE}=")
        for part in ("HttpOnly", "Max-Age=600", "Path=/", "SameSite=lax", "Secure"):
            assert part in cookie
        assert "Domain" not in cookie
        back = people.call(ME, "GET", "/me/notifications/discord/callback", params={"state": "x"})
        assert back.headers["location"].endswith("?discord=expired")
        gone = back.headers["set-cookie"]
        assert gone.startswith(f"__Host-{notifications.LINK_COOKIE}=")
        assert "Max-Age=0" in gone
        assert "Secure" in gone
        assert "Path=/" in gone


# ===========================================================================================
# The test message
# ===========================================================================================


def ask(people: People, steam_id: int, channel: str = "push") -> httpx.Response:
    found: httpx.Response = people.call(
        steam_id, "POST", "/me/notifications/test", json={"channel": channel}
    )
    return found


def outcome_of(people: People, steam_id: int, test: str) -> tuple[int, Any]:
    found = people.call(steam_id, "GET", f"/me/notifications/test/{test}")
    body = found.json()
    return found.status_code, body.get("outcome", body.get("detail"))


@pytest.mark.db
@NEEDS_DB
def test_a_test_message_goes_through_the_worker(
    people: People, db: psycopg.Connection[Any]
) -> None:
    assert people.call(ME, "PUT", "/me/notifications", json={"push": True}).status_code == 204
    asked = ask(people, ME)
    assert asked.status_code == 202, asked.text
    test = asked.json()["id"]
    jobs = db.execute("SELECT kind, payload, max_attempts FROM job").fetchall()
    assert jobs == [("notify_test", {"test_id": test}, 1)]
    assert outcome_of(people, ME, test) == (200, None)
    assert outcome_of(people, OTHER, test) == (404, "test_not_found")
    # One at a time.
    again = ask(people, ME)
    assert (again.status_code, again.json()["detail"]) == (409, "test_waiting")
    db.execute("UPDATE notification_test SET outcome = 'unavailable'")
    assert outcome_of(people, ME, test) == (200, "unavailable")
    assert ask(people, ME).status_code == 202


@pytest.mark.db
@NEEDS_DB
def test_a_test_nobody_answers_expires(people: People, db: psycopg.Connection[Any]) -> None:
    people.call(ME, "PUT", "/me/notifications", json={"push": True})
    test = ask(people, ME).json()["id"]
    db.execute(
        "UPDATE notification_test SET asked_at = asked_at - interval '3 minutes', "
        "expires_at = expires_at - interval '3 minutes'"
    )
    assert outcome_of(people, ME, test) == (200, "expired")
    assert ask(people, ME).status_code == 202  # it holds nothing back


@pytest.mark.db
@NEEDS_DB
def test_the_tests_of_an_hour_are_counted_per_player(
    people: People, db: psycopg.Connection[Any]
) -> None:
    for steam_id in (ME, OTHER):
        people.call(steam_id, "PUT", "/me/notifications", json={"push": True})
    for _ in range(notifications.TESTS_PER_HOUR):
        assert ask(people, ME).status_code == 202
        db.execute("UPDATE notification_test SET outcome = 'sent'")
    refused = ask(people, ME)
    assert (refused.status_code, refused.json()["detail"]) == (429, "rate_limited")
    assert ask(people, OTHER).status_code == 202
    db.execute(
        "UPDATE notification_test SET asked_at = asked_at - interval '61 minutes', "
        "expires_at = expires_at - interval '61 minutes'"
    )
    assert ask(people, ME).status_code == 202


@pytest.mark.db
@NEEDS_DB
def test_a_channel_that_is_off_or_the_demo_sends_no_test(
    people: People, db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    for channel in ("push", "discord"):
        off = ask(people, ME, channel)
        assert (off.status_code, off.json()["detail"]) == (409, "channel_off")
    assert ask(people, ME, "email").status_code == 422
    db.execute("INSERT INTO notification_setting (user_id, push) SELECT id, true FROM app_user")
    demo = ask(people, DEMO)
    assert (demo.status_code, demo.json()["detail"]) == (403, "demo")
    assert db.execute("SELECT count(*) FROM job").fetchone() == (0,)
    for client in client_of(tmp_path, settings_of(vapid_public_key=None, discord_oauth=None)):
        bare = People(db, client)
        bare.tokens.update(people.tokens)
        for channel in ("push", "discord"):
            refused = ask(bare, ME, channel)
            assert (refused.status_code, refused.json()["detail"]) == (
                409,
                f"{channel}_unavailable",
            )
