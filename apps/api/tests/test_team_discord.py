# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A team's Discord link against PostgreSQL (UNTRADED_TEST_DATABASE_URL; skipped otherwise),
through the API as the API role, and the database's own guards called directly as that role. No
test calls Discord: the app's transport is replaced."""

from __future__ import annotations

import json
import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import httpx
import pytest
import test_team_routes as base
from fastapi.testclient import TestClient
from test_team_routes import ADMIN, MEMBER, OTHER, OWNER, URL, People, join, make_team, outcome

from untraded_api.app import create_app
from untraded_api.settings import Settings
from untraded_store import discord
from untraded_store.discord import Reply

db, people = base.db, base.people

pytestmark = [
    pytest.mark.db,
    pytest.mark.skipif(not URL, reason="UNTRADED_TEST_DATABASE_URL is not set"),
]
KEY = bytes(range(32))
ID = "123456789012345678"
TOKEN = "aB3_-" * 13 + "xyz"
ADDRESS = f"https://discord.com/api/webhooks/{ID}/{TOKEN}"
LINK = "/teams/team-one/discord"
BODY = {"webhook_url": ADDRESS, "mode": "match", "locale": "fr"}


class Fake:
    """Discord, replaced: records the requests and answers from a list (the last one repeats)."""

    def __init__(self) -> None:
        self.replies: list[Reply | Exception] = [Reply(200, b'{"id": "42"}')]
        self.calls: list[tuple[str, str, bytes | None]] = []

    def __call__(self, method: str, path: str, body: bytes | None) -> Reply:
        self.calls.append((method, path, body))
        reply = self.replies.pop(0) if len(self.replies) > 1 else self.replies[0]
        if isinstance(reply, Exception):
            raise reply
        return reply


def app_client(tmp_path: Path, key: bytes | None) -> Iterator[TestClient]:
    settings = Settings(
        database_url=URL,
        public_url="http://testserver",
        web_url="http://web",
        cookie_secure=False,
        admins=frozenset({ADMIN}),
        consent_version="2",
        backups_dir=str(tmp_path),
        teams=True,
        secret_key=key,
    )
    steam = httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(500)))
    with TestClient(create_app(settings, steam_client=steam)) as test_client:
        test_client.app.state.discord = Fake()  # type: ignore[attr-defined]
        yield test_client


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    """The API with a secret key, and Discord replaced."""
    yield from app_client(tmp_path, KEY)


@pytest.fixture(autouse=True)
def no_removal_left(db: Any) -> None:
    """`team_discord_removal` outlives its team (no foreign key): the shared fixture's truncate
    does not reach it."""
    db.execute("TRUNCATE team_discord_removal")


def fake(people: People) -> Fake:
    found: Fake = people.client.app.state.discord  # type: ignore[attr-defined]
    return found


def team_uuid(people: People) -> uuid.UUID:
    row = people.db.execute("SELECT id FROM workspace WHERE slug = 'team-one'").fetchone()
    assert row is not None
    return uuid.UUID(str(row[0]))


def linked(people: People, **changes: Any) -> dict[str, Any]:
    put = people.call(OWNER, "PUT", LINK, json={**BODY, **changes})
    assert put.status_code == 200, put.text
    found: dict[str, Any] = put.json()
    return found


def refused(response: httpx.Response) -> tuple[int, Any]:
    return response.status_code, response.json()["detail"]


def count(people: People, table: str) -> int:
    row = people.db.execute(f"SELECT count(*) FROM {table}").fetchone()
    assert row is not None
    return int(row[0])


def test_a_manager_links_the_channel_and_the_address_never_comes_back(people: People) -> None:
    team = make_team(people)
    coach = next(r for r in team["roles"] if r["name"] == "coach")
    assert "discord.manage" in coach["permissions"]
    join(people, MEMBER, team, "viewer")
    assert people.call(OWNER, "GET", LINK).json() == {
        "available": True,
        "can_manage": True,
        "link": None,
    }

    body = linked(
        people, webhook_url=f"  https://ptb.discordapp.com/api/v10/webhooks/{ID}/{TOKEN} "
    )
    assert (body["available"], body["can_manage"]) == (True, True)
    assert set(body["link"]) == {"mode", "locale", "linked_at", "last_posted_at", "last_error"}
    assert (body["link"]["mode"], body["link"]["locale"]) == ("match", "fr")
    assert (body["link"]["last_posted_at"], body["link"]["last_error"]) == (None, None)
    assert TOKEN not in json.dumps(body)
    # Discord was asked once whether the webhook exists, at its one address.
    assert fake(people).calls == [("GET", f"/api/webhooks/{ID}/{TOKEN}", None)]

    row = people.db.execute(
        "SELECT webhook_sealed, webhook_id, linked_by FROM team_discord"
    ).fetchone()
    assert row is not None
    assert TOKEN.encode() not in bytes(row[0])
    assert discord.open_sealed(KEY, row[0], team_uuid(people)).address == ADDRESS
    assert (row[1], str(row[2])) == (ID, people.user_id(OWNER))

    seen = people.call(MEMBER, "GET", LINK)
    assert seen.status_code == 200
    assert seen.json()["can_manage"] is False
    assert seen.json()["link"]["mode"] == "match"
    assert TOKEN not in seen.text
    assert refused(people.call(OTHER, "GET", LINK)) == (404, "team_not_found")


