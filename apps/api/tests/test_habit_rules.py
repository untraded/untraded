# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The habit rules, without a database."""

from __future__ import annotations

import datetime as dt
import math

import pytest

from untraded_api import habit_rules as rules

T0 = dt.datetime(2026, 12, 1, 20, tzinfo=dt.UTC)
TRADED = "trade.traded_death_pct"
NEAREST = "duel.nearest_teammate_at_death"
OPENING, ATTEMPTS = "duel.opening_success_pct", "duel.opening_attempt_pct"
VERSIONS = {h.metric: "1.0.0" for h in rules.CATALOGUE} | {ATTEMPTS: "1.0.0"}


def match(
    i: int,
    values: dict[str, float | None] | None = None,
    *,
    comparable: bool = True,
    rounds: int = 24,
) -> rules.MatchValues:
    return rules.MatchValues(
        match_id=f"00000000-0000-0000-0000-{i:012d}",
        played_at=T0 + dt.timedelta(days=i),
        rounds=rounds,
        comparable=comparable,
        values=values or {},
    )


def deaths(traded_pct: float, n: int = 15) -> dict[str, float | None]:
    return {TRADED: traded_pct, "base.deaths": float(n)}


def band(**references: rules.Reference) -> rules.Band:
    return rules.Band(20_000, "premier", 20_000, 22_500, 275, 20_000, references)


def reference(
    value: float = 60.0,
    mean: float | None = 60.0,
    within: float | None = 100.0,
    between: float | None = 25.0,
) -> rules.Reference:
    """Players of the band average 60, 5 apart from one another, 10 from one match to the next."""
    return rules.Reference("1.0.0", value, mean, within, between)


def test_a_player_is_placed_among_the_players_of_the_band() -> None:
    ref = reference()
    assert rules.percentile(60.0, 10, ref, "low_is_bad") == 50
    # 10 matches: a spread of √(25 + 100 / 10) ≈ 5.92 around 60.
    assert rules.percentile(54.0, 10, ref, "low_is_bad") == round(
        100 * (1 + math.erf(-6 / math.sqrt(35) / math.sqrt(2))) / 2
    )
    # Fewer matches, more noise of their own: less far out.
    assert rules.percentile(54.0, 2, ref, "low_is_bad") > rules.percentile(
        54.0, 30, ref, "low_is_bad"
    )
    # Oriented: low is the bad side, whichever way the metric goes.
    assert rules.percentile(66.0, 10, ref, "high_is_bad") == rules.percentile(
        54.0, 10, ref, "low_is_bad"
    )
    flat = reference(within=0.0, between=0.0)
    assert rules.percentile(60.0, 10, flat, "low_is_bad") == 50
    assert rules.percentile(59.0, 10, flat, "low_is_bad") == 0
    with pytest.raises(ValueError, match="finite"):
        rules.percentile(float("nan"), 10, ref, "low_is_bad")
    with pytest.raises(ValueError, match="model"):
        rules.percentile(50.0, 10, reference(between=None), "low_is_bad")


def test_the_binomial_tail_matches_a_hand_count() -> None:
    assert rules.binomial_tail(2, 2, 0.5) == pytest.approx(0.25)
    assert rules.binomial_tail(0, 5, 0.3) == 1.0
    assert rules.binomial_tail(6, 5, 0.3) == 0.0


def test_a_trait_far_below_the_band_is_a_habit() -> None:
    matches = [match(i, values=deaths(30.0)) for i in range(10)]  # 70 % of 150 deaths untraded
    found = rules.habits(matches, band(**{TRADED: reference()}), VERSIONS)
    habit = next(h for h in found.habits if h.id == TRADED)
    assert habit.value == pytest.approx(0.30)
    assert habit.median == pytest.approx(0.60)
    assert habit.percentile == 0
    assert habit.unit == "share"
    assert habit.direction == "low_is_bad"
    assert habit.cases == 150
    assert habit.rounds == 105  # the untraded ones
    assert habit.chance is not None
    assert habit.chance < rules.MAX_CHANCE
    # 105 untraded deaths where the band's median gives 60: 45 too many.
    assert habit.cost == pytest.approx(45.0)


