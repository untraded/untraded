# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
from __future__ import annotations

import datetime as dt
from typing import Any

import polars as pl
import psycopg
import pytest

from untraded_worker import levels

KILLS, KAST = "base.kills", "base.kast"  # a total (per round) and a rate (median)


def rows(
    players: int, matches: int, rank: int, *, kills: float = 20.0, kast: float = 70.0
) -> pl.DataFrame:
    """`players` players of rating `rank`, `matches` matches each, 20 rounds a match."""
    data: list[tuple[Any, ...]] = []
    for p in range(players):
        steam = rank * 1000 + p
        for m in range(matches):
            match = f"{steam}-{m}"
            data.append((rank, steam, match, 20, KILLS, "1.0.0", kills))
            data.append((rank, steam, match, 20, KAST, "1.1.0", kast + p))
    return pl.DataFrame(
        data,
        schema=["rank", "steam_id", "match_id", "rounds", "metric_id", "version", "value"],
        orient="row",
    )


def test_a_full_band_stands_alone() -> None:
    found = levels.levels(rows(25, 15, 18_000, kills=20, kast=70))  # 375 rows, 25 players
    band = found.filter(pl.col("band_low") == 17_500)
    values = dict(zip(band["metric_id"], band["value"], strict=True))
    assert values[KILLS] == pytest.approx(1.0)  # 20 kills in 20 rounds
    assert values[KAST] == pytest.approx(70 + 12)  # median of 70..94
    first = band.row(0, named=True)
    assert (first["used_low"], first["used_high"]) == (17_500, 20_000)
    assert (first["player_matches"], first["players"], first["rounds"]) == (375, 25, 7_500)
    assert set(band["basis"]) == {"per_round", "value"}


def test_a_thin_band_borrows_from_its_neighbours() -> None:
    data = pl.concat([rows(5, 10, 13_000), rows(25, 15, 18_000), rows(25, 15, 22_000)])
    found = levels.levels(data)
    thin = found.filter(pl.col("band_low") == 12_500).row(0, named=True)
    # 50 rows and 5 players alone: widened until the 17,500 band joins in.
    assert (thin["used_low"], thin["used_high"]) == (12_500, 20_000)
    assert thin["players"] == 30
    # Empty bands in between still get a reference, from their widened neighbourhood.
    assert set(found["band_low"]) == {12_500, 15_000, 17_500, 20_000}


def test_too_few_players_publish_nothing() -> None:
    assert levels.levels(rows(10, 100, 18_000)).is_empty()  # 1,000 rows but only 10 players
    assert levels.levels(pl.DataFrame()).is_empty()


def test_bands() -> None:
    assert levels.band_of(17_499) == 15_000
    assert levels.band_of(17_500) == 17_500


