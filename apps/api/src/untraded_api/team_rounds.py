# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A team's rounds over its matches, filtered by situation: the list a coach reviews from, and
what every number of the team's stats opens on.

The list holds exactly the rounds the team's stats count. It starts from the same matches
(`team_stats.FILTERED`: the team sees them, our side is known, their team metrics are current;
the others are only counted in `pending`) and applies the definitions of the team metrics
(`untraded.metrics.team`) to the rows the worker keeps per round: a round counts when its winner
is known, a bomb planted once the round was decided is no plant, and the players alive at the
plant are those of the round not dead at its tick. A test holds the two together, number by
number, on analysed fixtures.

Reading takes being a member (404 `team_not_found`) and `matches.read` (403 `forbidden`). A match
the team does not see is in no row and in no total. No player is named, ours or theirs.
"""

# No `from __future__ import annotations`: FastAPI reads the dependencies from the annotations.

import datetime as dt
import uuid
from dataclasses import dataclass
from typing import Annotated, Any, Literal

import psycopg
from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel

from untraded_api.deps import ConnDep
from untraded_api.team_matches import readable_team
from untraded_api.team_review import ReviewPermissions, permissions
from untraded_api.team_stats import (
    CHOSEN,
    DEFAULT_DAYS,
    FILTERED,
    MAP,
    MAX_DAYS,
    TAKE_MAPS,
    MatchType,
)
from untraded_api.teams import Slug

router = APIRouter(tags=["teams"])

Buy = Literal["pistol", "eco", "semi", "force", "full"]
Plant = Literal["A", "B", "unknown", "none"]
Outcome = Literal["won", "lost"]
SITUATION = r"^[0-9]{1,2}v[0-9]{1,2}$"
TAG = r"^[^\x00-\x1f\x7f]{1,32}$"
"""A tag as the database keeps them: no control character (PostgreSQL refuses a NUL)."""


class TeamRound(BaseModel):
    match_id: uuid.UUID
    round: int
    map: str | None
    played_at: dt.datetime
    mode: str
    match_score_us: int | None
    """The match's final score, from our side."""
    match_score_them: int | None
    score_us: int
    """The score as the round starts."""
    score_them: int
    side: Literal["CT", "T"]
    won: bool
    reason: str
    buy: Buy
    enemy_buy: Buy
    plant: Plant
    us: int | None
    """Our players alive at the plant; null without a plant."""
    them: int | None
    opening: Outcome | None
    """Whose first kill after freeze-time end: ours (`won`) or theirs; null when there is none, or
    when neither its killer nor its victim is a player of the round."""
    tags: list[str]
    comments: int


class TeamRoundList(BaseModel):
    items: list[TeamRound]
    limit: int
    offset: int
    total: int
    """The rounds the filters keep, on every page."""
    won: int
    matches: int
    """The matches with at least one of these rounds."""
    pending: int
    """As in the team's stats: matches whose team metrics are missing or older, left out."""
    maps: list[str]
    """The maps of the period and type, for the map filter."""
    permissions: ReviewPermissions


@dataclass(frozen=True)
class RoundFilters:
    """What to keep of the rounds of the chosen matches; `None` keeps everything."""

    side: str | None = None
    buy: str | None = None
    enemy_buy: str | None = None
    plant: str | None = None
    situation: str | None = None
    opening: str | None = None
    result: str | None = None
    tag: str | None = None


# The plant that counts, as `untraded.metrics.team`: before the round's end, the defuse and the
# explosion (`least` leaves out the nulls).
PLANT = """
SELECT CASE WHEN r.bomb_planted_tick
                 < least(r.end_tick, r.bomb_defused_tick, r.bomb_exploded_tick)
            THEN r.bomb_planted_tick END AS tick
"""


def _buy(team: str) -> str:
    """The buy of one side of a round `r`. A side with nobody at freeze-time end has no player's
    row to read it from: it takes what the round model gives it (`untraded.derive.buys`, with its
    default thresholds), which the team metrics count: a pistol round, a force after a round not
    won, else a semi-buy."""
    return f"""
coalesce(max(rp.buy_type) FILTER (WHERE rp.team {team} s.our),
         CASE WHEN r.round IN (1, 13) THEN 'pistol'
              WHEN (SELECT b.winner_team IS NULL OR NOT b.winner_team {team} s.our FROM round b
                    WHERE b.match_id = r.match_id AND b.round < r.round
                    ORDER BY b.round DESC LIMIT 1) THEN 'force'
              ELSE 'semi' END)
"""


