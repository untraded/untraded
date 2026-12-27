# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A team's video clips (stratbook): a lineup or an execute shown in a few seconds of video.

`POST /teams/{slug}/clips` takes the file as the raw request body, streamed to the uploads
directory as a demo is (`uploads.py`), never held in memory. Everything that can refuse it
cheaply is checked before the body is read: the store, the member's `stratbook.edit`, the
declared size, the team's quotas, the free disk. The first bytes must be an MP4 (`ftyp`) or a
WebM (EBML) file; the name and the `Content-Type` the browser sends are not trusted. The worker
then checks the video itself (`ingest_clip`), strips it of its metadata without re-encoding,
makes a thumbnail and stores both (`untraded_store.clips`).

A member who reads the team's matches (`matches.read`) reads its clips (row-level security,
migration 0022), each read checked again: `GET /teams/{slug}/clips/{id}` streams the video with
range requests (206), a type set here (`video/mp4` or `video/webm`), `inline`, `nosniff`, and a
private cache. The store is never exposed to browsers.

Refusals are `{"reason": code}` (see `docs/contrat-api-clips.md` of the maintainers, and the
codes below): `off`, `team_not_found`, `forbidden`, `length_required`, `too_large`,
`not_a_video`, `title_invalid`, `quota_count`, `quota_bytes`, `quota_day`, `busy`, `disk_full`,
`clip_not_found`, `store_unavailable`.
"""

# No `from __future__ import annotations`: FastAPI reads the dependencies from the annotations.

import datetime as dt
import logging
import re
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Any, Literal

import psycopg
from fastapi import APIRouter, HTTPException, Query, Request, Response, status
from pydantic import BaseModel
from starlette.concurrency import run_in_threadpool
from starlette.responses import FileResponse

from untraded_api import transfers
from untraded_api.db import Database
from untraded_api.deps import (
    REFUSAL,
    STREAMED,
    ConnDep,
    DatabaseDep,
    SettingsDep,
    UserDep,
    is_demo_seen,
    refusals,
)
from untraded_api.matches import none_match
from untraded_api.settings import Settings
from untraded_api.team_matches import readable_team
from untraded_api.teams import Slug, team_id
from untraded_store.clips import ClipMissingError, ClipStore, ClipStoreError

log = logging.getLogger("untraded.api")
router = APIRouter(tags=["clips"])

MEDIA_TYPES = {"mp4": "video/mp4", "webm": "video/webm"}
HEAD_BYTES = 12
"""What it takes to tell an MP4 (`ftyp` at byte 4) from a WebM (the EBML magic)."""
EBML = b"\x1a\x45\xdf\xa3"
TITLE_MAX = 80
RECEIVING: dict[uuid.UUID, int] = {}
"""Clips being received now, per team (this process): uploads streamed at once are bounded too,
not only those already recorded."""
REFUSAL_STATUS = {
    "off": status.HTTP_503_SERVICE_UNAVAILABLE,
    "team_not_found": status.HTTP_404_NOT_FOUND,
    "team_consent_required": status.HTTP_403_FORBIDDEN,
    "forbidden": status.HTTP_403_FORBIDDEN,
    "quota_count": status.HTTP_409_CONFLICT,
    "quota_bytes": status.HTTP_409_CONFLICT,
    "quota_day": status.HTTP_429_TOO_MANY_REQUESTS,
    "busy": status.HTTP_429_TOO_MANY_REQUESTS,
    "title_invalid": status.HTTP_422_UNPROCESSABLE_CONTENT,
    "disk_full": status.HTTP_507_INSUFFICIENT_STORAGE,
    "demo": status.HTTP_403_FORBIDDEN,
}
CACHE = "private, no-cache"
"""The browser keeps a clip but asks again before using it (a 304 with the ETag): a deleted clip
or a member who left the team reads it no more."""
SECURITY = {
    "Content-Disposition": "inline",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; media-src 'self'; img-src 'self'",
    "Cross-Origin-Resource-Policy": "same-origin",
}


class Refused(HTTPException):
    def __init__(self, status_code: int, reason: str) -> None:
        super().__init__(status_code, {"reason": reason})


def container(head: bytes) -> str | None:
    """`mp4` or `webm` from a file's first bytes, or None."""
    if head.startswith(EBML):
        return "webm"
    if len(head) >= 8 and head[4:8] == b"ftyp":
        return "mp4"
    return None


def clean_title(title: str | None) -> str:
    """The title as the database will store it (blank space collapsed); `title_invalid` when it
    is too long. The database checks the rest (invisible and direction characters)."""
    if title is not None and len(title) > 10 * TITLE_MAX:
        raise Refused(status.HTTP_422_UNPROCESSABLE_CONTENT, "title_invalid")
    cleaned = re.sub(r"\s+", " ", title or "").strip()
    if len(cleaned) > TITLE_MAX:
        raise Refused(status.HTTP_422_UNPROCESSABLE_CONTENT, "title_invalid")
    return cleaned


