# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A team's stratbook: lineups, strats and execs, per map.

One rule per role (migration 0029, ADR 0012): a member who reads the team's matches
(`matches.read`) reads the whole stratbook, through row-level security; `stratbook.edit` writes
all of it. The routes check membership (404 `team_not_found`) and `matches.read` (403
`forbidden`) first, as the team's other routes do, then read through the policies.

A write sends the whole element and gets it back as stored. Each is one database function that
checks `stratbook.edit`, the texts, the caps, who a step is for and which clip the element
carries, and raises a stable code (`deps.refusals`). The models below only bound what a request
may carry: the database decides what is valid, so every refusal has its code. The texts are
stored and returned as plain text; the site never renders them as HTML, shows `setpos` as text to
copy, and opens `video_url` in a new tab, never inside the page.

An element is signed with the name its author had, null once their account is erased ("former
member" on the site). A step or a task is for the whole team (`who` null), a role in the game,
or a player of the roster, whose name is kept as it was.

The clip an element carries is sent and read by the clip routes (`clips.py`); deleting the
element, or giving it another clip, deletes the clip.
"""

# No `from __future__ import annotations`: FastAPI reads the dependencies from the annotations.

import datetime as dt
import uuid
from typing import Annotated, Any, Literal

import psycopg
from fastapi import APIRouter, HTTPException, Query, status
from psycopg.types.json import Jsonb
from pydantic import BaseModel, Field

from untraded_api.deps import ConnDep, SettingsDep, UserDep, is_demo_seen, refusals
from untraded_api.team_matches import readable_team
from untraded_api.teams import Slug

router = APIRouter(tags=["teams"])

BASE = "/teams/{slug}/stratbook"

# Bounds on what a request may carry; the database checks the real limits (migration 0029).
LINE_MAX = 1_000
NOTES_MAX = 10_000
URL_MAX = 2_000
LIST_MAX = 50

Line = Annotated[str, Field(max_length=LINE_MAX)]
MapQuery = Annotated[str, Query(alias="map", max_length=64)]


class ClipRef(BaseModel):
    """The clip an element carries; its video and thumbnail are the clip routes'."""

    id: uuid.UUID
    status: Literal["pending", "ready", "rejected"]
    duration_ms: int | None
    has_thumbnail: bool


class WhoRole(BaseModel):
    kind: Literal["role"] = "role"
    role: str


class WhoPlayer(BaseModel):
    kind: Literal["player"] = "player"
    user_id: uuid.UUID
    name: str
    """The player's name when the step was given to them."""


Who = WhoRole | WhoPlayer | None


class Lineup(BaseModel):
    id: uuid.UUID
    map: str
    side: str
    site: str
    grenade: str
    throw: str
    title: str
    from_text: str
    aim_text: str
    setpos: str | None
    clip_id: uuid.UUID | None
    video_url: str | None
    clip: ClipRef | None
    author_name: str | None
    """Null once the author's account is erased."""
    created_at: dt.datetime
    updated_at: dt.datetime


class StratStep(BaseModel):
    who: Who
    text: str


class Strat(BaseModel):
    id: uuid.UUID
    map: str
    side: str
    kind: str
    title: str
    steps: list[StratStep]
    notes: str
    tags: list[str]
    clip_id: uuid.UUID | None
    video_url: str | None
    clip: ClipRef | None
    author_name: str | None
    created_at: dt.datetime
    updated_at: dt.datetime


class ExecTask(BaseModel):
    who: Who
    text: str
    lineup_id: uuid.UUID | None


class Exec(BaseModel):
    id: uuid.UUID
    map: str
    side: str
    site: str
    title: str
    timing: str
    tasks: list[ExecTask]
    steps: list[str]
    notes: str
    clip_id: uuid.UUID | None
    video_url: str | None
    clip: ClipRef | None
    author_name: str | None
    created_at: dt.datetime
    updated_at: dt.datetime


class MapCount(BaseModel):
    map: str
    lineups: int
    strats: int
    execs: int


class RosterPlayer(BaseModel):
    user_id: uuid.UUID
    name: str


class Stratbook(BaseModel):
    can_edit: bool
    """Whether the user holds `stratbook.edit`."""
    maps: list[MapCount]
    """Every map a stratbook covers, in a fixed order, with what the team wrote for it."""
    roster: list[RosterPlayer]
    """The players a step or a task can be given to."""


class WhoIn(BaseModel):
    """`{"kind": "role", "role": ...}` or `{"kind": "player", "user_id": ...}`; a `name` sent
    back is ignored."""

    kind: str = Field(max_length=16)
    role: str | None = Field(default=None, max_length=32)
    user_id: str | None = Field(default=None, max_length=64)


class LineupIn(BaseModel):
    map: Line
    side: Line
    site: Line
    grenade: Line
    throw: Line
    title: Line
    from_text: Line = ""
    aim_text: Line = ""
    setpos: Line | None = None
    clip_id: uuid.UUID | None = None
    video_url: Annotated[str, Field(max_length=URL_MAX)] | None = None


class StratStepIn(BaseModel):
    who: WhoIn | None = None
    text: Line


class StratIn(BaseModel):
    map: Line
    side: Line
    kind: Line
    title: Line
    steps: list[StratStepIn] = Field(default_factory=list, max_length=LIST_MAX)
    notes: str = Field(default="", max_length=NOTES_MAX)
    tags: list[Line] = Field(default_factory=list, max_length=LIST_MAX)
    clip_id: uuid.UUID | None = None
    video_url: Annotated[str, Field(max_length=URL_MAX)] | None = None


class ExecTaskIn(BaseModel):
    who: WhoIn | None = None
    text: Line
    lineup_id: str | None = Field(default=None, max_length=64)


class ExecIn(BaseModel):
    map: Line
    side: Line
    site: Line
    title: Line
    timing: Line = ""
    tasks: list[ExecTaskIn] = Field(default_factory=list, max_length=LIST_MAX)
    steps: list[Line] = Field(default_factory=list, max_length=LIST_MAX)
    notes: str = Field(default="", max_length=NOTES_MAX)
    clip_id: uuid.UUID | None = None
    video_url: Annotated[str, Field(max_length=URL_MAX)] | None = None


# ===========================================================================================
# Reading
# ===========================================================================================

CLIP = "c.id, c.status, c.duration_ms, c.thumb_key IS NOT NULL"
"""The carried clip's columns, from `team_clip c` joined on the element's `clip_id`."""
WHO = "'role', t.who_role, 'user_id', t.who_user, 'name', t.who_name, 'text', t.body"

LINEUPS = f"""
SELECT e.id, e.map, e.side, e.site, e.grenade, e.throw, e.title, e.from_text, e.aim_text,
       e.setpos, e.video_url, e.author_name, e.created_at, e.updated_at, {CLIP}
FROM team_lineup e
LEFT JOIN team_clip c ON c.id = e.clip_id AND c.workspace_id = e.workspace_id
"""
STRATS = f"""
SELECT e.id, e.map, e.side, e.kind, e.title, e.notes, e.tags,
       coalesce((SELECT jsonb_agg(jsonb_build_object({WHO}) ORDER BY t.seq)
                 FROM team_strat_step t WHERE t.strat_id = e.id), '[]'::jsonb),
       e.video_url, e.author_name, e.created_at, e.updated_at, {CLIP}
FROM team_strat e
LEFT JOIN team_clip c ON c.id = e.clip_id AND c.workspace_id = e.workspace_id
"""
EXECS = f"""
SELECT e.id, e.map, e.side, e.site, e.title, e.timing, e.steps, e.notes,
       coalesce((SELECT jsonb_agg(jsonb_build_object({WHO}, 'lineup_id', t.lineup_id)
                                  ORDER BY t.seq)
                 FROM team_exec_task t WHERE t.exec_id = e.id), '[]'::jsonb),
       e.video_url, e.author_name, e.created_at, e.updated_at, {CLIP}
FROM team_exec e
LEFT JOIN team_clip c ON c.id = e.clip_id AND c.workspace_id = e.workspace_id
"""
ONE = "WHERE e.id = %s AND e.workspace_id = %s"
OF_MAP = "WHERE e.workspace_id = %s AND e.map = %s ORDER BY e.created_at DESC, e.id"
"""The newest first; the id breaks ties."""


def _clip(row: tuple[Any, ...]) -> dict[str, Any]:
    """The last four columns of a row (`CLIP`), as the element's `clip_id` and `clip`."""
    clip_id, clip_status, duration, thumbnail = row[-4:]
    if clip_id is None:
        return {"clip_id": None, "clip": None}
    return {
        "clip_id": clip_id,
        "clip": ClipRef(
            id=clip_id, status=clip_status, duration_ms=duration, has_thumbnail=bool(thumbnail)
        ),
    }


def _who(step: dict[str, Any]) -> WhoRole | WhoPlayer | None:
    if step["user_id"] is not None:
        return WhoPlayer(user_id=step["user_id"], name=step["name"])
    if step["role"] is not None:
        return WhoRole(role=step["role"])
    return None


def _lineup(row: tuple[Any, ...]) -> Lineup:
    return Lineup(
        id=row[0],
        map=row[1],
        side=row[2],
        site=row[3],
        grenade=row[4],
        throw=row[5],
        title=row[6],
        from_text=row[7],
        aim_text=row[8],
        setpos=row[9],
        video_url=row[10],
        author_name=row[11],
        created_at=row[12],
        updated_at=row[13],
        **_clip(row),
    )


def _strat(row: tuple[Any, ...]) -> Strat:
    return Strat(
        id=row[0],
        map=row[1],
        side=row[2],
        kind=row[3],
        title=row[4],
        notes=row[5],
        tags=list(row[6]),
        steps=[StratStep(who=_who(s), text=s["text"]) for s in row[7]],
        video_url=row[8],
        author_name=row[9],
        created_at=row[10],
        updated_at=row[11],
        **_clip(row),
    )


def _exec(row: tuple[Any, ...]) -> Exec:
    return Exec(
        id=row[0],
        map=row[1],
        side=row[2],
        site=row[3],
        title=row[4],
        timing=row[5],
        steps=list(row[6]),
        notes=row[7],
        tasks=[ExecTask(who=_who(t), text=t["text"], lineup_id=t["lineup_id"]) for t in row[8]],
        video_url=row[9],
        author_name=row[10],
        created_at=row[11],
        updated_at=row[12],
        **_clip(row),
    )


def known_map(conn: psycopg.Connection[Any], map_id: str) -> str:
    """422 `map_invalid` unless the stratbook covers the map."""
    # A NUL character is no text for PostgreSQL: refused here, not by the driver.
    row = (
        None
        if "\x00" in map_id
        else conn.execute("SELECT %s = ANY (team_stratbook_maps())", (map_id,)).fetchone()
    )
    if row is None or not row[0]:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "map_invalid")
    return map_id


