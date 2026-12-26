# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The matches the signed-in user may see, and their details.

Queries run as the user (row-level security): a match the user may not see does not exist for
them (404), and its players are not visible either. Metric values are those of the current
version of each metric (`metric_current`), or of its former minor version while the match waits to
be analysed again (`READABLE`), with the default parameters.
"""

# No `from __future__ import annotations`: FastAPI reads the dependencies from the annotations.

import datetime as dt
import gzip
import hashlib
import io
import re
import uuid
from pathlib import Path as FilePath
from typing import Annotated, Any

import psycopg
from fastapi import APIRouter, Header, HTTPException, Path, Query, Response, status
from pydantic import BaseModel

from untraded_api.deps import ConnDep, SettingsDep, UserDep
from untraded_api.match_filters import Filtered, MapFilter, ModeFilter, filtered_page

router = APIRouter(prefix="/matches", tags=["matches"])

SteamId = Annotated[str, Path(pattern=r"^\d{1,20}$")]


class PlayerLine(BaseModel):
    """A player's headline numbers in one match (scope `match`)."""

    kills: float | None
    deaths: float | None
    adr: float | None
    kast: float | None
    hltv1: float | None
    untraded_deaths: float | None
    untraded: float | None
    """The Untraded Rating (beta); null for a match analysed before it existed."""
    level: float | None = None
    """The Untraded Rating level (what the player is worth, on the same scale); HLTV 1.0
    (`hltv1`) is kept for the API's readers but no longer shown on the site."""


class MatchSummary(BaseModel):
    id: uuid.UUID
    played_at: dt.datetime | None
    ended_at: dt.datetime | None
    mode: str
    status: str
    """`downloading`, `parsing`, `ready`, `failed` or `unavailable`."""
    map: str | None
    score_a: int | None
    score_b: int | None
    rounds_played: int | None
    my_team: str | None
    """`A` (started on CT) or `B`, when the user played the match."""
    my_result: str | None
    """`win`, `loss` or `tie`, when the user played and the match is parsed."""
    my_line: PlayerLine | None


class MatchList(Filtered):
    items: list[MatchSummary]
    limit: int
    offset: int


class Round(BaseModel):
    round: int
    winner_side: str | None
    winner_team: str | None
    reason: str
    ct_team: str
    score_a: int
    score_b: int
    is_overtime: bool
    bomb_site: str | None
    bomb_planted: bool


class Player(BaseModel):
    steam_id: str
    name: str
    team: str
    rank: int | None
    rounds_on_team: int
    line: PlayerLine


class MatchDetail(MatchSummary):
    team_a_name: str | None
    team_b_name: str | None
    tickrate: float | None
    unavailable: list[str]
    """Data the demo did not have (see the canonical tables' notes)."""
    error: str | None
    rounds: list[Round]
    players: list[Player]


class MetricValue(BaseModel):
    metric_id: str
    version: str
    name: str
    unit: str
    better: str
    """`higher`, `lower` or `neutral`: which way is an improvement."""
    scope: str
    """`match`, or the rounds played on one side: `ct`, `t`."""
    value: float | None


class PlayerMetrics(BaseModel):
    match_id: uuid.UUID
    steam_id: str
    metrics: list[MetricValue]


LINE = "w.kills, w.deaths, w.adr, w.kast, w.hltv1, w.untraded_deaths, w.untraded, w.level"


READABLE = """JOIN metric_current c ON c.metric_id = v.metric_id
     AND split_part(c.version, '.', 1) = split_part(v.version, '.', 1)"""
"""To join to one match's values (`v`): the metric's current version, or the one before it when only
the minor version moved. A match holds one version of each metric (`load_match` replaces its rows),
so while the matches are analysed again after an update, those still waiting keep the value they
had instead of showing none. Another major version is another scale: not shown. What compares
several matches (habits, references) reads the current version alone."""


