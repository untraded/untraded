# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A team's rounds laid over each other, against PostgreSQL (UNTRADED_TEST_DATABASE_URL; skipped
otherwise), read through the API as the API role: the rounds of the list, to the same people."""

from __future__ import annotations

import dataclasses
import json
import threading
import urllib.parse
import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import httpx
import psycopg
import pytest
import test_team_matches as matches
from fastapi import FastAPI
from fastapi.testclient import TestClient
from round_factory import add_rounds
from test_team_matches import VIEWER, add_match, setup_team
from test_team_overlay import PATIENCE, no_deadline, tiny, write
from test_team_review import ONE, THIRD, TWO, detail, team_two
from test_team_rounds import FIXTURES, ROSTER, current, numbers, one_round, rounds
from test_team_routes import LATECOMER, MEMBER, OTHER, OWNER, URL, People

from untraded import fixtures
from untraded.replay import REPLAY_VERSION
from untraded_api import team_overlay
from untraded_api.team_overlay import LIMIT, TeamRoundOverlay
from untraded_worker.analysis import analyze
from untraded_worker.load import load_match
from untraded_worker.replays import write_replays
from untraded_worker.store import LocalStore

db, people, no_deadline = matches.db, matches.people, no_deadline

pytestmark = [
    pytest.mark.db,
    pytest.mark.skipif(not URL, reason="UNTRADED_TEST_DATABASE_URL is not set"),
]
PLANTED = {"events": [{"tick": 17, "type": "planted"}], "planted_at": [-3446, 2880, 0]}
client_without_store = matches.client


@pytest.fixture
def client(client_without_store: TestClient, tmp_path: Path) -> TestClient:
    state = api(client_without_store).state
    state.settings = dataclasses.replace(state.settings, store_dir=str(tmp_path))
    return client_without_store


def api(client: TestClient) -> FastAPI:
    app = client.app
    assert isinstance(app, FastAPI)
    return app


def call(people: People, who: int = MEMBER, base: str = ONE, **query: Any) -> httpx.Response:
    return people.call(who, "GET", f"{base}/rounds/overlay?{urllib.parse.urlencode(query)}")


def overlay(people: People, who: int = MEMBER, base: str = ONE, **query: Any) -> dict[str, Any]:
    response = call(people, who, base, **{"map": "de_train", **query})
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "private, no-store"
    assert response.headers["content-type"] == "application/json"
    TeamRoundOverlay.model_validate_json(response.content, strict=True)
    body: dict[str, Any] = response.json()
    return body


def refs(body: dict[str, Any]) -> list[tuple[str, int]]:
    return [(r["match_id"], r["round"]) for r in body["rounds" if "rounds" in body else "items"]]


def values(found: Any) -> Iterator[Any]:
    """Every value of a JSON answer, its keys left out."""
    if isinstance(found, dict | list):
        for item in found.values() if isinstance(found, dict) else found:
            yield from values(item)
    else:
        yield found


def store(db: psycopg.Connection[Any], root: Path, match: str, **replay: Any) -> Path:
    """Writes a replay for every round of the match, where the worker keeps them."""
    prefix = f"matches/{match}"
    db.execute("UPDATE match SET parquet_prefix = %s WHERE id = %s", (prefix, match))
    folder = root / "matches" / match / "replay"
    for (number,) in db.execute("SELECT round FROM round WHERE match_id = %s", (match,)):
        write(folder / f"{number}.json.gz", tiny(**replay))
    return folder


def drawn_matches(people: People, root: Path, count: int) -> None:
    """Matches of 24 drawn rounds, on both of our sides, two maps and two types."""
    db = people.db
    for n in range(count):
        ours = "A" if n % 2 else "B"
        sides: dict[str, list[int]] = {"A": [], "B": [], ours: ROSTER}
        match = add_match(db, sides, days_ago=n * 6 + 1, score=(13, 9))
        db.execute(
            "UPDATE match SET map = %s, mode = %s WHERE id = %s",
            (["de_train", "de_vertigo"][n % 6 == 0], ["premier", "scrim"][n % 2], match),
        )
        players: dict[str, list[int]] = {"A": [], "B": []}
        for team, steam_id in db.execute(
            "SELECT team, steam_id FROM match_player WHERE match_id = %s ORDER BY steam_id",
            (match,),
        ):
            players[team].append(steam_id)
        add_rounds(db, match, players, seed=n, rounds=24)
        store(db, root, match, bomb=PLANTED)


def test_the_overlay_has_the_rounds_of_the_list(people: People, tmp_path: Path) -> None:
    """Whatever the filters: the list's first hundred, in its order, and its totals."""
    setup_team(people)
    drawn_matches(people, tmp_path, 7)
    first = overlay(people, days=90)["rounds"][0]
    tag = people.call(
        OWNER,
        "PUT",
        f"{ONE}/matches/{first['match_id']}/rounds/{first['round']}/tags",
        json={"tags": ["retake"]},
    )
    assert tag.status_code == 200, tag.text
    stats = people.call(MEMBER, "GET", f"{ONE}/stats?days=90&map=de_train").json()
    selections: list[dict[str, Any]] = [
        {"days": 90},
        {"days": 20},
        {"days": 90, "type": "scrim"},
        {"days": 90, "type": "official", "map": "de_vertigo"},
        {"days": 90, "map": "de_nuke"},
        {"days": 90, "tag": "Retake"},
        {"days": 90, "plant": "none"},
        *(
            {"days": 90, "opening": o, "result": r}
            for o in ("won", "lost")
            for r in ("won", "lost")
        ),
        *({"days": 90, **filters} for filters, _ in numbers(stats)),
    ]
    totals = []
    for selection in selections:
        query = {"map": "de_train", **selection}
        listed = rounds(people, limit=LIMIT, **query)
        body = overlay(people, **query)
        assert refs(body) == refs(listed), query
        for key in ("total", "won", "matches", "pending"):
            assert body[key] == listed[key], (key, query)
        assert (body["map"], body["limit"], body["unavailable"]) == (query["map"], 100, 0)
        assert body["scale"] == (7.0 if body["rounds"] else None)
        for one, item in zip(body["rounds"], listed["items"], strict=True):
            for key in ("side", "won", "score_us", "score_them", "played_at"):
                assert one[key] == item[key]
            # The list decides whether the replay's plant counts.
            assert (one["plant"] is None) == (item["plant"] == "none")
        totals.append(body["total"])
    # The first selection has more rounds than are drawn, and most filters keep some.
    assert totals[0] > LIMIT == len(overlay(people, days=90)["rounds"])
    assert sum(total > 0 for total in totals) > 30


