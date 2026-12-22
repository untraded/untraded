# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A player's Discord account: the OAuth2 link (`identify`) and the bot's direct messages. No
test calls Discord: the transport is replaced."""

from __future__ import annotations

import base64
import json
import urllib.parse
from collections.abc import Mapping

import pytest

from untraded_store import discord, discord_user
from untraded_store.discord import Reply
from untraded_store.discord_user import CannotMessageError, OAuthApp, RefusedError

APP = OAuthApp("123456789012345678", "s3cr3t-value")
PLAYER = "987654321098765432"
CALLBACK = "https://instance.example/api/me/notifications/discord/callback"


class Fake:
    def __init__(self, *replies: Reply) -> None:
        self.replies = list(replies)
        self.calls: list[tuple[str, str, dict[str, str], bytes | None]] = []

    def __call__(
        self, method: str, path: str, headers: Mapping[str, str], body: bytes | None
    ) -> Reply:
        self.calls.append((method, path, dict(headers), body))
        return self.replies.pop(0) if len(self.replies) > 1 else self.replies[0]


def reply(status: int, body: dict[str, object]) -> Reply:
    return Reply(status, json.dumps(body).encode())


def test_the_link_asks_for_the_account_id_only() -> None:
    url = urllib.parse.urlsplit(APP.authorize_url(CALLBACK, "the-state"))
    assert (url.scheme, url.netloc, url.path) == ("https", "discord.com", "/oauth2/authorize")
    query = dict(urllib.parse.parse_qsl(url.query))
    assert query == {
        "response_type": "code",
        "client_id": APP.client_id,
        "scope": "identify",
        "redirect_uri": CALLBACK,
        "state": "the-state",
        "prompt": "consent",
    }
    assert APP.client_secret not in repr(APP)


def test_the_code_gives_the_account_id_and_the_token_is_revoked() -> None:
    fake = Fake(
        reply(200, {"access_token": "tok", "scope": "identify", "token_type": "Bearer"}),
        reply(200, {"id": PLAYER, "username": "someone", "email": None}),
        reply(200, {}),
    )
    token = discord_user.exchange(APP, "the-code", CALLBACK, fake)
    assert discord_user.user_id(token, fake) == PLAYER
    discord_user.revoke(APP, token, fake)
    (m1, p1, h1, b1), (m2, p2, h2, _), (m3, p3, _h3, b3) = fake.calls
    assert (m1, p1) == ("POST", "/api/v10/oauth2/token")
    basic = base64.b64decode(h1["Authorization"].removeprefix("Basic ")).decode()
    assert basic == f"{APP.client_id}:{APP.client_secret}"
    assert dict(urllib.parse.parse_qsl((b1 or b"").decode())) == {
        "grant_type": "authorization_code",
        "code": "the-code",
        "redirect_uri": CALLBACK,
    }
    assert (m2, p2, h2["Authorization"]) == ("GET", "/api/v10/users/@me", "Bearer tok")
    assert (m3, p3) == ("POST", "/api/v10/oauth2/token/revoke")
    assert dict(urllib.parse.parse_qsl((b3 or b"").decode()))["token"] == "tok"


def test_a_token_without_identify_is_not_taken() -> None:
    fake = Fake(reply(200, {"access_token": "tok", "scope": "guilds"}))
    with pytest.raises(discord.UnreachableError):
        discord_user.exchange(APP, "the-code", CALLBACK, fake)


def test_a_used_code_is_refused_without_its_value() -> None:
    fake = Fake(reply(400, {"error": "invalid_grant", "error_description": "Invalid code"}))
    with pytest.raises(RefusedError) as refused:
        discord_user.exchange(APP, "the-code", CALLBACK, fake)
    assert "the-code" not in str(refused.value)
    with pytest.raises(RefusedError):
        discord_user.exchange(APP, "not a code!", CALLBACK, Fake(reply(200, {})))


def test_a_failed_revocation_is_no_error() -> None:
    discord_user.revoke(APP, "tok", Fake(reply(500, {})))


def test_the_bot_opens_the_conversation_then_posts_without_mentions() -> None:
    fake = Fake(reply(200, {"id": "111111111111111111"}), reply(200, {"id": "222"}))
    sent = discord_user.send_dm("bot-token", PLAYER, {"content": "@everyone hi"}, fake)
    assert sent == "222"
    (m1, p1, h1, b1), (m2, p2, h2, b2) = fake.calls
    assert (m1, p1, json.loads(b1 or b"")) == (
        "POST",
        "/api/v10/users/@me/channels",
        {"recipient_id": PLAYER},
    )
    assert h1["Authorization"] == h2["Authorization"] == "Bot bot-token"
    assert (m2, p2) == ("POST", "/api/v10/channels/111111111111111111/messages")
    assert json.loads(b2 or b"")["allowed_mentions"] == {"parse": []}


@pytest.mark.parametrize("code", [50007, 10013, 50278])
def test_a_player_the_bot_cannot_write_to(code: int) -> None:
    fake = Fake(reply(200, {"id": "111111111111111111"}), reply(403, {"code": code}))
    with pytest.raises(CannotMessageError):
        discord_user.send_dm("bot-token", PLAYER, {"content": "x"}, fake)


def test_discords_other_answers() -> None:
    with pytest.raises(discord.RateLimitedError) as limited:
        discord_user.send_dm("t", PLAYER, {}, Fake(reply(429, {"retry_after": 12.5})))
    assert limited.value.retry_after == 12.5
    with pytest.raises(RefusedError):  # a wrong bot token
        discord_user.send_dm(
            "t",
            PLAYER,
            {},
            Fake(
                reply(401, {"code": 0, "message": "x"}),
            ),
        )
    with pytest.raises(discord.UnreachableError):
        discord_user.send_dm("t", PLAYER, {}, Fake(reply(502, {})))
    with pytest.raises(ValueError, match="user id"):
        discord_user.send_dm("t", "../../guilds", {}, Fake(reply(200, {})))


def test_a_network_failure_names_no_token() -> None:
    def down(method: str, path: str, headers: Mapping[str, str], body: bytes | None) -> Reply:
        raise ConnectionResetError(f"{headers.get('Authorization')}")

    with pytest.raises(discord.UnreachableError) as raised:
        discord_user.send_dm("bot-token", PLAYER, {}, down)
    assert "bot-token" not in str(raised.value)


def test_the_application_is_checked_at_start() -> None:
    with pytest.raises(ValueError, match="CLIENT_ID"):
        OAuthApp("not-an-id", "secret")
    with pytest.raises(ValueError, match="CLIENT_SECRET"):
        OAuthApp("123456789012345678", "")