def _one(
    conn: psycopg.Connection[Any], query: str, team: uuid.UUID, element: uuid.UUID, missing: str
) -> tuple[Any, ...]:
    row: tuple[Any, ...] | None = conn.execute(f"{query} {ONE}", (element, team)).fetchone()
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, missing)
    return row


@router.get(BASE)
def stratbook(slug: Slug, conn: ConnDep, user: UserDep, settings: SettingsDep) -> Stratbook:
    """What the team's stratbook holds per map, whether the user may write it, and whom a step or a
    task may be given to: the roster's players who agreed to the team, listed to those who may
    write only. For a member with `matches.read`. 404 `team_not_found`, 403 `forbidden`."""
    team = readable_team(conn, slug)
    allowed = conn.execute("SELECT has_permission(%s, 'stratbook.edit')", (team,)).fetchone()
    maps = conn.execute(
        """
        SELECT m.map,
               (SELECT count(*) FROM team_lineup e WHERE e.workspace_id = %(t)s AND e.map = m.map),
               (SELECT count(*) FROM team_strat e WHERE e.workspace_id = %(t)s AND e.map = m.map),
               (SELECT count(*) FROM team_exec e WHERE e.workspace_id = %(t)s AND e.map = m.map)
        FROM unnest(team_stratbook_maps()) WITH ORDINALITY m(map, n)
        ORDER BY m.n
        """,
        {"t": team},
    ).fetchall()
    # The demo account reads only (`refuse_demo_writes`).
    can_edit = bool(allowed and allowed[0]) and not is_demo_seen(conn, settings, user)
    roster = conn.execute(
        """
        SELECT u.id, left(coalesce(nullif(btrim(u.display_name), ''), 'Player'), 64)
        FROM roster ro
        JOIN roster_member rm ON rm.roster_id = ro.id AND rm.valid_to IS NULL
        JOIN app_user u ON u.steam_id = rm.steam_id AND u.deleted_at IS NULL
        JOIN membership m ON m.workspace_id = ro.workspace_id AND m.user_id = u.id AND m.active
        WHERE ro.workspace_id = %s AND %s
        ORDER BY CASE rm.role WHEN 'starter' THEN 0 ELSE 1 END, lower(u.display_name), u.id
        """,
        (team, can_edit),
    ).fetchall()
    return Stratbook(
        can_edit=can_edit,
        maps=[MapCount(map=m[0], lineups=m[1], strats=m[2], execs=m[3]) for m in maps],
        roster=[RosterPlayer(user_id=r[0], name=r[1]) for r in roster],
    )


