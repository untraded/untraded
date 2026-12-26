# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: MIT
"""Capped damage (metrics-v1 § 0) from the chain of hits on each victim."""

from __future__ import annotations

import logging

import polars as pl
import pytest

from untraded.parsing.combat import (
    MAX_BOTS,
    MAX_ESTIMATED_HITS,
    _bots,
    capped_damage,
    check_estimated,
)
from untraded.parsing.schema import CanonicalError


def hurts(*rows: tuple[int, int, int, int | None, int, int | None]) -> pl.DataFrame:
    """Rows of (tick, round, attacker, victim, dmg_health, health_after); sides from steamids.
    A bot nobody controls has no victim, and no side."""
    return pl.DataFrame(
        {
            "order": list(range(len(rows))),
            "tick": [r[0] for r in rows],
            "round": [r[1] for r in rows],
            "attacker": [r[2] for r in rows],
            "victim": [r[3] for r in rows],
            "dmg_health": [r[4] for r in rows],
            "health_after": [r[5] for r in rows],
            "dmg_armor": [0] * len(rows),
            "armor_after": [0] * len(rows),
            # players 1-5 on CT, 6-10 on T
            "attacker_side": ["CT" if r[2] <= 5 else "T" for r in rows],
            "victim_side": [None if r[3] is None else "CT" if r[3] <= 5 else "T" for r in rows],
        },
        schema_overrides={"victim": pl.Int64, "health_after": pl.Int64},
    )


def test_overkill_is_capped_by_the_health_left() -> None:
    out = capped_damage(hurts((10, 1, 1, 6, 30, 70), (20, 1, 2, 6, 120, 0)))
    assert out["damage"].to_list() == [30, 70]


def test_damage_is_the_health_lost_not_the_rounded_down_dmg_health() -> None:
    # dmg_health is rounded down: health drops by 15 for a reported 14
    out = capped_damage(hurts((10, 1, 1, 6, 14, 85), (20, 1, 1, 6, 14, 71)))
    assert out["damage"].to_list() == [15, 14]


def test_hits_on_the_same_tick_chain_in_event_order() -> None:
    out = capped_damage(hurts((10, 1, 1, 6, 60, 40), (10, 1, 2, 6, 60, 0)))
    assert out["damage"].to_list() == [60, 40]


def test_health_is_full_again_in_the_next_round() -> None:
    out = capped_damage(hurts((10, 1, 1, 6, 90, 10), (500, 2, 1, 6, 120, 0)))
    assert out["damage"].to_list() == [90, 100]


def test_team_damage_and_self_damage() -> None:
    out = capped_damage(hurts((10, 1, 1, 2, 20, 80), (20, 1, 3, 3, 5, 95), (30, 1, 1, 7, 20, 80)))
    assert out["is_team_damage"].to_list() == [True, False, False]


def test_bots_without_an_identity_do_not_share_their_health() -> None:
    out = capped_damage(
        hurts(
            (10, 1, 1, None, 30, 70),
            (20, 1, 2, None, 10, 90),  # another bot
            (30, 1, 1, None, 40, 30),  # the first: 60 health lost if it were the second
            (40, 1, 1, None, 14, 75),  # the second, one point more than reported
            (50, 1, 2, None, 440, 0),  # the second: the last one hit
            (60, 1, 1, None, 35, 0),  # the first
            (900, 2, 1, None, 20, 80),  # full health again
        )
    )
    assert out["damage"].to_list() == [30, 10, 40, 15, 75, 30, 20]
    assert not out["estimated"].any()
    assert not out["is_team_damage"].any()


def test_armor_tells_which_bot_a_killing_hit_was_on() -> None:
    rows = hurts(
        (10, 1, 1, None, 60, 40),  # armor 95 left
        (20, 1, 2, None, 30, 70),  # no armor
        (30, 1, 1, None, 110, 0),  # the first bot, although the second was hit last
        (40, 1, 1, None, 110, 0),
        (50, 1, 1, None, 110, 0),  # a third one, not hit before
    ).with_columns(
        pl.Series("dmg_armor", [5, 0, 5, 0, 8]), pl.Series("armor_after", [95, 0, 90, 0, 92])
    )
    assert capped_damage(rows)["damage"].to_list() == [60, 30, 40, 70, 100]