@pytest.mark.parametrize("fixture", sorted(p.name for p in FIXTURES.iterdir()))
def test_an_analysed_match_is_drawn_without_a_name(
    people: People, tmp_path: Path, fixture: str
) -> None:
    """A real match, loaded and its replays written by the worker."""
    setup_team(people)
    db = people.db
    match = add_match(db, {"A": ROSTER, "B": []}, days_ago=1, score=(1, 0))
    analysis = analyze(fixtures.read(FIXTURES / fixture))
    load_match(db, uuid.UUID(match), analysis)
    prefix = f"matches/{match}"
    db.execute("UPDATE match SET parquet_prefix = %s WHERE id = %s", (prefix, match))
    write_replays(LocalStore(tmp_path), prefix, analysis.tables)
    map_ = str(analysis.tables["match"]["map"][0])
    body = overlay(people, map=map_)
    listed = rounds(people, map=map_)["items"]
    assert refs(body) == refs({"items": listed}) != []
    assert body["unavailable"] == 0
    for one, item in zip(body["rounds"], listed, strict=True):
        assert (one["plant"] is None) == (item["plant"] == "none")
        assert len(one["tracks"]["CT"]) in (4, 5)
        assert len(one["tracks"]["T"]) == 5
    text = json.dumps(body)
    said = {value for value in values(body) if isinstance(value, str)}
    who = analysis.tables["player"].select("steamid", "name").rows()
    known = db.execute("SELECT steam_id, last_name FROM player").fetchall()
    assert len(who) >= 9
    for steam_id, name in [*who, *known]:
        assert not {str(steam_id), name} & said
        # The fixtures' SteamIDs are 1 to 10, which a pixel may be too.
        assert steam_id < 100 or str(steam_id) not in text


def test_only_members_who_may_read_matches_see_the_overlay(people: People, tmp_path: Path) -> None:
    team = setup_team(people)
    db = people.db
    match = add_match(db, {"A": ROSTER, "B": []}, days_ago=1, score=(13, 4))
    current(db, match)
    one_round(db, match, 1)
    store(db, tmp_path, match)
    # Everything below is refused with the summary in memory.
    assert len(overlay(people, who=VIEWER)["rounds"]) == 1
    people.client.cookies.clear()
    assert people.client.get(f"{ONE}/rounds/overlay?map=de_train").status_code == 401
    assert detail(call(people, OTHER, map="de_train")) == (404, "team_not_found")
    assert detail(call(people, base="/teams/nobody", map="de_train")) == (404, "team_not_found")
    db.execute(
        "WITH r AS (INSERT INTO workspace_role (workspace_id, name, permissions) "
        "VALUES (%s, 'scheduler', '{roster.edit}') RETURNING id) "
        "UPDATE membership SET role_id = (SELECT id FROM r) "
        "WHERE workspace_id = %s AND user_id = %s",
        (team["id"], team["id"], people.user_id(VIEWER)),
    )
    assert detail(call(people, VIEWER, map="de_train")) == (403, "forbidden")
    left = people.call(MEMBER, "DELETE", f"{ONE}/members/{people.user_id(MEMBER)}")
    assert left.status_code == 204
    assert detail(call(people, map="de_train")) == (404, "team_not_found")
    # A match taken away from the team is gone from its next answer, for a member who still sees
    # it in their own space too.
    assert len(overlay(people, who=OWNER)["rounds"]) == 1
    db.execute(
        "DELETE FROM workspace_match WHERE workspace_id = %s AND match_id = %s", (team["id"], match)
    )
    assert people.call(OWNER, "GET", f"/matches/{match}").status_code == 200
    body = overlay(people, who=OWNER)
    assert (body["rounds"], body["total"], body["unavailable"]) == ([], 0, 0)