@router.get(f"{BASE}/lineups")
def list_lineups(slug: Slug, conn: ConnDep, map_id: MapQuery) -> list[Lineup]:
    """The team's lineups on a map, newest first. 422 `map_invalid`."""
    team = readable_team(conn, slug)
    rows = conn.execute(f"{LINEUPS} {OF_MAP}", (team, known_map(conn, map_id))).fetchall()
    return [_lineup(row) for row in rows]


@router.get(f"{BASE}/strats")
def list_strats(slug: Slug, conn: ConnDep, map_id: MapQuery) -> list[Strat]:
    """The team's strats on a map, newest first. 422 `map_invalid`."""
    team = readable_team(conn, slug)
    rows = conn.execute(f"{STRATS} {OF_MAP}", (team, known_map(conn, map_id))).fetchall()
    return [_strat(row) for row in rows]


@router.get(f"{BASE}/execs")
def list_execs(slug: Slug, conn: ConnDep, map_id: MapQuery) -> list[Exec]:
    """The team's execs on a map, newest first. 422 `map_invalid`."""
    team = readable_team(conn, slug)
    rows = conn.execute(f"{EXECS} {OF_MAP}", (team, known_map(conn, map_id))).fetchall()
    return [_exec(row) for row in rows]


# ===========================================================================================
# Writing (each through its database function)
# ===========================================================================================