class ClipOut(BaseModel):
    clip_id: uuid.UUID


class Clip(BaseModel):
    id: uuid.UUID
    title: str
    state: Literal["pending", "ready", "rejected"]
    reason: str | None
    """Why the worker refused it: `not_a_video`, `corrupt`, `unsupported_codec`, `too_long`,
    `bad_dimensions`, `failed`."""
    container: Literal["mp4", "webm"]
    size_bytes: int
    duration_ms: int | None
    width: int | None
    height: int | None
    uploader_name: str | None
    """The sender's name when they sent it; null once their account is erased ("former
    member")."""
    mine: bool
    created_at: dt.datetime
    ready_at: dt.datetime | None


class Usage(BaseModel):
    clips: int
    bytes: int
    max_clips: int
    """0: no limit."""
    max_bytes: int
    """0: no limit."""


class ClipList(BaseModel):
    items: list[Clip]
    usage: Usage
    max_clip_bytes: int
    max_seconds: int
    can_edit: bool
    """Whether the user holds `stratbook.edit` (sends and deletes clips)."""
    refusal: str | None
    """Why a clip sent now would be refused (`off`, `demo`, `forbidden`, `quota_count`,
    `quota_bytes`, `quota_day`, `busy`, `disk_full`), or null."""


def _limits(settings: Settings) -> tuple[int, int, int, int]:
    return (
        settings.clips_per_day,
        settings.clips_in_flight,
        settings.clips_per_team,
        settings.clips_team_bytes,
    )


def _team(conn: psycopg.Connection[Any], slug: str) -> uuid.UUID:
    try:
        return team_id(conn, slug)
    except HTTPException as error:  # `team_not_found` or `team_consent_required`
        raise Refused(error.status_code, str(error.detail)) from None


def _refusal_now(
    conn: psycopg.Connection[Any], settings: Settings, team: uuid.UUID, size: int
) -> str | None:
    try:
        row = conn.execute(
            "SELECT team_clip_refusal(%s, %s, %s, %s, %s, %s)", (team, size, *_limits(settings))
        ).fetchone()
    except psycopg.Error as error:  # left the team meanwhile
        if error.sqlstate == REFUSAL and error.diag.message_primary == "team_not_found":
            raise Refused(status.HTTP_404_NOT_FOUND, "team_not_found") from None
        raise
    return str(row[0]) if row and row[0] is not None else None


def _check(
    db: Database, user: uuid.UUID, settings: Settings, slug: str, size: int
) -> tuple[str | None, uuid.UUID]:
    with db.transaction(user) as conn:
        team = _team(conn, slug)
        return _refusal_now(conn, settings, team, size), team


def _record(
    db: Database,
    user: uuid.UUID,
    settings: Settings,
    team: uuid.UUID,
    clip: uuid.UUID,
    file: str,
    kind: str,
    size: int,
    title: str,
) -> str | None:
    try:
        with db.transaction(user) as conn:
            row = conn.execute(
                "SELECT add_team_clip(%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
                (team, clip, file, kind, size, title, *_limits(settings)),
            ).fetchone()
    except psycopg.Error as error:
        if error.sqlstate != REFUSAL or error.diag.message_primary not in REFUSAL_STATUS:
            raise
        return str(error.diag.message_primary)
    return str(row[0]) if row and row[0] is not None else None


def _disk_full(settings: Settings, size: int) -> bool:
    if settings.uploads_dir is None:
        return False
    folder = Path(settings.uploads_dir)
    folder.mkdir(parents=True, exist_ok=True)
    return not transfers.has_room(folder, size, settings.upload_min_free_bytes)


