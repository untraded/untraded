# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The worker's FACEIT client, on answers shaped like FACEIT's: no test calls FACEIT."""

from __future__ import annotations

import datetime as dt
import json
from typing import Any

import pytest

from untraded_worker import faceit_data
from untraded_worker.faceit_data import Client, Reply

FACEIT_ID = "1-0a1b2c3d-0000-4000-8000-000000000001"
STEAM = 76561198000000001


def stats_body() -> dict[str, Any]:
    return {
        "rounds": [
            {
                "match_round": "1",
                "round_stats": {"Map": "de_Mirage", "Score": "13 / 7"},
                "teams": [
                    {
                        "team_id": "f1",
                        "team_stats": {"Final Score": "13"},
                        "players": [
                            {"player_id": "p-1", "player_stats": {"Kills": "20", "Deaths": 12}},
                            {"player_id": "bad id!", "player_stats": {"Kills": "1"}},
                        ],
                    },
                    {
                        "team_id": "f2",
                        "team_stats": {"Final Score": 7},
                        "players": [{"player_id": "p-2", "player_stats": {"Kills": "x"}}],
                    },
                ],
            }
        ]
    }


def test_statistics_are_read_defensively() -> None:
    [found] = faceit_data.parse_stats(stats_body())
    assert found.number == 1
    assert found.map == "de_mirage"
    assert [t.final_score for t in found.teams] == [13, 7]
    first, second = found.teams
    assert [(p.player_id, p.kills, p.deaths) for p in first.players] == [("p-1", 20, 12)]
    assert [(p.player_id, p.kills, p.deaths) for p in second.players] == [("p-2", None, None)]
    assert faceit_data.parse_stats({"rounds": "nope"}) == []
    assert faceit_data.parse_stats(None) == []


def test_the_roster_maps_faceit_ids_to_steam_ids() -> None:
    body = {
        "teams": {
            "faction1": {
                "roster": [
                    {"player_id": "p-1", "game_player_id": str(STEAM)},
                    {"player_id": "p-2", "game_player_id": "not a steam id"},
                    {"player_id": "p-3"},
                ]
            },
            "faction2": "junk",
        }
    }
    assert faceit_data.parse_match(body).roster == {"p-1": STEAM}


def test_the_start_is_read_when_it_is_plausible() -> None:
    def started(**body: object) -> dt.datetime | None:
        return faceit_data.parse_match(body).started

    start = dt.datetime(2026, 11, 3, 20, 15, tzinfo=dt.UTC)
    seconds = int(start.timestamp())
    assert started(started_at=seconds, configured_at=seconds - 600) == start
    assert started(configured_at=seconds) == start
    assert started(started_at=0, configured_at=str(seconds)) is None
    assert started(started_at=1_000_000_000) is None  # before CS2
    assert started(started_at=int(dt.datetime.now().timestamp()) + 7 * 86_400) is None
    assert started() is None


def test_the_elo_is_cs2s_and_plausible() -> None:
    assert faceit_data.parse_elo({"games": {"cs2": {"faceit_elo": 2345}}}) == 2345
    assert faceit_data.parse_elo({"games": {"cs2": {"faceit_elo": "2345"}}}) == 2345
    assert faceit_data.parse_elo({"games": {"csgo": {"faceit_elo": 2345}}}) is None
    assert faceit_data.parse_elo({"games": {"cs2": {"faceit_elo": 0}}}) is None
    assert faceit_data.parse_elo({"games": {"cs2": {"faceit_elo": 99_999}}}) is None
    assert faceit_data.parse_elo([]) is None


class Fake:
    """FACEIT, as a transport: what was asked, and the answers in order."""

    def __init__(self, *replies: Reply) -> None:
        self.replies = list(replies)
        self.paths: list[str] = []
        self.keys: set[str] = set()

    def __call__(self, path: str, key: str) -> Reply:
        self.paths.append(path)
        self.keys.add(key)
        return self.replies.pop(0)


def ok(body: Any) -> Reply:
    return Reply(200, json.dumps(body).encode())


