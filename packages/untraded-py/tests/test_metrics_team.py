# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: MIT
"""Team metrics (metrics-v1 § 6b) on hand-made tables."""

from __future__ import annotations

from typing import Any

import polars as pl
import pytest

from untraded.metrics import REGISTRY, Dataset, compute, compute_table, compute_team

# Team A (players 1 and 2) against B (6 and 7). A is CT in rounds 1 and 2, T in 3 to 5.
# Round 4 has no known winner (cut by the end of the demo): it never counts.
ROUND = pl.DataFrame(
    {
        "round": [1, 2, 3, 4, 5],
        "winner_team": ["B", "A", "B", None, "A"],
        "ct_team": ["A", "A", "B", "B", "B"],
        "t_team": ["B", "B", "A", "A", "A"],
        # Round 2: the bomb is planted after the last T died (the round's end): no plant.
        "bomb_planted_tick": [500, 1200, 800, 150, 100],
        "bomb_site": ["A", "B", "B", "A", None],  # round 5: a plant on no named site
        "end_tick": [900, 1100, 1000, 400, 300],
        "bomb_defused_tick": [None, None, 950, None, None],
    }
)
ROUND_PLAYER = pl.DataFrame(
    {
        "round": [r for r in range(1, 6) for _ in range(4)],
        "steamid": [1, 2, 6, 7] * 5,
        "team": ["A", "A", "B", "B"] * 5,
        "side": ["CT", "CT", "T", "T"] * 2 + ["T", "T", "CT", "CT"] * 3,
    }
)
DEATH = pl.DataFrame(
    {
        "round": [1, 1, 1, 3, 4, 5],
        "tick": [300, 350, 400, 800, 100, 50],
        # 99 is a bot: present in no round, its death is nobody's.
        "victim": [1, 99, 6, 6, 2, 7],
        "trade_delay_s": [2.0, None, None, 6.0, 1.0, 0.5],
        # Round 5: a bot of the team trades 7's death, which links no player.
        "trader": [2, None, None, 7, 1, 99],
    },
    schema_overrides={"victim": pl.UInt64, "trader": pl.UInt64},
)
TEAM_ROUND = pl.DataFrame(
    {
        "round": [r for r in range(1, 6) for _ in range(2)],
        "team": ["A", "B"] * 5,
        "buy_type": [
            *("pistol", "pistol", "eco", "full", "full", "force"),
            *("full", "full", "force", "full"),
        ],
    }
)


def dataset() -> Dataset:
    return Dataset.from_matches(
        [
            {
                "match": pl.DataFrame({"match_id": ["m"], "map": ["de_nuke"]}),
                "round": ROUND,
                "round_player": ROUND_PLAYER.with_columns(pl.col("steamid").cast(pl.UInt64)),
                "death": DEATH,
                "team_round": TEAM_ROUND,
            }
        ]
    )


def rows(metric: str, **params: Any) -> list[tuple[str, str, str, int, int]]:
    out = compute_team(dataset(), [metric], params=params or None)
    assert set(out["match_id"]) == {"m"}
    assert (out["hits"] <= out["cases"]).all()
    return [
        (r["team"], r["key"], r["sub_key"], r["cases"], r["hits"])
        for r in out.iter_rows(named=True)
    ]


def test_t_rounds_by_site_of_the_plant() -> None:
    assert rows("team.site_t") == [
        ("A", "B", "", 1, 0),
        ("A", "unknown", "", 1, 1),
        ("B", "A", "", 1, 1),
        ("B", "none", "", 1, 0),
    ]


def test_post_plants_by_site_and_players_alive_at_the_plant() -> None:
    # Round 1: 1 and 6 died before the plant (1v1). Round 3: 6 died on the plant's tick, which
    # counts as before it. Round 5: 7 died before it. The bot's death changes nobody's count.
    assert rows("team.post_plant") == [
        ("A", "B", "2v1", 1, 0),
        ("A", "unknown", "2v1", 1, 1),
        ("B", "A", "1v1", 1, 1),
    ]


def test_retakes_are_the_ct_side_of_the_same_rounds() -> None:
    assert rows("team.retake") == [
        ("A", "A", "1v1", 1, 0),
        ("B", "B", "1v2", 1, 1),
        ("B", "unknown", "1v2", 1, 0),
    ]


def test_rounds_by_buy_type_against_the_enemys() -> None:
    assert rows("team.buy") == [
        ("A", "eco", "full", 1, 1),
        ("A", "force", "full", 1, 1),
        ("A", "full", "force", 1, 0),
        ("A", "pistol", "pistol", 1, 0),
        ("B", "force", "full", 1, 1),
        ("B", "full", "eco", 1, 0),
        ("B", "full", "force", 1, 0),
        ("B", "pistol", "pistol", 1, 1),
    ]