def test_without_a_between_player_variance_a_habit_has_no_percentile() -> None:
    # Fewer than 30 players of the band seen twice: told, but not placed among the players.
    matches = [match(i, values=deaths(30.0)) for i in range(10)]
    found = rules.habits(matches, band(**{TRADED: reference(between=None)}), VERSIONS)
    habit = next(h for h in found.habits if h.id == TRADED)
    assert habit.percentile is None
    assert habit.percentile_reason == "few_repeat_players"
    placed = rules.habits(matches, band(**{TRADED: reference()}), VERSIONS).habits[0]
    assert placed.percentile == 0
    assert placed.percentile_reason is None


def test_a_sure_but_small_gap_is_not_a_habit() -> None:
    # 800 deaths: chance alone never gives 43 % untraded, but 3 points under the band's 60 are
    # less than 0.35 of a match-to-match standard deviation (10).
    matches = [match(i, values=deaths(57.0, 40)) for i in range(20)]
    found = rules.habits(matches, band(**{TRADED: reference()}), VERSIONS)
    assert all(h.id != TRADED for h in found.habits)


def test_a_wide_gap_by_chance_is_not_a_habit() -> None:
    matches = [match(i, values=deaths(46.0, 3)) for i in range(8)]  # 24 deaths only
    found = rules.habits(matches, band(**{TRADED: reference()}), VERSIONS)
    assert all(h.id != TRADED for h in found.habits)


def test_a_good_trait_is_never_a_habit() -> None:
    matches = [match(i, values=deaths(90.0)) for i in range(10)]
    assert rules.habits(matches, band(**{TRADED: reference()}), VERSIONS).habits == []


def test_too_few_matches_show_nothing() -> None:
    found = rules.habits([match(i, values=deaths(10.0)) for i in range(7)], band(), VERSIONS)
    assert (found.matches, found.habits, found.not_enough) == (7, [], [])


def test_why_a_metric_could_not_be_told() -> None:
    matches = [match(i, values=deaths(30.0)) for i in range(10)]
    no_band = rules.habits(matches, rules.Band(None, None, None, None, None, None), VERSIONS)
    assert {m.reason for m in no_band.not_enough} == {"no_band"}
    # No within-player variance (the band's spread is not published): nothing to tell.
    unmodelled = rules.habits(matches, band(**{TRADED: reference(within=None)}), VERSIONS)
    assert rules.Missing(TRADED, "no_reference") in unmodelled.not_enough
    # A variance of 0 (every match of the band alike): any gap would do, so nothing to tell.
    flat = rules.habits(matches, band(**{TRADED: reference(within=0.0)}), VERSIONS)
    assert rules.Missing(TRADED, "no_reference") in flat.not_enough
    stale = rules.habits(matches, band(**{TRADED: reference()}), {**VERSIONS, TRADED: "2.0.0"})
    assert rules.Missing(TRADED, "no_reference") in stale.not_enough
    few = rules.habits(
        [match(i, values=deaths(30.0, 1)) for i in range(10)],
        band(**{TRADED: reference()}),
        VERSIONS,
    )
    assert rules.Missing(TRADED, "too_few_cases") in few.not_enough


def test_only_valve_premier_matches_are_compared_with_the_level() -> None:
    matches = [match(i, values=deaths(30.0), comparable=i < 4) for i in range(10)]
    found = rules.habits(matches, band(**{TRADED: reference()}), VERSIONS)
    assert (found.matches, found.compared_matches) == (10, 4)
    assert rules.Missing(TRADED, "too_few_cases") in found.not_enough


def test_a_quick_abandon_is_left_out() -> None:
    matches = [match(i, values=deaths(30.0), rounds=5 if i == 0 else 24) for i in range(8)]
    assert rules.habits(matches, band(), VERSIONS).matches == 7


