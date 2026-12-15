# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A team's report in a Discord channel: the link to a webhook of the channel, its settings, a
test message, and its removal (migration 0030, ADR 0012).

A member who reads the team's matches (`matches.read`) sees whether the team is linked and how;
`discord.manage` (the owner, and the coach by default) links, tests and removes. Every write is
a database function that checks the caller and raises a stable code (`deps.refusals`).

The webhook's address is a secret: whoever has it writes in the channel. It comes in once, is
checked (`untraded_store.discord.parse`: Discord's own form, nothing else), sealed with
UNTRADED_SECRET_KEY bound to the team, and never comes out: no route returns it, and nothing
here logs it or puts it in an error. Without the key the feature is off (`available` false, and
the writes answer 503 `discord_unavailable`).

Linking asks Discord whether the webhook exists, and the test publishes a message: both calls
are counted before they are made, in a transaction of their own, and refused past `CALLS_PER_HOUR`
for a team (429 `rate_limited`). No transaction is open while Discord is called.

The worker publishes the reports (`untraded_worker.team_discord`) and, when the link is removed
or the team deleted, deletes the messages it published in Discord.
"""

# No `from __future__ import annotations`: FastAPI reads the dependencies from the annotations.

import datetime as dt
import uuid
from typing import Annotated, Any, Literal

import psycopg
from fastapi import APIRouter, Body, HTTPException, Request, status
from pydantic import BaseModel

from untraded_api.db import Database
from untraded_api.deps import ConnDep, DatabaseDep, SettingsDep, UserDep, is_demo, refusals
from untraded_api.team_matches import readable_team
from untraded_api.teams import Slug, team_id
from untraded_store import discord

router = APIRouter(tags=["teams"])

BASE = "/teams/{slug}/discord"
CALLS_PER_HOUR = 10
"""Links and tests of one team in an hour: each makes the API call Discord."""
COLOR = 0xD9B44A

TEST_MESSAGE = {
    "fr": (
        "Message d'essai",
        "Le salon est relié à Untraded : les rapports des matchs d'équipe de {team} arriveront "
        "ici.",
    ),
    "en": (
        "Test message",
        "This channel is linked to Untraded: the reports of {team}'s team matches will be "
        "posted here.",
    ),
}


class DiscordLink(BaseModel):
    mode: Literal["match", "evening"]
    """When a report is published: after each match, or one message for the evening."""
    locale: Literal["fr", "en"]
    linked_at: dt.datetime
    last_posted_at: dt.datetime | None
    last_error: Literal["webhook_gone", "webhook_unusable", "discord_unreachable"] | None
    """`webhook_unusable`: Discord refuses what is sent to this webhook (a forum channel's, for
    one); nothing is published until another address is given or a test passes.
    `webhook_gone`: Discord no longer knows the webhook, nothing is published until a new
    address is given."""


class TeamDiscord(BaseModel):
    available: bool
    """Whether this instance can keep a webhook's address (it has a secret key)."""
    can_manage: bool
    """Whether the user holds `discord.manage`."""
    link: DiscordLink | None


ADDRESS_MAX = 400


def _refuse(code: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, code)


def _body(body: object) -> tuple[str | None, str, str]:
    """The address (None when left out or empty), the mode and the locale of a `PUT`. Read by
    hand, never through a model: a validation error quotes what was sent, and what is sent here
    holds the webhook's address. The refusals name a field, never a value."""
    if not isinstance(body, dict):
        raise _refuse("webhook_invalid")
    address, mode, locale = body.get("webhook_url"), body.get("mode"), body.get("locale")
    if address is not None and (not isinstance(address, str) or len(address) > ADDRESS_MAX):
        raise _refuse("webhook_invalid")
    if mode not in ("match", "evening"):
        raise _refuse("mode_invalid")
    if locale not in ("fr", "en"):
        raise _refuse("locale_invalid")
    return (address if address and address.strip() else None), str(mode), str(locale)


def _state(
    conn: psycopg.Connection[Any], team: uuid.UUID, available: bool, demo: bool
) -> TeamDiscord:
    allowed = conn.execute("SELECT has_permission(%s, 'discord.manage')", (team,)).fetchone()
    row = conn.execute(
        "SELECT mode, locale, linked_at, last_posted_at, last_error FROM team_discord_state(%s)",
        (team,),
    ).fetchone()
    return TeamDiscord(
        available=available,
        # The demo account reads only (`refuse_demo_writes`).
        can_manage=bool(allowed and allowed[0]) and not demo,
        link=None
        if row is None
        else DiscordLink(
            mode=row[0],
            locale=row[1],
            linked_at=row[2],
            last_posted_at=row[3],
            last_error=row[4],
        ),
    )


def _key(settings: SettingsDep) -> bytes:
    """503 `discord_unavailable` when this instance has no secret key."""
    if settings.secret_key is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "discord_unavailable")
    return settings.secret_key


