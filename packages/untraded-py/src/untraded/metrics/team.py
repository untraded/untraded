# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: MIT
"""§ 6b Team metrics (docs/metrics-v1.md): one side of a match (`team` A or B), not a player.

A team metric returns counts, never rates: `match_id`, `team`, `key`, `sub_key`, `cases` and
`hits` (the rate is hits ÷ cases). Counts add up, so a rate over many matches is recomputed over
all their rounds, never averaged per match (metrics-v1 § 0). Which team a side belongs to is
decided when the numbers are read (the roster on the match's date), so nothing here depends on
it.

Only rounds whose winner is known count: a last round cut by the end of the demo is left out. A
bomb planted once the round was decided does not count as a plant.
Team metrics read whole matches: `Dataset.split` does not apply to them.
"""

from __future__ import annotations

from collections.abc import Mapping

import numpy as np
import polars as pl

from untraded.metrics.dataset import Dataset
from untraded.metrics.registry import ParamValue, metric
from untraded.zones import CT_SPAWN, MapZones, zones

TEAM_COLUMNS = pl.Schema(
    {
        "match_id": pl.String,
        "team": pl.String,
        "key": pl.String,
        "sub_key": pl.String,
        "cases": pl.Int64,
        "hits": pl.Int64,
    }
)
"""What every team metric returns, in this order."""
NO_PLANT = "none"
NO_TAKE = "none"
UNKNOWN_SITE = "unknown"
"""A plant whose site the planter's place does not name (`round.bomb_site` empty)."""


def _rounds(ds: Dataset) -> pl.DataFrame:
    """Rounds with a known winner, teams as strings. A plant after the round was decided (the
    last defender killed, then the bomb planted) is no plant: it changed nothing (as in the
    ledger, `untraded.winprob.ledger`)."""
    rounds = ds["round"].filter(pl.col("winner_team").is_not_null())
    over = pl.min_horizontal(
        *(c for c in ("end_tick", "bomb_defused_tick", "bomb_exploded_tick") if c in rounds.columns)
    )
    planted = pl.col("bomb_planted_tick").is_not_null() & (pl.col("bomb_planted_tick") < over)
    return rounds.select(
        "match_id",
        "round",
        pl.col("winner_team").cast(pl.String),
        pl.col("ct_team").cast(pl.String),
        pl.col("t_team").cast(pl.String),
        pl.when(planted).then(pl.col("bomb_planted_tick")).alias("bomb_planted_tick"),
        pl.when(planted).then(pl.col("bomb_site").cast(pl.String)).alias("bomb_site"),
    )


def _counts(rows: pl.DataFrame, *, hit: pl.Expr) -> pl.DataFrame:
    """`cases` (rows) and `hits` per match, team, key and sub-key."""
    return (
        rows.group_by("match_id", "team", "key", "sub_key")
        .agg(pl.len().cast(pl.Int64).alias("cases"), hit.sum().cast(pl.Int64).alias("hits"))
        .select(TEAM_COLUMNS.names())
        .cast(TEAM_COLUMNS)
        .sort("match_id", "team", "key", "sub_key")
    )


def _site() -> pl.Expr:
    return pl.col("bomb_site").fill_null(UNKNOWN_SITE)


@metric(
    "team.site_t",
    version="1.0.0",
    name="T rounds by site",
    unit="table",
    better="higher",
    kind="team",
    uses=("round",),
    doc="Rounds the team played on T, by the site of the plant (`key`: `A`, `B`, `none` without "
    "a plant, `unknown` when the planter's place names no site): `cases` rounds, `hits` won. A "
    "bomb planted after the round was decided is no plant.",
)
def site_t(ds: Dataset, _: Mapping[str, ParamValue]) -> pl.DataFrame:
    rows = _rounds(ds).select(
        "match_id",
        pl.col("t_team").alias("team"),
        pl.when(pl.col("bomb_planted_tick").is_null())
        .then(pl.lit(NO_PLANT))
        .otherwise(_site())
        .alias("key"),
        pl.lit("").alias("sub_key"),
        (pl.col("winner_team") == pl.col("t_team")).alias("won"),
    )
    return _counts(rows, hit=pl.col("won"))