# What the players of a round `r` (our side `s.our`, the plant `p.tick`) say of it. A player dies
# once in a round (`round_player.death_tick`; the bot they take over is nobody's death).
FACTS = f"""
SELECT {_buy("=")} AS buy,
       {_buy("<>")} AS enemy_buy,
       count(*) FILTER (WHERE rp.team = s.our AND p.tick IS NOT NULL
                          AND (rp.death_tick IS NULL OR rp.death_tick > p.tick)) AS us,
       count(*) FILTER (WHERE rp.team <> s.our AND p.tick IS NOT NULL
                          AND (rp.death_tick IS NULL OR rp.death_tick > p.tick)) AS them,
       CASE WHEN bool_or(CASE WHEN rp.team = s.our THEN rp.opening_kill
                              ELSE rp.opening_death END) THEN 'won'
            WHEN bool_or(CASE WHEN rp.team = s.our THEN rp.opening_death
                              ELSE rp.opening_kill END) THEN 'lost' END AS opening
FROM round_player rp
WHERE rp.match_id = r.match_id AND rp.round = r.round
"""

ON_ROUND = {
    "side": "(r.ct_team = s.our) = (%(side)s = 'CT')",
    "result": "(r.winner_team = s.our) = (%(result)s = 'won')",
    "plant": """CASE %(plant)s WHEN 'any' THEN p.tick IS NOT NULL
                               WHEN 'none' THEN p.tick IS NULL
                               ELSE p.tick IS NOT NULL
                                    AND coalesce(r.bomb_site, 'unknown') = %(plant)s END""",
    "tag": """EXISTS (SELECT 1 FROM review_tag t
                      WHERE t.workspace_id = %(team)s AND t.match_id = r.match_id
                        AND t.round = r.round AND lower(t.label) = lower(%(tag)s))""",
}
"""The filters read on the round itself."""
ON_PLAYERS = {
    "buy": "f.buy = %(buy)s",
    "enemy_buy": "f.enemy_buy = %(enemy_buy)s",
    "situation": "p.tick IS NOT NULL AND f.us = %(us)s AND f.them = %(them)s",
    "opening": "f.opening = %(opening)s",
}
"""The filters read on the round's players: their rows are only read for the whole selection when
one of these is asked, else for the page alone."""


def _listed(filters: RoundFilters) -> str:
    on_round = [sql for name, sql in ON_ROUND.items() if getattr(filters, name) is not None]
    on_players = [sql for name, sql in ON_PLAYERS.items() if getattr(filters, name) is not None]
    facts = f"CROSS JOIN LATERAL ({FACTS}) f" if on_players else ""
    where = " AND ".join(f"({sql})" for sql in on_round + on_players) or "true"
    return f"""
SELECT r.match_id, r.round, s.our, s.played_at, r.winner_team = s.our AS won
FROM unnest(%(ids)s::uuid[], %(ours)s::text[], %(dates)s::timestamptz[]) s(id, our, played_at)
JOIN round r ON r.match_id = s.id AND r.winner_team IS NOT NULL
CROSS JOIN LATERAL ({PLANT}) p
{facts}
WHERE {where}
"""


def _page(filters: RoundFilters) -> str:
    """The totals (always one row) beside the page's rounds (none past the end)."""
    return f"""
WITH listed AS MATERIALIZED ({_listed(filters)}),
totals AS (
    SELECT count(*) AS total, count(*) FILTER (WHERE won) AS won,
           count(DISTINCT match_id) AS matches
    FROM listed
),
page AS (
    SELECT * FROM listed ORDER BY played_at DESC, match_id, round
    LIMIT %(limit)s OFFSET %(offset)s
)
SELECT totals.total, totals.won, totals.matches, rows.*
FROM totals LEFT JOIN (
    SELECT s.match_id, s.round, m.map, s.played_at, m.mode::text,
           CASE s.our WHEN 'A' THEN m.score_a ELSE m.score_b END AS match_us,
           CASE s.our WHEN 'A' THEN m.score_b ELSE m.score_a END AS match_them,
           greatest(0, CASE s.our WHEN 'A' THEN r.score_a ELSE r.score_b END
                       - s.won::integer) AS us_before,
           greatest(0, CASE s.our WHEN 'A' THEN r.score_b ELSE r.score_a END
                       - (NOT s.won)::integer) AS them_before,
           CASE WHEN r.ct_team = s.our THEN 'CT' ELSE 'T' END AS side,
           s.won AS round_won, r.reason, f.buy, f.enemy_buy,
           CASE WHEN p.tick IS NULL THEN 'none' ELSE coalesce(r.bomb_site, 'unknown') END AS plant,
           CASE WHEN p.tick IS NOT NULL THEN f.us END AS us,
           CASE WHEN p.tick IS NOT NULL THEN f.them END AS them,
           f.opening,
           coalesce((SELECT array_agg(t.label ORDER BY lower(t.label), t.label)
                     FROM review_tag t
                     WHERE t.workspace_id = %(team)s AND t.match_id = s.match_id
                       AND t.round = s.round), '{{}}') AS tags,
           (SELECT count(*) FROM review_comment c
            WHERE c.workspace_id = %(team)s AND c.match_id = s.match_id
              AND c.round = s.round) AS comments
    FROM page s
    JOIN match m ON m.id = s.match_id
    JOIN round r ON r.match_id = s.match_id AND r.round = s.round
    CROSS JOIN LATERAL ({PLANT}) p
    CROSS JOIN LATERAL ({FACTS}) f
) rows ON true
ORDER BY rows.played_at DESC, rows.match_id, rows.round
"""


