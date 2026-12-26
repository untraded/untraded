# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Demos a player sends from the site: FACEIT, ESEA, scrims, or a Premier match the collector
missed.

`POST /uploads` takes the file as the raw request body (`?name=` its file name, `mode`, the
time it was played), streamed to the uploads directory, never held in memory: a FACEIT demo
weighs up to 300 MB. Everything that can refuse it cheaply is checked before the body is read
(consent, limits, name, size, free disk, the files being received: `transfers`). The worker then
checks the demo itself (`ingest_upload`) and parses it; `GET /uploads` follows what became of each
upload.

Refusals are `{"reason": code}`, codes the site translates: `not_a_demo`, `too_large`,
`disk_full`, `consent`, `quota`, `busy`, and, once received, `corrupt`, `unsupported_mode`,
`not_a_player`, `parse_failed`; `expired` and `download_failed` for a FACEIT link
(`extension`).

A member with `matches.upload` sends a demo for their team with `?team=<slug>` (migration 0018):
the match counts for the team alone, never for a player's own account, and needs 3 players of
the team's roster on the date of the match, on the same side (`not_enough_roster` otherwise).
The limits are counted per team. What failed takes none of the day's uploads (an expired FACEIT link
or a broken download for a player, a refused demo for a team), up to three times as many failures
as uploads (`uploads_left`, migration 0035). More refusals then: `team_not_found` (not a member),
`forbidden` (no `matches.upload`), `not_enough_roster` (the roster could never pass the rule),
`roster_not_agreed` (it has 3 players, but fewer than 3 agreed to share their matches with the
team), `team_consent_required` (the sender has yet to).
`GET /teams/{slug}/uploads` lists the team's uploads, with who sent each.

