# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Habits (lot G, `docs/habits.md`): what a player **always** does over 30 days, against the
players of a level. Pure functions over what the database holds; `untraded_api.habits` reads it.

A session is compared with the player's own days before, and it looks like them: a session rarely
departs from its player's habits. Here the habits themselves are compared with a level.

- **Duels and trades, economy and end of round**: one habit per metric of `CATALOGUE`, over the
  player's matches of one mode that a level reference counts: Premier matches served by Valve, or
  FACEIT matches FACEIT's statistics confirm (a sent demo can be edited). The mode is the one where
  the player has more of them (`choose_mode`), or the one they chose.
  The player's value is the **mean** of their per-match values over the window. It is a habit
  when chance alone rarely gives it (`MAX_CHANCE`) **and** the gap is large enough
  (`MIN_EFFECT`): the player's mean lies on the bad side of the band's mean by at least
  `MIN_EFFECT` times √within_var, and is also worse than the band's median it is shown against. The
  test: for a percentage, a binomial count of the bad cases pooled over the window at the band's
  median rate (a sign test when that rate is 0 or 1); otherwise, a sign test of the per-match
  values against the band's median.

  The **percentile** places the player among the band's **players** with its random-effects
  model: a player with N matches of mean x sits at Φ((x - mean) / √(between_var + within_var /
  N)), low on the bad side. It needs `between_var`, which needs 30 players seen at least twice;
  without it the percentile is null (`percentile_reason` = `few_repeat_players`), and the habit
  stands on the test and the size of the gap alone.
- **Positions**: no level can say where a player should stand on a map, so these are the
  player's own, per map and side, over every match of the window: a zone where they keep dying
  untraded (`pos.recurring_death_spot`).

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
from statistics import NormalDist, fmean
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
FACEIT_BAND = 250
"""The width of a FACEIT ELO band (`untraded_worker.levels.FACEIT_BAND`)."""
MIN_EFFECT = 0.35
"""A habit's gap to the band's mean, in within-player standard deviations (√within_var), at least:
the test alone would call a tiny gap a habit over a month of matches."""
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

Family = Literal["duels", "economy", "positions"]
Direction = Literal["low_is_bad", "high_is_bad"]
Unit = Literal["share", "per_round", "count", "seconds", "units", "dollars"]
Reason = Literal["too_few_cases", "no_band", "no_reference", "faceit_unavailable"]
Mode = Literal["premier", "faceit"]
ModeSetting = Literal["auto", "premier", "faceit"]
WIDTH: dict[Mode, int] = {"premier": BAND, "faceit": FACEIT_BAND}
PercentileReason = Literal["few_repeat_players"]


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
    """Of the mode compared, and counted by its level references: Premier served by Valve, or
    FACEIT verified."""
    values: Mapping[str, float | None]
    """The player's value of each metric over the match (as stored: percentages 0-100)."""


@dataclass(frozen=True)
class Reference:
    """The band's reference for one metric (`level_reference`)."""

    version: str
    value: float | None
    """The median of the band's per-match values (a percentage 0-100)."""
    mean: float | None = None
    """The mean of the same values; then the within-player and between-player variances."""
    within_var: float | None = None
    between_var: float | None = None

    @property
    def modelled(self) -> bool:
        """Enough to tell a habit: the median, the mean and a within-player variance above 0 (at
        0, any gap would be large enough, and the test alone would decide)."""
        return (
            self.value is not None
            and self.mean is not None
            and self.within_var is not None
            and self.within_var > 0
        )


@dataclass(frozen=True)
class Band:
    low: int | None
    """The band of the player's level (Premier rating, or FACEIT ELO); null without one."""
    source: Literal["premier", "faceit", "manual"] | None
    used_low: int | None
    """The band compared with (`reference`), and the ratings it pooled."""
    used_high: int | None
    players: int | None
    compared_low: int | None
    """The band compared with: `low`, or the one above."""
    references: Mapping[str, Reference] = field(default_factory=dict)
    """Its references, by metric (empty when it is not published)."""
    width: int = BAND
    """`BAND` for Premier, `FACEIT_BAND` for FACEIT."""
    unavailable: bool = False
    """FACEIT compared, on an instance that cannot verify FACEIT matches (no FACEIT key): every
    metric is `faceit_unavailable`."""

    @property
    def high(self) -> int | None:
        return None if self.low is None else self.low + self.width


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
    percentile_reason: PercentileReason | None = None
    """Why `percentile` is null for a metric compared with the band."""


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


def percentile(x: float, matches: int, reference: Reference, direction: Direction) -> int:
    """Where a player with `matches` matches of mean `x` falls among the band's players, 0 to 100,
    low on the bad side: Φ((x - mean) / √(between_var + within_var / matches))."""
    if not math.isfinite(x) or matches < 1:
        raise ValueError("a finite mean over at least one match expected")
    if None in (reference.mean, reference.within_var, reference.between_var):
        raise ValueError("a reference without its model")
    assert reference.mean is not None
    assert reference.within_var is not None
    assert reference.between_var is not None
    spread = math.sqrt(reference.between_var + reference.within_var / matches)
    gap = x - reference.mean if direction == "low_is_bad" else reference.mean - x
    if spread == 0.0:
        below = 0.5 if gap == 0.0 else (1.0 if gap > 0 else 0.0)
    else:
        below = NormalDist().cdf(gap / spread)
    return round(100 * below)


