# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Habits (lot G, `docs/habits.md`): what a player **always** does over 30 days, against the
players of a level. Pure functions over what the database holds; `untraded_api.habits` reads it.

A session is compared with the player's own days before, and it looks like them: a session rarely
departs from its player's habits. Here the habits themselves are compared with a level.

- **Duels and trades, economy and end of round**: one habit per metric of `CATALOGUE`. The
  player's **typical match** is the median of their per-match values over the window (only the
  matches served by Valve in Premier, as the level references: a sent demo can be edited). It is
  placed among the band's 21 `quantiles` (its percentile), and compared with the band's median.
  It is a habit when chance alone rarely gives it (`MAX_CHANCE`) **and** the typical match lies
  outside the band's middle half (`p25`-`p75`), on the bad side. The test: for a percentage, a
  binomial count of the bad cases pooled over the window at the band's median rate; otherwise,
  a sign test of the per-match values against the band's median.
- **Positions**: no level can say where a player should stand on a map, so these are the
  player's own, per map and side, over every match of the window: a zone where they keep dying
  untraded (`pos.recurring_death_spot`), always the same setup (`pos.setup_diversity`, low).

A habit costs the cases it touches: for a percentage, the bad cases beyond what the band's median
would give (the excess deaths, duels...); for a value, its cases times the relative gap to the
median; for a position, the deaths or rounds beyond the threshold. Habits are sorted by cost.
"""

from __future__ import annotations

import datetime as dt
import math
from collections import Counter, defaultdict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from statistics import median
from typing import Literal

WINDOW_DAYS = 30
"""The habits cover this many days, today included."""
MIN_MATCHES = 8
"""Fewer matches in the window, and no habit is shown."""
MIN_ROUNDS = 10
"""A match the player played for fewer rounds (a quick abandon) is left out, as from the level
references."""
MIN_CASES = 20
"""A percentage resting on fewer cases over the window (clutches, opening duels...) is not
tested: `too_few_cases`."""
MAX_CHANCE = 0.05
"""A habit is one when chance alone gives it at most this often. Stricter than a session's
`advice.max_chance` (0.2): a month is not an evening, and the page lists every habit at once."""
BAND = 2500
"""The width of a Premier rating band (`untraded_worker.levels.BAND`)."""
QUANTILES = 21
"""`level_reference.quantiles`: the 0th, 5th, ..., 100th percentiles."""
LOW_QUARTILE, HIGH_QUARTILE = 5, 15
"""The 25th and 75th percentiles in `quantiles`."""
EVIDENCE = 6
"""Rounds of proof per habit."""
TRADE_WINDOW_S = 5.0
"""`trade.window_s`: a death traded within it is not untraded."""
RECURRING_SHARE = 0.25
"""`pos.recurring_death_share`: a zone holding this share of a side's untraded deaths."""
RECURRING_MIN_ROUNDS = 32
"""`pos.recurring_min_rounds`: rounds played on the map and side, at least."""
MIN_MAP_MATCHES = 3
"""A position habit needs this many matches of the map in the window."""
MIN_ZONE_DEATHS = 5
"""A recurring death spot needs this many deaths there, from at least two matches: two deaths
out of four are half of them, and one bad match is not a habit."""
LOW_DIVERSITY = 0.5
"""`pos.setup_diversity` at most this (0 = always the same zone, 1 = spread evenly over the
zones used): always the same setup."""

Family = Literal["duels", "economy", "positions"]
Direction = Literal["low_is_bad", "high_is_bad"]
Unit = Literal["share", "per_round", "count", "seconds", "units", "dollars"]
Reason = Literal["too_few_cases", "no_band", "no_reference"]


@dataclass(frozen=True)
class Habit:
    """A metric watched for a habit, and which way is bad."""

    metric: str
    family: Family
    direction: Direction
    unit: Unit
    cases: tuple[str, ...]
    """The count metrics the value stands on, or `ROUNDS`; for a percentage, its cases."""
    gate: str | None = None
    """A percentage metric that must be at least the band's median for the habit to count: opening
    duels lost matter for a player who takes many of them."""

    @property
    def share(self) -> bool:
        return self.unit == "share"


ROUNDS = "rounds"