def test_trade_network_counts_who_traded_whose_death() -> None:
    assert rows("team.trades") == [
        ("A", "1", "", 1, 1),
        ("A", "1", "2", 1, 1),
        ("B", "6", "", 2, 0),  # 6.0 s is outside the 5 s window
        ("B", "7", "", 1, 1),  # traded by a bot: in the total, linked to nobody
    ]
    wider = rows("team.trades", **{"trade.window_s": 7.0})
    assert ("B", "6", "", 2, 1) in wider
    assert ("B", "6", "7", 2, 1) in wider


def test_team_metrics_are_counts_apart_from_the_player_metrics() -> None:
    team = [m for m in REGISTRY.values() if m.kind == "team"]
    assert sorted(m.id for m in team) == [
        "team.buy",
        "team.post_plant",
        "team.retake",
        "team.site_t",
        "team.take_t",
        "team.trades",
    ]
    assert all(m.unit == "table" and m.better == "higher" and not m.cases for m in team)
    # The player metrics never include them, and each kind has its own function.
    assert not compute(dataset(), []).height
    with pytest.raises(ValueError, match="not a team metric"):
        compute_team(dataset(), ["base.kills"])
    with pytest.raises(ValueError, match="team metric: use compute_team"):
        compute_table(dataset(), "team.buy")
    out = compute_team(dataset())
    # Takes need positions, which these tables do not have.
    assert set(out["metric"]) == {m.id for m in team} - {"team.take_t"}
    assert out.filter(pl.col("metric") == "team.trades")["params"].unique().to_list() == [
        '{"trade.window_s": 5.0}'
    ]


# T takes (`team.take_t`) on a small Dust2: one place per spot, one sample per second, 64 ticks a
# second, freeze time over at tick 0 of every round.
TICKRATE = 64
SPOTS = {
    "BombsiteA": (6000.0, 0.0),
    "LongA": (5000.0, 0.0),
    "BombsiteB": (0.0, 0.0),
    "BDoors": (1000.0, 0.0),
    "CTSpawn": (3000.0, 3000.0),
    "TSpawn": (3000.0, -3000.0),
}


def stand(
    rnd: int, steamid: int, side: str, place: str, start: int, end: int, alive: bool = True
) -> list[dict[str, Any]]:
    x, y = SPOTS[place]
    return [
        {
            "round": rnd,
            "tick": s * TICKRATE + 10,
            "steamid": steamid,
            "side": side,
            "is_alive": alive,
            "place": place,
            "x": x,
            "y": y,
            "z": 0.0,
        }
        for s in range(start, end + 1)
    ]


def smoke(rnd: int, place: str, burst_s: float, side: str = "T") -> dict[str, Any]:
    x, y = SPOTS[place]
    return {
        "round": rnd,
        "side": side,
        "type": "smoke",
        "detonate_tick": int(burst_s * TICKRATE),
        "detonate_x": x + 30.0,
        "detonate_y": y - 20.0,
        "detonate_z": 10.0,
    }


def takes_dataset(map_name: str = "de_dust2", plant_3_s: int = 50) -> Dataset:
    # A is T in rounds 1 to 3 and 5, B in round 4. Round 5 has no known winner.
    rounds = pl.DataFrame(
        {
            "round": [1, 2, 3, 4, 5],
            "freeze_end_tick": [0] * 5,
            "winner_side": ["T", "CT", "T", "CT", None],
            "winner_team": ["A", "B", "A", "A", None],
            "ct_team": ["B", "B", "B", "A", "B"],
            "t_team": ["A", "A", "A", "B", "A"],
            "bomb_planted_tick": [None, None, plant_3_s * TICKRATE, 70 * TICKRATE, None],
            "bomb_site": [None, None, "A", "B", None],
            "end_tick": [100 * TICKRATE] * 5,
        }
    )
    ticks = [
        # Round 1: B taken at 30 s (early), a smoke on B Doors at 20 s.
        *stand(1, 1, "T", "TSpawn", 0, 29),
        *stand(1, 1, "T", "BombsiteB", 30, 40),
        *stand(1, 2, "T", "BDoors", 0, 29),
        *stand(1, 2, "T", "BombsiteB", 30, 40),
        *stand(1, 6, "CT", "CTSpawn", 0, 40),
        # Round 2: one living T on A (the other is dead there): no take.
        *stand(2, 1, "T", "BombsiteA", 20, 40),
        *stand(2, 2, "T", "BombsiteA", 20, 40, alive=False),
        # Round 3: two Ts on B at 10 s, but the bomb goes down on A: A taken at 45 s (late). A
        # smoke in the CT spawn at 31 s counts (from 15 s before), one on B Doors does not (lane).
        *stand(3, 1, "T", "BombsiteB", 10, 20),
        *stand(3, 2, "T", "BombsiteB", 10, 20),
        *stand(3, 1, "T", "BombsiteA", 45, 60),
        *stand(3, 2, "T", "BombsiteA", 45, 60),
        # Round 4: a lone T plants B at 70 s; the smoke at 72 s is more than 1 s after.
        *stand(4, 7, "T", "BombsiteB", 65, 75),
        *stand(4, 8, "T", "LongA", 65, 75),
        *stand(4, 1, "CT", "CTSpawn", 0, 75),
        # Round 5: no winner, never counted.
        *stand(5, 1, "T", "BombsiteA", 5, 10),
        *stand(5, 2, "T", "BombsiteA", 5, 10),
    ]
    grenades = [
        smoke(1, "BDoors", 20.0),
        smoke(1, "BombsiteA", 25.0),  # A lane: not the site taken
        smoke(1, "BombsiteB", 25.0, side="CT"),  # a CT smoke
        smoke(3, "CTSpawn", 31.0),
        smoke(3, "BDoors", 40.0),
        smoke(4, "BombsiteB", 72.0),
    ]
    return Dataset.from_matches(
        [
            {
                "match": pl.DataFrame(
                    {"match_id": ["t"], "map": [map_name], "tickrate": [float(TICKRATE)]}
                ),
                "round": rounds,
                "round_player": ROUND_PLAYER.with_columns(pl.col("steamid").cast(pl.UInt64)),
                "player_tick": pl.DataFrame(ticks).with_columns(pl.col("steamid").cast(pl.UInt64)),
                "grenade": pl.DataFrame(grenades),
            }
        ]
    )