@pytest.mark.db
def test_level_references_are_computed_from_the_database(conn: psycopg.Connection[Any]) -> None:
    conn.execute("TRUNCATE match, player, app_user, metric_definition CASCADE")
    conn.execute(
        "INSERT INTO metric_definition (metric_id, version, name, unit, kind, params, doc) "
        "VALUES ('base.kills', '1.0.0', 'Kills', 'count', 'value', '{}', '')"
    )
    conn.execute("INSERT INTO metric_current VALUES ('base.kills', '1.0.0')")
    for _ in range(16):
        match = conn.execute(
            "INSERT INTO match (mode, status) VALUES ('premier', 'ready') RETURNING id"
        ).fetchone()
        assert match is not None
        conn.execute(
            "INSERT INTO match_source (match_id, kind, external_id) VALUES (%s, 'valve_bot', %s)",
            (match[0], str(match[0])),
        )
        for p in range(21):
            steam = 76561198000000000 + p
            conn.execute(
                "INSERT INTO player (steam_id, last_name, benchmark_opt_out) VALUES (%s, 'p', %s) "
                "ON CONFLICT DO NOTHING",
                (steam, p == 20),  # the last one opted out
            )
            conn.execute(
                "INSERT INTO match_player (match_id, steam_id, team, name, rounds_on_team, rank) "
                "VALUES (%s, %s, 'A', 'p', 20, 18000)",
                (match[0], steam),
            )
            conn.execute(
                "INSERT INTO metric_value (match_id, steam_id, scope, metric_id, version, "
                "params_hash, value) "
                "VALUES (%s, %s, 'match', 'base.kills', '1.0.0', 'default', %s)",
                (match[0], steam, 40 if p == 20 else 20),
            )
    # A demo someone sent, ranks and all: it can be edited, so it stays out of the references.
    forged = conn.execute(
        "INSERT INTO match (mode, status) VALUES ('premier', 'ready') RETURNING id"
    ).fetchone()
    assert forged is not None
    conn.execute(
        "INSERT INTO match_source (match_id, kind, external_id) VALUES (%s, 'upload', %s)",
        (forged[0], str(forged[0])),
    )
    conn.execute(
        "INSERT INTO match_player (match_id, steam_id, team, name, rounds_on_team, rank) "
        "VALUES (%s, 76561198000000000, 'A', 'p', 20, 18000)",
        (forged[0],),
    )
    conn.execute(
        "INSERT INTO metric_value (match_id, steam_id, scope, metric_id, version, "
        "params_hash, value) "
        "VALUES (%s, 76561198000000000, 'match', 'base.kills', '1.0.0', 'default', 4000)",
        (forged[0],),
    )
    assert levels.compute_levels(conn) == 1
    ref = levels.level_reference(conn, 19_000)
    assert ref.row(0, named=True)["value"] == pytest.approx(1.0)  # the opted-out 40s are left out
    assert ref.row(0, named=True)["player_matches"] == 16 * 20
    # 320 values from 20 players, 20 kills in 20 rounds: the spread is published, and the
    # opted-out player's 2 kills a round and the sent demo's 200 are not in it.
    assert (ref.row(0, named=True)["p10"], ref.row(0, named=True)["p90"]) == (
        pytest.approx(1.0),
        pytest.approx(1.0),
    )
    assert levels.level_reference(conn, 3_000).is_empty()
    assert levels.level_reference(conn, None).is_empty()
    # The model is stored too: 20 players with 16 matches each, enough for the within-player
    # variance, fewer than 30 for the between-player one.
    stored = conn.execute(
        "SELECT mean, within_var, between_var, variance_players FROM level_reference "
        "WHERE band_low = 17500 AND metric_id = 'base.kills'"
    ).fetchone()
    assert stored == (pytest.approx(1.0), pytest.approx(0.0), None, 20)


def test_the_spread_is_the_percentiles_of_the_per_match_values() -> None:
    found = levels.levels(rows(25, 15, 18_000, kills=20, kast=70))  # kast 70..94, 15 times each
    band = found.filter(pl.col("band_low") == 17_500)
    spread = {m: (p10, p90) for m, p10, p90 in band.select("metric_id", "p10", "p90").iter_rows()}
    # 375 values: the 10th percentile is at index 37.4 (value 72), the 90th at 336.6 (value 92).
    assert spread[KAST] == (pytest.approx(72.0), pytest.approx(92.0))
    # A total is spread per round (20 kills in 20 rounds, everywhere).
    assert spread[KILLS] == (pytest.approx(1.0), pytest.approx(1.0))


def test_the_variances_split_the_players_from_their_matches() -> None:
    # 35 players, 10 matches each: KAST is 70 + p, give or take 2 from one match to the next.
    data = rows(35, 10, 18_000).with_columns(
        pl.when(pl.col("metric_id") == KAST)
        .then(
            pl.col("value")
            + pl.when(pl.col("match_id").str.contains(r"[02468]$")).then(2.0).otherwise(-2.0)
        )
        .otherwise(pl.col("value"))
        .alias("value")
    )
    band = levels.levels(data).filter(pl.col("band_low") == 17_500)
    kast = band.filter(pl.col("metric_id") == KAST).row(0, named=True)
    values = data.filter(pl.col("metric_id") == KAST)["value"]
    total = values.var()
    assert isinstance(total, float)
    assert kast["mean"] == pytest.approx(values.mean())
    assert kast["variance_players"] == 35
    # Five matches at +2 and five at -2: each player's sample variance is 10 x 4 / 9.
    assert kast["within_var"] == pytest.approx(40 / 9)
    assert kast["between_var"] == pytest.approx(total - 40 / 9)
    # Kills are the same everywhere: no variance at all, but published.
    kills = band.filter(pl.col("metric_id") == KILLS).row(0, named=True)
    assert (kills["within_var"], kills["between_var"]) == (pytest.approx(0.0), pytest.approx(0.0))