def wide_line(match: str, steam_id: str) -> str:
    """The headline numbers of one player in one match, as `metric_wide_current` has them
    (scope `match`, `READABLE` versions, default parameters), to `LEFT JOIN LATERAL ... ON true`.

    The view is not joined: it groups the whole `metric_value` table, and a join on an
    aggregating view is not pushed down before the grouping, so every read aggregated every
    value of the database. Here the grouping only reads the player's rows, through the primary
    key (match_id, steam_id, scope, ...), under the same row-level security as the view (which
    runs with the reader's rights, 0002). An aggregate without GROUP BY always gives one row:
    `found` tells a player with values from one without, as the view's missing row did."""
    return f"""
    SELECT count(*) > 0 AS found,
           max(v.value) FILTER (WHERE v.metric_id = 'base.kills')  AS kills,
           max(v.value) FILTER (WHERE v.metric_id = 'base.deaths') AS deaths,
           max(v.value) FILTER (WHERE v.metric_id = 'base.adr')    AS adr,
           max(v.value) FILTER (WHERE v.metric_id = 'base.kast')   AS kast,
           max(v.value) FILTER (WHERE v.metric_id = 'rating.hltv1') AS hltv1,
           max(v.value) FILTER (WHERE v.metric_id = 'trade.untraded_deaths') AS untraded_deaths,
           max(v.value) FILTER (WHERE v.metric_id = 'rating.untraded') AS untraded,
           max(v.value) FILTER (WHERE v.metric_id = 'rating.untraded_level') AS level
    FROM metric_value v
    {READABLE}
    WHERE v.match_id = {match} AND v.steam_id = {steam_id}
      AND v.scope = 'match' AND v.params_hash = 'default'
    """


def summary_query(matches: str) -> str:
    """The summary of the matches `matches` selects (a table or a subquery, aliased `m`), with
    the user's team and line."""
    return f"""
SELECT m.id, m.played_at, m.ended_at, m.mode::text, m.status::text, m.map, m.score_a,
       m.score_b, m.rounds_played, mp.team, w.found, {LINE}
FROM {matches} m
LEFT JOIN match_player mp
       ON mp.match_id = m.id
      AND mp.steam_id = (SELECT steam_id FROM app_user WHERE id = %(user)s)
LEFT JOIN LATERAL ({wide_line("m.id", "mp.steam_id")}) w ON true
"""


# Every match, to filter with WHERE (a match page, a page of the list); the sessions cut their
# matches first (`summary_query` over a subquery).
SUMMARY = summary_query("match")


def line(values: tuple[Any, ...]) -> PlayerLine:
    kills, deaths, adr, kast, hltv1, untraded_deaths, untraded, level = values
    return PlayerLine(
        kills=kills,
        deaths=deaths,
        adr=adr,
        kast=kast,
        hltv1=hltv1,
        untraded_deaths=untraded_deaths,
        untraded=untraded,
        level=level,
    )


def result(team: str | None, score_a: int | None, score_b: int | None) -> str | None:
    if team is None or score_a is None or score_b is None:
        return None
    mine, theirs = (score_a, score_b) if team == "A" else (score_b, score_a)
    return "win" if mine > theirs else "loss" if mine < theirs else "tie"


def summary_fields(row: tuple[Any, ...]) -> dict[str, Any]:
    (id_, played_at, ended_at, mode, status_, map_, score_a, score_b, rounds, team, has_line) = row[
        :11
    ]
    return {
        "id": id_,
        "played_at": played_at,
        "ended_at": ended_at,
        "mode": mode,
        "status": status_,
        "map": map_,
        "score_a": score_a,
        "score_b": score_b,
        "rounds_played": rounds,
        "my_team": team,
        "my_result": result(team, score_a, score_b) if status_ == "ready" else None,
        "my_line": line(row[11:19]) if has_line else None,
    }