An admin (`UNTRADED_ADMIN_STEAM_IDS`) has neither the daily limit nor the one on demos still
being analysed for their own uploads (`bounds`); a team's limits hold for them too, since the
other members share them. The places of `transfers` and the disk guard still hold.
"""

# No `from __future__ import annotations`: FastAPI reads the dependencies from the annotations.

import datetime as dt
import uuid
from pathlib import Path
from typing import Annotated, Any, Literal

import httpx
import psycopg
from fastapi import APIRouter, HTTPException, Query, Request, status
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool

from untraded_api import faceit, transfers
from untraded_api.db import Database
from untraded_api.deps import (
    REFUSAL,
    STREAMED,
    ConnDep,
    DatabaseDep,
    SettingsDep,
    UserDep,
    is_demo,
    refusals,
)
from untraded_api.settings import Settings
from untraded_api.teams import Slug, team_id
from untraded_store.consent import tells_of_faceit

router = APIRouter(prefix="/uploads", tags=["uploads"])
team_router = APIRouter(tags=["uploads"])

# The demo files the worker reads (`untraded.demofile.SUFFIXES`), longest suffix first, and what
# each starts with: a file that does not is refused before it is stored.
MAGIC = {
    ".dem.bz2": b"BZh",
    ".dem.gz": b"\x1f\x8b",
    ".dem.zst": b"\x28\xb5\x2f\xfd",
    ".dem": b"PBDEMS2\x00",
}
LIMIT_STATUS = {
    "consent": status.HTTP_409_CONFLICT,
    "quota": status.HTTP_429_TOO_MANY_REQUESTS,
    "busy": status.HTTP_429_TOO_MANY_REQUESTS,
    "forbidden": status.HTTP_403_FORBIDDEN,
    "not_enough_roster": status.HTTP_409_CONFLICT,
    "roster_not_agreed": status.HTTP_409_CONFLICT,
    "team_not_found": status.HTTP_404_NOT_FOUND,
    "team_consent_required": status.HTTP_403_FORBIDDEN,
}
RECEIVING = transfers.Places(16, 2)
"""Files being received now: 16 at once, 2 per player (for a team too). Those received, the database
counts (`limits`)."""
CS2_OUT = dt.datetime(2023, 3, 22, tzinfo=dt.UTC)
"""The first CS2 matches (the limited test): no demo we read is older."""
KEPT_DAYS = 30
"""How far back `GET /uploads` looks."""


class Refused(HTTPException):
    def __init__(self, status_code: int, reason: str) -> None:
        super().__init__(status_code, {"reason": reason})


class UploadOut(BaseModel):
    upload_id: uuid.UUID
    """Also the match it becomes, unless the demo was already known (see `GET /uploads`)."""


class UploadLine(BaseModel):
    upload_id: uuid.UUID
    match_id: uuid.UUID
    """The match the demo became: open it once `state` is `ready`."""
    received_at: dt.datetime
    mode: str
    map: str | None
    played_at: dt.datetime | None
    state: Literal["processing", "ready", "refused", "failed"]
    reason: str | None
    """Why it was refused or failed, as a code (see the module)."""
    sent_by: str | None = None
    """Who sent a team's upload (their name); null for a player's own, and once the sender's
    account is erased."""


class UploadList(BaseModel):
    items: list[UploadLine]
    refusal: str | None
    """Why a demo sent now would be refused (`off`, `disk_full`, `consent`, `quota`, `busy`; for
    a team also `forbidden`, `not_enough_roster` and `roster_not_agreed`), or null: the site says so
    before sending hundreds of megabytes the API would not read."""
    left: int | None = None
    """How many demos may still be sent today; null without a daily limit, and for a member who may
    not send for the team."""
    faceit_checked: bool = False
    """Whether FACEIT matches are checked with FACEIT here (`FACEIT_API_KEY`, the worker's too): a
    confirmed one counts for every registered player of it whose consent covers it. Never for a
    team's upload."""
    max_bytes: int
    """The largest file the player may send: the site checks it first too."""


def bounds(conn: psycopg.Connection[Any], settings: Settings, user: uuid.UUID) -> tuple[int, int]:
    """The user's upload limits, per day and still being analysed (`0` lifts one): none for an
    admin, the settings' for anyone else, the public demo account included."""
    row = conn.execute("SELECT steam_id FROM app_user WHERE id = %s", (user,)).fetchone()
    if row is not None and row[0] in settings.admins and row[0] != settings.demo_steam_id:
        return 0, 0
    return settings.uploads_per_day, settings.uploads_in_flight


def limits(
    conn: psycopg.Connection[Any], settings: Settings, user: uuid.UUID, team: uuid.UUID | None
) -> str | None:
    """Why the user may not send a demo now (for the team, if given), or None."""
    if team is None:
        row = conn.execute(
            "SELECT my_upload_refusal(%s, %s)", bounds(conn, settings, user)
        ).fetchone()
    else:
        row = conn.execute(
            "SELECT team_upload_refusal(%s, %s, %s)",
            (team, settings.uploads_per_day, settings.uploads_in_flight),
        ).fetchone()
    return str(row[0]) if row and row[0] is not None else None


def told_of_faceit(conn: psycopg.Connection[Any], user: uuid.UUID) -> bool:
    """Whether the user agrees now to a consent text that says FACEIT is asked about their matches
    (`untraded_store.consent`)."""
    row = conn.execute(
        "SELECT text_version FROM consent_current WHERE user_id = %s AND analysis", (user,)
    ).fetchone()
    return row is not None and tells_of_faceit(row[0])


def _told_of_faceit(db: Database, user: uuid.UUID) -> bool:
    with db.transaction(user) as conn:
        return told_of_faceit(conn, user)


def _left(
    conn: psycopg.Connection[Any], settings: Settings, user: uuid.UUID, team: uuid.UUID | None
) -> int | None:
    """How many demos the user may still send today (for the team, if given)."""
    if team is None:
        per_day, _ = bounds(conn, settings, user)
        row = conn.execute("SELECT my_uploads_left(%s)", (per_day,)).fetchone()
    else:
        row = conn.execute(
            "SELECT team_uploads_left(%s, %s)", (team, settings.uploads_per_day)
        ).fetchone()
    return int(row[0]) if row and row[0] is not None else None


def _team(conn: psycopg.Connection[Any], slug: str) -> uuid.UUID:
    """The team of `?team=`, or the upload's refusal: `team_not_found`, `team_consent_required`."""
    try:
        return team_id(conn, slug)
    except HTTPException as error:
        raise Refused(error.status_code, str(error.detail)) from None


def _refusal(
    db: Database, user: uuid.UUID, settings: Settings, slug: str | None
) -> tuple[str | None, uuid.UUID | None]:
    """Why the upload is refused, and the team it is for."""
    with db.transaction(user) as conn:
        team = None if slug is None else _team(conn, slug)
        try:
            return limits(conn, settings, user, team), team
        except psycopg.Error as error:  # left the team meanwhile
            if error.sqlstate != REFUSAL or error.diag.message_primary != "team_not_found":
                raise
            raise Refused(status.HTTP_404_NOT_FOUND, "team_not_found") from None


def _record(
    db: Database,
    user: uuid.UUID,
    settings: Settings,
    upload: uuid.UUID,
    file: str,
    mode: str,
    played_at: dt.datetime,
    team: uuid.UUID | None,
    name: str,
) -> str | None:
    team_bounds = (settings.uploads_per_day, settings.uploads_in_flight)
    try:
        with db.transaction(user) as conn:
            if team is None:
                row = conn.execute(
                    "SELECT add_my_upload(%s, %s, %s::match_mode, %s, %s, %s)",
                    (upload, file, mode, played_at, *bounds(conn, settings, user)),
                ).fetchone()
                found = faceit.demo(name)  # whatever the mode: ESEA plays on FACEIT too
                if found is not None and row is not None and row[0] is None:
                    # The match leaves the list of those to import (`GET /faceit/matches`).
                    conn.execute(
                        "SELECT note_my_faceit_upload(%s, %s, %s::smallint)", (upload, *found)
                    )
            else:
                row = conn.execute(
                    "SELECT add_team_upload(%s, %s, %s, %s::match_mode, %s, %s, %s)",
                    (team, upload, file, mode, played_at, *team_bounds),
                ).fetchone()
    except psycopg.Error as error:
        # A team function's refusal: the sender left the team meanwhile (`team_not_found`).
        if error.sqlstate != REFUSAL or error.diag.message_primary not in LIMIT_STATUS:
            raise
        return str(error.diag.message_primary)
    return str(row[0]) if row and row[0] is not None else None


class FaceitDate(BaseModel):
    played_at: dt.datetime | None
    """When the FACEIT match started; null when FACEIT cannot say, or is not asked: no key is set,
    or the player agreed to a consent text that does not say it is."""


@router.get("/faceit/{faceit_id}")
def faceit_date(
    faceit_id: str, request: Request, db: DatabaseDep, user: UserDep, settings: SettingsDep
) -> FaceitDate:
    """When a FACEIT match was played, for the upload form to fill in (the id is in the demo's
    file name). The upload itself takes the same date. Not for the public demo: anyone opens
    it without signing in, and the server's key is not theirs to spend."""
    found = faceit.match_id(faceit_id)
    if not settings.faceit_api_key or found is None or len(found) != len(faceit_id):
        return FaceitDate(played_at=None)
    if is_demo(db, settings, user) or not _told_of_faceit(db, user):
        return FaceitDate(played_at=None)
    client: httpx.Client = request.app.state.steam_client
    return FaceitDate(played_at=faceit.started_at(client, settings.faceit_api_key, found))


@router.post("", status_code=status.HTTP_202_ACCEPTED, max_body_size=STREAMED)
async def send_demo(
    request: Request,
    db: DatabaseDep,
    user: UserDep,
    settings: SettingsDep,
    name: Annotated[str, Query(min_length=5, max_length=255)],
    mode: Literal["faceit", "esea", "scrim"],
    played_at: dt.datetime,
    team: Annotated[str | None, Query(min_length=1, max_length=64)] = None,
) -> UploadOut:
    """Receives a demo, for the player or for their team (`team`, a slug). `mode` is what the
    sender says it is; a demo from Valve's servers is recognised by the worker whatever they
    chose (Premier, or refused)."""
    if settings.uploads_dir is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "uploads are off here")
    suffix = next((s for s in MAGIC if name.lower().endswith(s)), None)
    if suffix is None:
        raise Refused(status.HTTP_422_UNPROCESSABLE_CONTENT, "not_a_demo")
    latest = dt.datetime.now(dt.UTC) + dt.timedelta(days=1)
    if played_at.tzinfo is None or not CS2_OUT <= played_at <= latest:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, {"field": "played_at"})
    declared = request.headers.get("content-length")
    size = settings.upload_max_bytes
    if declared is not None and declared.isascii() and declared.isdigit():
        if int(declared) > size:
            raise Refused(status.HTTP_413_CONTENT_TOO_LARGE, "too_large")
        size = int(declared)
    folder = Path(settings.uploads_dir)
    folder.mkdir(parents=True, exist_ok=True)
    if not transfers.has_room(folder, size, settings.upload_min_free_bytes):
        raise Refused(status.HTTP_507_INSUFFICIENT_STORAGE, "disk_full")
    refusal, team_ws = await run_in_threadpool(_refusal, db, user, settings, team)
    if refusal is not None:
        raise Refused(LIMIT_STATUS[refusal], refusal)
    try:
        with (
            RECEIVING.take(user),
            transfers.promise(folder, size, settings.upload_min_free_bytes) as promised,
        ):
            return await _accept(
                request, db, user, settings, promised, suffix, mode, played_at, team_ws, name
            )
    except transfers.NoPlaceError:
        raise Refused(status.HTTP_429_TOO_MANY_REQUESTS, "busy") from None
    except transfers.NoRoomError:
        raise Refused(status.HTTP_507_INSUFFICIENT_STORAGE, "disk_full") from None


