# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The site's mock API (`apps/web/dev/mock_api.py`): what its pages say of one match agrees."""

from __future__ import annotations

import itertools
import runpy
from pathlib import Path
from typing import Any

import pytest

MOCK = Path(__file__).resolve().parents[2] / "web" / "dev" / "mock_api.py"


@pytest.fixture(scope="module")
def mock() -> dict[str, Any]:
    return runpy.run_path(str(MOCK), run_name="mock_api")


@pytest.mark.parametrize("team", ["A", "B"])
def test_a_match_and_its_replays_put_you_on_the_same_side(mock: dict[str, Any], team: str) -> None:
    playable = [m for m in ready(mock) if m["map"] in mock["POOLS"]]
    match = next(m for m in playable if m["my_team"] == team)
    listed = {r["round"]: r["side"] for r in mock["drawn_rounds"](match | {"our_team": team})}
    for played in mock["match_detail"](match)["rounds"]:
        number = played["round"]
        side = "CT" if played["ct_team"] == team else "T"
        you = next(
            p for p in mock["replay"](match, number)["players"] if p["steamid"] == mock["ME"]
        )
        assert (you["side"], you["team"], listed[number]) == (side, team, side)


def test_a_round_has_a_summary_for_the_teams_overlay(mock: dict[str, Any]) -> None:
    assert mock["round_summary"](mock["POOLS"]["de_cache"][0])["tracks"]["CT"]


def test_a_replay_is_on_the_map_of_its_match(mock: dict[str, Any]) -> None:
    """A round is never shown on another map than its own: without one, there is no replay."""
    shown = {}
    for match in ready(mock):
        rounds = [mock["replay"](match, n) for n in range(1, match["rounds_played"] + 1)]
        shown[match["map"]] = all(rounds)
        if match["map"] in mock["POOLS"]:
            assert {r["map"] for r in rounds} == {match["map"]}
            assert all(mock["REPLAYS"][k]["map"] == match["map"] for _, k in mock["plan"](match))
        else:
            assert not any(rounds)
        listed = mock["drawn_rounds"](match | {"our_team": match["my_team"]})[0]
        for varied in (True, False):
            assert (mock["drawn_overlay"](listed, varied) is not None) is shown[match["map"]]
    assert set(shown.values()) == {True, False}, "both cases are there to be seen"
    assert {map_ for map_, on in shown.items() if on} >= {"de_cache", "de_dust2"}


def ready(mock: dict[str, Any]) -> list[dict[str, Any]]:
    return [m for m in mock["MATCHES"] if m["status"] == "ready"]


def told(mock: dict[str, Any]) -> list[tuple[dict[str, Any], dict[str, Any]]]:
    """Every finding of every session, with its report."""
    reports = [mock["report"](n) for n in range(len(mock["SESSIONS"]))]
    return [(r, f) for r in reports for f in r["advice"] + r["other_findings"]]


def test_each_round_ends_as_its_replay_shows(mock: dict[str, Any]) -> None:
    for match in ready(mock):
        rounds = mock["match_detail"](match)["rounds"]
        assert len(rounds) == match["rounds_played"]
        assert (rounds[-1]["score_a"], rounds[-1]["score_b"]) == (
            match["score_a"],
            match["score_b"],
        )
    match = ready(mock)[0]
    for played in mock["match_detail"](match)["rounds"]:
        shown = mock["replay"](match, played["round"])
        assert (played["winner_side"], played["reason"]) == (shown["winner_side"], shown["reason"])
        if played["reason"] == "elimination":  # a side is all dead, and it is not the winner
            dead = {k["victim"] for k in shown["kills"]}
            lost = {p["steamid"] for p in shown["players"] if p["side"] != shown["winner_side"]}
            assert lost <= dead