def test_a_value_is_tested_match_by_match() -> None:
    near = reference(value=600.0, mean=600.0, within=10_000.0, between=2_500.0)
    far = [match(i, values={NEAREST: 900.0, "base.deaths": 15.0}) for i in range(10)]
    habit = next(
        h for h in rules.habits(far, band(**{NEAREST: near}), VERSIONS).habits if h.id == NEAREST
    )
    assert habit.chance == pytest.approx(0.5**10)  # ten matches out of ten above the median
    assert habit.value == 900.0  # units, not a share
    assert habit.median == 600.0
    assert habit.percentile == 0
    assert habit.cost == pytest.approx(150 * 0.5)
    mixed = [
        match(i, values={NEAREST: 900.0 if i % 2 else 500.0, "base.deaths": 15.0})
        for i in range(10)
    ]
    assert all(
        h.id != NEAREST for h in rules.habits(mixed, band(**{NEAREST: near}), VERSIONS).habits
    )


def test_opening_duels_lost_count_for_a_player_who_takes_many() -> None:
    refs = band(**{OPENING: reference(value=50.0, mean=50.0), ATTEMPTS: reference(mean=20.0)})

    def player(attempt_pct: float) -> list[rules.MatchValues]:
        return [
            match(i, values={OPENING: 20.0, "duel.opening_attempts": 6.0, ATTEMPTS: attempt_pct})
            for i in range(10)
        ]

    assert any(h.id == OPENING for h in rules.habits(player(30.0), refs, VERSIONS).habits)
    assert all(h.id != OPENING for h in rules.habits(player(10.0), refs, VERSIONS).habits)


def test_a_gate_without_a_reference_is_not_told() -> None:
    refs = band(**{OPENING: reference(value=50.0, mean=50.0)})
    matches = [
        match(i, values={OPENING: 20.0, "duel.opening_attempts": 6.0, ATTEMPTS: 30.0})
        for i in range(10)
    ]
    found = rules.habits(matches, refs, VERSIONS)
    assert rules.Missing(OPENING, "no_reference") in found.not_enough


def test_a_band_median_of_zero_falls_back_on_the_sign_test() -> None:
    slow = "trade.slow_trade_pct"
    zero = reference(value=0.0, mean=5.0)
    matches = [match(i, values={slow: 50.0, "trade.trade_kills": 4.0}) for i in range(10)]
    habit = next(
        h for h in rules.habits(matches, band(**{slow: zero}), VERSIONS).habits if h.id == slow
    )
    assert habit.chance == pytest.approx(0.5**10)  # not 0: a binomial at a rate of 0
    assert habit.rounds == 20


def test_evidence_is_the_most_recent_rounds_of_the_window() -> None:
    matches = [match(i, values=deaths(30.0)) for i in range(10)]
    rounds = [rules.RoundRef(m.match_id, r) for m in matches for r in (3, 9)]
    rounds.append(rules.RoundRef("elsewhere", 1))  # not in the window
    found = rules.habits(
        matches, band(**{TRADED: reference()}), VERSIONS, evidence={TRADED: rounds}
    )
    habit = next(h for h in found.habits if h.id == TRADED)
    assert len(habit.evidence) == rules.EVIDENCE
    assert habit.evidence[0] == rules.RoundRef(matches[-1].match_id, 9)
    assert all(r.match_id != "elsewhere" for r in habit.evidence)


def death(i: int, r: int, zone: str, untraded: bool = True, side: str = "T") -> rules.Death:
    return rules.Death(match(i).match_id, r, "de_mirage", side, zone, untraded)