def _alive_at_plant(ds: Dataset) -> pl.DataFrame:
    """Planted rounds with the players alive on each side at the plant: `alive_ct`, `alive_t`.

    Alive = players present in the round (`round_player`) minus those of them dead at the plant's
    tick or before. A bot's death is not counted (it is not a present player)."""
    planted = _rounds(ds).filter(pl.col("bomb_planted_tick").is_not_null())
    present = ds["round_player"].select(
        "match_id", "round", "steamid", pl.col("team").cast(pl.String)
    )
    deaths = (
        ds["death"]
        .select("match_id", "round", pl.col("victim").alias("steamid"), "tick")
        .join(present, on=["match_id", "round", "steamid"])
        .join(planted.select("match_id", "round", "bomb_planted_tick"), on=["match_id", "round"])
        .filter(pl.col("tick") <= pl.col("bomb_planted_tick"))
        .group_by("match_id", "round", "team")
        .agg(pl.len().alias("dead"))
    )
    alive = (
        present.group_by("match_id", "round", "team")
        .agg(pl.len().alias("present"))
        .join(deaths, on=["match_id", "round", "team"], how="left")
        .select(
            "match_id",
            "round",
            "team",
            (pl.col("present") - pl.col("dead").fill_null(0)).clip(lower_bound=0).alias("alive"),
        )
    )
    for side in ("ct", "t"):
        planted = planted.join(
            alive.rename({"team": f"{side}_team", "alive": f"alive_{side}"}),
            on=["match_id", "round", f"{side}_team"],
            how="left",
        ).with_columns(pl.col(f"alive_{side}").fill_null(0))
    return planted


def _plant_rows(ds: Dataset, side: str) -> pl.DataFrame:
    us, them = ("t", "ct") if side == "T" else ("ct", "t")
    rows = _alive_at_plant(ds).select(
        "match_id",
        pl.col(f"{us}_team").alias("team"),
        _site().alias("key"),
        pl.format("{}v{}", pl.col(f"alive_{us}"), pl.col(f"alive_{them}")).alias("sub_key"),
        (pl.col("winner_team") == pl.col(f"{us}_team")).alias("won"),
    )
    return _counts(rows, hit=pl.col("won"))


@metric(
    "team.post_plant",
    version="1.0.0",
    name="Post-plants",
    unit="table",
    better="higher",
    kind="team",
    uses=("round", "round_player", "death"),
    doc="Rounds the team played on T with the bomb planted, by site (`key`: `A`, `B` or "
    "`unknown`) and by the players alive at the plant (`sub_key`: `{us}v{them}`, e.g. `3v2`): "
    "`cases` rounds, `hits` won.",
)
def post_plant(ds: Dataset, _: Mapping[str, ParamValue]) -> pl.DataFrame:
    return _plant_rows(ds, "T")


@metric(
    "team.retake",
    version="1.0.0",
    name="Retakes",
    unit="table",
    better="higher",
    kind="team",
    uses=("round", "round_player", "death"),
    doc="Rounds the team played on CT where the enemy planted the bomb, by site (`key`: `A`, `B` "
    "or `unknown`) and by the players alive at the plant (`sub_key`: `{us}v{them}`): `cases` "
    "rounds, `hits` won.",
)
def retake(ds: Dataset, _: Mapping[str, ParamValue]) -> pl.DataFrame:
    return _plant_rows(ds, "CT")


@metric(
    "team.buy",
    version="1.0.0",
    name="Rounds by buy type",
    unit="table",
    better="higher",
    kind="team",
    uses=("team_round", "round"),
    doc="Rounds by the team's buy type (`key`: `pistol`, `eco`, `semi`, `force`, `full`, from the "
    "round model) and the enemy's (`sub_key`): `cases` rounds, `hits` won.",
)
def buy(ds: Dataset, _: Mapping[str, ParamValue]) -> pl.DataFrame:
    rounds = _rounds(ds).select("match_id", "round", "winner_team")
    buys = ds["team_round"].select(
        "match_id",
        "round",
        pl.col("team").cast(pl.String),
        pl.col("buy_type").cast(pl.String).alias("key"),
    )
    enemy = buys.rename({"team": "enemy", "key": "sub_key"})
    rows = (
        buys.join(rounds, on=["match_id", "round"])
        .join(enemy, on=["match_id", "round"])
        .filter(pl.col("team") != pl.col("enemy"))
        .with_columns(pl.col("key").fill_null(""), pl.col("sub_key").fill_null(""))
    )
    return _counts(rows, hit=pl.col("winner_team") == pl.col("team"))