def test_only_discord_manage_writes_and_discord_is_not_called_for_anyone_else(
    people: People,
) -> None:
    team = make_team(people)
    join(people, MEMBER, team, "player")
    assert refused(people.call(MEMBER, "PUT", LINK, json=BODY)) == (403, "forbidden")
    assert refused(people.call(OTHER, "PUT", LINK, json=BODY)) == (404, "team_not_found")
    assert fake(people).calls == []
    linked(people)
    fake(people).calls.clear()
    assert refused(people.call(MEMBER, "POST", f"{LINK}/test")) == (403, "forbidden")
    assert refused(people.call(MEMBER, "DELETE", LINK)) == (403, "forbidden")
    settings = {"mode": "evening", "locale": "en"}
    assert refused(people.call(MEMBER, "PUT", LINK, json=settings)) == (403, "forbidden")
    assert refused(people.call(OTHER, "POST", f"{LINK}/test")) == (404, "team_not_found")
    assert fake(people).calls == []
    assert count(people, "team_discord") == 1

    # The API role reads none of the tables, and the sealed address only with the permission.
    member, team_id = people.user_id(MEMBER), str(team_uuid(people))
    for table in ("team_discord", "team_discord_message", "team_discord_removal"):
        assert outcome(member, f"SELECT count(*) FROM {table}") == "denied"
        assert outcome(people.user_id(OWNER), f"SELECT count(*) FROM {table}") == "denied"
    secret = "SELECT * FROM team_discord_secret(%s)"
    assert outcome(member, secret, (team_id,)) == "forbidden"
    assert outcome(people.user_id(OTHER), secret, (team_id,)) == "team_not_found"
    assert outcome(people.user_id(OWNER), secret, (team_id,)) == "ok"
    assert outcome(member, "SELECT team_discord_detach(%s)", (team_id,)) == "denied"


@pytest.mark.parametrize(
    "address",
    [
        "https://evil.example/api/webhooks/123456789012345678/" + TOKEN,
        "http://discord.com/api/webhooks/123456789012345678/" + TOKEN,
        ADDRESS + "?wait=true",
        "https://discord.com@evil.example/api/webhooks/123456789012345678/" + TOKEN,
        "not an address",
    ],
)
def test_an_address_that_is_not_a_webhooks_is_refused_without_a_call(
    people: People, address: str
) -> None:
    make_team(people)
    put = people.call(OWNER, "PUT", LINK, json={**BODY, "webhook_url": address})
    assert refused(put) == (422, "webhook_invalid")
    assert fake(people).calls == []
    assert count(people, "team_discord") == 0


def test_the_first_link_takes_an_address_and_valid_settings(people: People) -> None:
    make_team(people)
    settings = {"mode": "match", "locale": "fr"}
    assert refused(people.call(OWNER, "PUT", LINK, json=settings)) == (422, "webhook_invalid")
    for changes, code in (
        ({"mode": "weekly"}, "mode_invalid"),
        ({"locale": "de"}, "locale_invalid"),
    ):
        put = people.call(OWNER, "PUT", LINK, json={**BODY, **changes})
        assert refused(put) == (422, code)
    assert fake(people).calls == []

    linked(people)
    fake(people).calls.clear()
    # The settings alone: Discord is not asked again, and the address stays.
    put = people.call(OWNER, "PUT", LINK, json={"mode": "evening", "locale": "en"})
    assert put.status_code == 200, put.text
    assert (put.json()["link"]["mode"], put.json()["link"]["locale"]) == ("evening", "en")
    put = people.call(OWNER, "PUT", LINK, json={"mode": "weekly", "locale": "en"})
    assert refused(put) == (422, "mode_invalid")
    assert fake(people).calls == []
    row = people.db.execute("SELECT webhook_sealed FROM team_discord").fetchone()
    assert row is not None
    assert discord.open_sealed(KEY, row[0], team_uuid(people)).address == ADDRESS