CATALOGUE: tuple[Habit, ...] = (
    Habit("trade.traded_death_pct", "duels", "low_is_bad", "share", ("base.deaths",)),
    Habit("duel.isolated_death_pct", "duels", "high_is_bad", "share", ("base.deaths",)),
    Habit("duel.nearest_teammate_at_death", "duels", "high_is_bad", "units", ("base.deaths",)),
    Habit(
        "duel.opening_success_pct",
        "duels",
        "low_is_bad",
        "share",
        ("duel.opening_attempts",),
        gate="duel.opening_attempt_pct",
    ),
    Habit("duel.dry_peek_pct", "duels", "high_is_bad", "share", ("duel.peeks_lost",)),
    Habit("duel.lost_without_damage_pct", "duels", "high_is_bad", "share", ("duel.duels_lost",)),
    Habit(
        "trade.kill_conversion_pct",
        "duels",
        "low_is_bad",
        "share",
        ("trade.kill_opportunities",),
    ),
    Habit("trade.slow_trade_pct", "duels", "high_is_bad", "share", ("trade.trade_kills",)),
    Habit("eco.equipment_lost_at_death", "economy", "high_is_bad", "dollars", ("base.deaths",)),
    Habit(
        "clutch.win_pct",
        "economy",
        "low_is_bad",
        "share",
        tuple(f"clutch.attempts_1v{n}" for n in range(1, 6)),
    ),
)
"""Duels and trades, economy and end of round (the positions are below). Every metric of it is a
percentage (`pct`, stored 0-100) or a value; never a total."""

DEATH_SPOT = "pos.recurring_death_spot"
SETUP = "pos.setup_diversity"


def needed_metrics() -> set[str]:
    """Every metric the habits read: the watched ones, their cases and their gates."""
    found = set()
    for habit in CATALOGUE:
        found.add(habit.metric)
        found.update(c for c in habit.cases if c != ROUNDS)
        if habit.gate:
            found.add(habit.gate)
    return found


@dataclass(frozen=True)
class MatchValues:
    """One match of the player in the window."""

    match_id: str
    played_at: dt.datetime
    rounds: int
    comparable: bool
    """Premier, served by Valve: compared with the level references."""
    values: Mapping[str, float | None]
    """The player's value of each metric over the match (as stored: percentages 0-100)."""


@dataclass(frozen=True)
class Reference:
    """The band's reference for one metric (`level_reference`)."""

    version: str
    value: float | None
    """The median of the band's per-match values (a percentage 0-100)."""
    quantiles: Sequence[float] | None


@dataclass(frozen=True)
class Band:
    low: int | None
    """The band of the player's rating; null without one."""
    source: Literal["premier", "manual"] | None
    used_low: int | None
    """The band compared with (`reference`), and the ratings it pooled."""
    used_high: int | None
    players: int | None
    compared_low: int | None
    """The band compared with: `low`, or the one above."""
    references: Mapping[str, Reference] = field(default_factory=dict)
    """Its references, by metric (empty when it is not published)."""

    @property
    def high(self) -> int | None:
        return None if self.low is None else self.low + BAND


@dataclass(frozen=True)
class Death:
    """A death of the player, for the positions."""

    match_id: str
    round: int
    map: str
    side: str
    zone: str | None
    untraded: bool
    """Not traded within `TRADE_WINDOW_S`, with a teammate alive at the time."""


@dataclass(frozen=True)
class Setup:
    """The player's zone 20 s into a round (`round_player.setup_place`)."""

    match_id: str
    round: int
    map: str
    side: str
    zone: str


@dataclass(frozen=True)
class RoundRef:
    match_id: str
    round: int


@dataclass(frozen=True)
class Found:
    id: str
    family: Family
    metric_id: str
    version: str | None
    value: float
    median: float | None
    unit: Unit
    percentile: int | None
    direction: Direction
    cases: int
    chance: float | None
    rounds: int
    cost: float
    map: str | None = None
    side: str | None = None
    zone: str | None = None
    evidence: tuple[RoundRef, ...] = ()


@dataclass(frozen=True)
class Missing:
    id: str
    reason: Reason


@dataclass(frozen=True)
class Habits:
    matches: int
    compared_matches: int
    habits: list[Found]
    not_enough: list[Missing]


# --- Statistics ------------------------------------------------------------------------------