@metric(
    "team.trades",
    version="1.0.0",
    name="Trade network",
    unit="table",
    better="higher",
    kind="team",
    uses=("death", "round_player", "round"),
    params={"trade.window_s": 5.0},
    doc="Who trades whose death. For each player of the team (`key`, a SteamID): their deaths "
    "(`cases`, every death as in `trade.traded_death_pct`, in the rounds with a known winner) "
    "and the deaths traded within `trade.window_s` (`hits`), in total (`sub_key` empty) and by "
    "the teammate who traded them (`sub_key`, a SteamID). A death is traded when a teammate "
    "kills the killer within the window (the `death` table, built from `kill`).",
)
def trades(ds: Dataset, p: Mapping[str, ParamValue]) -> pl.DataFrame:
    window = float(p["trade.window_s"])
    present = ds["round_player"].select(
        "match_id", "round", "steamid", pl.col("team").cast(pl.String)
    )
    deaths = (
        ds["death"]
        .join(_rounds(ds).select("match_id", "round"), on=["match_id", "round"], how="semi")
        .select("match_id", "round", pl.col("victim").alias("steamid"), "trade_delay_s", "trader")
        # A present player's death: a bot's is nobody's (metrics-v1 § 0).
        .join(present, on=["match_id", "round", "steamid"])
        .with_columns((pl.col("trade_delay_s") <= window).fill_null(False).alias("traded"))
    )
    total = _counts(
        deaths.select(
            "match_id",
            "team",
            pl.col("steamid").cast(pl.String).alias("key"),
            pl.lit("").alias("sub_key"),
            "traded",
        ),
        hit=pl.col("traded"),
    )
    # The trader is a present teammate (a bot of the team trades the death, but links nobody).
    by_trader = (
        deaths.filter(pl.col("traded"))
        .join(
            present.rename({"steamid": "trader", "team": "trader_team"}),
            on=["match_id", "round", "trader"],
        )
        .filter(pl.col("trader_team") == pl.col("team"))
        .group_by(
            "match_id",
            "team",
            pl.col("steamid").cast(pl.String).alias("key"),
            pl.col("trader").cast(pl.String).alias("sub_key"),
        )
        .agg(pl.len().cast(pl.Int64).alias("hits"))
        .join(
            total.select("match_id", "team", "key", "cases"),
            on=["match_id", "team", "key"],
        )
        .select(TEAM_COLUMNS.names())
    )
    return pl.concat([total, by_trader.cast(TEAM_COLUMNS)]).sort(
        "match_id", "team", "key", "sub_key"
    )


ROUND_S = 115
"""The longest a round lasts after freeze-time end (1:55): a take is looked for up to there."""
_CELL_XY, _CELL_Z = 48.0, 96.0
"""Size of the cells that name the place of a grenade's burst (game units)."""


def _place_cells(ticks: pl.DataFrame) -> pl.DataFrame:
    """The match's places on a grid: each cell where players stood, with the place most often
    named there (ties: the first name in order). The game names the place of players, not of
    grenades: a grenade's burst takes the place of the nearest cell."""
    return (
        ticks.filter(pl.col("place").is_not_null() & (pl.col("place") != ""))
        .select(
            (pl.col("x") / _CELL_XY).round().cast(pl.Int32).alias("gx"),
            (pl.col("y") / _CELL_XY).round().cast(pl.Int32).alias("gy"),
            (pl.col("z") / _CELL_Z).round().cast(pl.Int32).alias("gz"),
            "place",
        )
        .group_by("gx", "gy", "gz", "place")
        .len()
        .sort(
            "gx", "gy", "gz", pl.col("len"), "place", descending=[False, False, False, True, False]
        )
        .group_by("gx", "gy", "gz", maintain_order=True)
        .agg(pl.col("place").first())
    )


def _places_of(
    cells: pl.DataFrame, x: np.ndarray, y: np.ndarray, z: np.ndarray
) -> list[str | None]:
    """The place of the nearest cell to each point (height counts double)."""
    if cells.is_empty():
        return [None] * len(x)
    cx = cells["gx"].to_numpy().astype(np.float64) * _CELL_XY
    cy = cells["gy"].to_numpy().astype(np.float64) * _CELL_XY
    cz = cells["gz"].to_numpy().astype(np.float64) * _CELL_Z
    names = cells["place"].to_list()
    out: list[str | None] = []
    for px, py, pz in zip(x, y, z, strict=True):
        d = (cx - px) ** 2 + (cy - py) ** 2 + ((cz - pz) * 2.0) ** 2
        out.append(names[int(np.argmin(d))])
    return out