@router.post("/teams/{slug}/clips", status_code=status.HTTP_202_ACCEPTED, max_body_size=STREAMED)
async def send_clip(
    slug: Slug,
    request: Request,
    db: DatabaseDep,
    user: UserDep,
    settings: SettingsDep,
    title: Annotated[str | None, Query()] = None,
) -> ClipOut:
    """Receives a clip for the team, for a member with `stratbook.edit`: an MP4 (H.264) or WebM
    (VP9) file as the raw body, with its `Content-Length`. 202: the worker checks it next."""
    if settings.uploads_dir is None or settings.clip_store is None:
        raise Refused(status.HTTP_503_SERVICE_UNAVAILABLE, "off")
    cleaned = clean_title(title)
    declared = request.headers.get("content-length")
    if declared is None or not declared.isdigit():
        raise Refused(status.HTTP_411_LENGTH_REQUIRED, "length_required")
    size = int(declared)
    if size > settings.clip_max_bytes:
        raise Refused(status.HTTP_413_CONTENT_TOO_LARGE, "too_large")
    if size < HEAD_BYTES:
        raise Refused(status.HTTP_422_UNPROCESSABLE_CONTENT, "not_a_video")
    refusal, team = await run_in_threadpool(_check, db, user, settings, slug, size)
    if refusal is not None:
        raise Refused(REFUSAL_STATUS[refusal], refusal)
    if await run_in_threadpool(_disk_full, settings, size):
        raise Refused(status.HTTP_507_INSUFFICIENT_STORAGE, "disk_full")

    limit = settings.clips_in_flight
    if limit > 0 and RECEIVING.get(team, 0) >= limit:
        raise Refused(status.HTTP_429_TOO_MANY_REQUESTS, "busy")
    RECEIVING[team] = RECEIVING.get(team, 0) + 1
    folder = Path(settings.uploads_dir)
    try:
        with transfers.promise(folder, size, settings.upload_min_free_bytes) as promised:
            return await _accept(request, db, user, settings, team, promised, cleaned)
    except transfers.NoRoomError:
        raise Refused(status.HTTP_507_INSUFFICIENT_STORAGE, "disk_full") from None
    finally:
        RECEIVING[team] -= 1
        if RECEIVING[team] <= 0:
            del RECEIVING[team]


async def _accept(
    request: Request,
    db: Database,
    user: uuid.UUID,
    settings: Settings,
    team: uuid.UUID,
    promised: transfers.Promise,
    cleaned: str,
) -> ClipOut:
    clip = uuid.uuid4()
    folder = promised.folder
    partial = folder / f"{clip}.clip.part"
    target: Path | None = None
    try:
        kind, received = await _receive(request, partial, promised)
        target = folder / f"{clip}.{kind}"
        partial.replace(target)
        refusal = await run_in_threadpool(
            _record, db, user, settings, team, clip, target.name, kind, received, cleaned
        )
    except BaseException:
        partial.unlink(missing_ok=True)
        if target is not None:
            target.unlink(missing_ok=True)
        raise
    if refusal is not None:  # another upload took the last place meanwhile
        target.unlink(missing_ok=True)
        raise Refused(REFUSAL_STATUS[refusal], refusal)
    return ClipOut(clip_id=clip)


async def _receive(request: Request, partial: Path, promised: transfers.Promise) -> tuple[str, int]:
    """Writes the body to `partial`; returns the container its first bytes say and its size.
    Refused as soon as it is larger than promised or does not start like a video."""
    size = 0
    head = b""
    kind: str | None = None
    with partial.open("wb") as file:
        try:
            async for chunk in transfers.body(request, promised):
                if kind is None and len(head) < HEAD_BYTES:
                    head += chunk[: HEAD_BYTES - len(head)]
                    if len(head) >= HEAD_BYTES:
                        kind = container(head)
                        if kind is None:
                            raise Refused(status.HTTP_422_UNPROCESSABLE_CONTENT, "not_a_video")
                size += len(chunk)
                if size > promised.size:
                    raise Refused(status.HTTP_413_CONTENT_TOO_LARGE, "too_large")
                await run_in_threadpool(file.write, chunk)
        except transfers.InterruptedBodyError:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, "upload interrupted") from None
    if kind is None:
        raise Refused(status.HTTP_422_UNPROCESSABLE_CONTENT, "not_a_video")
    return kind, size


@router.get("/teams/{slug}/clips")
def list_clips(slug: Slug, conn: ConnDep, user: UserDep, settings: SettingsDep) -> ClipList:
    """The team's clips, newest first, for a member with `matches.read`; what they use of the
    quotas, and whether the user may send one now. 404 `team_not_found`, 403 `forbidden`."""
    team = readable_team(conn, slug)
    rows = conn.execute(
        "SELECT id, title, status, reason, container, size_bytes, duration_ms, width, height, "
        "uploader_name, uploaded_by IS NOT DISTINCT FROM %s, created_at, ready_at "
        "FROM team_clip WHERE workspace_id = %s ORDER BY created_at DESC, id",
        (user, team),
    ).fetchall()
    items = [
        Clip(
            id=r[0],
            title=r[1],
            state=r[2],
            reason=r[3],
            container=r[4],
            size_bytes=r[5],
            duration_ms=r[6],
            width=r[7],
            height=r[8],
            uploader_name=r[9],
            mine=bool(r[10]),
            created_at=r[11],
            ready_at=r[12],
        )
        for r in rows
    ]
    kept = [c for c in items if c.state != "rejected"]
    with refusals():
        allowed = conn.execute("SELECT has_permission(%s, 'stratbook.edit')", (team,)).fetchone()
        demo = is_demo_seen(conn, settings, user)
        refusal: str | None
        if demo:
            refusal, allowed = "demo", None  # it reads only (`refuse_demo_writes`)
        elif settings.uploads_dir is None or settings.clip_store is None:
            refusal = "off"
        else:
            refusal = _refusal_now(conn, settings, team, 0)
            if refusal is None and _disk_full(settings, settings.clip_max_bytes):
                refusal = "disk_full"
    return ClipList(
        items=items,
        usage=Usage(
            clips=len(kept),
            bytes=sum(c.size_bytes for c in kept),
            max_clips=settings.clips_per_team,
            max_bytes=settings.clips_team_bytes,
        ),
        max_clip_bytes=settings.clip_max_bytes,
        max_seconds=settings.clip_max_seconds,
        can_edit=bool(allowed and allowed[0]),
        refusal=refusal,
    )


