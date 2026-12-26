# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The report that comes to the player (migration 0033): their switches, their devices for the
app notifications (Web Push), and the link of their Discord account for the bot's direct
messages. The worker sends (`untraded_worker.notify`); nothing is sent unless the player turned
the channel on.

- `GET /me/notifications`: each channel's state, and the VAPID public key the browser subscribes
  with;
- `PUT /me/notifications` `{"push": bool, "discord": bool, "locale": "fr" | "en"}`: the
  switches and the language of the messages (each field optional: absent, kept);
- `POST /me/notifications/push`: a browser's `PushSubscription` (its `toJSON()`); `DELETE
  /me/notifications/push/{id}`: a device goes;
- `GET /me/notifications/discord/link`: to Discord, which asks the player to share their
  account's id (`identify` only); back on `/me/notifications/discord/callback`, then on the
  site's settings (`?discord=linked`, `denied`, `expired`, `unavailable` or `error`);
  `DELETE /me/notifications/discord`: the link goes;
- `POST /me/notifications/test` `{"channel": "push" | "discord"}`: a test message on a channel that
  is on; `GET /me/notifications/test/{id}`: how it went. The worker sends it, as it alone holds the
  keys: it answers within `TEST_SECONDS`, or the test has expired.

The OAuth2 `state` is signed, expires after `STATE_SECONDS`, names the account that started the
link and holds a nonce kept in a cookie of the browser that started it: the callback refuses it
for any other signed-in account or browser, so nobody can link their Discord account to someone
else's, even with a state seen in a log. The token Discord gives is used once to read the id,
revoked, and never stored or logged (the one-use `code` is in the callback's address, which an
access log may keep, as for Steam's sign-in). Without the VAPID public key, or without the
Discord application, that channel is off: `available` is false and turning it on is refused.
"""

# No `from __future__ import annotations`: FastAPI reads the dependencies from the annotations.

import datetime as dt
import hashlib
import hmac
import logging
import secrets
import time
import uuid
from typing import Annotated, Any, Literal

import psycopg
from fastapi import APIRouter, Header, HTTPException, Request, status
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, ConfigDict, Field

from untraded_api.deps import ConnDep, DatabaseDep, SettingsDep, UserDep, is_demo, refusals
from untraded_api.settings import Settings
from untraded_store import discord, discord_user, webpush

log = logging.getLogger("untraded.api")

router = APIRouter(prefix="/me", tags=["notifications"])

MAX_DEVICES = 10
"""Devices kept per player: past it, the oldest go."""
STATE_SECONDS = 10 * 60
"""How long the player has at Discord to accept the link."""
TESTS_PER_HOUR = 3
"""Test messages a player may ask for in an hour, both channels together."""
TEST_SECONDS = 120
"""How long a test may wait for the worker, busy with a match perhaps: the player is watching."""
_RANDOM_KEY = secrets.token_bytes(32)
"""Signs the `state` without UNTRADED_SECRET_KEY: a link started before a restart then fails."""


class Device(BaseModel):
    id: uuid.UUID
    label: str
    """The browser and its system ("Firefox · Windows"); empty when neither is known."""
    created_at: dt.datetime
    last_ok_at: dt.datetime | None
    """When a notification last reached its push service."""


class PushState(BaseModel):
    available: bool
    """Whether this instance sends app notifications (it has the VAPID keys)."""
    enabled: bool
    public_key: str | None
    """`applicationServerKey` for `PushManager.subscribe`; null when not available."""
    devices: list[Device]


class DiscordState(BaseModel):
    available: bool
    """Whether this instance links Discord accounts (it has the Discord application)."""
    enabled: bool
    linked: bool
    linked_at: dt.datetime | None
    unreachable: bool
    """The bot could not write to the linked account: the player must share a server with it
    (`server_url`) and accept direct messages from its members."""
    server_url: str | None
    """`UNTRADED_DISCORD_URL`: the instance's Discord server."""


class Notifications(BaseModel):
    locale: Literal["fr", "en"]
    push: PushState
    discord: DiscordState


class NotificationsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    push: bool | None = None
    discord: bool | None = None
    locale: Literal["fr", "en"] | None = None


class SubscriptionKeys(BaseModel):
    p256dh: str = Field(max_length=128)
    auth: str = Field(max_length=64)


class SubscriptionIn(BaseModel):
    """What `PushSubscription.toJSON()` gives."""

    endpoint: str = Field(max_length=webpush.MAX_ENDPOINT)
    keys: SubscriptionKeys
    expirationTime: float | None = None  # noqa: N815 (the browser's own name)


class Created(BaseModel):
    id: uuid.UUID


class TestIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    channel: Literal["push", "discord"]


class TestState(BaseModel):
    outcome: Literal["sent", "no_device", "unreachable", "unavailable", "failed", "expired"] | None
    """Null while the worker has not answered. `sent`: the push service or Discord took it;
    `no_device`: every device was gone; `unreachable`: Discord refused the direct message;
    `unavailable`: the worker has no key for this channel; `expired`: it did not answer in time
    (a message it was sending just then may still arrive)."""


def _refuse(code: str, code_status: int = status.HTTP_409_CONFLICT) -> HTTPException:
    return HTTPException(code_status, code)


def _stored(conn: psycopg.Connection[Any], user: uuid.UUID) -> tuple[Any, ...]:
    row = conn.execute(
        "SELECT push, discord, locale, discord_user_id, discord_linked_at, discord_unreachable "
        "FROM notification_setting WHERE user_id = %s",
        (user,),
    ).fetchone()
    return tuple(row) if row else (False, False, "en", None, None, False)


@router.get("/notifications")
def notifications(conn: ConnDep, user: UserDep, settings: SettingsDep) -> Notifications:
    """The player's channels, and what this instance offers."""
    push, on_discord, locale, discord_id, linked_at, unreachable = _stored(conn, user)
    devices = conn.execute(
        "SELECT id, label, created_at, last_ok_at FROM push_subscription WHERE user_id = %s "
        "ORDER BY created_at DESC, id",
        (user,),
    ).fetchall()
    push_available = settings.vapid_public_key is not None
    discord_available = settings.discord_oauth is not None
    return Notifications(
        locale=locale,
        push=PushState(
            available=push_available,
            enabled=push and push_available,
            public_key=settings.vapid_public_key,
            devices=[
                Device(id=d[0], label=d[1], created_at=d[2], last_ok_at=d[3]) for d in devices
            ],
        ),
        discord=DiscordState(
            available=discord_available,
            enabled=on_discord and discord_available,
            linked=discord_id is not None,
            linked_at=linked_at,
            unreachable=unreachable,
            server_url=settings.discord_url,
        ),
    )


@router.put("/notifications", status_code=status.HTTP_204_NO_CONTENT)
def set_notifications(
    body: NotificationsIn, conn: ConnDep, user: UserDep, settings: SettingsDep
) -> None:
    """The switches and the language. Turning a channel on is refused (409) when this instance
    does not offer it (`push_unavailable`, `discord_unavailable`), and Discord before the player
    linked their account (`discord_not_linked`). Turning one off always passes."""
    push, on_discord, locale, discord_id, _, _ = _stored(conn, user)
    if body.push and settings.vapid_public_key is None:
        raise _refuse("push_unavailable")
    if body.discord and settings.discord_oauth is None:
        raise _refuse("discord_unavailable")
    if body.discord and discord_id is None:
        raise _refuse("discord_not_linked")
    conn.execute(
        """
        INSERT INTO notification_setting (user_id, push, discord, locale) VALUES (%s, %s, %s, %s)
        ON CONFLICT (user_id) DO UPDATE
        SET push = excluded.push, discord = excluded.discord, locale = excluded.locale,
            updated_at = now()
        """,
        (
            user,
            push if body.push is None else body.push,
            on_discord if body.discord is None else body.discord,
            body.locale or locale,
        ),
    )


@router.post("/notifications/push", status_code=status.HTTP_201_CREATED)
def add_device(
    body: SubscriptionIn,
    conn: ConnDep,
    user: UserDep,
    settings: SettingsDep,
    user_agent: Annotated[str | None, Header()] = None,
) -> Created:
    """Keeps a browser's subscription (or renews it), taken from any other account that had the
    same browser. 409 `push_unavailable` without the VAPID keys; 422 `endpoint_invalid`,
    `push_service_unknown` (not a browser's push service) or `keys_invalid`."""
    if settings.vapid_public_key is None:
        raise _refuse("push_unavailable")
    try:
        webpush.check_endpoint(body.endpoint)
        webpush.check_keys(body.keys.p256dh, body.keys.auth)
    except webpush.InvalidSubscriptionError as error:
        raise _refuse(error.reason, status.HTTP_422_UNPROCESSABLE_CONTENT) from None
    row = conn.execute(
        "SELECT save_push_subscription(%s, %s, %s, %s, %s)",
        (
            body.endpoint,
            body.keys.p256dh.rstrip("="),
            body.keys.auth.rstrip("="),
            webpush.label(user_agent),
            MAX_DEVICES,
        ),
    ).fetchone()
    assert row is not None
    return Created(id=row[0])


@router.delete("/notifications/push/{device}", status_code=status.HTTP_204_NO_CONTENT)
def remove_device(device: uuid.UUID, conn: ConnDep, user: UserDep) -> None:
    """A device of the player goes (404 `device_not_found`)."""
    gone = conn.execute(
        "DELETE FROM push_subscription WHERE id = %s AND user_id = %s", (device, user)
    ).rowcount
    if not gone:
        raise _refuse("device_not_found", status.HTTP_404_NOT_FOUND)


@router.post("/notifications/test", status_code=status.HTTP_202_ACCEPTED)
def ask_test(body: TestIn, conn: ConnDep, user: UserDep, settings: SettingsDep) -> Created:
    """Asks the worker for a test message on a channel. 409 `push_unavailable` or
    `discord_unavailable` (this instance does not offer it), `channel_off`, or `test_waiting`
    (another one has not been answered yet); 429 `rate_limited`."""
    offered = settings.vapid_public_key if body.channel == "push" else settings.discord_oauth
    if offered is None:
        raise _refuse(f"{body.channel}_unavailable")
    with refusals():
        row = conn.execute(
            "SELECT ask_notification_test(%s, %s, %s)",
            (body.channel, TESTS_PER_HOUR, TEST_SECONDS),
        ).fetchone()
    assert row is not None
    return Created(id=row[0])


@router.get("/notifications/test/{test}")
def test_state(test: uuid.UUID, conn: ConnDep, user: UserDep) -> TestState:
    """How a test message of the player went (404 `test_not_found`)."""
    row = conn.execute(
        "SELECT coalesce(outcome, CASE WHEN expires_at <= now() THEN 'expired' END) "
        "FROM notification_test WHERE id = %s AND user_id = %s",
        (test, user),
    ).fetchone()
    if row is None:
        raise _refuse("test_not_found", status.HTTP_404_NOT_FOUND)
    return TestState(outcome=row[0])


# ===========================================================================================
# Discord
# ===========================================================================================


def _state_key(settings: Settings) -> bytes:
    if settings.secret_key is None:
        return _RANDOM_KEY
    return hmac.new(settings.secret_key, b"untraded discord link state", hashlib.sha256).digest()


LINK_COOKIE = "untraded_discord_link"


def link_cookie(settings: Settings) -> str:
    """Over https, `__Host-`: only this exact host sets it (no cookie tossing)."""
    return f"__Host-{LINK_COOKIE}" if settings.cookie_secure else LINK_COOKIE


def link_state(
    settings: Settings, user: uuid.UUID, locale: str, nonce: str, now: float | None = None
) -> str:
    """The OAuth2 `state` of a link started by `user` in the browser holding `nonce` (in the
    link cookie): the account, the language of the messages, an expiry and the nonce, signed."""
    expires = int((now if now is not None else time.time()) + STATE_SECONDS)
    payload = f"{user.hex}.{locale}.{expires}.{nonce}"
    signature = hmac.new(_state_key(settings), payload.encode(), hashlib.sha256).hexdigest()
    return f"{payload}.{signature}"


def read_state(
    settings: Settings,
    state: str | None,
    user: uuid.UUID,
    cookie: str | None,
    now: float | None = None,
) -> str | None:
    """The language of a `state` this server signed for `user`, started in this browser (its
    nonce is the link cookie's), and not expired; None otherwise. A state seen elsewhere (a log,
    a shared screen) is worth nothing in another browser."""
    if not state or not cookie or len(state) > 200 or not state.isascii():
        return None
    if state.count(".") != 4:
        return None
    owner, locale, expires, nonce, signature = state.split(".")
    payload = f"{owner}.{locale}.{expires}.{nonce}"
    expected = hmac.new(_state_key(settings), payload.encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(signature.encode(), expected.encode()) or not expires.isdigit():
        return None
    if not cookie.isascii() or not hmac.compare_digest(nonce.encode(), cookie.encode()):
        return None
    if int(expires) < (now if now is not None else time.time()) or owner != user.hex:
        return None
    return locale if locale in ("fr", "en") else None


def redirect_uri(settings: Settings) -> str:
    """Where Discord sends the player back: to register in the Discord application."""
    return f"{settings.public_url}/me/notifications/discord/callback"


def _back(settings: Settings, outcome: str) -> RedirectResponse:
    response = RedirectResponse(
        f"{settings.web_url}/settings?discord={outcome}", status.HTTP_303_SEE_OTHER
    )
    response.delete_cookie(
        link_cookie(settings), path="/", secure=settings.cookie_secure, httponly=True
    )
    return response


@router.get("/notifications/discord/link")
def link_discord(
    db: DatabaseDep, user: UserDep, settings: SettingsDep, locale: str = "en"
) -> RedirectResponse:
    """Sends the player to Discord to accept the link (`identify` only), with a cookie that
    binds the link to this browser. `locale`: the language of the messages once linked. Back on
    the settings with `?discord=unavailable` when this instance has no Discord application, or
    for the demo account."""
    if settings.discord_oauth is None or is_demo(db, settings, user):
        return _back(settings, "unavailable")
    nonce = secrets.token_urlsafe(16)
    state = link_state(settings, user, locale if locale in ("fr", "en") else "en", nonce)
    response = RedirectResponse(
        settings.discord_oauth.authorize_url(redirect_uri(settings), state),
        status.HTTP_303_SEE_OTHER,
    )
    response.set_cookie(
        link_cookie(settings),
        nonce,
        max_age=STATE_SECONDS,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",  # sent back on Discord's redirect, a top-level navigation
        path="/",
    )
    return response


@router.get("/notifications/discord/callback")
def discord_callback(
    request: Request,
    db: DatabaseDep,
    user: UserDep,
    settings: SettingsDep,
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
) -> RedirectResponse:
    """Back from Discord: reads the account's id, keeps it, and turns the channel on. The link
    cookie goes whatever happens: a state serves once."""
    app = settings.discord_oauth
    if app is None or is_demo(db, settings, user):
        return _back(settings, "unavailable")
    locale = read_state(settings, state, user, request.cookies.get(link_cookie(settings)))
    if locale is None:
        return _back(settings, "expired")
    if error is not None or not code:
        return _back(settings, "denied")
    transport: discord_user.Transport = request.app.state.discord_user
    try:
        token = discord_user.exchange(app, code, redirect_uri(settings), transport)
        try:
            account = discord_user.user_id(token, transport)
        finally:
            discord_user.revoke(app, token, transport)
    except discord.DiscordError as failure:
        log.warning("a Discord link failed (%s)", failure)
        return _back(settings, "error")
    with db.transaction(user) as conn:
        conn.execute(
            """
            INSERT INTO notification_setting
                (user_id, discord, locale, discord_user_id, discord_linked_at)
            VALUES (%(user)s, true, %(locale)s, %(account)s, now())
            ON CONFLICT (user_id) DO UPDATE
            SET discord = true, discord_user_id = excluded.discord_user_id,
                discord_linked_at = now(), discord_unreachable = false,
                locale = excluded.locale, updated_at = now()
            """,
            {"user": user, "locale": locale, "account": account},
        )
    return _back(settings, "linked")


@router.delete("/notifications/discord", status_code=status.HTTP_204_NO_CONTENT)
def unlink_discord(conn: ConnDep, user: UserDep) -> None:
    """The link goes: the Discord id is erased and the channel turned off."""
    conn.execute(
        "UPDATE notification_setting SET discord = false, discord_user_id = NULL, "
        "discord_linked_at = NULL, discord_unreachable = false, updated_at = now() "
        "WHERE user_id = %s",
        (user,),
    )