def _takes(
    ds: Dataset, match_id: str, table: MapZones, tickrate: float, p: Mapping[str, ParamValue]
) -> pl.DataFrame:
    """One match's T rounds: `team` (the T side), `site` (`A`, `B` or null), `take_s` (whole
    seconds after freeze-time end, or null), `smoke`, `won`."""
    min_players = int(p["team.take_min_players"])
    before = float(p["team.take_utility_before_s"])
    after = float(p["team.take_utility_after_s"])
    of_match = pl.col("match_id") == match_id
    # Every plant counts, even one after the round was decided (unlike `_rounds`): the rule
    # measured by hand keeps it, the Ts being on the site.
    rounds = (
        ds["round"]
        .filter(of_match & pl.col("winner_team").is_not_null() & pl.col("t_team").is_not_null())
        .select(
            "round",
            "freeze_end_tick",
            pl.col("t_team").cast(pl.String).alias("team"),
            (pl.col("winner_team").cast(pl.String) == pl.col("t_team").cast(pl.String)).alias(
                "won"
            ),
            pl.col("bomb_site").cast(pl.String).alias("plant_site"),
            "bomb_planted_tick",
        )
    )
    ticks = ds["player_tick"].filter(of_match)
    seconds = ((pl.col("tick") - pl.col("freeze_end_tick")) / tickrate).floor().cast(pl.Int32)
    live = ticks.join(rounds.select("round", "freeze_end_tick"), on="round").filter(
        pl.col("tick") >= pl.col("freeze_end_tick")
    )
    # A round without a sample after freeze-time end has no positions: it is left out.
    rounds = rounds.join(live.select("round").unique(), on="round", how="semi")
    # Each T's state at the last sample of each second.
    states = (
        live.filter(pl.col("side") == "T")
        .with_columns(seconds.alias("s"))
        .filter(pl.col("s") <= ROUND_S)
        .sort("round", "steamid", "tick")
        .group_by("round", "steamid", "s", maintain_order=True)
        .agg(pl.col("is_alive").last(), pl.col("place").last())
        .filter(pl.col("is_alive"))
        .with_columns(
            pl.col("place")
            .replace_strict(dict(table.sites), default=None, return_dtype=pl.String)
            .alias("site")
        )
        .filter(pl.col("site").is_not_null())
    )
    held = (
        states.group_by("round", "s", "site")
        .len()
        .filter(pl.col("len") >= min_players)
        .join(rounds.select("round", "plant_site"), on="round")
        # Once the bomb is planted, the take is of the plant's site.
        .filter(pl.col("plant_site").is_null() | (pl.col("site") == pl.col("plant_site")))
        .sort("round", "s", "site")
        .group_by("round", maintain_order=True)
        .agg(pl.col("site").first().alias("held_site"), pl.col("s").first().alias("held_s"))
    )
    plant_s = ((pl.col("bomb_planted_tick") - pl.col("freeze_end_tick")) / tickrate).cast(pl.Int32)
    rounds = rounds.join(held, on="round", how="left").with_columns(
        # No zone held by enough Ts: a plant still takes its site, at the plant.
        pl.when(pl.col("held_s").is_not_null())
        .then(pl.col("held_site"))
        .otherwise(pl.col("plant_site"))
        .alias("site"),
        # A plant is a T on the site: the take is no later than the plant, whether a teammate
        # joins the planter later or not (unlike the detector measured by hand, which waited for
        # the second T).
        pl.when(pl.col("held_s").is_not_null() & pl.col("plant_site").is_not_null())
        .then(pl.min_horizontal(pl.col("held_s"), plant_s))
        .when(pl.col("held_s").is_not_null())
        .then(pl.col("held_s"))
        .otherwise(plant_s)
        .alias("take_s"),
    )
    smokes = (
        ds["grenade"]
        .filter(
            of_match
            & (pl.col("side") == "T")
            & (pl.col("type") == "smoke")
            & pl.col("detonate_tick").is_not_null()
            & pl.col("detonate_x").is_not_null()
            & pl.col("detonate_y").is_not_null()
            & pl.col("detonate_z").is_not_null()
        )
        .join(
            rounds.filter(pl.col("site").is_not_null()).select(
                "round", "freeze_end_tick", "site", "take_s"
            ),
            on="round",
        )
        .with_columns(
            # Not rounded, unlike the take's second, as in the detector measured by hand: the
            # window runs from 15 s before the start of the take's second to 1 s after it.
            ((pl.col("detonate_tick") - pl.col("freeze_end_tick")) / tickrate).alias("burst_s")
        )
        .filter(
            (pl.col("burst_s") >= pl.col("take_s") - before)
            & (pl.col("burst_s") <= pl.col("take_s") + after)
        )
    )
    if smokes.height:
        places = _places_of(
            _place_cells(ticks),
            smokes["detonate_x"].to_numpy(),
            smokes["detonate_y"].to_numpy(),
            smokes["detonate_z"].to_numpy(),
        )
        smoked = (
            smokes.with_columns(pl.Series("place", places, dtype=pl.String))
            .filter(
                (pl.col("place") == CT_SPAWN)
                | (
                    pl.col("place").replace_strict(
                        dict(table.lanes), default="spawn", return_dtype=pl.String
                    )
                    == pl.col("site")
                )
            )
            .select("round")
            .unique()
        )
    else:
        smoked = pl.DataFrame(schema={"round": rounds.schema["round"]})
    return rounds.join(
        smoked.with_columns(pl.lit(True).alias("smoke")), on="round", how="left"
    ).select("round", "team", "site", "take_s", pl.col("smoke").fill_null(False), "won")


