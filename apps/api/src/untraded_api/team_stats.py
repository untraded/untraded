# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A team's tactical numbers over its matches: sites, post-plants and retakes, economy, and who
trades whom, and the sites the Ts take (`untraded.metrics.team`, docs/metrics-v1.md § 6b).

The worker stores team metrics per side of a match (`team_metric_value`): counts, not rates, so
that a rate over many matches is recomputed over all their rounds. The team's side is "our side"
(`team_matches.OUR_TEAM`), written by the worker; a match without it (a shared solo match, a match
inside the team) does not count. Only the current version of each metric is read, with its
default parameters.

Reading takes being a member (404 `team_not_found`) and `matches.read` (403 `forbidden`), as for
the team's matches. The trade network names the team's players only: those who were on its roster
on the match's date or are members now (`team_matches.MEMBER`). Anyone else on our side (a
stand-in who is not registered, an erased player) is neither named nor counted: added up over
matches, even without a name, a regular stand-in's numbers would follow them from match to match,
and a player who is not registered is only ever seen inside a match.

Takes (`team.take_t`) exist on the maps with a zone table only (`TAKE_MAPS`); each count comes
with the interval of its gap to the map's other T rounds, from a bootstrap over the matches,
seeded by the team and the filters so that the same request gives the same numbers.
"""

# No `from __future__ import annotations`: FastAPI reads the dependencies from the annotations.

import hashlib
import math
import random
import uuid
from collections import defaultdict
from dataclasses import dataclass
from typing import Annotated, Any, Literal

import psycopg
from fastapi import APIRouter, Query
from pydantic import BaseModel

from untraded_api.deps import ConnDep
from untraded_api.team_matches import MEMBER, OUR_TEAM, readable_team, team_matches
from untraded_api.teams import Slug

router = APIRouter(tags=["teams"])

MatchType = Literal["all", "scrim", "official"]
BUYS = ("pistol", "eco", "semi", "force", "full")
SITES = ("A", "B")
SITE_ORDER = {"A": 0, "B": 1, "none": 2, "unknown": 3}
DEFAULT_DAYS = 30
MAX_DAYS = 365
MAP = r"^[a-z0-9_]{1,40}$"
TAKES = "team.take_t"
TAKE_MAPS = frozenset(
    ("de_ancient", "de_anubis", "de_cache", "de_dust2", "de_inferno", "de_mirage", "de_nuke")
)
"""The maps with a zone table (`untraded.zones.ZONES`, a test keeps them in step): the API does
not import the analysis package."""
TAKE_SITES = ("A", "B", "none")
GAP_MIN_ROUNDS = 20
"""Below this many rounds on either side of a comparison, a gap has no interval."""
GAP_DRAWS = 1000
"""Bootstrap draws for a gap's interval (about 1 ms per match of the map, `MAX_DAYS` bounds it)."""
GAP_LEVEL = 0.95
GAP_MIN_DRAWS = 900
"""Draws with a gap needed for an interval (with 20 rounds on each side, nearly all have one)."""


class TeamStatsMetric(BaseModel):
    id: str
    version: str


class SiteRow(BaseModel):
    map: str
    site: Literal["A", "B", "none", "unknown"]
    """`none`: T rounds without a plant; `unknown`: a plant on no named site."""
    rounds: int
    won: int


class SituationRow(BaseModel):
    us: int
    """Our players alive at the plant."""
    them: int
    rounds: int
    won: int


class PlantSiteRow(BaseModel):
    site: Literal["A", "B"]
    rounds: int
    won: int


class PlantBlock(BaseModel):
    rounds: int
    """Every round with a plant, those on no named site included."""
    won: int
    by_site: list[PlantSiteRow]
    by_situation: list[SituationRow]
    """By advantage (us - them), largest first, then by our players alive."""


class BuyCount(BaseModel):
    buy: Literal["pistol", "eco", "semi", "force", "full"]
    rounds: int
    won: int


class BuyRow(BuyCount):
    against: list[BuyCount]
    """The same rounds by the enemy's buy: the five types, in this order."""


