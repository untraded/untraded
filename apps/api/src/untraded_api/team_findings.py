# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""What stands out in a team's rounds: where it wins clearly fewer than the comparison, and where
it wins clearly more (`docs/team-findings.md`).

A **situation** is a kind of round a coach can work on, which the round list can show by itself:
a side of a map, the rounds after a plant on a site of a map (ours, then theirs), the pistol
rounds, and full buys against full buys. Its share of rounds won is compared with one value:

- a side, a post-plant, a retake: the team's own share over its other rounds **of the same kind**
  (the other maps, the other sites). No level can say what a team should win, and a fixed 50 %
  would call every retake a weakness;
- pistol rounds and full buys against full buys: 50 %. Both teams start such a round with the same
  means, so it is worth 50 % between equals.

A situation is a finding when the interval of its gap to that value excludes it. Three things
make the interval honest (each measured, see the document and the tests):

- **rounds of a match look alike** (same enemy, same day): the interval counts fewer rounds than
  were played, by the spread the team's own matches show (`overdispersion`);
- **several situations are compared at once**: with 20 of them, a 95 % interval each would give a
  finding by chance most of the time. The intervals are widened by the Benjamini-Hochberg step
  (`stand_out`): when nothing is there, a selection shows a finding about one time in 20 at most;
- **maps are not all balanced**: a map that favours one side for everybody is not a weakness, so
  a comparison between maps or sites must clear `MARGIN`, not zero.

Findings are sorted by what they weigh: the rounds won or lost beyond the comparison. One that only
echoes another is left out (`without_echoes`): a weak map alone would make the others look strong.

The counts are those of the team's stats (`team_stats.VALUES`: same matches, same team metrics),
so a finding and the round list it opens on hold the same rounds. No player is named, ours or
theirs. Reading takes being a member (404 `team_not_found`) and `matches.read` (403 `forbidden`).
"""

# No `from __future__ import annotations`: FastAPI reads the dependencies from the annotations.

import math
import re
import uuid
from collections import defaultdict
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from statistics import NormalDist
from typing import Annotated, Any, Literal

import psycopg
from fastapi import APIRouter, Query
from pydantic import BaseModel

from untraded_api.deps import ConnDep
from untraded_api.team_matches import readable_team
from untraded_api.team_stats import (
    DEFAULT_DAYS,
    FILTERED,
    MAP,
    MAX_DAYS,
    TAKE_MAPS,
    VALUES,
    MatchType,
)
from untraded_api.teams import Slug

router = APIRouter(tags=["teams"])

MIN_ROUNDS = 20
"""A situation with fewer rounds is not compared, nor one with fewer other rounds to be compared
with (as the gaps of the takes, `team_stats.GAP_MIN_ROUNDS`)."""
MIN_MATCHES = 3
"""Nor one seen in fewer matches: one bad match is not something to work on."""
MAX_CHANCE = 0.05
"""How often chance alone may show anything at all, over every situation of a selection."""
MARGIN = 0.05
"""What a gap between maps or sites must exceed: a map may favour a side, a site its defence, for
every team. Assumed, to calibrate once a reference by map exists."""
EVEN = 0.5

Kind = Literal["side", "post_plant", "retake", "pistol", "full_buys"]
Against = Literal["same_kind", "even"]


class Situation(BaseModel):
    """Which rounds: the filters of the round list that show them."""

    kind: Kind
    map: str | None
    """Null for a kind that is not about a map (pistols, full buys), whatever the selection."""
    side: Literal["CT", "T"] | None
    site: Literal["A", "B"] | None
    rounds: int
    won: int
    matches: int


class Finding(Situation):
    against: Against
    others_rounds: int
    """The rounds of the comparison (`same_kind`); 0 for `even`."""
    others_won: int
    gap: tuple[float, float]
    """The interval of (share won here - the comparison), from -1 to 1, widened for the number of
    situations compared."""


class Closest(Situation):
    """The situation nearest to being compared, when none can be."""

    others_rounds: int | None
    """The rounds there would be to compare it with; null when it needs none."""


class TeamFindings(BaseModel):
    map: str | None
    days: int
    type: MatchType
    matches: int
    rounds: int
    pending: int
    """As in the team's stats: matches whose team metrics are missing or older, left out."""
    compared: int
    """The situations with enough rounds to be compared."""
    work: list[Finding]
    """Won clearly less than the comparison, what weighs most first."""
    strengths: list[Finding]
    closest: Closest | None
    min_rounds: int
    min_matches: int
    margin: float