def test_two_teams_read_one_scrim_each_from_its_side(people: People, tmp_path: Path) -> None:
    setup_team(people)
    team_two(people)
    db = people.db
    scrim = add_match(db, {"A": ROSTER, "B": [OTHER, LATECOMER, THIRD]}, days_ago=1, score=(13, 4))
    current(db, scrim)
    one_round(db, scrim, 1)
    store(db, tmp_path, scrim)
    [one] = overlay(people)["rounds"]
    [two] = overlay(people, who=OTHER, base=TWO)["rounds"]
    ours = ("side", "won", "score_us", "score_them")
    assert [one[key] for key in ours] == ["CT", True, 0, 0]
    assert [two[key] for key in ours] == ["T", False, 0, 0]
    assert {k: v for k, v in one.items() if k not in ours} == {
        k: v for k, v in two.items() if k not in ours
    }


def test_rounds_without_a_replay_are_counted(people: People, tmp_path: Path) -> None:
    setup_team(people)
    db = people.db
    match = add_match(db, {"A": ROSTER, "B": []}, days_ago=1, score=(13, 4))
    unparsed = add_match(db, {"A": ROSTER, "B": []}, days_ago=2, score=(13, 4))
    current(db, match, unparsed)
    for number in range(1, 6):
        one_round(db, match, number)
    one_round(db, unparsed, 1)  # its match has no folder in the store
    folder = store(db, tmp_path, match)
    (folder / "1.json.gz").unlink()
    write(folder / "2.json.gz", tiny(version=REPLAY_VERSION + 1))
    (folder / "3.json.gz").write_bytes(b"damaged")
    write(folder / "4.json.gz", tiny(radar=None))
    for _ in range(2):
        body = overlay(people)
        assert refs(body) == [(match, 5)]
        assert (body["total"], body["unavailable"]) == (6, 5)
    # The worker writes the replays again: the next answer has them.
    store(db, tmp_path, match)
    assert [n for _, n in refs(overlay(people))] == [1, 2, 3, 4, 5]

    # An instance without the store: an answer, and every round counted.
    state = api(people.client).state
    state.settings = dataclasses.replace(state.settings, store_dir=None)
    body = overlay(people)
    assert (body["rounds"], body["total"], body["unavailable"]) == ([], 6, 6)
    assert (body["scale"], body["levels"]) == (None, False)


def test_parameters_are_checked(people: People) -> None:
    setup_team(people)
    for query in (
        "", "days=30", "map=", "map=DE_NUKE", "map=de_nuke&days=0", "map=de_nuke&days=366",
        "map=de_nuke&type=premier", "map=de_nuke&side=t", "map=de_nuke&buy=rich",
        "map=de_nuke&plant=C", "map=de_nuke&situation=5vs4", "map=de_nuke&opening=yes",
        "map=de_nuke&result=tie", "map=de_nuke&tag=a%00b",
    ):  # fmt: skip
        refused = people.call(MEMBER, "GET", f"{ONE}/rounds/overlay?{query}")
        assert refused.status_code == 422, query
    # Nothing but strangers: an empty answer, not an error.
    assert overlay(people, map="de_nuke")["rounds"] == []


def test_decoding_holds_neither_a_connection_nor_the_other_routes(
    people: People, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    setup_team(people)
    db = people.db
    match = add_match(db, {"A": ROSTER, "B": []}, days_ago=1, score=(13, 4))
    current(db, match)
    one_round(db, match, 1)
    store(db, tmp_path, match)
    pool = api(people.client).state.db.pool
    decoding, go_on = threading.Event(), threading.Event()
    read_summary = team_overlay.read_summary

    def slow(text: bytes) -> team_overlay.Summary | None:
        decoding.set()
        assert go_on.wait(PATIENCE)
        return read_summary(text)

    monkeypatch.setattr(team_overlay, "read_summary", slow)
    answers: list[httpx.Response] = []
    request = threading.Thread(target=lambda: answers.append(call(people, map="de_train")))
    request.start()
    try:
        assert decoding.wait(PATIENCE)
        found = pool.get_stats()
        assert found["pool_available"] == found["pool_size"]
        # The event loop answers, and so does a route that reads the database.
        assert people.client.get("/health").status_code == 200
        assert rounds(people)["total"] == 1
        # The same rounds asked meanwhile: this one gives up.
        monkeypatch.setattr(team_overlay, "WAIT", 0.05)
        assert detail(call(people, OWNER, map="de_train")) == (503, "busy")
    finally:
        go_on.set()
        request.join(PATIENCE)
    assert [a.status_code for a in answers] == [200]
    assert len(answers[0].json()["rounds"]) == 1
    assert len(overlay(people)["rounds"]) == 1
