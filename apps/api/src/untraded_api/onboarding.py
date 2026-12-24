# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""What an invited player does on the site after their first sign-in: give their consent, then
the two codes that let the collector follow their Valve matches; later, in the settings, whether
they count in the level references.

These run as the player (row-level security: their own rows only), but for the references: see
`references_setting`. The codes are checked with Steam before they are kept, and the
authentication code is stored encrypted, as the collector's `add-source` does.
"""

# No `from __future__ import annotations`: FastAPI reads the dependencies from the annotations.

import logging
import re
import threading
import time
import uuid
from typing import Any

import httpx
from fastapi import APIRouter, HTTPException, Request, Response, status
from psycopg import Connection
from pydantic import BaseModel

from untraded_api import steam, transfers
from untraded_api.deps import (
    CLEAR_CACHE,
    COOKIE,
    ConnDep,
    DatabaseDep,
    SettingsDep,
    UserDep,
    refusals,
)
from untraded_api.secrets_box import encrypt

router = APIRouter(prefix="/me", tags=["onboarding"])

# A whole code, never a piece of a longer one: `CSGO-ABCDE-FGHIJ-…` upper-cased holds
# `CSGO-ABCDE-FGHI`, which has the form of an authentication code.
AUTH_CODE = re.compile(r"(?<![A-Z0-9-])[A-Z0-9]{4}-[A-Z0-9]{5}-[A-Z0-9]{4}(?![A-Z0-9-])")
SHARE_CODE = re.compile(r"CSGO(?:-[A-Za-z0-9]{5}){5}(?![A-Za-z0-9-])")
log = logging.getLogger("untraded.api")

VERSION_MAX = 64
"""What is kept of the version a withdrawal names, in characters."""
AGREEMENTS_PER_DAY = 50
"""Consents a player may give in 24 hours. Withdrawing is not counted."""
CHECKS_PER_HOUR = 20
"""Times a player may have their codes checked in an hour: Steam counts them on the instance's
key, which the collector needs too."""
CHECKING = transfers.Places(total=4, each=1)
"""The checks under way: Steam may take 15 seconds to answer, each in a thread of the API."""


class Checks:
    """The checks each player asked for in the last hour, in the memory of the API."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._times: dict[uuid.UUID, list[float]] = {}

    def allow(self, player: uuid.UUID) -> bool:
        """Counts one more check, unless the player has had `CHECKS_PER_HOUR`."""
        now = time.monotonic()
        with self._lock:
            recent = {p: [t for t in ts if now - t < 3600] for p, ts in self._times.items()}
            self._times = {p: ts for p, ts in recent.items() if ts}
            mine = self._times.setdefault(player, [])
            if len(mine) >= CHECKS_PER_HOUR:
                return False
            mine.append(now)
            return True


CHECKS = Checks()


def find_code(pattern: re.Pattern[str], text: str) -> str | None:
    """The code in what the player pasted: spaces anywhere, or the code inside a longer text
    (CS2's share link `steam://rungame/730/…/+csgo_download_match%20CSGO-…`)."""
    found = pattern.search(re.sub(r"\s+", "", text))
    return found.group(0) if found else None


def place_codes(auth_text: str, share_text: str) -> tuple[str | None, str | None]:
    """The authentication code and the share code, from the two fields. Pasted the other way
    round, they are put back in place: their forms cannot be mistaken for each other."""
    auth = find_code(AUTH_CODE, auth_text.upper())
    share = find_code(SHARE_CODE, share_text)
    if auth is None and share is None:
        swapped_auth = find_code(AUTH_CODE, share_text.upper())
        swapped_share = find_code(SHARE_CODE, auth_text)
        if swapped_auth and swapped_share:
            return swapped_auth, swapped_share
    return auth, share


class ConsentIn(BaseModel):
    text_version: str
    """The version of the text the player read: it must be the current one to agree."""
    analysis: bool
    """Box 1. False withdraws the consent, stops following the player's matches, and leaves
    their teams."""
    research_corpus: bool
    """Box 2 (optional): keep their raw demos in the research corpus."""


class SourceIn(BaseModel):
    auth_code: str
    """The match history authentication code, e.g. `AAAA-BBBBB-CCCC`."""
    share_code: str
    """The share code of one of their recent matches: following starts there, with that
    match first."""


