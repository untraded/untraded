# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The date of a FACEIT match, from FACEIT's Data API (replaced by a fake here)."""

from __future__ import annotations

import datetime as dt

import httpx
import pytest

from untraded_api import faceit
from untraded_api.faceit import match_id, started_at

FACEIT_ID = "1-0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d"


@pytest.fixture(autouse=True)
def fresh() -> None:
    faceit.forget()


def fake(answer: httpx.Response) -> httpx.Client:
    def handle(request: httpx.Request) -> httpx.Response:
        assert request.url.path == f"/data/v4/matches/{FACEIT_ID}"
        assert request.headers["authorization"] == "Bearer key"
        return answer

    return httpx.Client(transport=httpx.MockTransport(handle))


def test_the_match_id_is_read_from_the_file_name() -> None:
    assert match_id(f"{FACEIT_ID}-1-1.dem.zst") == FACEIT_ID
    assert match_id(f"Downloads {FACEIT_ID.upper()}-1-1.DEM.GZ") == FACEIT_ID
    assert match_id("my-scrim.dem") is None


def test_the_start_comes_from_faceit() -> None:
    client = fake(httpx.Response(200, json={"started_at": 1761510000, "configured_at": 1}))
    assert started_at(client, "key", FACEIT_ID) == dt.datetime.fromtimestamp(1761510000, dt.UTC)
    faceit.forget()  # the same match: its answer is kept otherwise
    configured = fake(httpx.Response(200, json={"configured_at": 1761500000}))
    assert started_at(configured, "key", FACEIT_ID) == dt.datetime.fromtimestamp(1761500000, dt.UTC)


def test_faceit_failing_keeps_the_given_date() -> None:
    for answer in (
        httpx.Response(404, json={}),
        httpx.Response(200, text="not json"),
        httpx.Response(200, json={"started_at": "soon"}),
        httpx.Response(200, json=[]),
    ):
        assert started_at(fake(answer), "key", FACEIT_ID) is None
    assert started_at(fake(httpx.Response(200, json={})), "key", "../../admin") is None


def test_implausible_dates_are_dropped() -> None:
    for value in (True, 10, 4102444800, 10**20):  # a bool, 1970, 2100, out of range
        faceit.forget()
        assert (
            started_at(fake(httpx.Response(200, json={"started_at": value})), "key", FACEIT_ID)
            is None
        )


def test_an_answer_is_kept_and_calls_are_bounded() -> None:
    calls = []

    def handle(request: httpx.Request) -> httpx.Response:
        calls.append(request.url.path)
        return httpx.Response(200, json={"started_at": 1761510000})

    client = httpx.Client(transport=httpx.MockTransport(handle))
    assert started_at(client, "key", FACEIT_ID) is not None
    assert started_at(client, "key", FACEIT_ID) is not None
    assert len(calls) == 1  # the second one is kept
    # Every slot taken: no call, no date.
    faceit.forget()
    for _ in range(faceit.CONCURRENT):
        faceit._slots.acquire()
    try:
        assert started_at(client, "key", FACEIT_ID) is None
    finally:
        for _ in range(faceit.CONCURRENT):
            faceit._slots.release()
    assert len(calls) == 1


def test_the_demos_of_a_match(monkeypatch: pytest.MonkeyPatch) -> None:
    host = "https://demos.faceit-cdn.net/cs2/"
    calls: list[str] = []

    def client(body: object) -> httpx.Client:
        def handle(request: httpx.Request) -> httpx.Response:
            calls.append(request.url.path)
            return httpx.Response(200, json=body)

        return httpx.Client(transport=httpx.MockTransport(handle))

    two = {
        "demo_url": [f"{host}{FACEIT_ID}-{n}-1.dem.gz" for n in (1, 2)],
        "started_at": 1761510000,
    }
    asked = client(two)
    assert faceit.demos(asked, "key", [FACEIT_ID]) == {FACEIT_ID: {1, 2}}
    # One answer serves both questions.
    assert started_at(asked, "key", FACEIT_ID) is not None
    assert len(calls) == 1
    # What FACEIT does not say, or says of another match, is not guessed.
    other = FACEIT_ID[:-1] + "0"
    for urls in (None, [], "x", [1], [f"{host}x.dem"], [f"{host}{other}-1-1.dem.zst"]):
        faceit.forget()
        assert faceit.demos(client({"demo_url": urls}), "key", [FACEIT_ID]) == {}
    # A few calls a list, no more; what is kept costs none.
    faceit.forget()
    calls.clear()
    many = [f"{FACEIT_ID[:-2]}{n:02}" for n in range(faceit.MAX_ASKED + 3)]
    faceit.demos(client({}), "key", many)
    assert len(calls) == faceit.MAX_ASKED
    faceit.demos(client({}), "key", many)
    assert len(calls) == faceit.MAX_ASKED + 3
    faceit.forget()
    calls.clear()
    monkeypatch.setattr(faceit, "PATIENCE", -1.0)
    assert faceit.demos(client(two), "key", many) == {}
    assert calls == []