def sendable(body: BaseModel) -> None:
    """422 `text_invalid` for a text PostgreSQL cannot hold (a NUL character): the database
    refuses the other characters a text may not have (`review_unsafe`)."""

    def holds_nul(value: object) -> bool:
        if isinstance(value, str):
            return "\x00" in value
        if isinstance(value, dict):
            return any(holds_nul(v) for v in value.values())
        if isinstance(value, list):
            return any(holds_nul(v) for v in value)
        return False

    if holds_nul(body.model_dump()):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "text_invalid")


def _who_json(who: WhoIn | None) -> dict[str, Any] | None:
    if who is None:
        return None
    return {
        "kind": who.kind,
        "role": who.role,
        "user_id": who.user_id.strip().lower() if who.user_id is not None else None,
    }


def save_lineup(
    conn: psycopg.Connection[Any], team: uuid.UUID, target: uuid.UUID | None, body: LineupIn
) -> Lineup:
    sendable(body)
    with refusals():
        row = conn.execute(
            "SELECT save_team_lineup(%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
            (
                team,
                target,
                body.map,
                body.side,
                body.site,
                body.grenade,
                body.throw,
                body.title,
                body.from_text,
                body.aim_text,
                body.setpos,
                body.clip_id,
                body.video_url,
            ),
        ).fetchone()
    assert row is not None
    return _lineup(_one(conn, LINEUPS, team, row[0], "lineup_not_found"))


def save_strat(
    conn: psycopg.Connection[Any], team: uuid.UUID, target: uuid.UUID | None, body: StratIn
) -> Strat:
    sendable(body)
    steps = [{"who": _who_json(s.who), "text": s.text} for s in body.steps]
    with refusals():
        row = conn.execute(
            "SELECT save_team_strat(%s, %s, %s, %s, %s, %s, %s, %s, %s::text[], %s, %s)",
            (
                team,
                target,
                body.map,
                body.side,
                body.kind,
                body.title,
                Jsonb(steps),
                body.notes,
                body.tags,
                body.clip_id,
                body.video_url,
            ),
        ).fetchone()
    assert row is not None
    return _strat(_one(conn, STRATS, team, row[0], "strat_not_found"))