# --- Statistics ------------------------------------------------------------------------------


@dataclass(frozen=True)
class Count:
    rounds: int = 0
    won: int = 0
    matches: int = 0

    @property
    def share(self) -> float:
        return self.won / self.rounds

    def without(self, other: "Count") -> "Count":
        return Count(self.rounds - other.rounds, self.won - other.won)


Group = tuple[str | None, str | None]
"""Map and site; the groups of a pool are compared with one another."""
Match = Mapping[Group, tuple[int, int]]
"""One match's rounds and rounds won, by group."""


def add_up(matches: Iterable[Match]) -> dict[Group, Count]:
    sums: dict[Group, Count] = defaultdict(Count)
    for match in matches:
        for group, (rounds, won) in match.items():
            if rounds > 0:
                c = sums[group]
                sums[group] = Count(c.rounds + rounds, c.won + won, c.matches + 1)
    return dict(sums)


def overdispersion(matches: Sequence[Match]) -> float:
    """How much more the matches of a group differ than independent rounds would (Pearson's
    chi-square over its degrees of freedom, every group together), at least 1. Dividing the
    rounds by it gives the interval the width the team's matches really show."""
    sums = add_up(matches)
    square, cells, groups = 0.0, 0, set()
    for match in matches:
        for group, (rounds, won) in match.items():
            total = sums.get(group)
            if rounds == 0 or total is None or not 0 < total.won < total.rounds:
                continue
            p = total.share
            square += (won - rounds * p) ** 2 / (rounds * p * (1 - p))
            cells += 1
            groups.add(group)
    free = cells - len(groups)
    return max(1.0, square / free) if free > 0 else 1.0


def wilson(share: float, rounds: float, z: float) -> tuple[float, float]:
    """Wilson's interval of a share seen over `rounds` (which need not be whole)."""
    spread = z * z / rounds
    centre = (share + spread / 2) / (1 + spread)
    half = z * math.sqrt(share * (1 - share) / rounds + spread / (4 * rounds)) / (1 + spread)
    return centre - half, centre + half


@dataclass(frozen=True)
class Comparison:
    situation: tuple[Kind, str | None, str | None, str | None]
    """Kind, map, side, site."""
    count: Count
    others: Count | None
    """Null: against 50 %."""
    dispersion: float

    @property
    def reference(self) -> float:
        return EVEN if self.others is None else self.others.share

    @property
    def weight(self) -> float:
        """The rounds won or lost beyond the comparison."""
        return self.count.rounds * abs(self.count.share - self.reference)

    def gap(self, z: float) -> tuple[float, float]:
        """The interval of the gap: Wilson's against 50 %, Newcombe's between two shares."""
        p = self.count.share
        low, high = wilson(p, self.count.rounds / self.dispersion, z)
        if self.others is None:
            return low - EVEN, high - EVEN
        q = self.others.share
        other_low, other_high = wilson(q, self.others.rounds / self.dispersion, z)
        return (
            p - q - math.hypot(p - low, other_high - q),
            p - q + math.hypot(high - p, q - other_low),
        )

    @property
    def below(self) -> bool:
        """Won less than the comparison: something to work on."""
        return self.count.share < self.reference

    @property
    def pool(self) -> tuple[Kind, str | None]:
        """The situations compared with one another: kind and side."""
        kind, _, side, _ = self.situation
        return kind, side

    def stands_out(self, z: float, below: bool | None = None) -> bool:
        """Whether the gap excludes the comparison, on one side when `below` says which."""
        low, high = self.gap(z)
        margin = 0.0 if self.others is None else MARGIN
        return (low > margin and below is not True) or (high < -margin and below is not False)