def test_the_only_bot_of_a_round_that_bought_armor_dies_with_the_health_it_had() -> None:
    rows = hurts((10, 1, 1, None, 60, 40), (20, 1, 1, None, 110, 0)).with_columns(
        pl.Series("dmg_armor", [0, 30]), pl.Series("armor_after", [0, 70])
    )
    assert capped_damage(rows)["damage"].to_list() == [60, 40]


def test_a_flood_of_bots_is_capped_and_refused() -> None:
    # a crafted demo: every hit fits a bot not hit yet, with an armor of its own
    count = 20_000
    rows = hurts(*((i, 1, 1, None, 1, 99) for i in range(count))).with_columns(
        pl.Series("armor_after", range(count))
    )
    assert _bots(rows)["bot"].n_unique() == MAX_BOTS
    out = capped_damage(rows)
    assert out["damage"].is_between(0, 100).all()
    with pytest.raises(CanonicalError, match="hits do not follow"):
        check_estimated(out, [])


def test_a_bot_that_bought_armor_since_is_the_same_bot() -> None:
    rows = hurts((10, 1, 1, None, 60, 40), (20, 1, 1, None, 20, 20)).with_columns(
        pl.Series("dmg_armor", [0, 10]), pl.Series("armor_after", [0, 90])
    )
    assert capped_damage(rows)["damage"].to_list() == [60, 20]


def test_a_single_bot_is_one_chain() -> None:
    out = capped_damage(hurts((10, 1, 1, None, 34, 66), (20, 1, 1, None, 440, 0)))
    assert out["damage"].to_list() == [34, 66]


def test_a_hit_after_a_missing_one_counts_what_the_event_says() -> None:
    # 70 to 20 for a hit of 15: another hit, of 35, is not in the demo
    out = capped_damage(hurts((10, 1, 1, 6, 30, 70), (20, 1, 1, 6, 15, 20), (30, 1, 1, 6, 99, 0)))
    assert out["damage"].to_list() == [30, 15, 20]
    assert out["estimated"].to_list() == [False, True, False]


@pytest.mark.parametrize(
    ("rows", "damage"),
    [
        ([(10, 150), (120, 30)], [0, 70]),  # more than full health before the hit
        ([(130, -20)], [100]),  # below zero after it
        ([(0, 40)], [0]),
        ([(10, None), (50, 50)], [10, 50]),
    ],
)
def test_damage_stays_within_bounds(rows: list[tuple[int, int | None]], damage: list[int]) -> None:
    out = capped_damage(
        hurts(*((i, 1, 1, 6, dealt, after) for i, (dealt, after) in enumerate(rows)))
    )
    assert out["damage"].to_list() == damage
    assert (out["damage"] <= out["dmg_health"] + 1).all()


def test_a_health_above_full_marks_the_next_hit_as_estimated() -> None:
    out = capped_damage(hurts((10, 1, 1, 6, 10, 150), (20, 1, 1, 6, 130, None)))
    assert out["damage"].to_list() == [0, 100]
    assert out["estimated"].to_list() == [False, True]


def missing(count: int) -> pl.DataFrame:
    """`count` rounds whose first hit removed more health than it dealt."""
    return capped_damage(hurts(*((number, number, 1, 6, 10, 20) for number in range(1, count + 1))))


def test_a_few_estimated_hits_are_noted_and_logged(caplog: pytest.LogCaptureFixture) -> None:
    notes: list[str] = []
    with caplog.at_level(logging.WARNING, logger="untraded.parsing"):
        check_estimated(missing(MAX_ESTIMATED_HITS), notes)
    assert notes == ["damage: 5 hits estimated (health before the hit unknown)"]
    assert "damage of 5 hits estimated" in caplog.text
    assert "round 1 tick 1" in caplog.text


def test_too_many_estimated_hits_refuse_the_match() -> None:
    with pytest.raises(CanonicalError, match="6 hits do not follow"):
        check_estimated(missing(MAX_ESTIMATED_HITS + 1), [])


def test_nothing_is_noted_when_every_hit_follows() -> None:
    notes: list[str] = []
    check_estimated(capped_damage(hurts((10, 1, 1, 6, 30, 70))), notes)
    assert notes == []