class TradePlayer(BaseModel):
    steam_id: str
    name: str
    """The name in their most recent match of the selection."""
    deaths: int
    traded: int
    """Deaths traded within the window, by anyone (a teammate who is not named included)."""


class TradeLink(BaseModel):
    trader: str
    victim: str
    count: int


class TradeNetwork(BaseModel):
    players: list[TradePlayer]
    """The team's players, most deaths first."""
    links: list[TradeLink]
    """Between named players; a player may trade their own death (their grenade or fire)."""


class TakeCount(BaseModel):
    rounds: int
    won: int
    smokes: int
    """Rounds with a T smoke on the way, among `rounds` (0 for `none`)."""
    smokes_won: int
    gap: tuple[float, float] | None
    """95 % interval of (win rate of these rounds - win rate of the map's other T rounds), from
    0 to 1, from a bootstrap over the team's matches; null under 20 rounds on either side."""


class TakeSite(BaseModel):
    site: Literal["A", "B", "none"]
    all: TakeCount
    early: TakeCount | None
    """Taken before 40 s after freeze-time end; null for `none`."""
    late: TakeCount | None


class TakeMap(BaseModel):
    map: str
    rounds: int
    """The map's T rounds, against which every gap is measured."""
    won: int
    sites: list[TakeSite]
    """A, B, none; a site without a round is left out."""


class TeamStats(BaseModel):
    map: str | None
    days: int
    type: MatchType
    maps: list[str]
    """The maps of the matches of the period and type, for the map filter."""
    matches: int
    rounds: int
    pending: int
    """Matches that would count but whose team metrics are missing or of an older version (until
    `untraded-worker backfill-team-stats`)."""
    trade_window_s: float | None
    metrics: list[TeamStatsMetric]
    sites: list[SiteRow]
    post_plant: PlantBlock
    retakes: PlantBlock
    economy: list[BuyRow]
    trades: TradeNetwork
    takes: list[TakeMap]
    """One entry per map of the selection that has a zone table, by map."""
    takes_unavailable: list[str]
    """The maps of the selection without a zone table, sorted."""


# The team's matches that can count: parsed, our side known, in the period, of the type.
CHOSEN = f"""
SELECT m.id, m.map, m.played_at, ours.team AS our
FROM {team_matches()} m
CROSS JOIN LATERAL ({OUR_TEAM}) ours
WHERE m.status = 'ready' AND ours.team IS NOT NULL
  AND m.played_at >= now() - make_interval(days => %(days)s)
  AND (%(type)s = 'all' OR (m.mode = 'scrim') = (%(type)s = 'scrim'))
"""

# `fresh`: the match's team metrics are all of their current version. A match parsed before them,
# or holding a version that is no longer current (a new formula, until the backfill), waits. On a
# map with a zone table, the takes must be there too.
FILTERED = f"""
SELECT c.*,
       EXISTS (SELECT 1 FROM team_metric_value v
               JOIN metric_current cur ON cur.metric_id = v.metric_id AND cur.version = v.version
               WHERE v.match_id = c.id AND v.metric_id = 'team.buy')
       AND NOT EXISTS (SELECT 1 FROM team_metric_value v
               JOIN metric_current cur ON cur.metric_id = v.metric_id AND cur.version <> v.version
               WHERE v.match_id = c.id)
       AND (NOT coalesce(c.map = ANY(%(take_maps)s), false)
            OR EXISTS (SELECT 1 FROM team_metric_value v
               JOIN metric_current cur ON cur.metric_id = v.metric_id AND cur.version = v.version
               WHERE v.match_id = c.id AND v.metric_id = '{TAKES}')) AS fresh
FROM ({CHOSEN}) c
WHERE %(map)s::text IS NULL OR c.map = %(map)s
"""

VALUES = f"""
SELECT c.id, c.map, v.metric_id, v.key, v.sub_key, v.cases, v.hits
FROM ({FILTERED}) c
JOIN team_metric_value v ON v.match_id = c.id AND v.team = c.our
JOIN metric_current cur ON cur.metric_id = v.metric_id AND cur.version = v.version
WHERE c.fresh AND v.params_hash = 'default' AND starts_with(v.metric_id, 'team.')
"""

