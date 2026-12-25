# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The summary of a round's replay, and how summaries are kept, without a database (the route is
in `test_team_overlay_routes.py`)."""

from __future__ import annotations

import copy
import gzip
import json
import logging
import math
import os
import random
import re
import threading
import time
from collections.abc import Iterator
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from untraded import fixtures
from untraded.maps import RADARS
from untraded.replay import REPLAY_VERSION, build_replays, to_json_gz
from untraded_api import team_overlay
from untraded_api.team_overlay import BusyError, OverlayRound, Summaries, summarize

FIXTURES = Path(__file__).parents[3] / "packages/untraded-py/tests/fixtures"
NAMES = sorted(p.name for p in FIXTURES.iterdir())
LIST = {
    "match_id": "00000000-0000-0000-0000-000000000001",
    "round": 1,
    "played_at": "2026-12-01T20:00:00Z",
    "side": "CT",
    "won": True,
    "score_us": 0,
    "score_them": 0,
}
"""The fields of a round that come from the list."""
PATIENCE = 60.0
"""How long a test waits for its own threads: reached only when something is stuck."""


@pytest.fixture(autouse=True)
def no_deadline(monkeypatch: pytest.MonkeyPatch) -> None:
    """A loaded machine may take long to decode one file: only the test of the deadline has one,
    on a clock of its own."""
    monkeypatch.setattr(team_overlay, "BUDGET", math.inf)


@pytest.fixture(scope="module")
def replays() -> dict[str, dict[int, dict[str, Any]]]:
    """The replays of every fixture, as read back from their files."""
    return {
        name: {
            number: json.loads(gzip.decompress(to_json_gz(replay)))
            for number, replay in build_replays(fixtures.read(FIXTURES / name)).items()
        }
        for name in NAMES
    }


def summary(replay: dict[str, Any]) -> dict[str, Any]:
    found = summarize(replay)
    assert found is not None
    return found


RADAR = {"pos_x": -3453, "pos_y": 2887, "scale": 7.0, "lower_below": -495}


def tiny(**fields: Any) -> dict[str, Any]:
    """A drawn round on Nuke, two ticks a second, its freeze time ending at tick 10: a CT upstairs
    for its six seconds, a T downstairs who dies during the third."""
    ticks = list(range(8, 23))
    alive = [int(t < 15) for t in ticks]
    replay = {
        "version": REPLAY_VERSION,
        "radar": RADAR,
        "tickrate": 2.0,
        "freeze_end_tick": 10,
        "end_tick": 22,
        "ticks": ticks,
        "players": [
            {"steamid": "1", "side": "CT", "alive": [1] * 15, "x": [7 * t - 3453 for t in ticks],
             "y": [2887] * 15, "z": [-400] * 15},
            {"steamid": "2", "side": "T", "alive": alive, "x": [-3453] * 15,
             "y": [2887 - 7 * t for t in ticks], "z": [-600] * 15},
        ],
        "kills": [],
        "grenades": [],
        "bomb": {"events": [], "planted_at": None},
    }  # fmt: skip
    return replay | fields


def kill(tick: int, attacker: str | None, victim: str | None, **fields: Any) -> dict[str, Any]:
    here = {"attacker_x": -3446, "attacker_y": 2887, "attacker_z": 0}
    there = {"victim_x": -3439, "victim_y": 2880, "victim_z": -600}
    return {"tick": tick, "attacker": attacker, "victim": victim, **here, **there, **fields}


def grenade(type_: str, throw: int, detonate: int | None, **fields: Any) -> dict[str, Any]:
    ticks = list(range(throw, detonate or throw + 40))
    return {
        "type": type_,
        "side": "T",
        "throw_tick": throw,
        "detonate_tick": detonate,
        "end_tick": None,
        "detonate": None if detonate is None else [-3453 + 7 * detonate, 2887, -600],
        "path": {
            "ticks": ticks,
            "x": [-3453 + 7 * t for t in ticks],
            "y": [2887] * len(ticks),
            "z": [0] * len(ticks),
        },
        **fields,
    }


def test_the_replay_version_is_the_librarys() -> None:
    assert team_overlay.REPLAY_VERSION == REPLAY_VERSION


@pytest.mark.parametrize("name", NAMES)
def test_a_real_round_is_drawn_where_the_viewer_draws_it(
    replays: dict[str, dict[int, dict[str, Any]]], name: str
) -> None:
    for replay in replays[name].values():
        found = summary(replay)
        # What the answer documents, and nothing else.
        drawn = {k: v for k, v in found.items() if k not in ("scale", "levels")}
        OverlayRound.model_validate_json(json.dumps(LIST | drawn), strict=True)
        radar = RADARS[replay["map"]]
        assert (found["scale"], found["levels"]) == (radar.scale, False)
        start, end, rate = replay["freeze_end_tick"], replay["end_tick"], replay["tickrate"]
        assert found["seconds"] == round((end - start) / rate, 1)

        # Second by second, the players the viewer shows alive, at the same pixels.
        for second in range(int((end - start) / rate) + 1):
            tick = start + second * rate
            i = max(k for k, t in enumerate(replay["ticks"]) if t <= tick)
            for side in ("CT", "T"):
                shown = sorted(
                    [round(v) for v in radar.pixel(p["x"][i], p["y"][i])]
                    for p in replay["players"]
                    if p["side"] == side and p["alive"][i]
                )
                tracks = found["tracks"][side]
                assert all("low" not in track for track in tracks)
                at = [(track["p"], 2 * (second - track["from"])) for track in tracks]
                assert sorted(p[k : k + 2] for p, k in at if 0 <= k < len(p)) == shown
        # One track a player: nobody leaves or comes back in these rounds.
        assert sum(map(len, found["tracks"].values())) == len(replay["players"])

        for event in (*found["grenades"], *found["kills"]):
            assert 0 <= event["t"] <= found["seconds"]
        for thrown in found["grenades"]:
            assert 4 <= len(thrown["p"]) <= 12
        # The two molotovs of the fixtures that burst in the air burn nothing.
        in_the_air = {"faceit-bots": [137824], "premier-half": [63713]}.get(name, [])
        exploded = [
            g["detonate"][:2]
            for g in replay["grenades"]
            if g["type"] != "decoy"
            and g["detonate_tick"] <= end
            and g["throw_tick"] not in in_the_air
        ]
        assert sorted(g["p"][-2:] for g in found["grenades"]) == sorted(
            [round(v) for v in radar.pixel(*at)] for at in exploded
        )
        assert len(found["kills"]) == sum(start <= k["tick"] <= end for k in replay["kills"])


def texts(value: Any) -> Iterator[str]:
    """Every key and every text of a JSON value."""
    if isinstance(value, dict):
        for key, item in value.items():
            yield key
            yield from texts(item)
    elif isinstance(value, list):
        for item in value:
            yield from texts(item)
    elif isinstance(value, str):
        yield value


@pytest.mark.parametrize("name", NAMES)
def test_a_summary_names_nobody(replays: dict[str, dict[int, dict[str, Any]]], name: str) -> None:
    """With real-looking identities (the fixtures' are `1` to `10`): none is in the JSON, and its
    only texts are the ones listed here."""
    for replay in replays[name].values():
        who = {
            p["steamid"]: str(76561198000000000 + 7919 * int(p["steamid"]))
            for p in replay["players"]
        }
        text = json.dumps(replay)
        for steam_id, real in who.items():
            text = re.sub(
                rf'("(?:steamid|attacker|victim|assister|player|thrower|flasher)": ")'
                rf'{steam_id}"',
                rf'\g<1>{real}"',
                text,
            )
        named = json.loads(text)
        for player in named["players"]:
            player["name"] = f"nick-{player['steamid']}"
        found = json.dumps(summary(named))
        assert json.loads(found) == summary(replay)
        for real in who.values():
            assert real not in found
        assert "nick" not in found
        assert set(texts(json.loads(found))) <= {
            "scale", "levels", "freeze_end_tick", "tickrate", "seconds", "plant", "tracks",
            "grenades", "kills", "from", "p", "low", "t", "at", "side", "type", "killer",
            "victim", "CT", "T", "smoke", "flash", "he", "fire",
        }  # fmt: skip


@pytest.mark.parametrize("name", NAMES)
def test_the_order_says_nothing_of_the_players(
    replays: dict[str, dict[int, dict[str, Any]]], name: str
) -> None:
    rng = random.Random(1)
    for replay in replays[name].values():
        shuffled = copy.deepcopy(replay)
        for key in ("players", "kills", "grenades"):
            rng.shuffle(shuffled[key])
        assert summary(shuffled) == summary(replay)


def test_tracks_stop_at_death_and_say_the_level() -> None:
    found = summary(tiny())
    assert (found["scale"], found["levels"], found["seconds"]) == (7.0, True, 6.0)
    assert found["tracks"] == {
        "CT": [{"from": 0, "p": [10, 0, 12, 0, 14, 0, 16, 0, 18, 0, 20, 0, 22, 0], "low": [0] * 7}],
        # Dead from tick 15, 2.5 seconds in.
        "T": [{"from": 0, "p": [0, 10, 0, 12, 0, 14], "low": [1, 1, 1]}],
    }
    assert (found["plant"], found["grenades"], found["kills"]) == (None, [], [])


def test_a_hole_in_the_samples_makes_two_tracks() -> None:
    replay = tiny()
    x = replay["players"][0]["x"]
    x[:3] = [None] * 3  # not there yet at the end of freeze time
    x[8] = None  # tick 16, the 3rd second
    replay["players"].append(replay["players"][1] | {"side": None})
    found = summary(replay)["tracks"]
    assert found["CT"] == [
        {"from": 1, "p": [12, 0, 14, 0], "low": [0, 0]},
        {"from": 4, "p": [18, 0, 20, 0, 22, 0], "low": [0, 0, 0]},
    ]
    assert len(found["T"]) == 1
    # Nothing sampled for more than a second: nobody is drawn at an old place.
    replay = tiny()
    for player in replay["players"]:
        for key in ("alive", "x", "y", "z"):
            del player[key][6:12]  # ticks 14 to 19
    del replay["ticks"][6:12]
    assert [t["from"] for t in summary(replay)["tracks"]["CT"]] == [0, 5]


def test_kills_without_a_victim_a_killer_or_a_place() -> None:
    nowhere = {"victim_x": None, "victim_y": None, "victim_z": None}
    found = summary(
        tiny(
            kills=[
                kill(9, "1", "2"),  # before the end of freeze time
                kill(12, "1", "2"),
                kill(13, "1", None, **nowhere),  # a bot nobody controls
                kill(14, None, "2"),  # the map
                kill(15, "2", "2"),  # a suicide
                kill(16, "3", "2"),  # someone who is not in the round
                kill(22, "2", "1", attacker_x=None),
                kill(23, "1", "2"),  # once the round is over
            ]
        )
    )
    upstairs, downstairs = [1, 0], [2, 1, 1]
    assert found["kills"] == [
        {"t": 1.0, "killer": "CT", "victim": "T", "from": upstairs, "at": downstairs},
        {"t": 1.5, "killer": "CT", "victim": None, "from": upstairs, "at": None},
        {"t": 2.0, "killer": None, "victim": "T", "from": None, "at": downstairs},
        {"t": 2.5, "killer": None, "victim": "T", "from": None, "at": downstairs},
        {"t": 3.0, "killer": None, "victim": "T", "from": None, "at": downstairs},
        {"t": 6.0, "killer": "T", "victim": "CT", "from": None, "at": downstairs},
    ]


def test_grenades_that_go_off_in_the_round() -> None:
    found = summary(
        tiny(
            grenades=[
                grenade("molotov", 11, 21),
                grenade("incendiary", 11, 13),
                grenade("he", 12, 12),
                grenade("smoke", 12, 23),  # goes off after the end
                grenade("flash", 12, None),
                grenade("decoy", 12, 14),
                grenade("flash", 12, 14, side=None),
                # Put out in the air: its flight ends on the tick it "goes off".
                grenade("molotov", 12, 14, path=grenade("molotov", 12, 15)["path"]),
                # The same, but its fire has an end: it burned.
                grenade("molotov", 14, 14, path=grenade("molotov", 14, 15)["path"], end_tick=20),
            ]
        )
    )
    assert found["grenades"] == [
        # Five points spread over the flight, then where it goes off.
        {"t": 0.5, "side": "T", "type": "fire", "p": [11, 0, 12, 0, 13, 0], "low": [0, 0, 1]},
        {
            "t": 0.5,
            "side": "T",
            "type": "fire",
            "p": [11, 0, 13, 0, 15, 0, 17, 0, 19, 0, 21, 0],
            "low": [0, 0, 0, 0, 0, 1],
        },
        {"t": 1.0, "side": "T", "type": "he", "p": [12, 0], "low": [1]},
        {"t": 2.0, "side": "T", "type": "fire", "p": [14, 0], "low": [1]},
    ]


def test_the_plant() -> None:
    def plant(tick: int, at: list[int] | None) -> Any:
        events = [{"tick": 9, "type": "picked_up"}, {"tick": tick, "type": "planted"}]
        return summary(tiny(bomb={"events": events, "planted_at": at}))["plant"]

    assert plant(17, [-3446, 2880, -600]) == {"t": 3.5, "at": [1, 1, 1]}
    assert plant(17, None) == {"t": 3.5, "at": None}
    assert plant(22, [-3446, 2880, -600]) is None  # once the round is over


def test_another_version_or_a_map_without_a_radar_has_no_summary() -> None:
    assert summarize(tiny(version=REPLAY_VERSION + 1)) is None
    assert summarize(tiny(radar=None)) is None


@pytest.mark.parametrize("name", NAMES)
def test_cutting_the_unused_states_changes_nothing(
    replays: dict[str, dict[int, dict[str, Any]]], name: str
) -> None:
    for replay in replays[name].values():
        # A name that imitates one, and what follows it.
        replay["players"][0]["name"] = 'x","yaw":[1],"side":"T'
        text = gzip.decompress(to_json_gz(replay))
        cut = team_overlay.UNUSED.sub(b"", text)
        assert len(cut) < 0.6 * len(text)
        assert json.loads(cut)["players"][0]["name"] == replay["players"][0]["name"]
        found = summary(replay)
        kept = team_overlay.read_summary(text)
        assert kept is not None
        assert json.loads(b'{"plant":%s,%s}' % (kept.plant, kept.fields)) == {
            key: value for key, value in found.items() if key not in ("scale", "levels")
        }


def write(path: Path, replay: Any) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(to_json_gz(replay))
    return path


SECRET = "76561198000000042"


@pytest.mark.parametrize(
    "content",
    [
        b"",
        b"not gzip",
        to_json_gz(tiny())[:-20],
        gzip.compress(b"{"),
        gzip.compress(b"[" * 200_000),
        gzip.compress(b"[]"),
        gzip.compress(b"\xff\xfe\xfd"),
        gzip.compress(b'{"version":2}'),
        to_json_gz(tiny(tickrate=0)),
        to_json_gz(tiny(tickrate=1e-9)),
        to_json_gz(tiny(tickrate=float("nan"))),
        to_json_gz(tiny(end_tick=0)),
        to_json_gz(tiny(players=[], radar=RADAR | {"scale": float("inf")})),
        to_json_gz(tiny(players=[], radar=RADAR | {"scale": float("nan")})),
        to_json_gz(tiny(players=[], radar=RADAR | {"scale": 0})),
        gzip.compress(b',"yaw":[' * 200_000),  # hours, were the cut's search quadratic
        to_json_gz(tiny(ticks=[SECRET])),
        to_json_gz(tiny(freeze_end_tick=f"{SECRET}x")),
        to_json_gz(tiny(kills=[kill(12, "1", "2", attacker_x=float("inf"))])),
        to_json_gz(tiny(kills=[kill(12, "1", "2", attacker_x=SECRET)])),
        to_json_gz(tiny(kills=[kill(12, "1", "2")] * 5000)),
        to_json_gz(tiny(players=[{SECRET: SECRET}])),
        to_json_gz(tiny(players=tiny()["players"] * 33)),
        gzip.compress(b" " * (team_overlay.MAX_REPLAY_BYTES + 1)),
    ],
)
def test_a_damaged_replay_is_no_summary_and_no_error(
    tmp_path: Path, caplog: pytest.LogCaptureFixture, content: bytes
) -> None:
    bad = tmp_path / "m" / "replay" / "1.json.gz"
    good = write(tmp_path / "m" / "replay" / "2.json.gz", tiny())
    bad.write_bytes(content)
    kept = Summaries()
    with caplog.at_level(logging.DEBUG):
        first, second = kept.read([bad, good])
        assert first is None
        assert second is not None
        assert kept.read([bad, good]) == [None, second]
    # Said once, without anything of the file.
    [record] = caplog.records
    assert record.getMessage().startswith("replay m/replay/1.json.gz is damaged (")
    assert SECRET not in caplog.text
    assert record.exc_info is None


def test_a_summary_is_kept_until_its_file_changes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    decoded: list[int] = []
    read_summary = team_overlay.read_summary

    def counted(text: bytes) -> team_overlay.Summary | None:
        decoded.append(len(text))
        return read_summary(text)

    monkeypatch.setattr(team_overlay, "read_summary", counted)
    path = write(tmp_path / "m" / "replay" / "1.json.gz", tiny())
    kept = Summaries()
    [first] = kept.read([path])
    assert first is not None
    assert kept.read([path]) == [first]
    assert len(decoded) == 1

    write(path, tiny(end_tick=20))
    os.utime(path, (2, 2))  # two writes of this test may fall on one tick of the clock
    [second] = kept.read([path])
    assert second is not None
    assert b'"seconds":5.0' in second.fields
    os.utime(path, (1, 1))
    assert kept.read([path]) == [second]
    assert len(decoded) == 3

    path.unlink()
    assert kept.read([path]) == [None]
    assert (len(kept._kept), kept._bytes) == (0, 0)
    write(path, tiny())
    assert kept.read([path]) == [first]


def test_the_memory_is_bounded(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    paths = [write(tmp_path / "m" / "replay" / f"{n}.json.gz", tiny()) for n in range(5)]
    kept = Summaries()
    monkeypatch.setattr(team_overlay, "KEEP", 3)
    # An answer larger than what is kept is still whole.
    assert None not in kept.read(paths)
    assert list(kept._kept) == paths[2:]
    kept.read([paths[2]])
    kept.read([paths[0]])
    assert list(kept._kept) == [paths[4], paths[2], paths[0]]
    each = kept._bytes // 3
    monkeypatch.setattr(team_overlay, "KEEP_BYTES", 2 * each)
    kept.read([paths[1]])
    assert list(kept._kept) == [paths[0], paths[1]]
    assert kept._bytes == 2 * each


def test_a_request_that_decodes_for_too_long_goes_on_when_asked_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    paths = [write(tmp_path / "m" / "replay" / f"{n}.json.gz", tiny()) for n in range(3)]
    kept = Summaries()
    clock, each = 100.0, 0.0
    read_summary = team_overlay.read_summary

    def slow(text: bytes) -> team_overlay.Summary | None:
        nonlocal clock
        clock += each
        return read_summary(text)

    monkeypatch.setattr(team_overlay, "BUDGET", 10.0)
    monkeypatch.setattr(team_overlay, "time", SimpleNamespace(monotonic=lambda: clock))
    monkeypatch.setattr(team_overlay, "read_summary", slow)
    each = 11.0  # one file takes it all: one each time, never none
    for done in (1, 2):
        with pytest.raises(BusyError):
            kept.read(paths)
        assert list(kept._kept) == paths[:done]
    assert None not in kept.read(paths)

    kept, each = Summaries(), 6.0  # the second one starts within the deadline, not the third
    with pytest.raises(BusyError):
        kept.read(paths)
    assert list(kept._kept) == paths[:2]

    kept, each = Summaries(), 5.0  # just in time
    assert None not in kept.read(paths)


def test_one_request_decodes_at_a_time(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    decoding, go_on = threading.Event(), threading.Event()
    decoded: list[int] = []
    read_summary = team_overlay.read_summary

    def slow(text: bytes) -> team_overlay.Summary | None:
        decoded.append(1)
        decoding.set()
        assert go_on.wait(PATIENCE)
        return read_summary(text)

    here = write(tmp_path / "m" / "replay" / "1.json.gz", tiny())
    other = write(tmp_path / "m" / "replay" / "2.json.gz", tiny())
    kept = Summaries()
    kept.read([here])
    monkeypatch.setattr(team_overlay, "read_summary", slow)
    results: list[Any] = []
    threads = [threading.Thread(target=lambda: results.append(kept.read([other])))]
    threads[0].start()
    assert decoding.wait(PATIENCE)

    # What is in memory needs no turn; the rest gives up after `WAIT`.
    assert kept.read([here]) != [None]
    monkeypatch.setattr(team_overlay, "WAIT", 0.05)
    with pytest.raises(BusyError):
        kept.read([other])

    # Past `WAITING` requests in line, the next is refused at once.
    monkeypatch.setattr(team_overlay, "WAIT", PATIENCE)
    for _ in range(4):
        threads.append(threading.Thread(target=lambda: results.append(kept.read([other]))))
        threads[-1].start()
    until = time.monotonic() + PATIENCE
    while kept._waiting._value and time.monotonic() < until:
        time.sleep(0.005)
    assert kept._waiting._value == 0
    with pytest.raises(BusyError):
        kept.read([other])

    # Those in line get what the first one decoded.
    go_on.set()
    for thread in threads:
        thread.join(PATIENCE)
    assert len(results) == 5
    assert all(result == results[0] != [None] for result in results)
    assert len(decoded) == 1