def stand_out(tests: Sequence[Comparison]) -> tuple[list[Comparison], float]:
    """The tests whose interval excludes the comparison, and the width (`z`) of these intervals.

    Benjamini-Hochberg read through intervals: the largest `k` such that `k` intervals at the
    level 1 - `MAX_CHANCE` * k / (number of tests) exclude it. The intervals shown have that very
    level, so what is shown and what is written never disagree."""
    k = len(tests)
    while k > 0:
        z = NormalDist().inv_cdf(1 - MAX_CHANCE * k / len(tests) / 2)
        found = [test for test in tests if test.stands_out(z)]
        if len(found) >= k:
            return found, z
        # A smaller `k` widens the intervals: no more than these can stand out.
        k = len(found)
    return [], 0.0


def without_echoes(found: Sequence[Comparison], z: float) -> list[Comparison]:
    """The findings without those that only echo another one, what weighs most first.

    A map where the team is weak is among the rounds every other map is compared with, and makes
    them look strong; the other way round for a strong one. So when a pool has findings on both
    sides, each must still stand out once those of the other side leave its comparison. When none
    does, both sides say one and the same thing: the side that says it with fewer maps is kept,
    what to work on when they are as many."""
    kept: list[Comparison] = []
    for pool in {test.pool: None for test in found}:
        of = [test for test in found if test.pool == pool]
        below = [test for test in of if test.below]
        above = [test for test in of if not test.below]
        if below and above:
            alone = [t for t in below if _stands_without(t, above, z)]
            alone += [t for t in above if _stands_without(t, below, z)]
            of = alone or (below if _maps(below) <= _maps(above) else above)
        kept += of
    return sorted(kept, key=lambda t: (-t.weight, [part or "" for part in t.situation]))


def _maps(tests: Iterable[Comparison]) -> int:
    return len({test.situation[1] for test in tests})


def _stands_without(test: Comparison, opposite: Sequence[Comparison], z: float) -> bool:
    """Whether a finding stands out, on its side, without these rounds in its comparison."""
    others = test.others
    if others is None:
        return True
    for finding in opposite:
        others = others.without(finding.count)
    return others.rounds >= MIN_ROUNDS and replace(test, others=others).stands_out(
        z, below=test.below
    )


# --- Situations ------------------------------------------------------------------------------

Rows = Iterable[tuple[uuid.UUID, str | None, str, str, str, int, int]]
"""`team_stats.VALUES`: match, map, metric, key, sub-key, cases, hits."""
Pools = dict[tuple[Kind, str | None], dict[uuid.UUID, dict[Group, tuple[int, int]]]]
"""Per kind and side, each match's rounds by group."""


def pools_of(rows: Rows) -> Pools:
    pools: Pools = defaultdict(lambda: defaultdict(dict))

    def add(kind: Kind, side: str | None, match: uuid.UUID, group: Group, n: int, w: int) -> None:
        held = pools[kind, side][match]
        rounds, won = held.get(group, (0, 0))
        held[group] = (rounds + n, won + w)

    for match, map_, metric, key, sub_key, cases, hits in rows:
        if metric == "team.site_t":
            add("side", "T", match, (map_, None), cases, hits)
            # The CT rounds are the others: every round has a buy.
            add("side", "CT", match, (map_, None), -cases, -hits)
        elif metric == "team.buy":
            add("side", "CT", match, (map_, None), cases, hits)
            if key == "pistol":
                add("pistol", None, match, (None, None), cases, hits)
            elif key == sub_key == "full":
                add("full_buys", None, match, (None, None), cases, hits)
        elif metric == "team.post_plant":
            add("post_plant", "T", match, (map_, key), cases, hits)
        elif metric == "team.retake":
            add("retake", "CT", match, (map_, key), cases, hits)
    return pools


@dataclass(frozen=True)
class Read:
    """What the rounds of a selection say."""

    compared: int
    work: list[Finding]
    strengths: list[Finding]
    closest: Closest | None


def _listable(map_: str | None, site: str | None) -> bool:
    """Whether the round list can show this group by itself: a map it can filter on, a named
    site. The others only count among the rounds a situation is compared with."""
    return map_ is not None and re.fullmatch(MAP, map_) is not None and site in (None, "A", "B")