def test_no_between_player_variance_from_too_few_players_with_two_matches() -> None:
    # 25 players with 15 matches each: fewer than 30 for the between-player variance, enough
    # for the within-player one; but each player always has the same KAST (a pooled variance of
    # 0), so the total variance stands in for it.
    data = rows(25, 15, 18_000)
    band = levels.levels(data).filter(pl.col("band_low") == 17_500)
    kast = band.filter(pl.col("metric_id") == KAST).row(0, named=True)
    total = data.filter(pl.col("metric_id") == KAST)["value"].var()
    assert isinstance(total, float)
    assert kast["mean"] is not None
    assert kast["variance_players"] == 25
    assert kast["within_var"] == pytest.approx(total)
    assert kast["between_var"] is None


def test_the_total_variance_stands_in_for_the_within_one_with_few_repeat_players() -> None:
    # 300 players seen once, 5 seen twice: the pooled within-player variance would rest on 5.
    once = rows(300, 1, 18_000)
    twice = rows(5, 2, 18_000).with_columns(pl.col("steam_id") + 900)
    data = pl.concat([once, twice])
    kast = (
        levels.levels(data)
        .filter((pl.col("band_low") == 17_500) & (pl.col("metric_id") == KAST))
        .row(0, named=True)
    )
    total = data.filter(pl.col("metric_id") == KAST)["value"].var()
    assert isinstance(total, float)
    assert kast["variance_players"] == 5
    assert kast["within_var"] == pytest.approx(total)  # an upper bound: between-player included
    assert kast["between_var"] is None


def test_no_model_where_the_spread_is_not_published() -> None:
    data = rows(35, 10, 18_000).with_columns(
        pl.when((pl.col("metric_id") == KAST) & (pl.col("steam_id") >= 18_000_000 + 5))
        .then(None)
        .otherwise(pl.col("value"))
        .alias("value")
    )
    kast = (
        levels.levels(data)
        .filter((pl.col("band_low") == 17_500) & (pl.col("metric_id") == KAST))
        .row(0, named=True)
    )
    assert (kast["mean"], kast["within_var"], kast["between_var"]) == (None, None, None)


def test_a_total_is_spread_per_round_whatever_the_match_length() -> None:
    long = pl.col("match_id").hash() % 2 == 0
    data = rows(25, 15, 18_000, kills=20).with_columns(
        pl.when(long).then(pl.col("rounds") * 2).otherwise(pl.col("rounds")).alias("rounds"),
        pl.when(long & (pl.col("metric_id") == KILLS))
        .then(pl.col("value") * 2)
        .otherwise(pl.col("value"))
        .alias("value"),
    )
    # Half the matches run twice the rounds with twice the kills: still one kill a round.
    found = levels.levels(data).filter(pl.col("metric_id") == KILLS).row(0, named=True)
    assert found["p10"] == pytest.approx(1.0)
    assert found["p90"] == pytest.approx(1.0)


def test_a_metric_known_for_few_players_has_a_value_but_no_spread() -> None:
    data = rows(25, 15, 18_000)
    # KAST is known for 5 players only (75 values): under both minimums.
    data = data.with_columns(
        pl.when((pl.col("metric_id") == KAST) & (pl.col("steam_id") >= 18_000_000 + 5))
        .then(None)
        .otherwise(pl.col("value"))
        .alias("value")
    )
    band = levels.levels(data).filter(pl.col("band_low") == 17_500)
    kast = band.filter(pl.col("metric_id") == KAST).row(0, named=True)
    assert kast["value"] is not None
    assert kast["p10"] is None
    assert kast["p90"] is None
    kills = band.filter(pl.col("metric_id") == KILLS).row(0, named=True)
    assert kills["p10"] is not None  # the others are published as before


