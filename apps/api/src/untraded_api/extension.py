# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The browser extension that imports FACEIT matches (`UNTRADED_FACEIT_LINKS=on`).

The player opens a demo on FACEIT themselves; the extension sends its signed link
(`POST /faceit/links`), and the API downloads it at once (`faceit_fetch`). From there it is an
upload like any other: the worker's `ingest_upload`, the same limits and refusals, and
`not_a_player` when the player is not in the match.

The extension signs in with a token (`Authorization: Bearer utx_…`), one per account, of which the
database keeps the hash. It opens the routes marked so below, and no other: everything else reads
the session cookie alone. Sending a link takes the token, never the cookie.

Refusals are `{"reason": code}`: `off`, `bad_link`, `already`, `consent`, `quota`, `busy`,
`disk_full`, `not_found`. `consent` also when the player agreed to a text that does not say FACEIT
is asked (`untraded_store.consent`): the site then has them read the present one. Where the
instance's present text does not say it either, importing is `off`: no agreement would do.
"""

# No `from __future__ import annotations`: FastAPI reads the dependencies from the annotations.

import datetime as dt
import logging
import re
import secrets
import time
import uuid
from pathlib import Path
from typing import Annotated, Any, Literal

import httpx
import psycopg
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel

from untraded_api import faceit
from untraded_api.db import Database
from untraded_api.deps import (
    ConnDep,
    DatabaseDep,
    SettingsDep,
    UserDep,
    current_user,
    is_demo,
    token_hash,
)
from untraded_api.faceit_fetch import SETTLED_WITHIN, Downloads, FetchError, Link, fetch, read_link
from untraded_api.settings import Settings
from untraded_api.uploads import (
    LIMIT_STATUS,
    Refused,
    bounds,
    disk_full,
    limits,
    outcome,
    told_of_faceit,
)
from untraded_store.consent import tells_of_faceit

router = APIRouter(tags=["extension"])
log = logging.getLogger("untraded.api")

TOKEN = re.compile(r"Bearer (utx_[A-Za-z0-9_-]{43})")
KEPT = dt.timedelta(days=28)
"""How long FACEIT keeps a demo, about."""


def token_user(request: Request, db: DatabaseDep, settings: SettingsDep) -> uuid.UUID | None:
    """The user of the request's extension token; None without a valid one, and for the public
    demo, which has none."""
    found = TOKEN.fullmatch(request.headers.get("authorization", ""))
    if found is None:
        return None
    with db.transaction(None) as conn:
        row = conn.execute(
            "SELECT extension_token_user(%s)", (token_hash(found.group(1)),)
        ).fetchone()
    user: uuid.UUID | None = row[0] if row else None
    return None if user is None or is_demo(db, settings, user) else user


def by_token(user: Annotated[uuid.UUID | None, Depends(token_user)]) -> uuid.UUID:
    if user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "not signed in")
    return user


def by_token_or_session(request: Request, db: DatabaseDep, settings: SettingsDep) -> uuid.UUID:
    """The token's user when the request carries one (a wrong one is refused, whatever the
    cookie), else the session's."""
    if "authorization" in request.headers:
        return by_token(token_user(request, db, settings))
    return by_token(current_user(request, db))


TokenUser = Annotated[uuid.UUID, Depends(by_token)]
EitherUser = Annotated[uuid.UUID, Depends(by_token_or_session)]


def downloads(request: Request) -> Downloads:
    found: Downloads = request.app.state.faceit_downloads
    return found


DownloadsDep = Annotated[Downloads, Depends(downloads)]


def enabled(settings: Settings) -> bool:
    return (
        settings.faceit_links
        and settings.uploads_dir is not None
        and tells_of_faceit(settings.consent_version)
    )


class Install(BaseModel):
    firefox: str | None
    chrome: str | None


class ExtensionState(BaseModel):
    enabled: bool
    linked_at: dt.datetime | None
    last_used_at: dt.datetime | None
    link_mark: str | None
    """A mark of this link, for the page to have the extension check that it holds the same one
    (migration 0040); it opens nothing. Null when not linked. The session only, never the token."""
    install: Install


class TokenOut(BaseModel):
    token: str
    """Shown this once."""


class FaceitMatch(BaseModel):
    faceit_id: str
    url: str
    finished_at: dt.datetime
    map: str | None = None
    """Always null for now: FACEIT's history does not give it."""
    maps_left: list[int] | None = None
    """For a best-of-three some maps of which are here already: the numbers of the others (1 for
    the first map played). Null otherwise."""


class FaceitMatches(BaseModel):
    faceit: Literal["ok", "off", "not_found", "unavailable"]
    """`off` also when FACEIT is not asked: see `faceit_matches`."""
    refusal: str | None
    items: list[FaceitMatch]


class LinkIn(BaseModel):
    url: str