def read(pools: Pools) -> Read:
    tests: list[Comparison] = []
    waiting: list[Comparison] = []
    for (kind, side), by_match in pools.items():
        matches = list(by_match.values())
        sums = add_up(matches)
        total = Count(sum(c.rounds for c in sums.values()), sum(c.won for c in sums.values()))
        dispersion = overdispersion(matches)
        for group, count in sums.items():
            map_, site = group
            even = kind in ("pistol", "full_buys")
            if not even and not _listable(map_, site):
                continue
            others = None if even else total.without(count)
            test = Comparison((kind, map_, side, site), count, others, dispersion)
            enough = count.rounds >= MIN_ROUNDS and count.matches >= MIN_MATCHES
            if enough and (others is None or others.rounds >= MIN_ROUNDS):
                tests.append(test)
            elif others is None or others.rounds > 0:
                # The side of the only map played has nothing to be compared with, however many
                # rounds are played on it: it is not on its way.
                waiting.append(test)
    found, z = stand_out(tests)
    found = without_echoes(found, z)
    return Read(
        compared=len(tests),
        work=[_finding(t, z) for t in found if t.below],
        strengths=[_finding(t, z) for t in found if not t.below],
        closest=None if tests or not waiting else _closest(waiting),
    )


def _situation(test: Comparison) -> dict[str, Any]:
    kind, map_, side, site = test.situation
    count = test.count
    return {
        "kind": kind,
        "map": map_,
        "side": side,
        "site": site,
        "rounds": count.rounds,
        "won": count.won,
        "matches": count.matches,
    }


def _finding(test: Comparison, z: float) -> Finding:
    others = test.others or Count()
    low, high = test.gap(z)
    return Finding.model_validate(
        {
            **_situation(test),
            "against": "even" if test.others is None else "same_kind",
            "others_rounds": others.rounds,
            "others_won": others.won,
            "gap": (round(low, 4), round(high, 4)),
        }
    )


def _closest(waiting: list[Comparison]) -> Closest:
    """The one with the smallest part of its rounds still to play."""

    def progress(test: Comparison) -> float:
        parts = [test.count.rounds / MIN_ROUNDS, test.count.matches / MIN_MATCHES]
        if test.others is not None:
            parts.append(test.others.rounds / MIN_ROUNDS)
        return sum(min(1.0, part) for part in parts) / len(parts)

    best = min(waiting, key=lambda t: (-progress(t), [part or "" for part in t.situation]))
    return Closest.model_validate(
        {
            **_situation(best),
            "others_rounds": None if best.others is None else best.others.rounds,
        }
    )


# --- Route -----------------------------------------------------------------------------------


def team_findings(
    conn: psycopg.Connection[Any], team: uuid.UUID, map_: str | None, days: int, type_: MatchType
) -> TeamFindings:
    params = {
        "team": team,
        "days": days,
        "type": type_,
        "map": map_,
        "take_maps": sorted(TAKE_MAPS),
    }
    fresh = [r[0] for r in conn.execute(f"SELECT fresh FROM ({FILTERED}) c", params)]
    rows = conn.execute(VALUES, params).fetchall()
    found = read(pools_of(rows))
    return TeamFindings(
        map=map_,
        days=days,
        type=type_,
        matches=sum(fresh),
        rounds=sum(r[5] for r in rows if r[2] == "team.buy"),
        pending=len(fresh) - sum(fresh),
        compared=found.compared,
        work=found.work,
        strengths=found.strengths,
        closest=found.closest,
        min_rounds=MIN_ROUNDS,
        min_matches=MIN_MATCHES,
        margin=MARGIN,
    )


@router.get("/teams/{slug}/findings")
def get_team_findings(
    slug: Slug,
    conn: ConnDep,
    map_: Annotated[str | None, Query(alias="map", pattern=MAP)] = None,
    days: Annotated[int, Query(ge=1, le=MAX_DAYS)] = DEFAULT_DAYS,
    type_: Annotated[MatchType, Query(alias="type")] = "all",
) -> TeamFindings:
    """What stands out in the team's rounds of the last `days` days, of one map or all, of one
    type or all: what to work on, and what works."""
    team = readable_team(conn, slug)
    return team_findings(conn, team, map_, days, type_)