def binomial_tail(k: int, n: int, p: float) -> float:
    """P(X >= k) for X ~ Binomial(n, p), as `untraded.advice.engine` computes it."""
    if k <= 0:
        return 1.0
    if k > n or p <= 0.0:
        return 0.0
    if p >= 1.0:
        return 1.0
    return min(
        1.0,
        sum(
            math.exp(
                math.lgamma(n + 1)
                - math.lgamma(i + 1)
                - math.lgamma(n - i + 1)
                + i * math.log(p)
                + (n - i) * math.log(1.0 - p)
            )
            for i in range(k, n + 1)
        ),
    )


def percentile(value: float, quantiles: Sequence[float]) -> int:
    """Where `value` falls among the 21 quantiles, 0 to 100: linear between two of them, the middle
    of a run of equal ones (a band where most matches have the same value)."""
    if len(quantiles) != QUANTILES:
        raise ValueError("21 quantiles expected")
    if not math.isfinite(value):
        raise ValueError("a finite value expected")
    step = 100 / (QUANTILES - 1)
    if value < quantiles[0]:
        return 0
    if value > quantiles[-1]:
        return 100
    equal = [i for i, q in enumerate(quantiles) if q == value]
    if equal:
        return round((equal[0] + equal[-1]) / 2 * step)
    for i in range(QUANTILES - 1):
        low, high = quantiles[i], quantiles[i + 1]
        if low < value < high:
            return round((i + (value - low) / (high - low)) * step)
    return 100  # not reached: the value lies between the ends


def outside_middle(habit: Habit, value: float, quantiles: Sequence[float]) -> bool:
    """The typical match lies beyond the band's 25th (or 75th) percentile, on the bad side."""
    if habit.direction == "low_is_bad":
        return value < quantiles[LOW_QUARTILE]
    return value > quantiles[HIGH_QUARTILE]


def _worse(habit: Habit, value: float, reference: float) -> bool:
    return value < reference if habit.direction == "low_is_bad" else value > reference


# --- Duels, trades, economy -------------------------------------------------------------------


def _cases(habit: Habit, match: MatchValues) -> float | None:
    if habit.cases == (ROUNDS,):
        return float(match.rounds)
    counts = [match.values.get(c) for c in habit.cases]
    if any(c is None for c in counts):
        return None
    return sum(c for c in counts if c is not None)


def compared(
    habit: Habit, matches: Sequence[MatchValues], band: Band, versions: Mapping[str, str]
) -> Found | Missing | None:
    """One metric against the band: a habit, why it could not be told, or nothing (not one)."""
    if band.low is None:
        return Missing(habit.metric, "no_band")
    reference = band.references.get(habit.metric)
    if (
        reference is None
        or reference.value is None
        or reference.quantiles is None
        or len(reference.quantiles) != QUANTILES
        or reference.version != versions.get(habit.metric)
    ):
        return Missing(habit.metric, "no_reference")
    pairs = [
        (v, _cases(habit, m))
        for m in matches
        if m.comparable and (v := m.values.get(habit.metric)) is not None and math.isfinite(v)
    ]
    cases = [(v, c) for v, c in pairs if c is not None and c > 0]
    total = sum(c for _, c in cases)
    if len(pairs) < MIN_MATCHES or (habit.share and total < MIN_CASES):
        return Missing(habit.metric, "too_few_cases")
    typical = median(v for v, _ in pairs)
    if habit.gate is not None:
        gate = _gate_open(habit.gate, matches, band, versions)
        if gate is None:
            return Missing(habit.metric, "no_reference")
        if not gate:
            return None
    scale = 100.0 if habit.share else 1.0
    reference_value = reference.value
    if not _worse(habit, typical, reference_value) or not outside_middle(
        habit, typical, reference.quantiles
    ):
        return None
    bad_rate = (
        1 - reference_value / 100 if habit.direction == "low_is_bad" else reference_value / 100
    )
    if habit.share and 0.0 < bad_rate < 1.0:
        # Bad cases pooled over the window, against the band's median rate.
        bad = sum(
            ((1 - v / 100) if habit.direction == "low_is_bad" else v / 100) * c for v, c in cases
        )
        chance = binomial_tail(round(bad), round(total), bad_rate)
        cost = max(0.0, bad - total * bad_rate)
        touched = round(bad)
    else:
        # Sign test: how many matches are worse than the band's median, out of those that differ.
        # Also for a percentage whose band median is 0 or 100 % (few cases a match, such as
        # clutches): a binomial at a rate of 0 would call any bad case impossible.
        differ = [v for v, _ in pairs if v != reference_value]
        worse = sum(1 for v in differ if _worse(habit, v, reference_value))
        chance = binomial_tail(worse, len(differ), 0.5)
        if habit.share:
            bad = sum(
                ((1 - v / 100) if habit.direction == "low_is_bad" else v / 100) * c
                for v, c in cases
            )
            cost = max(0.0, bad - total * min(max(bad_rate, 0.0), 1.0))
            touched = round(bad)
        else:
            gap = abs(typical - reference_value) / abs(reference_value) if reference_value else 1.0
            cost = total * gap
            touched = round(total)
    if chance > MAX_CHANCE:
        return None
    return Found(
        id=habit.metric,
        family=habit.family,
        metric_id=habit.metric,
        version=reference.version,
        value=typical / scale,
        median=reference_value / scale,
        unit=habit.unit,
        percentile=percentile(typical, reference.quantiles),
        direction=habit.direction,
        cases=round(total),
        chance=chance,
        rounds=touched,
        cost=round(cost, 2),
    )