class LinkOut(BaseModel):
    upload_id: uuid.UUID


class FaceitLink(BaseModel):
    state: Literal["fetching", "processing", "ready", "refused", "failed"]
    reason: str | None
    match_id: uuid.UUID | None


@router.get("/extension")
def extension_state(conn: ConnDep, settings: SettingsDep) -> ExtensionState:
    row = conn.execute("SELECT created_at, last_used_at, mark FROM my_extension_token()").fetchone()
    return ExtensionState(
        enabled=enabled(settings),
        linked_at=row[0] if row else None,
        last_used_at=row[1] if row else None,
        link_mark=row[2] if row else None,
        install=Install(
            firefox=settings.extension_firefox_url, chrome=settings.extension_chrome_url
        ),
    )


@router.post("/extension/token", status_code=status.HTTP_201_CREATED)
def link_extension(
    conn: ConnDep, user: UserDep, settings: SettingsDep, response: Response
) -> TokenOut:
    """A new token for the extension; the previous one stops working."""
    if not enabled(settings):
        raise Refused(status.HTTP_503_SERVICE_UNAVAILABLE, "off")
    if not told_of_faceit(conn, user):
        raise Refused(LIMIT_STATUS["consent"], "consent")
    token = "utx_" + secrets.token_urlsafe(32)
    row = conn.execute("SELECT set_my_extension_token(%s)", (token_hash(token),)).fetchone()
    if row and row[0] is not None:
        raise Refused(LIMIT_STATUS[row[0]], row[0])
    response.headers["Cache-Control"] = "no-store"
    return TokenOut(token=token)


@router.delete("/extension/token", status_code=status.HTTP_204_NO_CONTENT)
def unlink_extension(conn: ConnDep) -> None:
    conn.execute("SELECT drop_my_extension_token()")


def _refusal(
    conn: psycopg.Connection[Any], settings: Settings, running: Downloads, user: uuid.UUID
) -> str | None:
    """Why a link sent now would be refused, or None."""
    if not enabled(settings) or settings.uploads_dir is None:
        return "off"
    # Before the disk: whether FACEIT may be asked depends on the consent.
    refusal = limits(conn, settings, user, None)
    if refusal == "consent" or not told_of_faceit(conn, user):
        return "consent"
    if disk_full(settings.uploads_dir, settings):
        return "disk_full"
    if refusal is None and not running.free(user):
        return "busy"
    return refusal


@router.get("/faceit/matches")
def faceit_matches(
    request: Request,
    db: DatabaseDep,
    settings: SettingsDep,
    user: EitherUser,
    running: DownloadsDep,
) -> FaceitMatches:
    """The player's FACEIT matches of the last 28 days that are not here yet, newest first;
    token or session. A match another player sent leaves the list once it counts for this one
    too: FACEIT confirmed it, and their consent covers it. A best-of-three stays while
    one of its maps is missing, when FACEIT says how many it has; when it does not, it leaves with
    its first map. FACEIT is asked only about a player who agreed to a text that says so and has
    linked the extension, while links are on, and never for the public demo: `faceit` is `off`
    otherwise."""
    with db.transaction(user) as conn:
        conn.execute("SELECT settle_faceit_links()")
        refusal = _refusal(conn, settings, running, user)
        linked = conn.execute("SELECT 1 FROM my_extension_token()").fetchone()
        row = conn.execute("SELECT steam_id FROM app_user WHERE id = %s", (user,)).fetchone()
        imported: dict[str, set[int | None]] = {}
        for faceit_id, number in conn.execute("SELECT faceit_id, map FROM my_faceit_imports()"):
            imported.setdefault(faceit_id, set()).add(number)
    # The transaction is over: no connection waits on FACEIT.
    if (
        not settings.faceit_api_key
        or row is None
        or linked is None
        or row[0] == settings.demo_steam_id
        or refusal in ("off", "consent")
    ):
        return FaceitMatches(faceit="off", refusal=refusal, items=[])
    client: httpx.Client = request.app.state.steam_client
    asked = time.monotonic()  # one patience for the list and what completes it
    history = faceit.history(client, settings.faceit_api_key, row[0])
    since = dt.datetime.now(dt.UTC) - KEPT
    recent = [m for m in history.matches if m.ended >= since]
    # Which map is here is not always known (its sender's account was erased): nothing is asked.
    started = [
        m.faceit_id
        for m in recent
        if m.faceit_id in imported and None not in imported[m.faceit_id] and not m.one_map
    ]
    demos = faceit.demos(client, settings.faceit_api_key, started, since=asked)
    items = []
    for match in recent:
        left = None
        if match.faceit_id in imported:
            left = sorted(demos.get(match.faceit_id, frozenset()) - imported[match.faceit_id])
            if not left:
                continue
        items.append(
            FaceitMatch(
                faceit_id=match.faceit_id,
                url=faceit.ROOM.format(match.faceit_id),
                finished_at=match.ended,
                maps_left=left,
            )
        )
    return FaceitMatches(faceit=history.state, refusal=refusal, items=items)