def test_a_malformed_body_is_refused_without_quoting_the_address(people: People) -> None:
    make_team(people)
    bodies: list[Any] = [
        {"webhook_url": ADDRESS, "mode": "match"},
        {"webhook_url": ADDRESS, "mode": "match", "locale": ["fr"]},
        {"webhook_url": [ADDRESS], "mode": "match", "locale": "fr"},
        {"webhook_url": ADDRESS + "x" * 400, "mode": "match", "locale": "fr"},
        ADDRESS,
        [BODY],
    ]
    for body in bodies:
        put = people.call(OWNER, "PUT", LINK, json=body)
        assert put.status_code == 422, put.text
        assert put.json()["detail"] in ("webhook_invalid", "mode_invalid", "locale_invalid")
        assert TOKEN not in put.text
    broken = people.call(
        OWNER,
        "PUT",
        LINK,
        content=('{"webhook_url": "' + ADDRESS + '", ').encode(),
        headers={"Content-Type": "application/json"},
    )
    assert broken.status_code == 422
    assert TOKEN not in broken.text
    assert fake(people).calls == []
    assert count(people, "team_discord") == 0


def test_discords_answer_decides_the_link(people: People) -> None:
    make_team(people)
    fake(people).replies = [Reply(404, b'{"code": 10015}')]
    assert refused(people.call(OWNER, "PUT", LINK, json=BODY)) == (409, "webhook_not_found")
    fake(people).replies = [Reply(503, b"")]
    assert refused(people.call(OWNER, "PUT", LINK, json=BODY)) == (502, "discord_unreachable")
    fake(people).replies = [TimeoutError(f"timed out on {ADDRESS}")]
    late = people.call(OWNER, "PUT", LINK, json=BODY)
    assert refused(late) == (502, "discord_unreachable")
    assert TOKEN not in late.text
    fake(people).replies = [Reply(429, b'{"retry_after": 3}')]
    assert refused(people.call(OWNER, "PUT", LINK, json=BODY)) == (502, "discord_unreachable")
    assert count(people, "team_discord") == 0


def test_the_test_message_mentions_nobody_and_is_kept_to_be_deleted(people: People) -> None:
    make_team(people)
    assert refused(people.call(OWNER, "POST", f"{LINK}/test")) == (409, "not_linked")
    people.db.execute("UPDATE workspace SET name = '@everyone **x**' WHERE kind = 'team'")
    linked(people)
    fake(people).calls.clear()
    assert people.call(OWNER, "POST", f"{LINK}/test").status_code == 204
    ((method, path, body),) = fake(people).calls
    assert (method, path) == ("POST", f"/api/webhooks/{ID}/{TOKEN}?wait=true")
    assert body is not None
    payload = json.loads(body)
    assert payload["allowed_mentions"] == {"parse": []}
    (embed,) = payload["embeds"]
    assert embed["title"] == "Message d'essai"
    assert "@everyone" not in embed["description"]
    assert "**" not in embed["description"]
    assert people.db.execute(
        "SELECT webhook_id, message_id, match_ids FROM team_discord_message"
    ).fetchall() == [(ID, "42", [])]


def test_a_test_on_a_webhook_that_is_gone_says_so_on_the_link(people: People) -> None:
    make_team(people)
    linked(people)
    # A refusal that is not Discord's own (a blocked address) says nothing of the webhook.
    fake(people).replies = [Reply(403, b"<html>Access denied</html>")]
    assert refused(people.call(OWNER, "POST", f"{LINK}/test")) == (502, "discord_unreachable")
    assert people.call(OWNER, "GET", LINK).json()["link"]["last_error"] is None
    fake(people).replies = [Reply(401, b'{"message": "Invalid Webhook Token", "code": 50027}')]
    assert refused(people.call(OWNER, "POST", f"{LINK}/test")) == (409, "webhook_not_found")
    assert people.call(OWNER, "GET", LINK).json()["link"]["last_error"] == "webhook_gone"
    assert count(people, "team_discord_message") == 0
    # A new address repairs the link.
    fake(people).replies = [Reply(200, b"{}")]
    assert linked(people)["link"]["last_error"] is None