def save_exec(
    conn: psycopg.Connection[Any], team: uuid.UUID, target: uuid.UUID | None, body: ExecIn
) -> Exec:
    sendable(body)
    tasks = [
        {
            "who": _who_json(t.who),
            "text": t.text,
            "lineup_id": t.lineup_id.strip().lower() if t.lineup_id is not None else None,
        }
        for t in body.tasks
    ]
    with refusals():
        row = conn.execute(
            "SELECT save_team_exec(%s, %s, %s, %s, %s, %s, %s, %s, %s::text[], %s, %s, %s)",
            (
                team,
                target,
                body.map,
                body.side,
                body.site,
                body.title,
                body.timing,
                Jsonb(tasks),
                body.steps,
                body.notes,
                body.clip_id,
                body.video_url,
            ),
        ).fetchone()
    assert row is not None
    return _exec(_one(conn, EXECS, team, row[0], "exec_not_found"))


@router.post(f"{BASE}/lineups", status_code=status.HTTP_201_CREATED)
def create_lineup(slug: Slug, body: LineupIn, conn: ConnDep) -> Lineup:
    """A new lineup (`stratbook.edit`); 409 `stratbook_full` past 300."""
    return save_lineup(conn, readable_team(conn, slug), None, body)


@router.put(f"{BASE}/lineups/{{lineup_id}}")
def replace_lineup(slug: Slug, lineup_id: uuid.UUID, body: LineupIn, conn: ConnDep) -> Lineup:
    """Replaces a lineup whole; a clip it no longer carries is deleted."""
    return save_lineup(conn, readable_team(conn, slug), lineup_id, body)


@router.delete(f"{BASE}/lineups/{{lineup_id}}", status_code=status.HTTP_204_NO_CONTENT)
def delete_lineup(slug: Slug, lineup_id: uuid.UUID, conn: ConnDep) -> None:
    """Deletes a lineup and the clip it carries; the tasks that used it keep their text."""
    team = readable_team(conn, slug)
    with refusals():
        conn.execute("SELECT delete_team_lineup(%s, %s)", (team, lineup_id))


@router.post(f"{BASE}/strats", status_code=status.HTTP_201_CREATED)
def create_strat(slug: Slug, body: StratIn, conn: ConnDep) -> Strat:
    """A new strat (`stratbook.edit`); 409 `stratbook_full` past 150."""
    return save_strat(conn, readable_team(conn, slug), None, body)


@router.put(f"{BASE}/strats/{{strat_id}}")
def replace_strat(slug: Slug, strat_id: uuid.UUID, body: StratIn, conn: ConnDep) -> Strat:
    """Replaces a strat whole, its steps included."""
    return save_strat(conn, readable_team(conn, slug), strat_id, body)


@router.delete(f"{BASE}/strats/{{strat_id}}", status_code=status.HTTP_204_NO_CONTENT)
def delete_strat(slug: Slug, strat_id: uuid.UUID, conn: ConnDep) -> None:
    team = readable_team(conn, slug)
    with refusals():
        conn.execute("SELECT delete_team_strat(%s, %s)", (team, strat_id))


@router.post(f"{BASE}/execs", status_code=status.HTTP_201_CREATED)
def create_exec(slug: Slug, body: ExecIn, conn: ConnDep) -> Exec:
    """A new exec (`stratbook.edit`); 409 `stratbook_full` past 150."""
    return save_exec(conn, readable_team(conn, slug), None, body)


@router.put(f"{BASE}/execs/{{exec_id}}")
def replace_exec(slug: Slug, exec_id: uuid.UUID, body: ExecIn, conn: ConnDep) -> Exec:
    """Replaces an exec whole, its tasks and steps included."""
    return save_exec(conn, readable_team(conn, slug), exec_id, body)


@router.delete(f"{BASE}/execs/{{exec_id}}", status_code=status.HTTP_204_NO_CONTENT)
def delete_exec(slug: Slug, exec_id: uuid.UUID, conn: ConnDep) -> None:
    team = readable_team(conn, slug)
    with refusals():
        conn.execute("SELECT delete_team_exec(%s, %s)", (team, exec_id))