# Our side's players in each match, and whether the network may name them.
OUR_PLAYERS = f"""
SELECT c.id, mp.steam_id::text, mp.name, {MEMBER}
FROM ({FILTERED}) c
JOIN match m ON m.id = c.id AND c.fresh
JOIN match_player mp ON mp.match_id = c.id AND mp.team = c.our
ORDER BY m.played_at DESC, m.id
"""

METRICS = """
SELECT c.metric_id, c.version, d.params->>'trade.window_s'
FROM metric_current c JOIN metric_definition d USING (metric_id, version)
WHERE d.kind = 'team'
ORDER BY c.metric_id
"""


@dataclass
class Count:
    rounds: int = 0
    won: int = 0

    def add(self, cases: int, hits: int) -> None:
        self.rounds += cases
        self.won += hits


def _situation(sub_key: str) -> tuple[int, int] | None:
    us, sep, them = sub_key.partition("v")
    return (int(us), int(them)) if sep and us.isdigit() and them.isdigit() else None


def _plants(rows: list[tuple[str, str, int, int]]) -> PlantBlock:
    total, sites = Count(), {s: Count() for s in SITES}
    situations: dict[tuple[int, int], Count] = defaultdict(Count)
    for key, sub_key, cases, hits in rows:
        total.add(cases, hits)
        if key in sites:
            sites[key].add(cases, hits)
        situation = _situation(sub_key)
        if situation is not None:
            situations[situation].add(cases, hits)
    order = sorted(situations, key=lambda s: (s[1] - s[0], -s[0]))
    return PlantBlock(
        rounds=total.rounds,
        won=total.won,
        by_site=[
            PlantSiteRow.model_validate({"site": s, "rounds": c.rounds, "won": c.won})
            for s, c in sites.items()
        ],
        by_situation=[
            SituationRow(us=s[0], them=s[1], rounds=situations[s].rounds, won=situations[s].won)
            for s in order
        ],
    )


Cell = tuple[str, str]
"""(key, sub_key) of `team.take_t`."""


def _seed(team: uuid.UUID, map_: str | None, days: int, type_: str, take_map: str) -> int:
    text = f"{team}|{map_ or ''}|{days}|{type_}|{take_map}"
    return int.from_bytes(hashlib.sha256(text.encode()).digest()[:8], "big")


def _quantile(ordered: list[float], q: float) -> float:
    """Linear interpolation between the closest ranks (numpy's default)."""
    at = q * (len(ordered) - 1)
    low = math.floor(at)
    high = min(low + 1, len(ordered) - 1)
    return ordered[low] + (ordered[high] - ordered[low]) * (at - low)


def _gaps(
    per_match: list[dict[Cell, tuple[int, int]]], cells: list[Cell], seed: int
) -> dict[Cell, tuple[float, float]]:
    """For each cell, the interval of (its win rate - the rate of the map's other T rounds) over
    `GAP_DRAWS` draws of the matches with replacement. A draw where either side has no round
    says nothing about that cell."""
    if not cells:
        return {}
    total = [
        (
            sum(m.get((site, ""), (0, 0))[0] for site in TAKE_SITES),
            sum(m.get((site, ""), (0, 0))[1] for site in TAKE_SITES),
        )
        for m in per_match
    ]
    total_rounds = [t[0] for t in total]
    total_won = [t[1] for t in total]
    columns = {
        cell: (
            [m.get(cell, (0, 0))[0] for m in per_match],
            [m.get(cell, (0, 0))[1] for m in per_match],
        )
        for cell in cells
    }
    diffs: dict[Cell, list[float]] = {cell: [] for cell in cells}
    rng = random.Random(seed)
    indices = range(len(per_match))
    for _ in range(GAP_DRAWS):
        idx = rng.choices(indices, k=len(per_match))
        rounds = sum(map(total_rounds.__getitem__, idx))
        won = sum(map(total_won.__getitem__, idx))
        for cell, (cell_rounds, cell_won) in columns.items():
            these = sum(map(cell_rounds.__getitem__, idx))
            these_won = sum(map(cell_won.__getitem__, idx))
            # A draw without any of these rounds, or with nothing else, has no gap: it is left
            # out, and an interval needs most draws (`GAP_MIN_DRAWS`).
            if 0 < these < rounds:
                diffs[cell].append(these_won / these - (won - these_won) / (rounds - these))
    tail = (1 - GAP_LEVEL) / 2
    out = {}
    for cell, values in diffs.items():
        if len(values) >= GAP_MIN_DRAWS:
            values.sort()
            out[cell] = (round(_quantile(values, tail), 4), round(_quantile(values, 1 - tail), 4))
    return out