# --- Duels, trades, economy -------------------------------------------------------------------


def _cases(habit: Habit, match: MatchValues) -> float | None:
    if habit.cases == (ROUNDS,):
        return float(match.rounds)
    counts = [match.values.get(c) for c in habit.cases]
    if any(c is None for c in counts):
        return None
    return sum(c for c in counts if c is not None)


def _worse(habit: Habit, value: float, reference: float) -> bool:
    return value < reference if habit.direction == "low_is_bad" else value > reference


def compared(
    habit: Habit, matches: Sequence[MatchValues], band: Band, versions: Mapping[str, str]
) -> Found | Missing | None:
    """One metric against the band: a habit, why it could not be told, or nothing (not one)."""
    if band.unavailable:
        return Missing(habit.metric, "faceit_unavailable")
    if band.low is None:
        return Missing(habit.metric, "no_band")
    reference = band.references.get(habit.metric)
    if (
        reference is None
        or not reference.modelled
        or reference.version != versions.get(habit.metric)
    ):
        return Missing(habit.metric, "no_reference")
    assert reference.value is not None
    pairs = [
        (v, _cases(habit, m))
        for m in matches
        if m.comparable and (v := m.values.get(habit.metric)) is not None and math.isfinite(v)
    ]
    cases = [(v, c) for v, c in pairs if c is not None and c > 0]
    total = sum(c for _, c in cases)
    if len(pairs) < MIN_MATCHES or (habit.share and total < MIN_CASES):
        return Missing(habit.metric, "too_few_cases")
    typical = fmean(v for v, _ in pairs)
    if habit.gate is not None:
        gate = _gate_open(habit.gate, matches, band, versions)
        if gate is None:
            return Missing(habit.metric, "no_reference")
        if not gate:
            return None
    scale = 100.0 if habit.share else 1.0
    reference_value = reference.value
    assert reference.mean is not None
    assert reference.within_var is not None
    gap = reference.mean - typical if habit.direction == "low_is_bad" else typical - reference.mean
    # Also worse than the band's median it is shown against (a skewed metric can put the mean
    # and the median apart).
    if (
        gap <= 0.0
        or gap < MIN_EFFECT * math.sqrt(reference.within_var)
        or not _worse(habit, typical, reference_value)
    ):
        return None
    placed = (
        None
        if reference.between_var is None
        else percentile(typical, len(pairs), reference, habit.direction)
    )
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
        percentile=placed,
        percentile_reason=None if placed is not None else "few_repeat_players",
        direction=habit.direction,
        cases=round(total),
        chance=chance,
        rounds=touched,
        cost=round(cost, 2),
    )


def _gate_open(
    gate: str, matches: Sequence[MatchValues], band: Band, versions: Mapping[str, str]
) -> bool | None:
    """Whether the player's mean of `gate` reaches the band's; None when the band has no mean for
    it (of the current version)."""
    reference = band.references.get(gate)
    if reference is None or reference.mean is None or reference.version != versions.get(gate):
        return None
    values = [
        v
        for m in matches
        if m.comparable and (v := m.values.get(gate)) is not None and math.isfinite(v)
    ]
    return bool(values) and fmean(values) >= reference.mean


# --- Positions --------------------------------------------------------------------------------


def _recent(rounds: Sequence[RoundRef], played: Mapping[str, dt.datetime]) -> tuple[RoundRef, ...]:
    ordered = sorted(
        set(rounds), key=lambda r: (played.get(r.match_id, dt.datetime.min), r.round), reverse=True
    )
    return tuple(ordered[:EVIDENCE])


def positions(
    matches: Sequence[MatchValues],
    deaths: Sequence[Death],
    rounds_played: Mapping[tuple[str, str], int],
) -> list[Found]:
    """The player's own position habits, per map and side, over every match of the window.
    `rounds_played` counts the rounds played per (map, side) over the same matches."""
    ids = {m.match_id for m in matches}
    played = {m.match_id: m.played_at for m in matches}
    maps = {d.match_id: d.map for d in deaths}
    per_map = Counter(maps[i] for i in ids if i in maps)
    return _death_spots(deaths, ids, per_map, rounds_played, played)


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


# --- Together ---------------------------------------------------------------------------------


def habits(
    matches: Sequence[MatchValues],
    band: Band,
    versions: Mapping[str, str],
    deaths: Sequence[Death] = (),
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
    found.extend(positions(kept, deaths, rounds_played or {}))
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


def choose_mode(
    setting: ModeSetting,
    comparable: Mapping[Mode, int],
    played: Mapping[Mode, int],
) -> Mode | None:
    """The mode the habits compare with the level: the player's choice, else the one where they
    have more matches a reference counts (`comparable`), FACEIT on a tie. With none in either, the
    mode they played more (`played`, FACEIT on a tie), so the page can say why nothing is
    compared; None when they played neither."""
    if setting != "auto":
        return setting
    for counts in (comparable, played):
        premier, faceit = counts.get("premier", 0), counts.get("faceit", 0)
        if premier or faceit:
            return "premier" if premier > faceit else "faceit"
    return None
