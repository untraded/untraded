# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A team's Discord webhook: the one address Untraded calls for it, and the three calls it makes
(check it exists, publish a message, delete a message). Shared by the API, which links and tests
a webhook, and the worker, which publishes the reports and deletes them when the link goes.

The webhook's address is a secret: whoever has it writes in the channel. So:
- an address is accepted only in the exact form Discord gives
  (`https://discord.com/api/webhooks/<id>/<token>`, also `discordapp.com`, `ptb.` and
  `canary.`), and kept as its id and token only (`Webhook`);
- every call goes to `discord.com` over HTTPS, a constant of this module: no part of what a
  member typed chooses the host, and a redirect is never followed (`http.client` follows none;
  a 3xx is a failure);
- nothing here writes the token or the address anywhere: `Webhook` hides the token from `repr`,
  and the errors carry a status or the name of an exception, never a path;
- it is stored sealed (`seal`, `open_sealed`: AES-256-GCM with UNTRADED_SECRET_KEY, bound to the
  team), and read again through `parse` when opened.

A message never mentions anyone: `post` sets `allowed_mentions` to nothing itself, whatever the
caller built, and free text (a team's name) goes through `escape`.

The calls are synchronous, with a short timeout. `http.client` ignores the proxy variables of
the environment: an instance behind a mandatory HTTP proxy cannot use this feature.
"""

from __future__ import annotations

import http.client
import json
import re
import ssl
import uuid
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

from untraded_store import secrets_box

HOST = "discord.com"
"""The only host ever called."""
TIMEOUT_S = 5.0
"""For the connection, then for each read or write on it."""
MAX_ANSWER = 1 << 16
"""Bytes read of an answer, at most (a message's JSON is a few kB)."""
USER_AGENT = "Untraded (https://github.com/untraded/untraded, 1)"
"""Discord asks every client for one of this form; it names the software, not the instance."""

ADDRESS = re.compile(
    r"https://(?:(?:ptb|canary)\.)?discord(?:app)?\.com/api(?:/v[0-9]{1,2})?/webhooks/"
    r"(?P<id>[0-9]{15,22})/(?P<token>[A-Za-z0-9_-]{20,200})/?",
    re.ASCII,
)
"""A webhook's address as Discord gives it, whole (`fullmatch`): no query, no fragment, no user,
no port, no other host. The id is a snowflake, the token base64url."""
MESSAGE_ID = re.compile(r"[0-9]{1,24}", re.ASCII)
GONE = frozenset({401, 403, 404})
"""Discord's answers for a webhook that no longer exists, or whose token changed."""
UNKNOWN_MESSAGE = 10008
"""Discord's error code for a message that does not exist (any more), in a 404."""
RETRY_MIN_S = 1.0
RETRY_MAX_S = 3600.0


class InvalidWebhookError(ValueError):
    """Not a Discord webhook address. Never carries what was given."""

    def __init__(self) -> None:
        super().__init__("not a Discord webhook address")


class SealedError(ValueError):
    """The stored address cannot be opened: another key, or a row that is not the team's."""

    def __init__(self) -> None:
        super().__init__("the stored webhook cannot be opened")


class DiscordError(Exception):
    """A call to Discord failed. The message never holds the webhook's address."""


class WebhookGoneError(DiscordError):
    """Discord no longer knows the webhook (deleted, or its token changed)."""

    def __init__(self, status: int) -> None:
        super().__init__(f"webhook gone (HTTP {status})")
        self.status = status


class RateLimitedError(DiscordError):
    """Discord asks to wait `retry_after` seconds."""

    def __init__(self, retry_after: float) -> None:
        super().__init__(f"rate limited for {retry_after:.0f} s")
        self.retry_after = retry_after


class UnreachableError(DiscordError):
    """No usable answer: the network, a timeout, a 5xx, or an answer we do not understand."""


@dataclass(frozen=True)
class Webhook:
    """A webhook, as the two parts of its address."""

    id: str
    """The numeric part: not a secret (Discord shows it to the channel's members)."""
    token: str = field(repr=False)

    @property
    def path(self) -> str:
        return f"/api/webhooks/{self.id}/{self.token}"

    @property
    def address(self) -> str:
        """The one form kept: what `seal` stores."""
        return f"https://{HOST}{self.path}"


def parse(address: str) -> Webhook:
    """The webhook of an address a member pasted, or `InvalidWebhookError`."""
    found = ADDRESS.fullmatch(address.strip())
    if found is None:
        raise InvalidWebhookError
    return Webhook(id=found["id"], token=found["token"])


def seal(key: bytes, webhook: Webhook, team: uuid.UUID) -> bytes:
    """The address as the database keeps it, bound to the team."""
    return secrets_box.encrypt(key, webhook.address, str(team))


def open_sealed(key: bytes, sealed: bytes, team: uuid.UUID) -> Webhook:
    """The team's webhook from what the database keeps, checked again as an address."""
    try:
        return parse(secrets_box.decrypt(key, bytes(sealed), str(team)))
    except Exception:  # a wrong key, a copied row, a damaged value: none says more
        raise SealedError from None


@dataclass(frozen=True)
class Reply:
    status: int
    body: bytes
    retry_after: str | None = None
    """The `Retry-After` header."""


Transport = Callable[[str, str, bytes | None], Reply]
"""Sends one request (method, path on `HOST`, JSON body) and returns the answer; tests replace
it, so that no test ever calls Discord."""


def https(method: str, path: str, body: bytes | None) -> Reply:
    """One HTTPS request to `HOST`, certificate checked, no redirect followed."""
    connection = http.client.HTTPSConnection(
        HOST, 443, timeout=TIMEOUT_S, context=ssl.create_default_context()
    )
    try:
        headers = {"User-Agent": USER_AGENT, "Accept": "application/json"}
        if body is not None:
            headers["Content-Type"] = "application/json"
        connection.request(method, path, body=body, headers=headers)
        answer = connection.getresponse()
        return Reply(answer.status, answer.read(MAX_ANSWER), answer.getheader("Retry-After"))
    finally:
        connection.close()


def _json(body: bytes) -> dict[str, Any]:
    try:
        found = json.loads(body)
    except ValueError:
        return {}
    return found if isinstance(found, dict) else {}


def _retry_after(reply: Reply) -> float:
    """Seconds to wait after a 429: Discord's JSON `retry_after`, else the header, bounded."""
    for value in (_json(reply.body).get("retry_after"), reply.retry_after):
        try:
            seconds = float(value)  # type: ignore[arg-type]
        except (TypeError, ValueError):
            continue
        if seconds == seconds:  # not NaN
            return min(max(seconds, RETRY_MIN_S), RETRY_MAX_S)
    return 60.0


def _call(transport: Transport, method: str, path: str, body: bytes | None = None) -> Reply:
    """The answer, or `RateLimitedError` (429) or `UnreachableError` (no answer). The caller
    reads the other statuses."""
    try:
        reply = transport(method, path, body)
    except (OSError, http.client.HTTPException) as error:
        # The name only: an exception's text may quote the request.
        raise UnreachableError(type(error).__name__) from None
    if reply.status == 429:
        raise RateLimitedError(_retry_after(reply))
    return reply


def _settle(reply: Reply) -> Reply:
    if reply.status in GONE:
        raise WebhookGoneError(reply.status)
    if not 200 <= reply.status < 300:
        raise UnreachableError(f"HTTP {reply.status}")
    return reply


def check(webhook: Webhook, transport: Transport = https) -> None:
    """Asks Discord whether the webhook exists: returns, or raises `WebhookGoneError`,
    `RateLimitedError` or `UnreachableError`."""
    _settle(_call(transport, "GET", webhook.path))


def post(webhook: Webhook, payload: Mapping[str, Any], transport: Transport = https) -> str:
    """Publishes a message and returns its id. The message mentions nobody, whatever `payload`
    says."""
    body = json.dumps({**payload, "allowed_mentions": {"parse": []}}).encode("utf-8")
    reply = _settle(_call(transport, "POST", f"{webhook.path}?wait=true", body))
    message = _json(reply.body).get("id")
    if not isinstance(message, str) or MESSAGE_ID.fullmatch(message) is None:
        raise UnreachableError("unexpected answer")
    return message


def delete(webhook: Webhook, message_id: str, transport: Transport = https) -> None:
    """Deletes a message the webhook published. A message already gone is no failure."""
    if MESSAGE_ID.fullmatch(message_id) is None:
        raise ValueError("not a message id")
    reply = _call(transport, "DELETE", f"{webhook.path}/messages/{message_id}")
    if reply.status == 404 and _json(reply.body).get("code") == UNKNOWN_MESSAGE:
        return
    _settle(reply)


ESCAPED = re.compile(r"([\\*_~`|>\[\]()#:<.+-])")
CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]")


def escape(text: str, limit: int = 80) -> str:
    """Free text for a part of a message Discord reads as Markdown (a title, a description, a
    field): one line of at most `limit` characters, with no formatting, list marker, link,
    address, emoji code, mention or invisible character of its own."""
    line = " ".join(CONTROL.sub(" ", text).split())[:limit]
    # A mention needs its `@` followed at once by a name: a zero-width space breaks it,
    # whatever `allowed_mentions` already forbids.
    return ESCAPED.sub(r"\\\1", line).replace("@", "@\u200b")