@router.post("/consent", status_code=status.HTTP_204_NO_CONTENT)
def give_consent(body: ConsentIn, conn: ConnDep, user: UserDep, settings: SettingsDep) -> None:
    if body.analysis and body.text_version != settings.consent_version:
        raise HTTPException(status.HTTP_409_CONFLICT, "this is not the current consent text")
    _one_at_a_time(conn, user)
    if not body.analysis:
        # Withdrawing leaves every team, before anything is recorded: a team's last owner hands
        # it over first (409 `owner_must_hand_over`).
        with refusals():
            conn.execute("SELECT leave_my_teams()")
    corpus = body.analysis and body.research_corpus
    # An agreement names the current text, checked above; a withdrawal may say anything.
    version = body.text_version if body.analysis else body.text_version[:VERSION_MAX]
    current = conn.execute(
        "SELECT analysis, research_corpus, text_version, recorded_by FROM consent "
        "WHERE user_id = %s ORDER BY recorded_at DESC, id DESC LIMIT 1",
        (user,),
    ).fetchone()
    # A line for each change only. The version tells agreements apart, and one the player gives
    # here is kept after one recorded for them: a withdrawal is one whatever text it follows.
    asked = (body.analysis, corpus, version, "site")
    same = current is not None and (current == asked if body.analysis else not current[0])
    if not same:
        if body.analysis:
            given = conn.execute(
                "SELECT count(*) FROM consent WHERE user_id = %s AND analysis "
                "AND recorded_at > now() - interval '1 day'",
                (user,),
            ).fetchone()
            if given is not None and given[0] >= AGREEMENTS_PER_DAY:
                raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "rate_limited")
        conn.execute(
            # The time of the line, not of the transaction: the last one recorded is the one that
            # counts, and it may have waited for another.
            "INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by, "
            "recorded_at) VALUES (%s, %s, %s, %s, 'site', clock_timestamp())",
            (user, version, body.analysis, corpus),
        )
    if not body.analysis:
        conn.execute("SELECT pause_my_sources()")
    if not same:
        # Only consenting players count for a roster or share their matches: their teams follow.
        conn.execute("SELECT queue_my_team_access()")


def _one_at_a_time(conn: Connection[Any], user: uuid.UUID) -> None:
    """A player's consent and their codes change one after the other, until the transaction ends:
    each reads what the one before left, so that nobody who withdrew is followed."""
    conn.execute(
        "SELECT pg_advisory_xact_lock(hashtextextended('consent:' || %s::text, 0))", (user,)
    )


def _consenting(conn: Connection[Any], user: uuid.UUID) -> int:
    """The Steam ID of a player who consents to the analysis (409 otherwise)."""
    row = conn.execute(
        "SELECT u.steam_id, coalesce(c.analysis, false) FROM app_user u "
        "LEFT JOIN consent_current c ON c.user_id = u.id "
        "WHERE u.id = %s AND u.deleted_at IS NULL",
        (user,),
    ).fetchone()
    if row is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "not signed in")
    steam_id, consents = row
    if not consents:
        raise HTTPException(status.HTTP_409_CONFLICT, "consent first")
    return int(steam_id)


