# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: MIT
"""The win-probability model: features from the fixtures, fitting, validation and swings."""

from __future__ import annotations

import datetime as dt
import itertools
from pathlib import Path

import numpy as np
import polars as pl
import pytest

from untraded import fixtures
from untraded.derive import derive
from untraded.derive.schema import TABLES
from untraded.metrics import Dataset, compute
from untraded.winprob import (
    MONOTONE_PLANT,
    NUMERIC,
    NUMERIC_PLANT,
    NUMERIC_V2,
    Model,
    cross_fit,
    default_model,
    fit,
    samples,
    split_by_time,
    swings,
    train_and_validate,
)
from untraded.winprob.features import (
    BOMB_CLOCK,
    BOMB_SECONDS,
    CANDIDATES,
    CARRIED,
    MONOTONE,
    _defused_for,
    _finish,
    state_at,
)
from untraded.winprob.ledger import ledger
from untraded.winprob.swing import FLASH_SHARE
from untraded.winprob.validation import (
    _fold,
    auc,
    brier_parts,
    calibration,
    compare,
    select_features,
)

SIDES = ("ct", "t")
FIXTURES = Path(__file__).parent / "fixtures"


@pytest.fixture(scope="module")
def tables() -> dict[str, pl.DataFrame]:
    return fixtures.read(FIXTURES / "premier-half")


@pytest.fixture(scope="module")
def corpus() -> pl.DataFrame:
    """The three fixtures' samples, each dated so the time split has an order."""
    frames = []
    for day, name in enumerate(("premier-half", "premier-abandon", "faceit-bots"), start=1):
        frame = samples(fixtures.read(FIXTURES / name))
        frames.append(frame.with_columns(pl.lit(dt.date(2026, 10, day)).alias("played_at")))
    return pl.concat(frames)


def test_samples_are_open_states_one_per_second(tables: dict[str, pl.DataFrame]) -> None:
    frame = samples(tables)
    assert frame.columns == [
        "match_id",
        "map",
        "played_at",
        "round",
        "tick",
        *NUMERIC_V2,
        *BOMB_CLOCK,
        "ct_won",
    ]
    assert set(NUMERIC) < set(NUMERIC_V2)
    assert frame["round"].unique().sort().to_list() == [11, 12, 13, 14, 15]
    alive = frame.select(
        pl.col("alive_ct").min().alias("low"), pl.col("alive_ct").max().alias("high")
    )
    assert alive["low"].item() >= 1
    assert alive["high"].item() <= 5
    tickrate = float(tables["match"]["tickrate"][0])
    gap = frame.select(pl.col("tick").diff().over("round").max()).item()
    assert gap <= tickrate * 1.1  # about a second apart
    # Nothing after the round is decided.
    ends = tables["round"].select("round", "end_tick")
    late = frame.join(ends, on="round").filter(pl.col("tick") >= pl.col("end_tick"))
    assert late.is_empty()
    # Once the bomb is down, the clock is the bomb's.
    planted = frame.filter(pl.col("planted") > 0)
    assert planted.select(pl.col("time_left").max()).item() == 0
    assert planted.select(pl.col("time_left_planted").max()).item() <= 4.0