@router.post("/faceit/links", status_code=status.HTTP_202_ACCEPTED)
def send_link(
    request: Request,
    body: LinkIn,
    db: DatabaseDep,
    settings: SettingsDep,
    user: TokenUser,
    running: DownloadsDep,
) -> LinkOut:
    """Takes the link of a FACEIT demo and starts downloading it. Token only."""
    if not enabled(settings) or settings.uploads_dir is None:
        raise Refused(status.HTTP_503_SERVICE_UNAVAILABLE, "off")
    link = read_link(body.url, settings.faceit_demo_hosts)
    if link is None:
        raise Refused(status.HTTP_422_UNPROCESSABLE_CONTENT, "bad_link")
    if disk_full(settings.uploads_dir, settings):
        raise Refused(status.HTTP_507_INSUFFICIENT_STORAGE, "disk_full")
    if not running.take(user):
        raise Refused(status.HTTP_429_TOO_MANY_REQUESTS, "busy")
    upload = uuid.uuid4()
    client: httpx.Client = request.app.state.steam_client
    try:
        refusal = _begin(db, user, settings, upload, link)
        if refusal is not None:
            raise Refused(LIMIT_STATUS.get(refusal, status.HTTP_409_CONFLICT), refusal)
        running.start(
            user, upload, lambda: _download(db, settings, client, running, user, upload, link)
        )
    except BaseException:
        running.release(user)
        raise
    return LinkOut(upload_id=upload)


def _begin(
    db: Database, user: uuid.UUID, settings: Settings, upload: uuid.UUID, link: Link
) -> str | None:
    with db.transaction(user) as conn:
        if not told_of_faceit(conn, user):
            return "consent"
        row = conn.execute(
            "SELECT begin_my_faceit_link(%s, %s, %s::smallint, %s, %s, %s)",
            (upload, link.faceit_id, link.map, SETTLED_WITHIN, *bounds(conn, settings, user)),
        ).fetchone()
    return str(row[0]) if row and row[0] is not None else None


def _download(
    db: Database,
    settings: Settings,
    client: httpx.Client,
    running: Downloads,
    user: uuid.UUID,
    upload: uuid.UUID,
    link: Link,
) -> None:
    """The download and its record, in its thread. Logs the upload's id, never the link."""
    target = Path(settings.uploads_dir or "") / f"{upload}{link.suffix}"
    partial = target.with_name(target.name + ".part")
    reason = "download_failed"
    kept = False
    try:
        # The link first: FACEIT's date can wait, the link cannot.
        modified = fetch(
            link,
            partial,
            max_bytes=settings.upload_max_bytes,
            stop=running.stop,
            min_free=settings.upload_min_free_bytes,
        )
        now = dt.datetime.now(dt.UTC)
        played = None
        with db.transaction(user) as conn:  # it may have been withdrawn during the download
            told = told_of_faceit(conn, user)
        if settings.faceit_api_key and told:
            played = faceit.started_at(client, settings.faceit_api_key, link.faceit_id)
        # Without FACEIT's date: the file's, written when the match ended, rather than today's.
        if played is None and modified is not None and modified <= now:
            played = faceit.plausible(modified)
        partial.replace(target)
        with db.transaction(user) as conn:
            row = conn.execute(
                "SELECT finish_my_faceit_link(%s, %s, %s)", (upload, target.name, played or now)
            ).fetchone()
        kept = bool(row and row[0])
    except FetchError as error:
        reason = error.reason
        log.info("FACEIT download %s: %s", upload, reason)
    finally:
        if not kept:
            partial.unlink(missing_ok=True)
            target.unlink(missing_ok=True)
            with db.transaction(user) as conn:
                conn.execute("SELECT fail_my_faceit_link(%s, %s)", (upload, reason))


@router.get("/faceit/links/{upload_id}")
def link_state(upload_id: str, db: DatabaseDep, user: EitherUser) -> FaceitLink:
    """What became of a link; token or session."""
    try:
        upload = uuid.UUID(upload_id)
    except ValueError:
        raise Refused(status.HTTP_404_NOT_FOUND, "not_found") from None
    with db.transaction(user) as conn:
        row = conn.execute(
            "SELECT fetching, status, rejected, match_id FROM my_faceit_link(%s)", (upload,)
        ).fetchone()
    if row is None:
        raise Refused(status.HTTP_404_NOT_FOUND, "not_found")
    fetching, match_status, rejected, match_id = row
    if fetching:
        return FaceitLink(state="fetching", reason=None, match_id=None)
    state, reason = outcome(match_status, rejected)
    return FaceitLink(state=state, reason=reason, match_id=match_id if state == "ready" else None)