def take_rows(ds: Dataset, **params: Any) -> list[tuple[str, str, str, int, int]]:
    out = compute_team(ds, ["team.take_t"], params=params or None)
    return [
        (r["team"], r["key"], r["sub_key"], r["cases"], r["hits"])
        for r in out.iter_rows(named=True)
    ]


def test_t_takes_by_site_speed_and_smokes() -> None:
    assert take_rows(takes_dataset()) == [
        ("A", "A", "", 1, 1),
        ("A", "A", "late", 1, 1),
        ("A", "A", "late_smoke", 1, 1),
        ("A", "B", "", 1, 1),
        ("A", "B", "early", 1, 1),
        ("A", "B", "early_smoke", 1, 1),
        ("A", "none", "", 1, 0),
        ("B", "B", "", 1, 0),
        ("B", "B", "late", 1, 0),
    ]


def test_t_takes_follow_their_parameters() -> None:
    ds = takes_dataset()
    # One T is enough: round 2 takes A at 20 s.
    alone = take_rows(ds, **{"team.take_min_players": 1})
    assert ("A", "A", "early", 1, 0) in alone
    # Round 4's smoke, 2 s after the plant, counts with a 2 s window.
    assert ("B", "B", "late_smoke", 1, 0) in take_rows(ds, **{"team.take_utility_after_s": 2})
    # Round 1's take is late from 30 s on; round 3's CT-spawn smoke falls out of a 10 s window.
    assert ("A", "B", "late", 1, 1) in take_rows(ds, **{"team.take_early_s": 30})
    assert ("A", "A", "late_smoke", 1, 1) not in take_rows(ds, **{"team.take_utility_before_s": 10})


def test_a_take_is_no_later_than_the_plant() -> None:
    # Round 3's bomb goes down on A at 30 s, before the second T reaches A at 45 s: the take is at
    # the plant, early, and the CT-spawn smoke at 31 s still counts (1 s after).
    rows = take_rows(takes_dataset(plant_3_s=30))
    assert ("A", "A", "early", 1, 1) in rows
    assert ("A", "A", "early_smoke", 1, 1) in rows
    assert not any(r[1] == "A" and r[2].startswith("late") for r in rows if r[0] == "A")


def test_t_takes_need_a_zone_table() -> None:
    assert take_rows(takes_dataset("de_vertigo")) == []
    assert take_rows(dataset()) == []  # no positions at all


def test_zone_tables_change_with_their_version() -> None:
    from untraded import zones

    # A table that changes must change `zones.VERSION` and the version of `team.take_t`.
    assert (zones.VERSION, zones.digest()) == ("1.0.0", "25c30f0e15b0ffce")
    assert REGISTRY["team.take_t"].version == "1.0.0"
    assert sorted(zones.ZONES) == [
        "de_ancient",
        "de_anubis",
        "de_cache",
        "de_dust2",
        "de_inferno",
        "de_mirage",
        "de_nuke",
    ]
    for table in zones.ZONES.values():
        # Every site place is in its own lane; an unknown place is a spawn.
        assert all(table.lane(place) == site for place, site in table.sites.items())
        assert table.lane("Nowhere") == "spawn"
        assert table.site("Nowhere") is None
    assert zones.zones("de_overpass") is None