def test_a_spread_needs_enough_players_as_well_as_enough_values() -> None:
    # 19 players x 30 matches = 570 values, but fewer players than the minimum.
    assert levels.aggregate(rows(19, 30, 18_000))["p10"].null_count() == 2
    assert levels.aggregate(rows(20, 15, 18_000))["p10"].null_count() == 0


def test_a_spread_is_not_published_when_one_player_holds_most_of_the_values() -> None:
    # 19 players with 2 matches each and one with 300: 20 players and 338 values, but a single
    # player's own percentiles would be published.
    light = rows(19, 2, 18_000)
    heavy = rows(1, 300, 18_000).with_columns(
        (pl.col("steam_id") + 100).alias("steam_id"),
        (pl.col("match_id") + "-heavy").alias("match_id"),
    )
    found = levels.aggregate(pl.concat([light, heavy]))
    assert found["p10"].null_count() == 2
    assert found["value"].null_count() == 0  # the reference itself is published as before


def uneven(matches_per_player: list[int]) -> pl.DataFrame:
    """One player a row of `matches_per_player`, that many matches each, KAST only."""
    data = []
    for p, n in enumerate(matches_per_player):
        for m in range(n):
            data.append((18_000, 18_000_000 + p, f"{p}-{m}", 20, KAST, "1.1.0", 70.0 + p))
    return pl.DataFrame(
        data,
        schema=["rank", "steam_id", "match_id", "rounds", "metric_id", "version", "value"],
        orient="row",
    )


def test_a_spread_needs_twenty_players_who_count_as_many() -> None:
    # Five players with 60 values, fifteen with one: 20 players and 315 values, but five people.
    assert levels.aggregate(uneven([60] * 5 + [1] * 15))["p10"][0] is None
    # Ten with 30 and ten with 1 (effective number 10.7), ten with 27 and ten with 3 (12.2): nobody
    # over a tenth, but about ten people.
    assert levels.aggregate(uneven([30] * 10 + [1] * 10))["p10"][0] is None
    assert levels.aggregate(uneven([27] * 10 + [3] * 10))["p10"][0] is None
    # Twenty players with equal shares: published.
    assert levels.aggregate(uneven([16] * 20))["p10"][0] is not None


def test_a_large_band_of_mostly_one_off_players_still_publishes() -> None:
    # Twenty regulars with 30 values and 2,400 players seen once: 3,000 values. A share of the
    # pool would have made the spread vanish as the band grew.
    assert levels.aggregate(uneven([30] * 20 + [1] * 2400))["p10"][0] is not None


def test_the_share_of_a_player_is_capped_exactly_at_a_tenth() -> None:
    # 400 values: one player holds 40 (exactly a tenth, allowed), the 20 others 18 each.
    assert levels.aggregate(uneven([40] + [18] * 20))["p10"][0] is not None
    # One match more for them: 41 of 401 is over a tenth.
    assert levels.aggregate(uneven([41] + [18] * 20))["p10"][0] is None


def test_an_infinite_value_is_not_in_the_spread() -> None:
    data = rows(25, 15, 18_000, kills=20, kast=70).with_columns(
        pl.when((pl.col("steam_id") >= 18_000_000 + 21) & (pl.col("metric_id") == KAST))
        .then(float("inf"))
        .otherwise(pl.col("value"))
        .alias("value")
    )
    kast = levels.aggregate(data).filter(pl.col("metric_id") == KAST).row(0, named=True)
    assert kast["p90"] is not None
    assert kast["p90"] < 100  # the top 16 % are infinite: not the 90th percentile