async def _accept(
    request: Request,
    db: Database,
    user: uuid.UUID,
    settings: Settings,
    promised: transfers.Promise,
    suffix: str,
    mode: str,
    played_at: dt.datetime,
    team: uuid.UUID | None,
    name: str,
) -> UploadOut:
    """Receives the demo in the place and the space taken for it."""
    upload = uuid.uuid4()
    folder = promised.folder
    target = folder / f"{upload}{suffix}"
    partial = target.with_name(target.name + ".part")
    try:
        await _receive(request, partial, MAGIC[suffix], promised)
        partial.replace(target)
        if (
            mode == "faceit"
            and settings.faceit_api_key
            and (faceit_id := faceit.match_id(name))
            and await run_in_threadpool(_told_of_faceit, db, user)
        ):
            # The demo carries no date and its file's is the download's: FACEIT's is the
            # match's. Asked once the demo is received, so a junk upload costs no call.
            client: httpx.Client = request.app.state.steam_client
            started = await run_in_threadpool(
                faceit.started_at, client, settings.faceit_api_key, faceit_id
            )
            played_at = started or played_at
        refusal = await run_in_threadpool(
            _record, db, user, settings, upload, target.name, mode, played_at, team, name
        )
    except BaseException:
        partial.unlink(missing_ok=True)
        target.unlink(missing_ok=True)
        raise
    if refusal is not None:  # another upload took the last place meanwhile
        target.unlink(missing_ok=True)
        raise Refused(LIMIT_STATUS[refusal], refusal)
    return UploadOut(upload_id=upload)


