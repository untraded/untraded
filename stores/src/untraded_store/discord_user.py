# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A player's own Discord account: the OAuth2 link that tells us who they are (API), and the
direct message the instance's bot sends them (worker).

The link asks Discord for the `identify` scope only: Discord shows the player what is asked, the
API exchanges the code for a token, reads the account's id with it, revokes it at once, and
keeps the id only (no token, no name, no e-mail). The direct message is sent by the bot of
`UNTRADED_DISCORD_BOT_TOKEN`: Discord lets a bot write to someone only when they share a server
and that person accepts direct messages from its members (`CannotMessageError` otherwise).

As for a team's webhook (`untraded_store.discord`, whose deadline, answers and errors this module
shares): every call goes to `discord.com` over HTTPS, no redirect is followed, answers are read up
to a bound, and no token is ever in an error, a log or a `repr`.
"""

from __future__ import annotations

import base64
import contextlib
import http.client
import json
import re
import ssl
import time
import urllib.parse
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

from untraded_store import discord
from untraded_store.discord import (
    DEADLINE_S,
    HOST,
    MAX_ANSWER,
    TIMEOUT_S,
    USER_AGENT,
    DiscordError,
    RateLimitedError,
    Reply,
    UnreachableError,
)

API = "/api/v10"
AUTHORIZE = f"https://{HOST}/oauth2/authorize"
SCOPE = "identify"
USER_ID = re.compile(r"[0-9]{15,22}", re.ASCII)
CODE = re.compile(r"[A-Za-z0-9_-]{1,200}", re.ASCII)
CANNOT_MESSAGE = frozenset({50007, 10013, 50278})
"""Discord's codes for a user the bot cannot write to: no server in common or direct messages
closed (50007), an unknown user (10013), a user who blocked it (50278)."""
NOT_A_VERDICT = discord.NOT_A_VERDICT


class CannotMessageError(DiscordError):
    """Discord refuses the direct message: the player must share a server with the bot and
    accept direct messages from its members."""

    def __init__(self, code: int) -> None:
        super().__init__(f"cannot message this user (code {code})")
        self.code = code


class RefusedError(DiscordError):
    """Discord refuses the request for good: a wrong bot token or client secret, a code already
    used or expired. Never carries what was sent."""

    def __init__(self, status: int, code: int | None) -> None:
        super().__init__(f"refused (HTTP {status}, code {code})")
        self.status = status
        self.code = code


@dataclass(frozen=True)
class OAuthApp:
    """The instance's Discord application (`UNTRADED_DISCORD_CLIENT_ID`,
    `UNTRADED_DISCORD_CLIENT_SECRET`)."""

    client_id: str
    client_secret: str = field(repr=False)

    def __post_init__(self) -> None:
        if USER_ID.fullmatch(self.client_id) is None:
            raise ValueError("UNTRADED_DISCORD_CLIENT_ID is not a Discord application id")
        if not self.client_secret or any(c.isspace() for c in self.client_secret):
            raise ValueError("UNTRADED_DISCORD_CLIENT_SECRET is not a secret")

    def authorize_url(self, redirect_uri: str, state: str) -> str:
        """Where the player's browser goes to accept the link."""
        query = urllib.parse.urlencode(
            {
                "response_type": "code",
                "client_id": self.client_id,
                "scope": SCOPE,
                "redirect_uri": redirect_uri,
                "state": state,
                "prompt": "consent",
            }
        )
        return f"{AUTHORIZE}?{query}"

    def _basic(self) -> str:
        pair = f"{self.client_id}:{self.client_secret}".encode()
        return f"Basic {base64.b64encode(pair).decode('ascii')}"


Transport = Callable[[str, str, Mapping[str, str], bytes | None], Reply]
"""Sends one request (method, path on `HOST`, headers, body) and returns the answer; tests
replace it, so that no test ever calls Discord."""


def _request(
    method: str, path: str, headers: Mapping[str, str], body: bytes | None, deadline: float
) -> Reply:
    connection = http.client.HTTPSConnection(
        HOST, 443, timeout=TIMEOUT_S, context=ssl.create_default_context()
    )
    try:
        connection.request(
            method,
            path,
            body=body,
            headers={"User-Agent": USER_AGENT, "Accept": "application/json", **headers},
        )
        answer = connection.getresponse()
        received = b""
        while len(received) < MAX_ANSWER:
            if time.monotonic() > deadline:
                raise TimeoutError("deadline")
            chunk = answer.read1(MAX_ANSWER - len(received))
            if not chunk:
                break
            received += chunk
        return Reply(answer.status, received, answer.getheader("Retry-After"))
    finally:
        connection.close()


def https(method: str, path: str, headers: Mapping[str, str], body: bytes | None) -> Reply:
    """One HTTPS request to `HOST`, certificate checked, no redirect followed, over within
    `DEADLINE_S` whatever happens."""
    deadline = time.monotonic() + DEADLINE_S
    return discord.within(DEADLINE_S, lambda: _request(method, path, headers, body, deadline))