def _takes(take_map: str, per_match: list[dict[Cell, tuple[int, int]]], seed: int) -> TakeMap:
    """One map's takes, from each match's `team.take_t` rows (cell -> cases, hits)."""
    sums: dict[Cell, Count] = defaultdict(Count)
    for m in per_match:
        for cell, (cases, hits) in m.items():
            sums[cell].add(cases, hits)
    total = Count()
    for site in TAKE_SITES:
        total.add(sums[(site, "")].rounds, sums[(site, "")].won)
    shown: list[Cell] = [(site, "") for site in TAKE_SITES if sums[(site, "")].rounds > 0]
    shown += [
        (site, speed)
        for site in ("A", "B")
        if sums[(site, "")].rounds > 0
        for speed in ("early", "late")
    ]
    wanted = [
        cell
        for cell in shown
        if sums[cell].rounds >= GAP_MIN_ROUNDS
        and total.rounds - sums[cell].rounds >= GAP_MIN_ROUNDS
    ]
    gaps = _gaps(per_match, wanted, seed)

    def count(site: str, speeds: tuple[str, ...]) -> TakeCount:
        cell = (site, speeds[0] if len(speeds) == 1 else "")
        smokes = Count()
        for speed in speeds:
            if site != "none":
                smokes.add(
                    sums[(site, f"{speed}_smoke")].rounds, sums[(site, f"{speed}_smoke")].won
                )
        return TakeCount(
            rounds=sums[cell].rounds,
            won=sums[cell].won,
            smokes=smokes.rounds,
            smokes_won=smokes.won,
            gap=gaps.get(cell),
        )

    sites = [
        TakeSite.model_validate(
            {
                "site": site,
                "all": count(site, ("early", "late")),
                "early": None if site == "none" else count(site, ("early",)),
                "late": None if site == "none" else count(site, ("late",)),
            }
        )
        for site in TAKE_SITES
        if sums[(site, "")].rounds > 0
    ]
    return TakeMap(map=take_map, rounds=total.rounds, won=total.won, sites=sites)


def _trades(
    rows: list[tuple[uuid.UUID, str, str, int, int]], players: list[tuple[Any, ...]]
) -> TradeNetwork:
    named: dict[tuple[uuid.UUID, str], bool] = {}
    names: dict[str, str] = {}
    for match_id, steam_id, name, member in players:  # most recent match first
        named[(match_id, steam_id)] = bool(member)
        if member:
            names.setdefault(steam_id, name)
    deaths: dict[str, Count] = defaultdict(Count)
    links: dict[tuple[str, str], int] = defaultdict(int)
    for match_id, victim, trader, cases, hits in rows:
        victim_named = named.get((match_id, victim), False)
        if trader == "":
            if victim_named:
                deaths[victim].add(cases, hits)
        elif victim_named and named.get((match_id, trader), False) and hits > 0:
            links[(trader, victim)] += hits
            deaths[trader].add(0, 0)  # a player who only traded is in the network too
    order = sorted(deaths, key=lambda s: (-deaths[s].rounds, names[s].lower(), s))
    return TradeNetwork(
        players=[
            TradePlayer(steam_id=s, name=names[s], deaths=deaths[s].rounds, traded=deaths[s].won)
            for s in order
        ],
        links=[
            TradeLink(trader=t, victim=v, count=n) for (t, v), n in sorted(links.items()) if n > 0
        ],
    )