def test_a_webhook_discord_refuses_for_good_is_unusable(people: People) -> None:
    make_team(people)
    forum = Reply(400, b'{"message": "thread_name or thread_id", "code": 220001}')
    fake(people).replies = [forum]
    assert refused(people.call(OWNER, "PUT", LINK, json=BODY)) == (409, "webhook_unusable")
    assert count(people, "team_discord") == 0
    # The check passes (Discord knows the webhook), the message does not.
    fake(people).replies = [Reply(200, b"{}"), forum]
    linked(people)
    assert refused(people.call(OWNER, "POST", f"{LINK}/test")) == (409, "webhook_unusable")
    assert people.call(OWNER, "GET", LINK).json()["link"]["last_error"] == "webhook_unusable"
    assert count(people, "team_discord_message") == 0
    # A test that passes says the webhook works again.
    fake(people).replies = [Reply(200, b'{"id": "42"}')]
    assert people.call(OWNER, "POST", f"{LINK}/test").status_code == 204
    assert people.call(OWNER, "GET", LINK).json()["link"]["last_error"] is None


def test_a_test_message_sent_while_the_link_goes_is_left_to_delete(people: People) -> None:
    make_team(people)
    linked(people)
    team = team_uuid(people)
    people.db.execute("TRUNCATE job")

    def removed_meanwhile(method: str, path: str, body: bytes | None) -> Reply:
        # Another manager removes the link while Discord answers.
        people.db.execute("SELECT team_discord_detach(%s)", (team,))
        return Reply(200, b'{"id": "77"}')

    people.client.app.state.discord = removed_meanwhile  # type: ignore[attr-defined]
    assert people.call(OWNER, "POST", f"{LINK}/test").status_code == 204
    assert count(people, "team_discord") == 0
    removal = people.db.execute(
        "SELECT id, workspace_id, webhook_sealed, message_ids FROM team_discord_removal"
    ).fetchone()
    assert removal is not None
    assert (removal[1], removal[3]) == (team, ["77"])
    assert discord.open_sealed(KEY, removal[2], team).address == ADDRESS
    assert people.db.execute(
        "SELECT payload FROM job WHERE kind = 'discord_remove' AND status = 'queued'"
    ).fetchall() == [({"removal_id": removal[0]},)]


def test_the_calls_to_discord_are_capped_per_team(people: People) -> None:
    make_team(people)
    linked(people)
    for _ in range(9):
        assert people.call(OWNER, "POST", f"{LINK}/test").status_code == 204
    assert refused(people.call(OWNER, "POST", f"{LINK}/test")) == (429, "rate_limited")
    assert refused(people.call(OWNER, "PUT", LINK, json=BODY)) == (429, "rate_limited")
    assert len(fake(people).calls) == 10
    # The settings alone call nobody: they stay open.
    put = people.call(OWNER, "PUT", LINK, json={"mode": "evening", "locale": "fr"})
    assert put.status_code == 200, put.text
    people.db.execute("UPDATE team_discord_call SET called_at = now() - interval '61 minutes'")
    assert people.call(OWNER, "POST", f"{LINK}/test").status_code == 204


def test_removing_the_link_leaves_the_worker_its_messages_to_delete(people: People) -> None:
    make_team(people)
    linked(people)
    assert people.call(OWNER, "POST", f"{LINK}/test").status_code == 204
    people.db.execute("TRUNCATE job")
    assert people.call(OWNER, "DELETE", LINK).status_code == 204
    assert people.call(OWNER, "GET", LINK).json()["link"] is None
    assert count(people, "team_discord") == 0
    assert count(people, "team_discord_message") == 0
    removal = people.db.execute(
        "SELECT id, workspace_id, webhook_sealed, message_ids FROM team_discord_removal"
    ).fetchone()
    assert removal is not None
    assert removal[3] == ["42"]
    assert discord.open_sealed(KEY, removal[2], removal[1]).address == ADDRESS
    assert people.db.execute(
        "SELECT payload FROM job WHERE kind = 'discord_remove' AND status = 'queued'"
    ).fetchall() == [({"removal_id": removal[0]},)]
    assert refused(people.call(OWNER, "DELETE", LINK)) == (409, "not_linked")

    # A link without a message leaves nothing behind.
    linked(people)
    people.db.execute("TRUNCATE job, team_discord_removal")
    assert people.call(OWNER, "DELETE", LINK).status_code == 204
    assert count(people, "team_discord_removal") == 0
    assert count(people, "job") == 0