def account(answers: dict[str, httpx.Response], calls: list[str] | None = None) -> httpx.Client:
    def handle(request: httpx.Request) -> httpx.Response:
        assert request.headers["authorization"] == "Bearer key"
        if calls is not None:
            calls.append(request.url.path)
        return answers[request.url.path.removeprefix("/data/v4")]

    return httpx.Client(transport=httpx.MockTransport(handle))


def test_the_demo_of_a_file_name() -> None:
    assert faceit.demo(f"{FACEIT_ID}-1-1.dem.zst") == (FACEIT_ID, 1)
    assert faceit.demo(f"x {FACEIT_ID.upper()}-2-1.DEM.GZ") == (FACEIT_ID, 2)
    assert faceit.demo(f"{FACEIT_ID} (1).dem") == (FACEIT_ID, 1)
    assert faceit.demo("scrim.dem") is None


def test_the_history_keeps_what_was_played() -> None:
    def item(n: int, **changed: object) -> dict[str, object]:
        base = {"match_id": f"{FACEIT_ID[:-1]}{n}", "finished_at": 1761510000 + n}
        return {**base, "status": "finished", **changed}

    items = [
        item(1),
        item(2, finished_at=1761510002000),  # milliseconds
        item(3, status="CANCELLED"),
        item(4, finished_at=None),
        item(5, match_id="../../x"),
        item(6, finished_at=10**30),
        item(7, finished_at=True),
        "x",
    ]
    client = account(
        {
            "/players": httpx.Response(200, json={"player_id": "p-1"}),
            "/players/p-1/history": httpx.Response(200, json={"items": items}),
        }
    )
    found = faceit.history(client, "key", 1)
    assert found.state == "ok"
    assert [(m.faceit_id[-1], int(m.ended.timestamp())) for m in found.matches] == [
        ("2", 1761510002),
        ("1", 1761510001),
    ]


def test_the_history_that_does_not_come() -> None:
    ok = httpx.Response(200, json={"player_id": "p-1"})
    cases = [
        ({"/players": httpx.Response(404, json={})}, "not_found"),
        ({"/players": httpx.Response(429, json={})}, "unavailable"),
        ({"/players": httpx.Response(200, text="x")}, "unavailable"),
        ({"/players": httpx.Response(200, json={"player_id": "../x"})}, "unavailable"),
        ({"/players": ok, "/players/p-1/history": httpx.Response(503)}, "unavailable"),
        ({"/players": ok, "/players/p-1/history": httpx.Response(200, json=[])}, "unavailable"),
    ]
    for steam_id, (answers, state) in enumerate(cases):
        calls: list[str] = []
        client = account(answers, calls)
        assert faceit.history(client, "key", steam_id).state == state
        asked = len(calls)
        assert faceit.history(client, "key", steam_id).state == state
        assert len(calls) == asked  # a failure is kept too


def pages(total: int, asked: list[str], *, broken: int | None = None) -> httpx.Client:
    """An account with `total` matches, newest first, 100 at a time; the page `broken` fails."""

    def handle(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/data/v4/players":
            return httpx.Response(200, json={"player_id": "p-1"})
        offset = request.url.params.get("offset", "0")
        asked.append(offset)
        if broken is not None and int(offset) == broken * 100:
            return httpx.Response(503)
        items = [
            {"match_id": f"{FACEIT_ID[:-4]}{n:04}", "finished_at": 1761510000 - n}
            for n in range(int(offset), min(total, int(offset) + 100))
        ]
        return httpx.Response(200, json={"items": items})

    return httpx.Client(transport=httpx.MockTransport(handle))


@pytest.mark.parametrize(
    ("total", "offsets"),
    [
        (0, ["0"]),
        (99, ["0"]),
        (100, ["0", "100"]),
        (237, ["0", "100", "200"]),
        (300, ["0", "100", "200"]),
    ],
)
def test_the_history_page_by_page(total: int, offsets: list[str]) -> None:
    asked: list[str] = []
    found = faceit.history(pages(total, asked), "key", 1)
    assert (found.state, len(found.matches), asked) == ("ok", total, offsets)
    assert [m.ended for m in found.matches] == sorted(
        (m.ended for m in found.matches), reverse=True
    )


@pytest.mark.parametrize("broken", [0, 1, 2])
def test_a_history_with_a_page_missing_is_no_history(broken: int) -> None:
    asked: list[str] = []
    client = pages(237, asked, broken=broken)
    assert faceit.history(client, "key", 1) == faceit.History("unavailable")
    assert len(asked) == broken + 1
    faceit.history(client, "key", 1)
    assert len(asked) == broken + 1  # kept


def test_a_history_too_slow_to_come_whole(monkeypatch: pytest.MonkeyPatch) -> None:
    asked: list[str] = []
    monkeypatch.setattr(faceit, "PATIENCE", -1.0)
    assert faceit.history(pages(50, asked), "key", 1).state == "ok"
    assert faceit.history(pages(237, asked), "key", 2).state == "unavailable"
    assert asked == ["0", "0"]