async def _receive(
    request: Request, partial: Path, magic: bytes, promised: transfers.Promise
) -> None:
    """Writes the body to `partial`, refusing it as soon as it is too large or does not start
    like the file its name says."""
    size = 0
    head = b""
    with partial.open("wb") as file:
        try:
            async for chunk in transfers.body(request, promised):
                if len(head) < len(magic):
                    head += chunk[: len(magic) - len(head)]
                    if not magic.startswith(head) and not head.startswith(magic):
                        raise Refused(status.HTTP_422_UNPROCESSABLE_CONTENT, "not_a_demo")
                size += len(chunk)
                if size > promised.size:
                    raise Refused(status.HTTP_413_CONTENT_TOO_LARGE, "too_large")
                await run_in_threadpool(file.write, chunk)
        except transfers.InterruptedBodyError:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "upload interrupted") from None
    if len(head) < len(magic):
        raise Refused(status.HTTP_422_UNPROCESSABLE_CONTENT, "not_a_demo")


State = Literal["processing", "ready", "refused", "failed"]
NOT_FETCHED = frozenset({"expired", "download_failed"})
"""A FACEIT link whose download failed (`extension`): it may be sent again."""


def outcome(match_status: str, rejected: str | None) -> tuple[State, str | None]:
    """What became of an upload, and why when it was refused or failed."""
    if rejected is not None:
        return ("failed" if rejected in NOT_FETCHED else "refused"), rejected
    if match_status == "ready":
        return "ready", None
    if match_status == "failed":
        return "failed", "parse_failed"
    if match_status == "unavailable":
        return "refused", "unsupported_mode"
    return "processing", None