def test_the_calls_are_paced_and_go_where_expected() -> None:
    fake = Fake(ok({"teams": {}}), ok(stats_body()), Reply(404, b""))
    slept: list[float] = []
    now = [100.0]
    client = Client("secret", transport=fake, sleep=slept.append, clock=lambda: now[0], pace=1.0)
    assert client.match(FACEIT_ID) is not None
    now[0] += 0.25
    assert client.stats(FACEIT_ID) is not None
    assert client.elo(STEAM) is None  # no FACEIT account
    assert fake.paths == [
        f"/data/v4/matches/{FACEIT_ID}",
        f"/data/v4/matches/{FACEIT_ID}/stats",
        f"/data/v4/players?game=cs2&game_player_id={STEAM}",
    ]
    assert slept == [pytest.approx(0.75), pytest.approx(1.0)]
    assert fake.keys == {"secret"}
    assert "secret" not in repr(client)
    assert client.calls == 3


def test_ids_are_checked_before_any_call() -> None:
    fake = Fake()
    client = Client("secret", transport=fake)
    for call in (lambda: client.match("../x"), lambda: client.stats("1-x"), lambda: client.elo(1)):
        with pytest.raises(ValueError, match="not a"):
            call()
    assert fake.paths == []


def test_a_429_says_how_long_to_wait_and_other_failures_are_for_now() -> None:
    client = Client("secret", transport=Fake(Reply(429, b"", "120")), sleep=lambda _: None)
    with pytest.raises(faceit_data.RateLimitedError) as limited:
        client.elo(STEAM)
    assert limited.value.retry_after == 120
    assert "secret" not in str(limited.value)
    for reply in (Reply(429, b"", "soon"), Reply(429, b"", "99999")):
        with pytest.raises(faceit_data.RateLimitedError) as limited:
            Client("k", transport=Fake(reply), sleep=lambda _: None).elo(STEAM)
        assert 1 <= limited.value.retry_after <= faceit_data.RETRY_MAX_S
    # A match FACEIT will not tell about is not known; a player's 403 may be the key's: a failure.
    assert (
        Client("k", transport=Fake(Reply(403, b"")), sleep=lambda _: None).match(FACEIT_ID) is None
    )
    for reply in (Reply(503, b""), Reply(401, b""), Reply(403, b""), Reply(200, b"<html>")):
        with pytest.raises(faceit_data.UnavailableError):
            Client("k", transport=Fake(reply), sleep=lambda _: None).elo(STEAM)

    def broken(path: str, key: str) -> Reply:
        raise OSError(f"cannot reach {key}")

    with pytest.raises(faceit_data.UnavailableError) as failed:
        Client("secret", transport=broken).elo(STEAM)
    assert "secret" not in str(failed.value)


def test_no_key_no_client(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(faceit_data.VARIABLE, raising=False)
    assert faceit_data.from_env() is None
    monkeypatch.setenv(faceit_data.VARIABLE, "  ")
    assert faceit_data.from_env() is None
    monkeypatch.setenv(faceit_data.VARIABLE, "k")
    assert faceit_data.from_env() is not None
    monkeypatch.setenv(faceit_data.VARIABLE, "a\r\nX-Evil: 1")  # no header can carry it
    assert faceit_data.from_env() is None


def test_an_answer_of_an_unexpected_shape_is_a_failure_for_now(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    odd = {"rounds": [{"teams": 3}, {"teams": [{"players": True}]}]}
    assert len(faceit_data.parse_stats(odd)) == 2
    # JSON of another shape: nothing read from it.
    assert Client("k", transport=Fake(ok([[[]]])), sleep=lambda _: None).stats(FACEIT_ID) == []

    # JSON nested too deep for the decoder: how deep depends on the machine's stack (Python
    # 3.14), so the decoder's refusal is made here rather than looked for.
    def too_deep(_: bytes) -> Any:
        raise RecursionError

    monkeypatch.setattr("untraded_worker.faceit_data.json.loads", too_deep)
    with pytest.raises(faceit_data.UnavailableError):
        Client("k", transport=Fake(Reply(200, b"[[]]")), sleep=lambda _: None).stats(FACEIT_ID)
    monkeypatch.undo()

    def boom(_: Any) -> Any:
        raise TypeError("odd")

    with pytest.raises(faceit_data.UnavailableError):
        faceit_data._parsed(boom, {})