def _counted(db: Database, user: uuid.UUID, slug: str) -> uuid.UUID:
    """The team, once the caller is known to manage its link and the call to come is counted
    (404 `team_not_found`, 403 `forbidden`, 429 `rate_limited`). Committed on its own: the count
    stands whatever Discord answers."""
    with db.transaction(user) as conn, refusals():
        team = team_id(conn, slug)
        conn.execute("SELECT count_team_discord_call(%s, %s)", (team, CALLS_PER_HOUR))
    return team


def _transport(request: Request) -> discord.Transport:
    found: discord.Transport = request.app.state.discord
    return found


def _refused(error: discord.DiscordError) -> HTTPException:
    """What a failed call to Discord answers. The error's own text stays here."""
    if isinstance(error, discord.WebhookGoneError):
        return HTTPException(status.HTTP_409_CONFLICT, "webhook_not_found")
    if isinstance(error, discord.WebhookUnusableError):
        return HTTPException(status.HTTP_409_CONFLICT, "webhook_unusable")
    return HTTPException(status.HTTP_502_BAD_GATEWAY, "discord_unreachable")


@router.get(BASE)
def get_team_discord(
    slug: Slug, conn: ConnDep, db: DatabaseDep, user: UserDep, settings: SettingsDep
) -> TeamDiscord:
    """Whether the team publishes its reports in a Discord channel, and how, for a member with
    `matches.read`. 404 `team_not_found`, 403 `forbidden`."""
    team = readable_team(conn, slug)
    return _state(conn, team, settings.secret_key is not None, is_demo(db, settings, user))


@router.put(BASE)
def put_team_discord(
    slug: Slug,
    body: Annotated[Any, Body()],
    request: Request,
    db: DatabaseDep,
    user: UserDep,
    settings: SettingsDep,
) -> TeamDiscord:
    """Links the team to a webhook, or changes the link's settings (`webhook_url` left out), for
    a member with `discord.manage`. The body is `{"webhook_url"?: str, "mode": "match" |
    "evening", "locale": "fr" | "en"}`; the address is needed for a first link, then only to
    change it, and is never returned. A new address is checked with Discord first.

    422 `webhook_invalid` (not a webhook's address, or none for a first link), `mode_invalid`,
    `locale_invalid`; 409 `webhook_not_found` (Discord does not know it) or `webhook_unusable`
    (Discord refuses the request for good); 502
    `discord_unreachable`; 429 `rate_limited`; 503 `discord_unavailable`."""
    key = _key(settings)
    address, mode, locale = _body(body)
    sealed, hook = None, None
    if address is not None:
        try:
            webhook = discord.parse(address)
        except discord.InvalidWebhookError:
            raise _refuse("webhook_invalid") from None
        team = _counted(db, user, slug)
        try:
            discord.check(webhook, _transport(request))
        except discord.DiscordError as error:
            raise _refused(error) from None
        sealed, hook = discord.seal(key, webhook, team), webhook.id
    with db.transaction(user) as conn, refusals():
        found = team_id(conn, slug)
        if sealed is not None and found != team:
            # The slug changed hands while Discord answered: the address is sealed for the other.
            raise HTTPException(status.HTTP_404_NOT_FOUND, "team_not_found")
        team = found
        conn.execute(
            "SELECT link_team_discord(%s, %s, %s, %s, %s)",
            (team, sealed, hook, mode, locale),
        )
        return _state(conn, team, True, False)