def test_faceit_bands_are_250_elo_wide() -> None:
    assert levels.band_of(2_249, levels.FACEIT_BAND) == 2_000
    assert levels.band_of(2_250, levels.FACEIT_BAND) == 2_250
    found = levels.levels(rows(25, 15, 2_300), levels.FACEIT_BAND)
    first = found.row(0, named=True)
    assert (first["band_low"], first["band_high"]) == (2_250, 2_500)
    assert (first["used_low"], first["used_high"]) == (2_250, 2_500)
    thin = pl.concat([rows(5, 10, 1_900), rows(25, 15, 2_300)])
    widened = levels.levels(thin, levels.FACEIT_BAND).filter(pl.col("band_low") == 1_750)
    assert (widened["used_low"][0], widened["used_high"][0]) == (1_750, 2_500)


@pytest.mark.db
def test_faceit_references_count_the_verified_matches_by_elo(
    conn: psycopg.Connection[Any],
) -> None:
    conn.execute("TRUNCATE match, player, app_user, metric_definition CASCADE")
    conn.execute(
        "INSERT INTO metric_definition (metric_id, version, name, unit, kind, params, doc) "
        "VALUES ('base.kills', '1.0.0', 'Kills', 'count', 'value', '{}', '')"
    )
    conn.execute("INSERT INTO metric_current VALUES ('base.kills', '1.0.0')")

    def faceit_match(verified: bool | None, kills: float, elo: int | None) -> None:
        match = conn.execute(
            "INSERT INTO match (mode, status) VALUES ('faceit', 'ready') RETURNING id"
        ).fetchone()
        assert match is not None
        conn.execute(
            "INSERT INTO match_source (match_id, kind, external_id) VALUES (%s, 'upload', %s)",
            (match[0], str(match[0])),
        )
        if verified is not None:
            conn.execute(
                "INSERT INTO faceit_match_check (match_id, faceit_id, verified, reason) "
                "VALUES (%s, '1-00000000-0000-0000-0000-000000000001', %s, %s)",
                (match[0], verified, None if verified else "kills"),
            )
        for p in range(20):
            steam = 76561198000000000 + p
            conn.execute(
                "INSERT INTO player (steam_id, last_name) VALUES (%s, 'p') ON CONFLICT DO NOTHING",
                (steam,),
            )
            conn.execute(
                "INSERT INTO match_player (match_id, steam_id, team, name, rounds_on_team, "
                "faceit_elo, faceit_elo_at) VALUES (%s, %s, 'A', 'p', 20, %s, %s)",
                (match[0], steam, elo, None if elo is None else dt.datetime.now(dt.UTC)),
            )
            conn.execute(
                "INSERT INTO metric_value (match_id, steam_id, scope, metric_id, version, "
                "params_hash, value) "
                "VALUES (%s, %s, 'match', 'base.kills', '1.0.0', 'default', %s)",
                (match[0], steam, kills),
            )

    for _ in range(16):
        faceit_match(True, 20, 2_300)
    faceit_match(False, 4000, 2_300)  # its statistics disagree with FACEIT's: left out
    faceit_match(None, 4000, 2_300)  # not checked yet: left out
    faceit_match(True, 4000, None)  # verified, but nobody has an ELO: left out
    assert levels.compute_levels(conn, "faceit") == 1
    assert levels.compute_levels(conn, "premier") == 0
    stored = conn.execute(
        "SELECT mode, band_low, band_high, value, player_matches FROM level_reference"
    ).fetchall()
    assert stored == [("faceit", 2_250, 2_500, pytest.approx(1.0), 16 * 20)]
    levels.compute_all(conn)
    assert conn.execute("SELECT count(*) FROM level_reference").fetchone() == (1,)
    # An ELO finds its band by the FACEIT width, and only among the FACEIT references.
    assert levels.level_reference(conn, 2_300, "faceit")["value"].to_list() == [pytest.approx(1.0)]
    assert levels.level_reference(conn, 2_200, "faceit").is_empty()
    assert levels.level_reference(conn, 2_300, "premier").is_empty()
    assert levels.level_reference(conn, None, "faceit").is_empty()