def test_what_the_living_carry_and_the_defuse_race(tables: dict[str, pl.DataFrame]) -> None:
    frame = samples(tables)
    for side in ("ct", "t"):
        primaries = pl.col(f"awp_{side}") + pl.col(f"rifles_{side}") + pl.col(f"smgs_{side}")
        # Nobody alive carries two primaries.
        assert frame.filter(primaries > pl.col(f"alive_{side}")).is_empty()
        assert frame.select(pl.col(f"rifles_{side}").max()).item() > 0
        assert frame.select(pl.col(f"smokes_{side}").max()).item() > 0
    # The defuse race only runs once the bomb is down, within its cap.
    before = frame.filter(pl.col("planted") == 0)
    assert before.select(pl.col("defuse_margin").abs().max()).item() == 0
    after = frame.filter(pl.col("planted") > 0)
    assert not after.is_empty()
    assert after.select(pl.col("defuse_margin").abs().max()).item() <= 2.0
    assert after.select(pl.col("defuse_margin").n_unique()).item() > 1
    # Seconds of bomb left minus the quickest counter-terrorist's run and defuse: never more
    # than the bomb's time minus a kit defuse.
    assert after.select(pl.col("defuse_margin").max()).item() <= (BOMB_SECONDS - 5) / 10
    # The clock's bends follow the clock.
    assert frame.filter(
        pl.col("time_left_over_30s") != (pl.col("time_left") - 3).clip(0)
    ).is_empty()
    # The state just before an event has the features of the sample at the tick before it.
    for row in (frame.row(len(frame) // 2, named=True), after.row(0, named=True)):
        state = state_at(tables, row["round"], row["tick"] + 1).row(0, named=True)
        for name in NUMERIC_V2:
            assert state[name] == pytest.approx(row[name]), name


def test_a_plant_never_helps_the_counter_terrorists(
    tables: dict[str, pl.DataFrame], corpus: pl.DataFrame
) -> None:
    model = fit(corpus, version="p", numeric=NUMERIC_PLANT, monotone=MONOTONE_PLANT)
    # The real plants of the fixture: nothing but the clock and the bomb changes.
    seen = 0
    for r in tables["round"].filter(pl.col("bomb_planted_tick").is_not_null()).to_dicts():
        before = state_at(tables, r["round"], r["bomb_planted_tick"])
        if before["alive_ct"][0] == 0 or before["alive_t"][0] == 0:
            continue
        after = state_at(tables, r["round"], r["bomb_planted_tick"], planted=True)
        assert after.select(BOMB_CLOCK).row(0) == (0.0,) * len(BOMB_CLOCK)
        assert model.predict(after)[0] <= model.predict(before)[0]
        seen += 1
    assert seen > 0
    # Every count, at any clock.
    base = corpus.filter(pl.col("planted") == 0).head(1)
    for ct, t, clock in itertools.product(range(1, 6), range(1, 6), (0.0, 1.0, 4.0, 11.5)):
        state = base.with_columns(
            alive_ct=pl.lit(float(ct)), alive_t=pl.lit(float(t)), time_left=pl.lit(clock)
        )
        down = state.with_columns(planted=pl.lit(1.0), time_left=pl.lit(0.0))
        assert model.predict(down)[0] <= model.predict(state)[0]
    # Once down, the bomb's clock runs from zero.
    after_plant = corpus.filter(pl.col("planted") > 0)
    assert after_plant.filter(
        (pl.col("bomb_run") + pl.col("time_left_planted") - BOMB_SECONDS / 10).abs() > 1e-9
    ).is_empty()
    before_plant = corpus.filter(pl.col("planted") == 0).select(pl.col(BOMB_CLOCK).abs().max())
    assert before_plant.row(0) == (0.0,) * len(BOMB_CLOCK)


def test_the_published_model_never_lets_a_plant_help_the_counter_terrorists() -> None:
    """Every count of players, with little or full health, armor, equipment and kits, at every
    clock and on every map (one the model has not seen included): the state just after the plant
    is never better for the counter-terrorists than the state just before it."""
    model = default_model()
    counts = pl.DataFrame({"n": range(1, 6)}, schema={"n": pl.Float64})
    means = pl.DataFrame(  # per living player: health, armor, equipment in $
        {
            "hp": [1.0, 40.0, 100.0, 100.0, 100.0],
            "armor": [0.0, 0.0, 0.0, 100.0, 100.0],
            "equip": [0.0, 200.0, 1000.0, 4000.0, 9000.0],
        }
    )
    side = counts.join(means, how="cross").select(
        pl.col("n").alias("alive"), pl.col("hp", "armor", "equip") * pl.col("n")
    )
    # A counter-terrorist a step from the bomb, across the map, or too far to defuse in time.
    needs = pl.DataFrame({"defuse_need": [5.0, 10.0, 30.0, 45.0, 90.0, None]})
    clocks = pl.DataFrame({"clock": [0, 1, 5, 10, 15, 20, 25, 30, 45, 60, 75, 90, 105, 115, 200]})
    maps = pl.DataFrame({"map": [*model.maps, "de_unseen"]})
    states = (
        side.rename(lambda c: f"{c}_ct")
        .join(side.rename(lambda c: f"{c}_t"), how="cross")
        .join(pl.DataFrame({"kitted": [0.0, 1.0]}), how="cross")
        .with_columns((pl.col("kitted") * pl.col("alive_ct")).alias("kits"))
        .join(clocks, how="cross")
        .join(needs, how="cross")
        .with_columns(
            pl.lit(0).alias("freeze_end_tick"),
            (pl.col("clock") * 64).alias("tick"),
            *(pl.lit(0.0).alias(f"{name}_{s}") for name in CARRIED for s in ("ct", "t")),
        )
    )
    assert states.height == 25 * 25 * 2 * 15 * 6
    # As `state_at` builds the two states: the bomb is down at the tick itself, or not at all.
    never = pl.lit(None, dtype=pl.Int64).alias("bomb_planted_tick")
    before = _finish(states.with_columns(never), 64.0)
    after = _finish(states.with_columns(pl.col("tick").alias("bomb_planted_tick")), 64.0)
    assert before["planted"].sum() == 0
    assert after["planted"].min() == 1
    for name in maps["map"]:
        on = pl.lit(name).alias("map")
        jump = model.predict(after.with_columns(on)) - model.predict(before.with_columns(on))
        assert jump.max() <= 0, name


def test_the_published_signs_of_the_bomb() -> None:
    model = default_model()
    coef = dict(zip(model.features, model.coef, strict=True))
    assert coef["time_left"] > 0  # the round clock falls to zero at the plant
    for name in ("planted", "bomb_run", "ct_lost_run", "t_run", "defuse_short"):
        assert coef[name] <= 0, name
    assert coef["defuse_short"] < 0
    assert set(model.numeric) == {*NUMERIC_PLANT}


def test_the_time_after_a_plant_never_helps_the_counter_terrorists() -> None:
    """The published model, the bomb down and nobody defusing: with the same players, wherever
    the quickest counter-terrorist stands, every second that passes leaves the
    counter-terrorists' chances where they were or lower."""
    model = default_model()
    seconds = pl.DataFrame({"since": range(0, 41)})
    states = (
        pl.DataFrame({"alive_ct": range(1, 6)})
        .join(pl.DataFrame({"alive_t": range(0, 6)}), how="cross")
        .join(pl.DataFrame({"defuse_need": [5.0, 12.0, 20.0, 35.0, None]}), how="cross")
        .with_row_index("case")
        .join(seconds, how="cross")
        .with_columns(
            *(
                (pl.col(f"alive_{s}") * 100).alias(f"{c}_{s}")
                for c in ("hp", "armor")
                for s in SIDES
            ),
            *((pl.col(f"alive_{s}") * 4000).alias(f"equip_{s}") for s in SIDES),
            *(pl.lit(0.0).alias(f"{name}_{s}") for name in CARRIED for s in SIDES),
            pl.lit(0).alias("kits"),
            pl.lit(0).alias("freeze_end_tick"),
            pl.lit(3000).alias("bomb_planted_tick"),
            (3000 + 64 * pl.col("since")).alias("tick"),
            pl.lit("de_mirage").alias("map"),
        )
        .sort("case", "since")
    )
    chances = _finish(states, 64.0)
    steps = chances.with_columns(p=pl.Series(model.predict(chances))).select(
        pl.col("p").diff().over("case")
    )
    assert steps["p"].max() <= 1e-12  # type: ignore[operator]


def test_a_plant_never_costs_its_planter(tables: dict[str, pl.DataFrame]) -> None:
    """The published model on real plants: the swing of a plant is the planter's, never a loss."""
    planted = derive(tables).tables()["swing"].filter(pl.col("event") == "plant")
    assert planted.height > 0
    assert planted["swing"].min() >= 0  # type: ignore[operator]


def test_a_defuse_under_way_is_not_started_again(tables: dict[str, pl.DataFrame]) -> None:
    """Round 15: a ten-second defuse that ends with 4.5 s left on the bomb. Just before it ends,
    the race is won by those seconds; starting the defuse again would lose it."""
    r = tables["round"].filter(pl.col("round") == 15).row(0, named=True)
    tickrate = float(tables["match"]["tickrate"][0])
    left = BOMB_SECONDS - (r["bomb_defused_tick"] - r["bomb_planted_tick"]) / tickrate
    assert left == pytest.approx(4.5, abs=0.1)
    end = state_at(tables, 15, r["bomb_defused_tick"])
    assert end["defuse_margin"][0] == pytest.approx(left / 10, abs=0.06)
    assert end["defuse_short"][0] == 0
    # Without its event, it is counted from its first sample, a sample apart at most.
    unaware = {**tables, "bomb": tables["bomb"].clear()}
    late = state_at(unaware, 15, r["bomb_defused_tick"])
    assert late["defuse_short"][0] == 0
    assert 0 <= end["defuse_margin"][0] - late["defuse_margin"][0] <= 0.00625


def _defusing(runs: list[tuple[int, int]], begins: list[tuple[int, int | None]]) -> list[float]:
    """The seconds `_defused_for` counts at each sample (every 4 ticks, 64 ticks/s, from 0 to
    400) of player 7, defusing within `runs` (null read as -1), with `begins` (tick, player)."""
    ticks = pl.DataFrame({"tick": range(0, 401, 4)}, schema={"tick": pl.Int32}).with_columns(
        pl.lit(1, pl.Int16).alias("round"),
        pl.lit(7, pl.UInt64).alias("steamid"),
        pl.any_horizontal(pl.col("tick").is_between(a, b) for a, b in runs).alias("is_defusing"),
    )
    bomb = pl.DataFrame(
        {
            "tick": [tick for tick, _ in begins],
            "round": [1] * len(begins),
            "type": ["defuse_begin"] * len(begins),
            "player": [player for _, player in begins],
        },
        schema={"tick": pl.Int32, "round": pl.Int16, "type": pl.String, "player": pl.UInt64},
    )
    match = pl.DataFrame({"tickrate": [64.0]})
    out = _defused_for(ticks, {"player_tick": ticks, "bomb": bomb, "match": match})
    return out.sort("tick")["defused_for"].fill_null(-1).to_list()


def test_a_defuse_is_counted_from_its_own_start() -> None:
    def at(seconds: list[float], tick: int) -> float:
        return seconds[tick // 4] * 64  # in ticks

    # Its event, between the last idle sample and the first defusing one.
    known = _defusing([(100, 200)], [(98, 7)])
    assert (at(known, 96), at(known, 100), at(known, 200), at(known, 204)) == (-64, 2, 102, -64)
    # No event at all, one with no player (a bot), another player's: the first sample.
    absent: list[list[tuple[int, int | None]]] = [[], [(98, None)], [(98, 8)]]
    for begins in absent:
        assert at(_defusing([(100, 200)], begins), 200) == 100
    # Given up, then taken again: the second attempt's event, or its first sample without one.
    twice = [(100, 200), (300, 400)]
    assert at(_defusing(twice, [(98, 7), (297, 7)]), 400) == 103
    alone = _defusing(twice, [(98, 7)])
    assert (at(alone, 200), at(alone, 300), at(alone, 400)) == (102, 0, 100)
    # Given up and taken again between two samples: the last event is the one that counts.
    assert at(_defusing([(100, 400)], [(98, 7), (202, 7)]), 400) == 198


def test_a_defuse_that_ends_on_the_wire_is_not_late() -> None:
    """The FACEIT fixture's round 20: a ten-second defuse, 31 units from where the planter stood,
    done with 0.06 s left. It is in time from its first second to its last, in every reading."""
    tables = fixtures.read(FIXTURES / "faceit-bots")
    r = tables["round"].filter(pl.col("round") == 20).row(0, named=True)
    begun = tables["bomb"].filter(
        pl.col("round") == 20, pl.col("type").cast(pl.String) == "defuse_begin"
    )["tick"][0]
    under_way = samples(tables).filter(pl.col("round") == 20, pl.col("tick") >= begun)
    assert under_way.height >= 9
    assert under_way["defuse_short"].max() == 0
    end = state_at(tables, 20, r["bomb_defused_tick"])
    assert end["defuse_margin"][0] == pytest.approx(0.00625)
    credits = ledger(tables, default_model()).filter(
        pl.col("round") == 20, pl.col("event") == "defuse"
    )
    assert credits["p_ct_before"][0] == pytest.approx(default_model().predict(end)[0])


def test_the_state_after_a_kill_and_a_plant(tables: dict[str, pl.DataFrame]) -> None:
    kill = tables["kill"].filter(pl.col("victim").is_not_null()).row(0, named=True)
    side = "ct" if kill["victim_side"] == "CT" else "t"
    before = state_at(tables, kill["round"], kill["tick"]).row(0, named=True)
    after = state_at(tables, kill["round"], kill["tick"], without=kill["victim"]).row(0, named=True)
    assert after[f"alive_{side}"] == before[f"alive_{side}"] - 1
    assert after[f"hp_{side}"] < before[f"hp_{side}"]
    # What the victim carried goes with them, and nothing of the other side moves.
    carried = [f"{name}_{side}" for name in CANDIDATES["weapons"] + CANDIDATES["grenades"]]
    assert sum(after[c] for c in carried if c in after) <= sum(
        before[c] for c in carried if c in before
    )
    other = "t" if side == "ct" else "ct"
    assert after[f"alive_{other}"] == before[f"alive_{other}"]
    assert after[f"equip_{other}"] == before[f"equip_{other}"]
    # The plant: the bomb's whole timer to go, the round clock and its bends at zero.
    plants = [
        state_at(tables, r["round"], r["bomb_planted_tick"], planted=True).row(0, named=True)
        for r in tables["round"].filter(pl.col("bomb_planted_tick").is_not_null()).to_dicts()
    ]
    plant = next(p for p in plants if p["alive_ct"] > 0)  # a counter-terrorist left to defuse
    assert plant["planted"] == 1
    assert plant["time_left"] == 0
    assert plant["time_left_planted"] == BOMB_SECONDS / 10
    assert plant["time_left_over_30s"] == plant["time_left_over_60s"] == 0
    assert plant["alive_ct_planted"] == plant["alive_ct"]
    assert plant["defuse_margin"] != 0


def test_swings_with_a_v2_model(tables: dict[str, pl.DataFrame], corpus: pl.DataFrame) -> None:
    model = fit(corpus, version="test", l2=5.0, numeric=NUMERIC_V2)
    credits = swings(tables, model)
    kills = credits.filter(pl.col("event") == "kill")
    assert not kills.is_empty()
    attacked = tables["kill"].filter(pl.col("attacker").is_not_null(), ~pl.col("is_team_kill"))
    by_kill = kills.group_by("round", "tick").agg(pl.col("swing").sum())
    zero_sum = by_kill.join(attacked.select("round", "tick"), on=["round", "tick"])
    assert zero_sum.select(pl.col("swing").abs().max()).item() < 1e-9
    assert credits["swing"].is_finite().all()


def test_fit_respects_the_signs_and_round_trips(corpus: pl.DataFrame) -> None:
    model = fit(corpus, version="test", l2=5.0)
    for name, sign in MONOTONE.items():
        coef = model.coef[model.features.index(name)]
        assert coef == 0 or np.sign(coef) == sign, name
    again = Model.from_json(model.to_json())
    assert np.allclose(again.predict(corpus), model.predict(corpus))
    p = model.predict(corpus)
    assert ((p > 0) & (p < 1)).all()


def test_a_wrong_sign_is_dropped() -> None:
    # Synthetic rounds where, against the rules, more CT health loses: the sign is enforced.
    rng = np.random.default_rng(0)
    n = 400
    hp = rng.uniform(1, 5, n)
    rows = {name: np.zeros(n) for name in NUMERIC_V2}
    rows["alive_ct"] = rng.integers(1, 6, n).astype(float)
    rows["alive_t"] = rng.integers(1, 6, n).astype(float)
    rows["hp_ct"] = hp
    won = (rng.uniform(0, 1, n) < 1 / (1 + np.exp(hp - 3))).astype(bool)
    frame = pl.DataFrame(
        {
            "match_id": [f"m{i % 20}" for i in range(n)],
            "map": ["de_mirage"] * n,
            "played_at": [None] * n,
            "round": list(range(n)),
            "tick": [0] * n,
            **rows,
            "ct_won": won,
        }
    )
    model = fit(frame, version="test", l2=0.1)
    assert model.coef[model.features.index("hp_ct")] == 0


def test_auc_and_calibration() -> None:
    y = np.array([0, 0, 1, 1], dtype=float)
    w = np.ones(4)
    assert auc(y, np.array([0.1, 0.4, 0.35, 0.8]), w) == pytest.approx(0.75)
    assert auc(y, np.array([0.5, 0.5, 0.5, 0.5]), w) == pytest.approx(0.5)
    bins = calibration(y, np.array([0.05, 0.05, 0.95, 0.95]), w)
    assert [(b["predicted"], b["observed"]) for b in bins] == [(0.05, 0.0), (0.95, 1.0)]


def test_the_newest_matches_are_held_out(corpus: pl.DataFrame) -> None:
    train, test = split_by_time(corpus, held_out=0.34)
    assert (
        train.select(pl.col("played_at").max()).item()
        < test.select(pl.col("played_at").min()).item()
    )
    model = train_and_validate(corpus, version="test", held_out=0.34, l2=5.0)
    report = model.validation
    assert report["test_matches"] == 1
    assert set(report["model"]) == {"auc", "brier", "log_loss"}
    assert report["calibration"]
    # Model 2's features are compared with model 1's, fitted on the same matches.
    assert set(report["gain_over"]) == {"alive_only", "v1_features"}
    assert report["learning_curve"][-1]["matches"] == 2
    parts = report["brier_parts"]
    assert parts["uncertainty"] > 0
    v1 = train_and_validate(corpus, version="test", held_out=0.34, l2=5.0, numeric=NUMERIC)
    assert v1.numeric == NUMERIC
    assert "v1_features" not in v1.validation["gain_over"]


def test_train_and_validate_with_selection() -> None:
    frame = _synthetic().with_columns(
        (pl.lit(dt.date(2026, 10, 1)) + pl.duration(days=pl.col("round") // 12))
        .cast(pl.Date)
        .alias("played_at")
    )
    model = train_and_validate(frame, version="test", select=True)
    report = model.validation
    assert "defuse_margin" in model.numeric
    assert report["selection"][0]["kept"] == "defuse_race"
    assert "defuse_margin" in report["selected_on_train"]
    with pytest.raises(ValueError, match="do not pass numeric"):
        train_and_validate(frame, version="test", select=True, numeric=NUMERIC)


def test_a_model_reads_its_own_features_only(
    tables: dict[str, pl.DataFrame], corpus: pl.DataFrame
) -> None:
    # A model file names its features: it predicts from samples that have more.
    frame = samples(tables)
    published, v1 = default_model(), fit(corpus, version="test", numeric=NUMERIC)
    assert (published.numeric, v1.numeric) == (NUMERIC_PLANT, NUMERIC)
    for model in (published, v1):
        alone = frame.select(*model.numeric, "map")
        assert np.allclose(model.predict(frame), model.predict(alone))


def test_brier_parts_add_up() -> None:
    rng = np.random.default_rng(1)
    p = rng.uniform(0, 1, 5000)
    y = (rng.uniform(0, 1, 5000) < p).astype(float)
    w = np.ones_like(p)
    parts = brier_parts(y, p, w)
    brier = float(np.mean((p - y) ** 2))
    approx = parts["reliability"] - parts["resolution"] + parts["uncertainty"]
    assert approx == pytest.approx(brier, abs=0.01)
    assert parts["reliability"] < 0.01  # these probabilities are calibrated


def _synthetic(n_matches: int = 40, rounds: int = 12, seed: int = 0) -> pl.DataFrame:
    """Rounds whose result depends on the players alive and on `defuse_margin`, nothing else."""
    rng = np.random.default_rng(seed)
    n = n_matches * rounds * 5
    rows = {name: np.zeros(n) for name in NUMERIC_V2}
    rows["alive_ct"] = rng.integers(1, 6, n).astype(float)
    rows["alive_t"] = rng.integers(1, 6, n).astype(float)
    rows["defuse_margin"] = rng.normal(0, 1, n)
    rows["smokes_ct"] = rng.integers(0, 4, n).astype(float)  # noise
    z = 0.8 * (rows["alive_ct"] - rows["alive_t"]) + 1.5 * rows["defuse_margin"]
    won = rng.uniform(0, 1, n) < 1 / (1 + np.exp(-z))
    match = np.arange(n) // (rounds * 5)
    return pl.DataFrame(
        {
            "match_id": [f"m{m:03d}" for m in match],
            "map": ["de_mirage"] * n,
            "played_at": [None] * n,
            "round": np.arange(n) // 5,
            "tick": [0] * n,
            **rows,
            "ct_won": won,
        }
    )


def test_cross_fitting_never_predicts_a_match_with_itself() -> None:
    frame = _synthetic()
    p = cross_fit(frame, folds=5, numeric=NUMERIC)
    assert not np.isnan(p).any()
    # A match's probabilities are those of the model fitted on the other folds.
    some = frame["match_id"][0]
    fold = _fold(some, 5)
    others = frame.filter(
        pl.col("match_id").map_elements(lambda m: _fold(m, 5) != fold, return_dtype=pl.Boolean)
    )
    model = fit(others, version="t", numeric=NUMERIC)
    mine = (frame["match_id"] == some).to_numpy()
    assert np.allclose(p[mine], model.predict(frame.filter(pl.col("match_id") == some)))
    with pytest.raises(ValueError, match="more than one fold"):
        cross_fit(frame.filter(pl.col("match_id") == some), folds=5, numeric=NUMERIC)


def test_a_family_joins_only_when_it_earns_its_place() -> None:
    frame = _synthetic()
    chosen, steps = select_features(frame, base=["alive_ct", "alive_t"], candidates=CANDIDATES)
    assert chosen == ["alive_ct", "alive_t", "defuse_margin"]
    assert steps[0]["kept"] == "defuse_race"
    assert steps[-1]["kept"] is None  # the grenades are noise here
    gain = steps[0]["candidates"]["defuse_race"]
    assert gain["low"] > 0
    assert gain["low"] <= gain["log_loss_gain"] <= gain["high"]


def test_compare_is_zero_against_itself() -> None:
    frame = _synthetic(n_matches=10)
    p = cross_fit(frame, numeric=NUMERIC)
    same = compare(frame, p, {"self": p})["self"]
    assert same == {"log_loss_gain": 0.0, "low": 0.0, "high": 0.0}


def test_swings_are_zero_sum_and_credit_damage(
    tables: dict[str, pl.DataFrame], corpus: pl.DataFrame
) -> None:
    model = fit(corpus, version="test", l2=5.0)
    credits = swings(tables, model)
    kills = credits.filter(pl.col("event") == "kill")
    by_kill = kills.group_by("round", "tick").agg(pl.col("swing").sum())
    attacked = tables["kill"].filter(pl.col("attacker").is_not_null(), ~pl.col("is_team_kill"))
    zero_sum = by_kill.join(attacked.select("round", "tick"), on=["round", "tick"])
    assert zero_sum.select(pl.col("swing").abs().max()).item() < 1e-9
    # The victim is debited what the killers gain.
    first = kills.filter(pl.col("tick") == kills["tick"].min())
    victim = tables["kill"].filter(pl.col("tick") == kills["tick"].min())["victim"][0]
    debit = first.filter(pl.col("steamid") == victim)["swing"][0]
    assert debit == pytest.approx(-first.filter(pl.col("steamid") != victim)["swing"].sum())
    # A kill that ends the round sets the probability to the result.
    eliminated = (
        tables["round"].filter(pl.col("reason") == "elimination").select("round", "winner_side")
    )
    last = (
        kills.sort("tick")
        .group_by("round")
        .agg(pl.col("p_ct_after").last())
        .join(eliminated, on="round")
    )
    for row in last.iter_rows(named=True):
        assert row["p_ct_after"] == (1.0 if row["winner_side"] == "CT" else 0.0)
    # Nothing once the round is decided (round 12: a death to the explosion, after it).
    decided = tables["round"].select(
        "round",
        pl.min_horizontal("end_tick", "bomb_defused_tick", "bomb_exploded_tick").alias("at"),
    )
    late = credits.join(decided, on="round").filter(pl.col("tick") > pl.col("at"))
    assert late.is_empty()
    assert tables["kill"].join(decided, on="round").filter(pl.col("tick") > pl.col("at")).height
    flashed = tables["kill"].filter(pl.col("flash_assist") & pl.col("assister").is_not_null())
    for row in flashed.iter_rows(named=True):
        rows = kills.filter(pl.col("tick") == row["tick"])
        gain = rows.filter(pl.col("steamid") != row["victim"]).select(pl.col("swing").sum()).item()
        flash = (
            rows.filter(pl.col("steamid") == row["assister"]).select(pl.col("swing").sum()).item()
        )
        assert flash >= gain * FLASH_SHARE - 1e-9


def test_the_published_model_loads_and_predicts(tables: dict[str, pl.DataFrame]) -> None:
    model = default_model()
    assert model.trained_on["matches"] > 0
    assert "pro" not in model.trained_on["sources"]
    p = model.predict(samples(tables))
    assert ((p > 0) & (p < 1)).all()


def test_the_swings_are_derived_and_summed_per_round(tables: dict[str, pl.DataFrame]) -> None:
    derived = derive(tables).tables()
    swing = derived["swing"]
    assert swing.schema == TABLES["swing"]
    assert set(swing["event"].unique().to_list()) <= {"kill", "plant", "defuse"}
    ds = Dataset.from_matches([{**tables, **derived}])
    values = compute(ds, ["rating.swing"])
    rounds = derived["round_player"].group_by("steamid").len()
    gained = swing.group_by("steamid").agg(pl.col("swing").cast(pl.Float64).sum())
    for row in rounds.join(gained, on="steamid", how="left").iter_rows(named=True):
        value = values.filter(pl.col("steamid") == row["steamid"])["value"].item()
        assert value == pytest.approx((row["swing"] or 0.0) * 100 / row["len"], abs=1e-6)
    # Tables derived before the swing existed: no value, rather than a wrong one.
    older = {name: frame for name, frame in {**tables, **derived}.items() if name != "swing"}
    missing = compute(Dataset.from_matches([older]), ["rating.swing"])
    assert missing["value"].null_count() == missing.height