@metric(
    "team.take_t",
    version="1.0.0",
    name="T takes",
    unit="table",
    better="higher",
    kind="team",
    uses=("round", "player_tick", "grenade", "match"),
    params={
        "team.take_min_players": 2,
        "team.take_early_s": 40,
        "team.take_utility_before_s": 15,
        "team.take_utility_after_s": 1,
    },
    doc="Rounds the team played on T, by the site it took (`key`: `A`, `B`, or `none` without a "
    "take): `cases` rounds, `hits` won. A site is taken at the first second "
    "`team.take_min_players` living Ts stand in its zone (the map's places, `untraded.zones`); "
    "once the bomb is planted, only the plant's site counts, and a plant with no such second "
    "takes its site at the plant. By `sub_key`: `early` (taken before `team.take_early_s` "
    "seconds after freeze-time end) or `late`, and `early_smoke` or `late_smoke` for those "
    "with a T smoke burst in the site's lane or in the CT spawn from "
    "`team.take_utility_before_s` before the take to `team.take_utility_after_s` after it. A "
    "map without a zone table has no rows.",
)
def take_t(ds: Dataset, p: Mapping[str, ParamValue]) -> pl.DataFrame:
    early = float(p["team.take_early_s"])
    empty = pl.DataFrame(schema=TEAM_COLUMNS)
    if not {"player_tick", "grenade", "match"} <= ds.tables.keys():
        return empty
    frames = []
    for info in ds["match"].select("match_id", "map", "tickrate").iter_rows(named=True):
        table = zones(info["map"])
        if table is None or not info["tickrate"]:
            continue
        takes = _takes(ds, info["match_id"], table, float(info["tickrate"]), p)
        frames.append(takes.with_columns(pl.lit(info["match_id"]).alias("match_id")))
    if not frames:
        return empty
    takes = pl.concat(frames)
    speed = pl.when(pl.col("take_s") < early).then(pl.lit("early")).otherwise(pl.lit("late"))
    taken = takes.filter(pl.col("site").is_not_null())
    rows = pl.concat(
        [
            takes.select(
                "match_id",
                "team",
                pl.col("site").fill_null(NO_TAKE).alias("key"),
                pl.lit("").alias("sub_key"),
                "won",
            ),
            taken.select(
                "match_id", "team", pl.col("site").alias("key"), speed.alias("sub_key"), "won"
            ),
            taken.filter("smoke").select(
                "match_id",
                "team",
                pl.col("site").alias("key"),
                (speed + "_smoke").alias("sub_key"),
                "won",
            ),
        ]
    )
    return _counts(rows, hit=pl.col("won"))