def _gate_open(
    gate: str, matches: Sequence[MatchValues], band: Band, versions: Mapping[str, str]
) -> bool | None:
    """Whether the player's typical match reaches the band's median of `gate`; None when the band
    has no reference for it (of the current version)."""
    reference = band.references.get(gate)
    if reference is None or reference.value is None or reference.version != versions.get(gate):
        return None
    values = [
        v
        for m in matches
        if m.comparable and (v := m.values.get(gate)) is not None and math.isfinite(v)
    ]
    return bool(values) and median(values) >= reference.value


# --- Positions --------------------------------------------------------------------------------


def _recent(rounds: Sequence[RoundRef], played: Mapping[str, dt.datetime]) -> tuple[RoundRef, ...]:
    ordered = sorted(
        set(rounds), key=lambda r: (played.get(r.match_id, dt.datetime.min), r.round), reverse=True
    )
    return tuple(ordered[:EVIDENCE])


def positions(
    matches: Sequence[MatchValues],
    deaths: Sequence[Death],
    setups: Sequence[Setup],
    rounds_played: Mapping[tuple[str, str], int],
) -> list[Found]:
    """The player's own position habits, per map and side, over every match of the window.
    `rounds_played` counts the rounds played per (map, side) over the same matches."""
    ids = {m.match_id for m in matches}
    played = {m.match_id: m.played_at for m in matches}
    maps = {d.match_id: d.map for d in deaths} | {s.match_id: s.map for s in setups}
    per_map = Counter(maps[i] for i in ids if i in maps)
    return [
        *_death_spots(deaths, ids, per_map, rounds_played, played),
        *_setups(setups, ids, per_map, played),
    ]


def _death_spots(
    deaths: Sequence[Death],
    ids: set[str],
    per_map: Counter[str],
    rounds_played: Mapping[tuple[str, str], int],
    played: Mapping[str, dt.datetime],
) -> list[Found]:
    by_side: dict[tuple[str, str], list[Death]] = defaultdict(list)
    for d in deaths:
        if d.match_id in ids and d.untraded:
            by_side[(d.map, d.side)].append(d)
    found = []
    for (map_name, side), side_deaths in sorted(by_side.items()):
        if (
            per_map[map_name] < MIN_MAP_MATCHES
            or rounds_played.get((map_name, side), 0) < RECURRING_MIN_ROUNDS
        ):
            continue
        zones = Counter(d.zone for d in side_deaths if d.zone)
        for zone, count in sorted(zones.items(), key=lambda z: (-z[1], z[0])):
            share = count / len(side_deaths)
            there = [d for d in side_deaths if d.zone == zone]
            if (
                share < RECURRING_SHARE
                or count < MIN_ZONE_DEATHS
                or len({d.match_id for d in there}) < 2
            ):
                continue
            found.append(
                Found(
                    id=f"{DEATH_SPOT}:{map_name}:{side.lower()}:{zone}",
                    family="positions",
                    metric_id=DEATH_SPOT,
                    version=None,
                    value=share,
                    median=None,
                    unit="share",
                    percentile=None,
                    direction="high_is_bad",
                    cases=len(side_deaths),
                    chance=None,
                    rounds=count,
                    cost=round(count - RECURRING_SHARE * len(side_deaths), 2),
                    map=map_name,
                    side=side,
                    zone=zone,
                    evidence=_recent([RoundRef(d.match_id, d.round) for d in there], played),
                )
            )
    return found