def test_the_proofs_of_untraded_deaths_are_deaths_nobody_traded(mock: dict[str, Any]) -> None:
    session = mock["SESSIONS"][0]
    first = mock["session_advice"](0, session)[0]
    assert first["rule_id"] == "trade.untraded_deaths"
    proofs = [e["round"] for e in first["evidence"]]
    assert proofs == [3, 5, 7, 9, 11, 13, 15, 17, 19]
    # How far the closest teammate was, as the real events say it: some proofs have one close.
    alone = [e["nearest_teammate_distance"] > mock["ISOLATION"] for e in first["evidence"]]
    assert [n for n, far in zip(proofs, alone, strict=True) if far] == [3, 7, 9, 13]
    match = session["_matches"][0]
    untraded = []
    for n in range(1, match["rounds_played"] + 1):
        shown = mock["replay"](match, n)
        mates = {p["steamid"] for p in shown["players"] if p["team"] == match["my_team"]}
        dead: set[str] = set()
        for kill in shown["kills"]:
            if kill["victim"] == mock["ME"]:
                left = mates - dead - {mock["ME"]}
                traded = mock["is_traded"](shown["kills"], kill, mates, shown["tickrate"])
                if left and not traded:
                    untraded.append((n, kill["tick"], kill["attacker"]))
            dead.add(kill["victim"])
    # Those and no other: the count, the instants and the killers are the replays'.
    assert untraded == [(e["round"], e["tick"], e["killer"]) for e in first["evidence"]]
    assert match["my_line"]["untraded_deaths"] == len(proofs)


@pytest.mark.parametrize(
    ("by", "tick", "traded"),
    [
        ("mate", 100, True),  # on the same tick
        ("mate", 100 + 5 * 64, True),  # exactly the window
        ("mate", 101 + 5 * 64, False),
        ("mate", 99, False),
        ("you", 100 + 2 * 64, True),  # your own grenade
        ("you", 100, False),  # you killed each other
        ("enemy", 164, False),
        (None, 164, False),
    ],
)
def test_a_death_is_traded_as_the_metric_counts_it(
    mock: dict[str, Any], by: str | None, tick: int, traded: bool
) -> None:
    death = {"victim": "you", "attacker": "killer", "tick": 100}
    kills = [death, {"victim": "killer", "attacker": by, "tick": tick}]
    assert mock["is_traded"](kills, death, {"you", "mate"}, 64) is traded


def test_a_finding_agrees_with_its_rounds(mock: dict[str, Any]) -> None:
    for report, finding in told(mock):
        args = finding["args"]
        rounds = {(e["match_id"], e["round"]) for e in finding["evidence"]}
        assert (args["events"], args["rounds_touched"]) == (len(finding["evidence"]), len(rounds))
        for event in finding["evidence"]:
            # The side in the words is that of the rounds.
            assert event["side"] == ("CT" if event["round"] <= 12 else "T")
            assert args.get("side", event["side"]) == event["side"]
        won = {}
        for match in report["match_list"]:
            for played in mock["match_detail"](match)["rounds"]:
                won[match["id"], played["round"]] = played["winner_team"] == match["my_team"]
        if rounds <= won.keys():  # but for the matches the API cannot serve
            assert args["rounds_lost"] == sum(not won[r] for r in rounds)
        # The table of the metrics says the same figure.
        value = next((v for v in report["metrics"] if v["metric_id"] == args["metric"]), None)
        if value:
            assert (args["session"], args["reference"]) == (value["session"], value["reference"])


def test_a_better_line_never_has_the_lower_rating(mock: dict[str, Any]) -> None:
    for match in ready(mock):
        line, of = match["my_line"], match["rounds_played"]
        assert line["untraded_deaths"] <= line["deaths"] <= of
        # A round without a kill, an assist, a trade or a survival is one they died in.
        if line["kast"] is not None:
            assert line["kast"] >= 100 * (1 - line["deaths"] / of) - 0.1
    better, worse = (mock["averages"](k, 18, 80, 72, 24)["untraded"] for k in (24, 14))
    assert better > worse


def test_a_session_counts_whole_rounds(mock: dict[str, Any]) -> None:
    """A death is not a survival, a clutch won was tried, and a share is one of its cases."""
    for session in mock["SESSIONS"]:
        values = {v["metric_id"]: v["session"] for v in session["_values"]}
        alive = 100 * (1 - values["base.deaths"])
        assert values["base.survival_pct"] == pytest.approx(alive, abs=0.01)
        for n in range(1, 6):
            assert values[f"clutch.wins_1v{n}"] <= values[f"clutch.attempts_1v{n}"]