def test_a_zone_where_the_player_keeps_dying_untraded() -> None:
    matches = [match(i) for i in range(8)]
    found = [death(i, r, "Palace" if r < 2 else f"Zone{i}{r}") for i in range(4) for r in range(4)]
    found += [death(i, 9, "Palace", untraded=False) for i in range(4)]  # traded: not counted
    spots = rules.positions(matches, found, {("de_mirage", "T"): 64})
    assert [s.id for s in spots] == ["pos.recurring_death_spot:de_mirage:t:Palace"]
    spot = spots[0]
    assert (spot.value, spot.rounds, spot.cases) == (0.5, 8, 16)
    assert spot.percentile is None
    assert spot.median is None
    assert spot.chance is None
    assert (spot.map, spot.side, spot.zone) == ("de_mirage", "T", "Palace")
    assert spot.cost == pytest.approx(8 - 0.25 * 16)
    assert len(spot.evidence) == rules.EVIDENCE
    # Too few rounds on the side, or too few matches of the map: nothing.
    assert rules.positions(matches, found, {("de_mirage", "T"): 20}) == []
    assert rules.positions(matches, found[:8], {("de_mirage", "T"): 64}) == []


def test_one_bad_match_is_not_a_death_spot() -> None:
    matches = [match(i) for i in range(8)]
    found = [death(0, r, "Palace") for r in range(6)]
    found += [death(i, r, f"Zone{i}{r}") for i in (1, 2, 3) for r in range(3)]
    assert rules.positions(matches, found, {("de_mirage", "T"): 64}) == []


def test_habits_are_sorted_by_cost() -> None:
    matches = [match(i, values=deaths(30.0)) for i in range(10)]
    spots = [death(i, r, "Palace") for i in range(4) for r in range(12)]
    found = rules.habits(
        matches,
        band(**{TRADED: reference()}),
        VERSIONS,
        deaths=spots,
        rounds_played={("de_mirage", "T"): 64},
    )
    assert [h.family for h in found.habits] == ["duels", "positions"]
    assert found.habits[0].cost >= found.habits[1].cost


def test_the_band_above_is_the_next_published() -> None:
    assert rules.band_to_compare(20_000, "level", [20_000, 22_500]) == 20_000
    assert rules.band_to_compare(20_000, "above", [20_000, 22_500]) == 22_500
    assert rules.band_to_compare(22_500, "above", [20_000, 22_500]) == 22_500
    assert rules.band_to_compare(None, "above", [20_000]) is None
    assert rules.band_to_compare(5_000, "above", []) == 5_000
    # A band missing in between: the next one published.
    assert rules.band_to_compare(20_000, "above", [20_000, 25_000]) == 25_000


def test_a_faceit_band_is_250_elo_wide() -> None:
    faceit = rules.Band(2_250, "faceit", 2_250, 2_500, 120, 2_250, {}, width=rules.FACEIT_BAND)
    assert faceit.high == 2_500
    assert band().high == 22_500


def test_without_a_faceit_key_nothing_is_compared_in_faceit() -> None:
    matches = [match(i, values=deaths(30.0)) for i in range(10)]
    unavailable = rules.Band(None, None, None, None, None, None, width=250, unavailable=True)
    found = rules.habits(matches, unavailable, VERSIONS)
    assert found.habits == []
    assert {m.reason for m in found.not_enough} == {"faceit_unavailable"}


def test_the_mode_compared() -> None:
    def chosen(
        setting: rules.ModeSetting, premier: int, faceit: int, played: tuple[int, int] = (0, 0)
    ) -> rules.Mode | None:
        return rules.choose_mode(
            setting,
            {"premier": premier, "faceit": faceit},
            {"premier": played[0], "faceit": played[1]},
        )

    assert chosen("auto", 12, 3) == "premier"
    assert chosen("auto", 3, 12) == "faceit"
    assert chosen("auto", 5, 5) == "faceit"  # a tie: FACEIT, where most players are
    # Nothing to compare in either: the mode played more, so the page can say why.
    assert chosen("auto", 0, 0, (4, 9)) == "faceit"
    assert chosen("auto", 0, 0, (9, 4)) == "premier"
    assert chosen("auto", 0, 0) is None
    # The player's choice, whatever they have.
    assert chosen("premier", 0, 12) == "premier"
    assert chosen("faceit", 12, 0) == "faceit"