def team_rounds(
    conn: psycopg.Connection[Any],
    team: uuid.UUID,
    *,
    map_: str | None = None,
    days: int = DEFAULT_DAYS,
    type_: MatchType = "all",
    filters: RoundFilters | None = None,
    limit: int = 50,
    offset: int = 0,
) -> TeamRoundList:
    filters = filters or RoundFilters()
    params: dict[str, Any] = {
        "team": team,
        "days": days,
        "type": type_,
        "map": map_,
        "take_maps": sorted(TAKE_MAPS),
    }
    maps = conn.execute(
        f"SELECT DISTINCT map FROM ({CHOSEN}) c WHERE map IS NOT NULL ORDER BY map", params
    ).fetchall()
    chosen = conn.execute(
        f"SELECT id, our::text, played_at, fresh FROM ({FILTERED}) c", params
    ).fetchall()
    counted = [row for row in chosen if row[3]]
    us, _, them = (filters.situation or "").partition("v")
    rows = conn.execute(
        _page(filters),
        {
            "team": team,
            "ids": [row[0] for row in counted],
            "ours": [row[1] for row in counted],
            "dates": [row[2] for row in counted],
            "side": filters.side,
            "buy": filters.buy,
            "enemy_buy": filters.enemy_buy,
            "plant": filters.plant,
            "us": int(us) if us else None,
            "them": int(them) if them else None,
            "opening": filters.opening,
            "result": filters.result,
            "tag": filters.tag,
            "limit": limit,
            "offset": offset,
        },
    ).fetchall()
    total, won, matches = rows[0][:3]
    return TeamRoundList(
        items=[
            TeamRound(
                match_id=r[3],
                round=r[4],
                map=r[5],
                played_at=r[6],
                mode=r[7],
                match_score_us=r[8],
                match_score_them=r[9],
                score_us=r[10],
                score_them=r[11],
                side=r[12],
                won=r[13],
                reason=r[14],
                buy=r[15],
                enemy_buy=r[16],
                plant=r[17],
                us=r[18],
                them=r[19],
                opening=r[20],
                tags=list(r[21]),
                comments=r[22],
            )
            for r in rows
            if r[3] is not None
        ],
        limit=limit,
        offset=offset,
        total=total,
        won=won,
        matches=matches,
        pending=len(chosen) - len(counted),
        maps=[row[0] for row in maps],
        permissions=permissions(conn, team),
    )


def round_filters(
    side: Literal["CT", "T"] | None = None,
    buy: Buy | None = None,
    enemy_buy: Buy | None = None,
    plant: Literal["A", "B", "unknown", "none", "any"] | None = None,
    situation: Annotated[str | None, Query(pattern=SITUATION)] = None,
    opening: Outcome | None = None,
    result: Outcome | None = None,
    tag: Annotated[str | None, Query(pattern=TAG)] = None,
) -> RoundFilters:
    """The filters as query parameters, for every route that selects rounds."""
    return RoundFilters(
        side=side,
        buy=buy,
        enemy_buy=enemy_buy,
        plant=plant,
        situation=situation,
        opening=opening,
        result=result,
        tag=tag,
    )


FiltersDep = Annotated[RoundFilters, Depends(round_filters)]


@router.get("/teams/{slug}/rounds")
def get_team_rounds(
    slug: Slug,
    conn: ConnDep,
    filters: FiltersDep,
    map_: Annotated[str | None, Query(alias="map", pattern=MAP)] = None,
    days: Annotated[int, Query(ge=1, le=MAX_DAYS)] = DEFAULT_DAYS,
    type_: Annotated[MatchType, Query(alias="type")] = "all",
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0, le=1_000_000)] = 0,
) -> TeamRoundList:
    """The team's rounds the filters keep, most recent match first, then by round."""
    team = readable_team(conn, slug)
    return team_rounds(
        conn,
        team,
        map_=map_,
        days=days,
        type_=type_,
        filters=filters,
        limit=limit,
        offset=offset,
    )