def test_a_finding_is_rare_when_its_chance_says_so(mock: dict[str, Any]) -> None:
    from untraded.advice import RULES

    for _, finding in told(mock):
        args, rule = finding["args"], RULES[finding["rule_id"]]
        if args["chance"] is None:
            assert not args["strong"]
        else:
            assert args["chance"] < rule.param("advice.max_chance")
            assert args["strong"] == (args["chance"] < rule.param("advice.strong_chance"))
    # Nine deaths where five or six are expected: worth a look, not rare.
    first = mock["report"](0)["advice"][0]["args"]
    assert (first["events"], first["strong"]) == (9, False)


def test_ticks_grow_with_the_rounds_on_the_replays_and_the_links(mock: dict[str, Any]) -> None:
    for match in [m for m in ready(mock) if m["map"] in mock["POOLS"]][:3]:
        replays = [mock["replay"](match, n) for n in range(1, match["rounds_played"] + 1)]
        for before, after in itertools.pairwise(replays):
            assert before["end_tick"] < after["start_tick"]
        for r in replays:
            assert r["ticks"][0] == r["start_tick"]
            for kill in r["kills"]:  # a player can still fall in the seconds after the end
                assert r["start_tick"] < kill["tick"] <= r["ticks"][-1]
    for _, finding in told(mock):
        for moment in finding["evidence"]:
            if all(m["id"] != moment["match_id"] for m in ready(mock)):
                continue  # one of the two the API cannot serve
            shown = mock["fixture_of"](moment["match_id"], moment["round"])
            length = shown["ticks"][-1] - shown["ticks"][0]
            assert 0 <= moment["tick"] - shown["start_tick"] <= length


def test_a_session_is_the_sum_of_its_matches(mock: dict[str, Any]) -> None:
    lines = {"base.adr": "adr", "base.kast": "kast", "rating.untraded": "untraded"}
    for session in mock["SESSIONS"]:
        values = {v["metric_id"]: v["session"] for v in session["_values"]}
        matches = session["_matches"]
        for metric, key in lines.items():
            of = [m for m in matches if m["my_line"][key] is not None]
            if of:
                total = sum(m["my_line"][key] * m["rounds_played"] for m in of)
                mean = total / sum(m["rounds_played"] for m in of)
                assert values[metric] == pytest.approx(mean, abs=1e-3)
        for metric, key in {
            "base.kills": "kills",
            "trade.untraded_deaths": "untraded_deaths",
        }.items():
            assert values[metric] == pytest.approx(
                sum(m["my_line"][key] for m in matches) / session["rounds"], abs=1e-3
            )


def test_what_a_team_kills_is_what_the_other_loses(mock: dict[str, Any]) -> None:
    for match in ready(mock):
        rows = mock["match_detail"](match)["players"]
        ours = [p["line"] for p in rows if p["team"] == match["my_team"]]
        theirs = [p["line"] for p in rows if p["team"] != match["my_team"]]
        assert sum(x["kills"] for x in ours) == sum(x["deaths"] for x in theirs)
        assert sum(x["kills"] for x in theirs) == sum(x["deaths"] for x in ours)
        assert all(x["deaths"] <= match["rounds_played"] for x in ours + theirs)


def test_a_player_has_one_rating_and_one_level(mock: dict[str, Any]) -> None:
    match = ready(mock)[0]
    for player in mock["match_detail"](match)["players"]:
        rating = mock["player_rating"](match["id"], player["steam_id"])
        assert (rating["value"], rating["level"]) == (
            player["line"]["untraded"],
            player["line"]["level"],
        )


def test_the_overlay_lays_the_rounds_the_viewer_replays(mock: dict[str, Any]) -> None:
    match = ready(mock)[0]
    listed = mock["drawn_rounds"](match | {"our_team": match["my_team"]})
    for row in listed[:4]:
        shown = mock["replay"](match, row["round"])
        kills = mock["drawn_overlay"](row, varied=False)["kills"]
        assert len(kills) == len([k for k in shown["kills"] if k["attacker"] is not None])