def _line(row: tuple[Any, ...]) -> UploadLine:
    upload_id, match_id, received_at, mode, match_status, rejected, map_name, played_at = row[:8]
    sent_by = row[8] if len(row) > 8 else None
    state, reason = outcome(match_status, rejected)
    return UploadLine(
        upload_id=upload_id,
        match_id=match_id,
        received_at=received_at,
        mode=mode,
        map=map_name,
        played_at=played_at,
        state=state,
        reason=reason,
        sent_by=sent_by,
    )


@router.get("")
def list_uploads(conn: ConnDep, user: UserDep, settings: SettingsDep) -> UploadList:
    """The player's uploads of the last 30 days, newest first, and whether they may send one."""
    rows = conn.execute("SELECT * FROM my_uploads(%s)", (KEPT_DAYS,)).fetchall()
    return _list(conn, user, settings, rows, None)


@team_router.get("/teams/{slug}/uploads")
def list_team_uploads(
    slug: Slug, conn: ConnDep, user: UserDep, settings: SettingsDep
) -> UploadList:
    """The team's uploads of the last 30 days, newest first, with who sent each, for a member
    with `matches.read`; and whether the user may send one for it. 404 `team_not_found`, 403
    `forbidden`."""
    team = team_id(conn, slug)
    with refusals():
        allowed = conn.execute("SELECT has_permission(%s, 'matches.read')", (team,)).fetchone()
        if not allowed or not allowed[0]:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "forbidden")
        rows = conn.execute("SELECT * FROM team_uploads(%s, %s)", (team, KEPT_DAYS)).fetchall()
        return _list(conn, user, settings, rows, team)


def _list(
    conn: psycopg.Connection[Any],
    user: uuid.UUID,
    settings: Settings,
    rows: list[Any],
    team: uuid.UUID | None,
) -> UploadList:
    refusal: str | None
    if settings.uploads_dir is None:
        refusal = "off"
    elif disk_full(settings.uploads_dir, settings):
        refusal = "disk_full"
    else:
        refusal = limits(conn, settings, user, team)
        if refusal is None and not RECEIVING.free(user):
            refusal = "busy"
    return UploadList(
        items=[_line(tuple(row)) for row in rows],
        refusal=refusal,
        left=_left(conn, settings, user, team),
        faceit_checked=team is None
        and bool(settings.faceit_api_key)
        and tells_of_faceit(settings.consent_version),
        max_bytes=settings.upload_max_bytes,
    )


def disk_full(uploads_dir: str, settings: Settings) -> bool:
    """Whether the disk has no room for the largest demo, besides what is being received."""
    folder = Path(uploads_dir)
    folder.mkdir(parents=True, exist_ok=True)
    return not transfers.has_room(folder, settings.upload_max_bytes, settings.upload_min_free_bytes)