def test_an_address_the_key_no_longer_opens_is_asked_again(people: People) -> None:
    make_team(people)
    linked(people)
    row = people.db.execute("SELECT webhook_sealed FROM team_discord").fetchone()
    assert row is not None
    webhook = discord.parse(ADDRESS)
    people.db.execute(
        "UPDATE team_discord SET webhook_sealed = %s",
        (discord.seal(bytes(32), webhook, team_uuid(people)),),
    )
    calls = len(fake(people).calls)
    assert refused(people.call(OWNER, "POST", f"{LINK}/test")) == (409, "webhook_not_found")
    assert len(fake(people).calls) == calls
    assert people.call(OWNER, "GET", LINK).json()["link"]["last_error"] == "webhook_gone"

    # The former key back: a test message is enough.
    people.db.execute("UPDATE team_discord SET webhook_sealed = %s", (row[0],))
    assert people.call(OWNER, "POST", f"{LINK}/test").status_code == 204
    assert people.call(OWNER, "GET", LINK).json()["link"]["last_error"] is None

    # Another key for good: the same address, given again.
    people.db.execute(
        "UPDATE team_discord SET webhook_sealed = %s, last_error = 'webhook_gone', "
        "last_error_at = now()",
        (discord.seal(bytes(32), webhook, team_uuid(people)),),
    )
    assert linked(people)["link"]["last_error"] is None
    assert people.call(OWNER, "POST", f"{LINK}/test").status_code == 204


def test_a_new_address_starts_a_new_link(people: People) -> None:
    make_team(people)
    linked(people)
    assert people.call(OWNER, "POST", f"{LINK}/test").status_code == 204
    people.db.execute(
        "UPDATE team_discord SET linked_at = now() - interval '2 days', "
        "last_error = 'webhook_gone', last_error_at = now()"
    )
    other = f"https://discord.com/api/webhooks/223456789012345678/{TOKEN}"
    body = linked(people, webhook_url=other, mode="evening")
    assert body["link"]["last_error"] is None
    row = people.db.execute(
        "SELECT webhook_id, mode, linked_at > now() - interval '1 minute' FROM team_discord"
    ).fetchone()
    assert row == ("223456789012345678", "evening", True)
    # The former webhook's messages are left to the worker to delete, with its address.
    assert count(people, "team_discord_message") == 0
    removal = people.db.execute(
        "SELECT workspace_id, webhook_sealed, message_ids FROM team_discord_removal"
    ).fetchone()
    assert removal is not None
    assert removal[2] == ["42"]
    assert discord.open_sealed(KEY, removal[1], removal[0]).address == ADDRESS
    # The same webhook given again keeps its messages.
    assert people.call(OWNER, "POST", f"{LINK}/test").status_code == 204
    linked(people, webhook_url=other)
    assert count(people, "team_discord_message") == 1
    assert count(people, "team_discord_removal") == 1


def test_a_role_gets_discord_manage_only_with_matches_read(people: People) -> None:
    team = make_team(people)
    made = people.call(
        OWNER,
        "POST",
        "/teams/team-one/roles",
        json={"name": "poster", "permissions": ["discord.manage"]},
    )
    assert refused(made) == (422, "needs_matches_read")
    made = people.call(
        OWNER,
        "POST",
        "/teams/team-one/roles",
        json={"name": "poster", "permissions": ["matches.read", "discord.manage"]},
    )
    assert made.status_code in (200, 201), made.text
    join(people, MEMBER, people.call(OWNER, "GET", "/teams/team-one").json(), "poster")
    assert people.call(MEMBER, "GET", LINK).json()["can_manage"] is True
    assert people.call(MEMBER, "PUT", LINK, json=BODY).status_code == 200
    assert team["slug"] == "team-one"


@pytest.fixture
def keyless(tmp_path: Path, db: Any) -> Iterator[TestClient]:
    yield from app_client(tmp_path, None)


def test_without_a_secret_key_the_feature_is_off(db: Any, keyless: TestClient) -> None:
    found = People(db, keyless)
    for steam_id in (ADMIN, OWNER):
        found.add(steam_id)
    make_team(found)
    assert found.call(OWNER, "GET", LINK).json() == {
        "available": False,
        "can_manage": True,
        "link": None,
    }
    assert refused(found.call(OWNER, "PUT", LINK, json=BODY)) == (503, "discord_unavailable")
    assert refused(found.call(OWNER, "POST", f"{LINK}/test")) == (503, "discord_unavailable")
    assert fake(found).calls == []