@router.put("/source", status_code=status.HTTP_204_NO_CONTENT)
def set_source(
    body: SourceIn, request: Request, db: DatabaseDep, user: UserDep, settings: SettingsDep
) -> None:
    """Keeps the player's codes, after Steam accepted them. 422 names the refused field
    (`auth_code` or `share_code`); 409 when the player has not consented; 429 after too many
    checks. No connection to the database is held while Steam answers."""
    if settings.secret_key is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "codes cannot be stored here")
    with db.transaction(user) as conn:
        steam_id = _consenting(conn, user)
    auth_code, share_code = place_codes(body.auth_code, body.share_code)
    # Why codes are refused, never the codes themselves: enough to help a player.
    if auth_code is None:
        log.warning("codes of user %s refused: authentication code format", user)
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, {"field": "auth_code"})
    if share_code is None:
        log.warning("codes of user %s refused: share code format", user)
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, {"field": "share_code"})
    if settings.steam_api_key:
        client: httpx.Client = request.app.state.steam_client
        try:
            with CHECKING.take(user):
                if not CHECKS.allow(user):
                    raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "rate_limited")
                steam.check_codes(client, settings.steam_api_key, steam_id, auth_code, share_code)
        except transfers.NoPlaceError:
            raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "busy") from None
        except steam.CodeRejectedError as rejected:
            log.warning("codes of user %s refused by Steam: %s", user, rejected.field)
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT, {"field": rejected.field}
            ) from rejected
        except steam.SteamUnavailableError as error:
            log.warning("codes of user %s not checked, Steam did not answer: %s", user, error)
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE, "Steam did not answer"
            ) from error
    with db.transaction(user) as conn:
        _one_at_a_time(conn, user)
        _consenting(conn, user)  # they may have withdrawn, or erased, while Steam answered
        # ingest_source is out of the API role's reach: its own functions read and write it.
        found = conn.execute("SELECT id FROM my_source()").fetchone()
        source = found[0] if found else uuid.uuid4()
        secret = encrypt(settings.secret_key, auth_code, str(source))
        conn.execute("SELECT set_my_source(%s, %s, %s)", (source, secret, share_code))


class EraseIn(BaseModel):
    confirm: bool
    """Must be true: the site asks the player to confirm first."""


@router.post("/erase", status_code=status.HTTP_202_ACCEPTED)
def erase_me(body: EraseIn, response: Response, conn: ConnDep, settings: SettingsDep) -> None:
    """The player's right to erasure: their account closes at once (signed out, no longer
    followed), and the worker deletes their data (`erase_player`). A team's owner hands it over
    first: 409 `owner_must_hand_over`, and nothing closes."""
    if not body.confirm:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, {"field": "confirm"})
    with refusals():
        conn.execute("SELECT request_my_erasure()")
    response.delete_cookie(COOKIE, path="/", secure=settings.cookie_secure, httponly=True)
    response.headers.update(CLEAR_CACHE)


class ReferencesSetting(BaseModel):
    opt_out: bool
    """True: the player's matches are left out of the level references, Premier and FACEIT
    (`player.benchmark_opt_out`). They keep their own comparison with their band."""


@router.get("/settings/references")
def references_setting(db: DatabaseDep, user: UserDep) -> ReferencesSetting:
    """Whether the player counts in the level references. `player` is out of the API role's
    reach (it reads only the players of the matches it sees, and writes none), and this is the
    signed-in user's own row, found from their account: read as the connection's role, keyed on
    the user, never on a Steam ID the request gives. No row yet: they count, as everyone."""
    with db.admin() as conn:
        row = conn.execute(
            "SELECT coalesce(p.benchmark_opt_out, false) FROM app_user u "
            "LEFT JOIN player p ON p.steam_id = u.steam_id "
            "WHERE u.id = %s AND u.deleted_at IS NULL",
            (user,),
        ).fetchone()
    if row is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "not signed in")
    return ReferencesSetting(opt_out=row[0])


@router.put("/settings/references", status_code=status.HTTP_204_NO_CONTENT)
def set_references_setting(body: ReferencesSetting, db: DatabaseDep, user: UserDep) -> None:
    """Leaves the player out of the level references, or counts them again, from the next
    rebuild (the worker's, within the hour when idle): they are aggregates, nothing else to
    purge. Their `player` row is made if they have no match yet. Written as the connection's
    role (see `references_setting`), on the signed-in user's own Steam ID only. The account row
    is locked first: an erasure under way (which opts out for good) is either waited for, then
    refused here, or comes after and opts out again."""
    with db.admin() as conn:
        row = conn.execute(
            "SELECT steam_id FROM app_user WHERE id = %s AND deleted_at IS NULL FOR UPDATE",
            (user,),
        ).fetchone()
        if row is None:
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "not signed in")
        conn.execute(
            """
            INSERT INTO player (steam_id, last_name, benchmark_opt_out) VALUES (%s, '', %s)
            ON CONFLICT (steam_id) DO UPDATE SET benchmark_opt_out = excluded.benchmark_opt_out
            """,
            (row[0], body.opt_out),
        )