def team_stats(
    conn: psycopg.Connection[Any], team: uuid.UUID, map_: str | None, days: int, type_: MatchType
) -> TeamStats:
    params = {
        "team": team,
        "days": days,
        "type": type_,
        "map": map_,
        "take_maps": sorted(TAKE_MAPS),
    }
    maps = [
        r[0]
        for r in conn.execute(
            f"SELECT DISTINCT map FROM ({CHOSEN}) c WHERE map IS NOT NULL ORDER BY map", params
        )
    ]
    selection = conn.execute(f"SELECT fresh, map FROM ({FILTERED}) c", params).fetchall()
    fresh = [r[0] for r in selection]
    chosen_maps = {r[1] for r in selection if r[1] is not None}
    values = conn.execute(VALUES, params).fetchall()

    sites: dict[tuple[str, str], Count] = defaultdict(Count)
    plants: dict[str, list[tuple[str, str, int, int]]] = defaultdict(list)
    buys = {b: Count() for b in BUYS}
    against = {(b, enemy): Count() for b in BUYS for enemy in BUYS}
    trades: list[tuple[uuid.UUID, str, str, int, int]] = []
    takes: dict[str, dict[uuid.UUID, dict[Cell, tuple[int, int]]]] = defaultdict(dict)
    rounds = 0
    for match_id, map_name, metric, key, sub_key, cases, hits in values:
        if metric == TAKES and map_name in TAKE_MAPS:
            takes[map_name].setdefault(match_id, {})[(key, sub_key)] = (cases, hits)
        if metric == "team.site_t" and map_name is not None and key in SITE_ORDER:
            sites[(map_name, key)].add(cases, hits)
        elif metric in ("team.post_plant", "team.retake"):
            plants[metric].append((key, sub_key, cases, hits))
        elif metric == "team.buy":
            rounds += cases
            if key in buys:
                buys[key].add(cases, hits)
            if (key, sub_key) in against:
                against[key, sub_key].add(cases, hits)
        elif metric == "team.trades":
            trades.append((match_id, key, sub_key, cases, hits))
    metrics = conn.execute(METRICS).fetchall()
    window = next((float(w) for m, _, w in metrics if m == "team.trades" and w is not None), None)
    players = conn.execute(OUR_PLAYERS, params).fetchall() if trades else []
    return TeamStats(
        map=map_,
        days=days,
        type=type_,
        maps=maps,
        matches=sum(fresh),
        rounds=rounds,
        pending=len(fresh) - sum(fresh),
        trade_window_s=window,
        metrics=[TeamStatsMetric(id=m, version=v) for m, v, _ in metrics],
        sites=[
            SiteRow.model_validate({"map": m, "site": s, "rounds": c.rounds, "won": c.won})
            for (m, s), c in sorted(sites.items(), key=lambda i: (i[0][0], SITE_ORDER[i[0][1]]))
            if c.rounds > 0
        ],
        post_plant=_plants(plants["team.post_plant"]),
        retakes=_plants(plants["team.retake"]),
        economy=[
            BuyRow.model_validate(
                {
                    "buy": b,
                    "rounds": c.rounds,
                    "won": c.won,
                    "against": [
                        {
                            "buy": enemy,
                            "rounds": against[b, enemy].rounds,
                            "won": against[b, enemy].won,
                        }
                        for enemy in BUYS
                    ],
                }
            )
            for b, c in buys.items()
        ],
        trades=_trades(trades, players),
        takes=[
            _takes(
                m,
                [takes[m][i] for i in sorted(takes[m], key=str)],
                _seed(team, map_, days, type_, m),
            )
            for m in sorted(chosen_maps & TAKE_MAPS)
        ],
        takes_unavailable=sorted(chosen_maps - TAKE_MAPS),
    )


@router.get("/teams/{slug}/stats")
def get_team_stats(
    slug: Slug,
    conn: ConnDep,
    map_: Annotated[str | None, Query(alias="map", pattern=MAP)] = None,
    days: Annotated[int, Query(ge=1, le=MAX_DAYS)] = DEFAULT_DAYS,
    type_: Annotated[MatchType, Query(alias="type")] = "all",
) -> TeamStats:
    """The team's tactical numbers over its matches of the last `days` days, of one map or all,
    of one type (`scrim`, `official`: any other mode) or all."""
    team = readable_team(conn, slug)
    return team_stats(conn, team, map_, days, type_)