def match_rounds(conn: psycopg.Connection[Any], match_id: uuid.UUID) -> list[Round]:
    """The rounds of a match the user may see, in order (none for a match they may not)."""
    rows = conn.execute(
        """
        SELECT round, winner_side, winner_team::text, reason, ct_team::text, score_a, score_b,
               is_overtime, bomb_site::text, bomb_planted_tick IS NOT NULL
        FROM round WHERE match_id = %s ORDER BY round
        """,
        (match_id,),
    ).fetchall()
    return [
        Round(
            round=r[0],
            winner_side=r[1],
            winner_team=r[2],
            reason=r[3],
            ct_team=r[4],
            score_a=r[5],
            score_b=r[6],
            is_overtime=r[7],
            bomb_site=r[8],
            bomb_planted=r[9],
        )
        for r in rows
    ]


@router.get("")
def list_matches(
    conn: ConnDep,
    user: UserDep,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
    offset: Annotated[int, Query(ge=0)] = 0,
    mode: ModeFilter = None,
    map_: MapFilter = None,
) -> MatchList:
    """The user's own matches (their personal workspace's, reason `own`), most recent first, of one
    `mode` and one `map` when asked (`match_filters`).
    A team's matches, which row-level security also lets its members read, are not listed here:
    they belong to the team's space."""
    own = """FROM match m
             WHERE EXISTS (
                 SELECT 1 FROM workspace_match wm
                 JOIN workspace w ON w.id = wm.workspace_id
                 WHERE wm.match_id = m.id AND wm.reason = 'own'
                   AND w.kind = 'personal' AND w.created_by = %(user)s)"""
    # The page is cut first, so that the lines are only read for the matches it shows.
    ids, choices = filtered_page(conn, own, {"user": user}, limit, offset, mode, map_)
    rows = conn.execute(
        f"""{SUMMARY} WHERE m.id = ANY(%(ids)s)
            ORDER BY m.played_at DESC NULLS LAST, m.created_at DESC, m.id""",
        {"user": user, "ids": ids},
    ).fetchall()
    return MatchList(
        items=[MatchSummary(**summary_fields(row)) for row in rows],
        limit=limit,
        offset=offset,
        **dict(choices),
    )


@router.get("/{match_id}")
def get_match(match_id: uuid.UUID, conn: ConnDep, user: UserDep) -> MatchDetail:
    """One of the user's own matches (their personal workspace's, reason `own`), as the list
    gives them. A match the user reads only through a team is the team's: it is read on the
    team's route (`/teams/{slug}/matches/{id}`), and is a 404 here like any match they cannot
    see."""
    row = conn.execute(
        f"""{SUMMARY} WHERE m.id = %(match)s AND EXISTS (
                SELECT 1 FROM workspace_match wm
                JOIN workspace w ON w.id = wm.workspace_id
                WHERE wm.match_id = m.id AND wm.reason = 'own'
                  AND w.kind = 'personal' AND w.created_by = %(user)s)""",
        {"user": user, "match": match_id},
    )
    summary = row.fetchone()
    if summary is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "no such match")
    extra = conn.execute(
        "SELECT team_a_name, team_b_name, tickrate, unavailable, error FROM match WHERE id = %s",
        (match_id,),
    ).fetchone()
    assert extra is not None
    players = conn.execute(
        f"""
        SELECT mp.steam_id::text, mp.name, mp.team::text, mp.rank, mp.rounds_on_team, {LINE}
        FROM match_player mp
        LEFT JOIN LATERAL ({wide_line("mp.match_id", "mp.steam_id")}) w ON true
        WHERE mp.match_id = %s
        ORDER BY mp.team, coalesce(w.untraded, w.level) DESC NULLS LAST, mp.name
        """,
        (match_id,),
    ).fetchall()
    return MatchDetail(
        **summary_fields(summary),
        team_a_name=extra[0],
        team_b_name=extra[1],
        tickrate=extra[2],
        unavailable=list(extra[3]),
        error=extra[4],
        rounds=match_rounds(conn, match_id),
        players=[
            Player(
                steam_id=p[0],
                name=p[1],
                team=p[2],
                rank=p[3],
                rounds_on_team=p[4],
                line=line(p[5:13]),
            )
            for p in players
        ],
    )