@dataclass(frozen=True)
class Ready:
    container: str
    video_key: str
    thumb_key: str
    sha256: str
    ready_at: dt.datetime


def _ready(db: Database, user: uuid.UUID, slug: str, clip: uuid.UUID) -> Ready:
    """The ready clip, read as the user (row-level security: a member who reads the team's
    matches, `matches.read`), in a transaction closed before the file is sent."""
    with db.transaction(user) as conn:
        team = _team(conn, slug)
        row = conn.execute(
            "SELECT container, video_key, thumb_key, sha256, ready_at FROM team_clip "
            "WHERE id = %s AND workspace_id = %s AND status = 'ready'",
            (clip, team),
        ).fetchone()
    if row is None:
        raise Refused(status.HTTP_404_NOT_FOUND, "clip_not_found")
    return Ready(*row)


def _file(store: ClipStore | None, key: str) -> Path:
    if store is None:
        raise Refused(status.HTTP_503_SERVICE_UNAVAILABLE, "off")
    try:
        return store.local_file(key)
    except ClipMissingError:
        log.error("clip file %s is missing from the store", key)
        raise Refused(status.HTTP_404_NOT_FOUND, "clip_not_found") from None
    except ClipStoreError:
        log.exception("clip store unavailable")
        raise Refused(status.HTTP_503_SERVICE_UNAVAILABLE, "store_unavailable") from None


class ClipFile(FileResponse):
    max_ranges = 1
    """A browser asks for one range at a time; a request for several gets the whole file (no
    multipart answer to build)."""


def _headers(found: Ready, part: str) -> dict[str, str]:
    return {
        **SECURITY,
        "Cache-Control": CACHE,
        "ETag": f'"{found.sha256[:32]}-{part}"',
        "Last-Modified": found.ready_at.astimezone(dt.UTC).strftime("%a, %d %b %Y %H:%M:%S GMT"),
    }


def _send(
    request: Request, store: ClipStore | None, key: str, media_type: str, found: Ready, part: str
) -> Response:
    """The file, or a 304 when the browser's copy is current (rights checked already): a
    revalidation costs a database read, not the file."""
    headers = _headers(found, part)
    if none_match(request.headers.get("if-none-match"), headers["ETag"]):
        return Response(status_code=status.HTTP_304_NOT_MODIFIED, headers=headers)
    return ClipFile(_file(store, key), media_type=media_type, headers=headers)


@router.get("/teams/{slug}/clips/{clip_id}", response_class=Response)
def clip_video(
    slug: Slug,
    clip_id: uuid.UUID,
    request: Request,
    db: DatabaseDep,
    user: UserDep,
    settings: SettingsDep,
) -> Response:
    """The clip's video, for a member who reads the team's matches (`matches.read`), with range
    requests (206). 404 `clip_not_found` until the worker made it ready, and for a member without
    `matches.read`."""
    found = _ready(db, user, slug, clip_id)
    return _send(
        request, settings.clip_store, found.video_key, MEDIA_TYPES[found.container], found, "v"
    )


@router.get("/teams/{slug}/clips/{clip_id}/thumbnail", response_class=Response)
def clip_thumbnail(
    slug: Slug,
    clip_id: uuid.UUID,
    request: Request,
    db: DatabaseDep,
    user: UserDep,
    settings: SettingsDep,
) -> Response:
    """The clip's thumbnail (JPEG), for a member who reads the team's matches (`matches.read`)."""
    found = _ready(db, user, slug, clip_id)
    return _send(request, settings.clip_store, found.thumb_key, "image/jpeg", found, "t")


@router.delete("/teams/{slug}/clips/{clip_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_clip(slug: Slug, clip_id: uuid.UUID, conn: ConnDep) -> None:
    """Deletes a clip of the team (`stratbook.edit`); the worker deletes its files next. 404
    `team_not_found` or `clip_not_found`, 403 `forbidden`."""
    team = team_id(conn, slug)
    with refusals():
        conn.execute("SELECT delete_team_clip(%s, %s)", (team, clip_id))