def diversity(counts: Sequence[int]) -> float:
    """Normalized entropy of a zone distribution, as `pos.setup_diversity` (0 with one zone)."""
    total = sum(counts)
    if len(counts) < 2 or total == 0:
        return 0.0
    entropy = -sum(c / total * math.log(c / total) for c in counts if c)
    return entropy / math.log(len(counts))


def _setups(
    setups: Sequence[Setup],
    ids: set[str],
    per_map: Counter[str],
    played: Mapping[str, dt.datetime],
) -> list[Found]:
    by_side: dict[tuple[str, str], list[Setup]] = defaultdict(list)
    for s in setups:
        if s.match_id in ids:
            by_side[(s.map, s.side)].append(s)
    found = []
    for (map_name, side), rows in sorted(by_side.items()):
        if per_map[map_name] < MIN_MAP_MATCHES or len(rows) < RECURRING_MIN_ROUNDS:
            continue
        zones = Counter(s.zone for s in rows)
        value = diversity(list(zones.values()))
        if value > LOW_DIVERSITY:
            continue
        top, top_rounds = min(zones.items(), key=lambda z: (-z[1], z[0]))
        found.append(
            Found(
                id=f"{SETUP}:{map_name}:{side.lower()}",
                family="positions",
                metric_id=SETUP,
                version=None,
                value=value,
                median=None,
                unit="units",
                percentile=None,
                direction="low_is_bad",
                cases=len(rows),
                chance=None,
                rounds=top_rounds,
                cost=round(len(rows) * (LOW_DIVERSITY - value), 2),
                map=map_name,
                side=side,
                zone=top,
                evidence=_recent(
                    [RoundRef(s.match_id, s.round) for s in rows if s.zone == top], played
                ),
            )
        )
    return found


# --- Together ---------------------------------------------------------------------------------


def habits(
    matches: Sequence[MatchValues],
    band: Band,
    versions: Mapping[str, str],
    deaths: Sequence[Death] = (),
    setups: Sequence[Setup] = (),
    evidence: Mapping[str, Sequence[RoundRef]] | None = None,
    rounds_played: Mapping[tuple[str, str], int] | None = None,
) -> Habits:
    """Every habit of the player over `matches` (the window), costliest first, and the metrics that
    could not be told. `versions` are the metrics' current versions; `evidence` the rounds that
    prove each metric, most recent first."""
    kept = [m for m in matches if m.rounds >= MIN_ROUNDS]
    comparable = sum(1 for m in kept if m.comparable)
    if len(kept) < MIN_MATCHES:
        return Habits(len(kept), comparable, [], [])
    found: list[Found] = []
    missing: list[Missing] = []
    played = {m.match_id: m.played_at for m in kept}
    for habit in CATALOGUE:
        result = compared(habit, kept, band, versions)
        if isinstance(result, Missing):
            missing.append(result)
        elif result is not None:
            rounds = [r for r in (evidence or {}).get(habit.metric, ()) if r.match_id in played]
            found.append(_with_evidence(result, _recent(rounds, played)))
    found.extend(positions(kept, deaths, setups, rounds_played or {}))
    found.sort(key=lambda f: (-f.cost, f.id))
    return Habits(len(kept), comparable, found, missing)


def _with_evidence(found: Found, rounds: tuple[RoundRef, ...]) -> Found:
    return replace(found, evidence=rounds)


def band_to_compare(
    own: int | None, reference: Literal["level", "above"], published: Sequence[int]
) -> int | None:
    """The band compared with: the player's own, or the next band published above it (bands can
    be missing in between), else their own (published or not). None without a band of their
    own."""
    if own is None:
        return None
    if reference == "above":
        above = [b for b in published if b > own]
        return min(above) if above else own
    return own