def _replay_version(gzipped: bytes) -> int | None:
    """The format version of a stored replay: its first key (`untraded.replay.to_json_gz`)."""
    with gzip.GzipFile(fileobj=io.BytesIO(gzipped)) as file:
        head = file.read(32)
    found = re.match(rb'\{"version":(\d+)', head)
    return int(found[1]) if found else None


def replay_etag(content: bytes) -> str:
    """A strong validator of a stored replay: a hash of its bytes. The file is read whole anyway
    (about 40 kB gzipped) to check its version, so hashing it costs little more, and unlike mtime
    and size it changes exactly when the content does: a reanalysis that rewrites the same replay
    keeps the browser's copy, and one that changes it is never mistaken for the old one."""
    return '"' + hashlib.blake2b(content, digest_size=16).hexdigest() + '"'


def none_match(if_none_match: str | None, etag: str) -> bool:
    """Whether `If-None-Match` names `etag` (or is `*`): the weak comparison RFC 9110 asks for, so
    a proxy that weakened the tag (`W/`, the web's relay) still revalidates."""
    if if_none_match is None:
        return False
    tags = [tag.strip() for tag in if_none_match.split(",")]
    return "*" in tags or etag in (tag.removeprefix("W/") for tag in tags)


@router.get(
    "/{match_id}/rounds/{round_number}/replay",
    response_class=Response,
    responses={200: {"content": {"application/json": {}}}, 304: {}},
)
def get_replay(
    match_id: uuid.UUID,
    round_number: Annotated[int, Path(ge=0, le=200)],
    conn: ConnDep,
    settings: SettingsDep,
    v: Annotated[int | None, Query(ge=1)] = None,
    if_none_match: Annotated[str | None, Header()] = None,
) -> Response:
    """A round as the 2D viewer replays it (`untraded.replay`, format `version`), gzipped.
    404 when the match is not one the user may see, or has no replay for that round.

    `v` is the format version the viewer reads, and so part of the address the browser caches
    the replay under: a replay written in another version is a 404 that is not kept, so that a
    viewer newer than the replays never caches an old one under its own version.

    The answer carries an `ETag`, and a matching `If-None-Match` is a 304 without a body. It is
    kept a day, then revalidated (not `immutable`: a reanalysis rewrites the file); a day, not
    more, because the site signs out and erases from its server, so the `Clear-Site-Data` of those
    answers does not reach the browser, and what an erased account left in it must not last. The 304
    comes only after the match is found as the user (row-level security): someone who may not
    see the match gets the same 404 with or without the header, never a hint that it exists."""
    row = conn.execute("SELECT parquet_prefix FROM match WHERE id = %s", (match_id,)).fetchone()
    if row is None or row[0] is None or settings.store_dir is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "no such replay")
    path = FilePath(settings.store_dir, *row[0].split("/"), "replay", f"{round_number}.json.gz")
    if not path.is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND, "no such replay")
    content = path.read_bytes()
    if v is not None and _replay_version(content) != v:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND,
            "no replay in this version",
            headers={"Cache-Control": "no-store"},
        )
    etag = replay_etag(content)
    headers = {
        "ETag": etag,
        "Cache-Control": "private, max-age=86400",
        # Per account: a browser shared by two players asks again rather than serve one's copy
        # to the other.
        "Vary": "Cookie",
    }
    if none_match(if_none_match, etag):
        return Response(status_code=status.HTTP_304_NOT_MODIFIED, headers=headers)
    return Response(
        content=content,
        media_type="application/json",
        headers={"Content-Encoding": "gzip", **headers},
    )