def _json(body: bytes) -> dict[str, Any]:
    try:
        found = json.loads(body)
    except ValueError:
        return {}
    return found if isinstance(found, dict) else {}


def _retry_after(reply: Reply) -> float:
    for value in (_json(reply.body).get("retry_after"), reply.retry_after):
        try:
            seconds = float(value)  # type: ignore[arg-type]
        except (TypeError, ValueError):
            continue
        if seconds == seconds:  # not NaN
            return min(max(seconds, discord.RETRY_MIN_S), discord.RETRY_MAX_S)
    return 60.0


def _call(
    transport: Transport,
    method: str,
    path: str,
    headers: Mapping[str, str],
    body: bytes | None = None,
) -> dict[str, Any]:
    """The answer's JSON when Discord accepted the request; else `RateLimitedError`,
    `CannotMessageError`, `RefusedError` (Discord's own refusal, with one of its error codes, or
    an OAuth2 error) or `UnreachableError`."""
    try:
        reply = transport(method, path, headers, body)
    except (OSError, http.client.HTTPException) as error:
        raise UnreachableError(type(error).__name__) from None
    if reply.status == 429:
        raise RateLimitedError(_retry_after(reply))
    if 200 <= reply.status < 300:
        return _json(reply.body)
    found = _json(reply.body)
    code = found.get("code")
    refused = 400 <= reply.status < 500 and reply.status != 408
    if refused and type(code) is int and code not in NOT_A_VERDICT:
        if code in CANNOT_MESSAGE:
            raise CannotMessageError(code)
        raise RefusedError(reply.status, code)
    if refused and isinstance(found.get("error"), str):  # OAuth2's own form: `invalid_grant`...
        raise RefusedError(reply.status, None)
    if reply.status == 401:  # a wrong bot token or secret: Discord answers it with its code 0
        raise RefusedError(reply.status, None)
    raise UnreachableError(f"HTTP {reply.status}")


def exchange(app: OAuthApp, code: str, redirect_uri: str, transport: Transport = https) -> str:
    """The access token for the code Discord sent back."""
    if CODE.fullmatch(code) is None:
        raise RefusedError(400, None)
    body = urllib.parse.urlencode(
        {"grant_type": "authorization_code", "code": code, "redirect_uri": redirect_uri}
    ).encode("ascii")
    found = _call(
        transport,
        "POST",
        f"{API}/oauth2/token",
        {"Authorization": app._basic(), "Content-Type": "application/x-www-form-urlencoded"},
        body,
    )
    token = found.get("access_token")
    if not isinstance(token, str) or not token or SCOPE not in str(found.get("scope", "")).split():
        raise UnreachableError("unexpected answer")
    return token


def user_id(token: str, transport: Transport = https) -> str:
    """The id of the account the token is for."""
    found = _call(transport, "GET", f"{API}/users/@me", {"Authorization": f"Bearer {token}"})
    value = found.get("id")
    if not isinstance(value, str) or USER_ID.fullmatch(value) is None:
        raise UnreachableError("unexpected answer")
    return value


def revoke(app: OAuthApp, token: str, transport: Transport = https) -> None:
    """Revokes the token: we read the id once and keep nothing else. A failure is no error
    for the player (the token expires by itself within a week)."""
    body = urllib.parse.urlencode({"token": token, "token_type_hint": "access_token"})
    with contextlib.suppress(DiscordError):
        _call(
            transport,
            "POST",
            f"{API}/oauth2/token/revoke",
            {"Authorization": app._basic(), "Content-Type": "application/x-www-form-urlencoded"},
            body.encode("ascii"),
        )


def send_dm(
    bot_token: str, user: str, message: Mapping[str, Any], transport: Transport = https
) -> str:
    """Opens the direct conversation with `user` and posts `message` there; returns the
    message's id. It mentions nobody, whatever `message` says."""
    if USER_ID.fullmatch(user) is None:
        raise ValueError("not a Discord user id")
    headers = {"Authorization": f"Bot {bot_token}", "Content-Type": "application/json"}
    channel = _call(
        transport,
        "POST",
        f"{API}/users/@me/channels",
        headers,
        json.dumps({"recipient_id": user}).encode("utf-8"),
    ).get("id")
    if not isinstance(channel, str) or USER_ID.fullmatch(channel) is None:
        raise UnreachableError("unexpected answer")
    body = json.dumps({**message, "allowed_mentions": {"parse": []}}).encode("utf-8")
    sent = _call(transport, "POST", f"{API}/channels/{channel}/messages", headers, body).get("id")
    if not isinstance(sent, str) or discord.MESSAGE_ID.fullmatch(sent) is None:
        raise UnreachableError("unexpected answer")
    return sent