@router.post(f"{BASE}/test", status_code=status.HTTP_204_NO_CONTENT)
def test_team_discord(
    slug: Slug, request: Request, db: DatabaseDep, user: UserDep, settings: SettingsDep
) -> None:
    """Publishes a test message in the team's channel, for a member with `discord.manage`. The
    message is kept as the reports are: removing the link deletes it too.

    409 `not_linked`, `webhook_not_found` (Discord no longer knows the webhook) or
    `webhook_unusable` (Discord refuses the message: a forum channel's webhook, for one); the
    link says so from then on. 502 `discord_unreachable`; 429 `rate_limited`; 503
    `discord_unavailable`."""
    key = _key(settings)
    with db.transaction(user) as conn, refusals():
        team = team_id(conn, slug)
        link = conn.execute("SELECT sealed, hook FROM team_discord_secret(%s)", (team,)).fetchone()
        state = conn.execute("SELECT locale FROM team_discord_state(%s)", (team,)).fetchone()
        name = conn.execute("SELECT name FROM workspace WHERE id = %s", (team,)).fetchone()
        conn.execute("SELECT count_team_discord_call(%s, %s)", (team, CALLS_PER_HOUR))
    if link is None or name is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "not_linked")
    try:
        webhook = discord.open_sealed(key, link[0], team)
    except discord.SealedError:
        # Sealed with another key: this one cannot open it. A new address repairs it.
        _tested(db, user, team, link[1], link[0], failure="webhook_gone")
        raise HTTPException(status.HTTP_409_CONFLICT, "webhook_not_found") from None
    locale = state[0] if state is not None and state[0] in TEST_MESSAGE else "en"
    title, text = TEST_MESSAGE[locale]
    embed = {
        "title": title,
        "description": text.format(team=discord.escape(str(name[0]))),
        "color": COLOR,
    }
    try:
        message = discord.post(webhook, {"embeds": [embed]}, _transport(request))
    except discord.WebhookGoneError as error:
        _tested(db, user, team, webhook.id, link[0], failure="webhook_gone")
        raise _refused(error) from None
    except discord.WebhookUnusableError as error:
        _tested(db, user, team, webhook.id, link[0], failure="webhook_unusable")
        raise _refused(error) from None
    except discord.DiscordError as error:
        raise _refused(error) from None
    _tested(db, user, team, webhook.id, link[0], message=message)


def _tested(
    db: Database,
    user: uuid.UUID,
    team: uuid.UUID,
    hook: str,
    sealed: bytes,
    *,
    message: str | None = None,
    failure: str | None = None,
) -> None:
    """Records what the test did: the message to delete with the link (at once, if the link
    changed while Discord answered), or why Discord refused it."""
    with db.transaction(user) as conn, refusals():
        conn.execute(
            "SELECT team_discord_tested(%s, %s, %s, %s, %s)",
            (team, hook, bytes(sealed), message, failure),
        )


@router.delete(BASE, status_code=status.HTTP_204_NO_CONTENT)
def delete_team_discord(slug: Slug, conn: ConnDep) -> None:
    """Removes the team's link, for a member with `discord.manage`: nothing more is published,
    and the worker deletes the messages already published in the channel (while the webhook
    still exists). 409 `not_linked`."""
    with refusals():
        conn.execute("SELECT unlink_team_discord(%s)", (team_id(conn, slug),))