@router.get("/{match_id}/players/{steam_id}")
def get_player_metrics(match_id: uuid.UUID, steam_id: SteamId, conn: ConnDep) -> PlayerMetrics:
    """Every value metric of one player in one match, on each scope."""
    played = conn.execute(
        "SELECT 1 FROM match_player WHERE match_id = %s AND steam_id = %s",
        (match_id, int(steam_id)),
    ).fetchone()
    if played is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "no such player in a visible match")
    rows = conn.execute(
        f"""
        SELECT v.metric_id, v.version, d.name, d.unit, d.better, v.scope::text, v.value
        FROM metric_value v
        {READABLE}
        JOIN metric_definition d ON d.metric_id = v.metric_id AND d.version = v.version
        WHERE v.match_id = %s AND v.steam_id = %s AND v.params_hash = 'default'
        ORDER BY v.metric_id, v.scope
        """,
        (match_id, int(steam_id)),
    ).fetchall()
    return PlayerMetrics(
        match_id=match_id,
        steam_id=steam_id,
        metrics=[
            MetricValue(
                metric_id=r[0],
                version=r[1],
                name=r[2],
                unit=r[3],
                better=r[4],
                scope=r[5],
                value=r[6],
            )
            for r in rows
        ],
    )


class RatingPart(BaseModel):
    part: str
    """`shooting`, `utility`, `trade`, `objective`, `taken`, `team`, `balance` (the round
    recentring) or `baseline` (1.00): the parts add up to the rating."""
    points: float


class RatingDetail(BaseModel):
    """The Untraded Rating of one player in one match (scope `match`), and where it comes from."""

    value: float | None
    """The match rating: what the player's actions were worth."""
    margin: float | None
    """Half-width of its 95 % interval."""
    rounds: int | None
    parts: list[RatingPart]
    level: float | None = None
    """The level: what the player is worth, on the same scale (closer to 1.00)."""


@router.get("/{match_id}/players/{steam_id}/rating")
def get_player_rating(match_id: uuid.UUID, steam_id: SteamId, conn: ConnDep) -> RatingDetail:
    """The Untraded Rating of a player in a match, its margin and its parts by action. Its
    values are null for a match analysed before the rating existed."""
    played = conn.execute(
        "SELECT rounds_on_team FROM match_player WHERE match_id = %s AND steam_id = %s",
        (match_id, int(steam_id)),
    ).fetchone()
    if played is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "no such player in a visible match")
    values = dict(
        conn.execute(
            f"""
            SELECT v.metric_id, v.value
            FROM metric_value v {READABLE}
            WHERE v.match_id = %s AND v.steam_id = %s AND v.params_hash = 'default'
              AND v.scope = 'match'
              AND v.metric_id IN ('rating.untraded', 'rating.untraded_level')
            """,
            (match_id, int(steam_id)),
        ).fetchall()
    )
    tables = dict(
        conn.execute(
            f"""
            SELECT v.metric_id, v.rows
            FROM metric_table_value v {READABLE}
            WHERE v.match_id = %s AND v.steam_id = %s AND v.params_hash = 'default'
              AND v.metric_id IN ('rating.untraded_parts', 'rating.untraded_margin')
            """,
            (match_id, int(steam_id)),
        ).fetchall()
    )
    margin_rows: list[dict[str, Any]] = tables.get("rating.untraded_margin") or []
    margin = margin_rows[0] if margin_rows else {}
    parts: list[dict[str, Any]] = tables.get("rating.untraded_parts") or []
    return RatingDetail(
        value=values.get("rating.untraded"),
        margin=_number(margin.get("margin")),
        rounds=margin.get("rounds") if isinstance(margin.get("rounds"), int) else played[0],
        parts=[
            RatingPart(part=str(r["part"]), points=points)
            for r in parts
            if isinstance(r, dict)
            and "part" in r
            and (points := _number(r.get("points"))) is not None
        ],
        level=_number(values.get("rating.untraded_level")),
    )


def _number(value: Any) -> float | None:
    """A stored number, or None for a null (the worker stores NaN and infinity as null)."""
    return float(value) if isinstance(value, int | float) else None
