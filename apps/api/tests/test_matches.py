# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The match routes against PostgreSQL (UNTRADED_TEST_DATABASE_URL; skipped otherwise), with the
`premier-half` fixture loaded the way the worker loads a parsed match. Its players are
anonymized (steam ids 1 to 10), so sessions are opened in the database instead of through Steam.
"""

from __future__ import annotations

import datetime as dt
import os
import uuid
from collections.abc import Iterator
from pathlib import Path

import psycopg
import pytest
from fastapi.testclient import TestClient
from helpers import add_user, follow

from untraded import fixtures
from untraded.metrics import REGISTRY
from untraded.replay import build_replays, to_json_gz
from untraded_api.app import COOKIE, create_app
from untraded_api.settings import Settings
from untraded_worker.analysis import analyze
from untraded_worker.load import load_match, refresh_access

URL = os.environ.get("UNTRADED_TEST_DATABASE_URL", "").replace(
    "postgresql+psycopg://", "postgresql://", 1
)
pytestmark = [
    pytest.mark.db,
    pytest.mark.skipif(not URL, reason="UNTRADED_TEST_DATABASE_URL is not set"),
]
FIXTURE = Path(__file__).parents[3] / "packages/untraded-py/tests/fixtures/premier-half"
ME, STRANGER = 1, 99  # player 1 played the fixture (team A, lost 4-11); 99 did not


@pytest.fixture(scope="module")
def match_id() -> uuid.UUID:
    analysis = analyze(fixtures.read(FIXTURE))
    with psycopg.connect(URL, autocommit=True) as conn:
        conn.execute("TRUNCATE match, app_user, player, metric_definition CASCADE")
        row = conn.execute(
            "INSERT INTO match (mode, status, played_at) VALUES ('premier', 'ready', %s) "
            "RETURNING id",
            (dt.datetime(2026, 10, 19, 20, tzinfo=dt.UTC),),
        ).fetchone()
        assert row is not None
        match_id = uuid.UUID(str(row[0]))
        conn.execute(
            "INSERT INTO match_source (match_id, kind, external_id) VALUES (%s, 'valve_bot', %s)",
            (match_id, str(match_id)),
        )
        load_match(conn, match_id, analysis)
        tokens = {steam_id: add_user(conn, steam_id) for steam_id in (ME, STRANGER)}
        follow(conn, ME)
        refresh_access(conn, match_id)
    _TOKENS.update(tokens)
    return match_id


_TOKENS: dict[int, str] = {}


@pytest.fixture
def client(match_id: uuid.UUID) -> Iterator[TestClient]:
    settings = Settings(
        database_url=URL, public_url="http://testserver", web_url="http://web", cookie_secure=False
    )
    with TestClient(create_app(settings)) as client:
        yield client


def as_player(client: TestClient, steam_id: int) -> TestClient:
    client.cookies.set(COOKIE, _TOKENS[steam_id])
    return client


def test_my_matches(client: TestClient, match_id: uuid.UUID) -> None:
    body = as_player(client, ME).get("/matches").json()
    assert [m["id"] for m in body["items"]] == [str(match_id)]
    match = body["items"][0]
    assert (match["map"], match["score_a"], match["score_b"]) == ("de_cache", 4, 11)
    assert (match["my_team"], match["my_result"]) == ("A", "loss")
    assert match["my_line"]["kills"] is not None


def test_match_detail(client: TestClient, match_id: uuid.UUID) -> None:
    detail = as_player(client, ME).get(f"/matches/{match_id}").json()
    assert [r["round"] for r in detail["rounds"]] == [11, 12, 13, 14, 15]
    assert len(detail["players"]) == 10
    assert {p["team"] for p in detail["players"]} == {"A", "B"}
    assert all(p["line"]["kills"] is not None for p in detail["players"])
    assert all(isinstance(p["steam_id"], str) for p in detail["players"])
    # The Untraded Rating is each player's headline, and sorts the players of a team.
    ratings = [p["line"]["untraded"] for p in detail["players"] if p["team"] == "A"]
    assert all(r is not None for r in ratings)
    assert ratings == sorted(ratings, reverse=True)


def test_player_rating_adds_up_from_its_parts(client: TestClient, match_id: uuid.UUID) -> None:
    body = as_player(client, ME).get(f"/matches/{match_id}/players/1/rating").json()
    assert body["value"] is not None
    assert body["margin"] > 0
    assert body["rounds"] > 0
    parts = {p["part"]: p["points"] for p in body["parts"]}
    assert set(parts) == {
        "shooting",
        "utility",
        "trade",
        "objective",
        "taken",
        "team",
        "balance",
        "baseline",
    }
    assert sum(parts.values()) == pytest.approx(body["value"], abs=1e-6)
    assert parts["taken"] <= 0 <= parts["shooting"]
    assert body["level"] is not None
    stranger = as_player(client, STRANGER)
    assert stranger.get(f"/matches/{match_id}/players/1/rating").status_code == 404


def test_a_match_waiting_to_be_analysed_again_keeps_its_rating(
    client: TestClient, match_id: uuid.UUID
) -> None:
    """The current version moves with the first match or session after an update; the matches not
    analysed again yet show what they hold, unless the scale is another one."""
    me = as_player(client, ME)
    metrics = ["rating.untraded", "rating.untraded_parts", "rating.untraded_margin"]
    before = me.get(f"/matches/{match_id}/players/1/rating").json()
    line = me.get("/matches").json()["items"][0]["my_line"]
    listed = len(me.get(f"/matches/{match_id}/players/1").json()["metrics"])
    assert line["untraded"] is not None
    with psycopg.connect(URL, autocommit=True) as conn:

        def move(version: str) -> None:
            conn.execute(
                "INSERT INTO metric_definition (metric_id, version, name, unit, kind, params, doc, "
                "better, cases, signed) SELECT d.metric_id, %s, d.name, d.unit, d.kind, d.params, "
                "d.doc, d.better, d.cases, d.signed FROM metric_definition d "
                "JOIN metric_current c USING (metric_id, version) WHERE d.metric_id = ANY(%s) "
                "ON CONFLICT DO NOTHING",
                (version, metrics),
            )
            conn.execute(
                "UPDATE metric_current SET version = %s WHERE metric_id = ANY(%s)",
                (version, metrics),
            )

        try:
            move("2.999.0")
            assert me.get(f"/matches/{match_id}/players/1/rating").json() == before
            assert me.get("/matches").json()["items"][0]["my_line"] == line
            assert len(me.get(f"/matches/{match_id}/players/1").json()["metrics"]) == listed
            move("3.0.0")
            assert me.get(f"/matches/{match_id}/players/1/rating").json()["value"] is None
            other = me.get("/matches").json()["items"][0]["my_line"]
            assert (other["untraded"], other["level"]) == (None, line["level"])
            assert len(me.get(f"/matches/{match_id}/players/1").json()["metrics"]) == listed - 3
        finally:
            for metric in metrics:
                conn.execute(
                    "UPDATE metric_current SET version = %s WHERE metric_id = %s",
                    (REGISTRY[metric].version, metric),
                )
            conn.execute(
                "DELETE FROM metric_definition WHERE version = ANY(%s)", (["2.999.0", "3.0.0"],)
            )


def test_player_metrics(client: TestClient, match_id: uuid.UUID) -> None:
    body = as_player(client, ME).get(f"/matches/{match_id}/players/2").json()
    values = sum(1 for m in REGISTRY.values() if m.kind == "value")
    assert len(body["metrics"]) == values * 3
    assert {m["scope"] for m in body["metrics"]} == {"match", "ct", "t"}
    adr = next(m for m in body["metrics"] if m["metric_id"] == "base.adr")
    assert adr["unit"] == REGISTRY["base.adr"].unit
    assert adr["better"] == "higher"


def test_a_stranger_sees_nothing(client: TestClient, match_id: uuid.UUID) -> None:
    stranger = as_player(client, STRANGER)
    assert stranger.get("/matches").json()["items"] == []
    assert stranger.get(f"/matches/{match_id}").status_code == 404
    assert stranger.get(f"/matches/{match_id}/players/1").status_code == 404


def test_anonymous_requests_are_refused(client: TestClient, match_id: uuid.UUID) -> None:
    assert client.get("/matches").status_code == 401
    assert client.get(f"/matches/{match_id}").status_code == 401


def test_bad_parameters(client: TestClient) -> None:
    me = as_player(client, ME)
    assert me.get("/matches", params={"limit": 0}).status_code == 422
    assert me.get("/matches/not-a-uuid").status_code == 422
    assert me.get(f"/matches/{uuid.uuid4()}").status_code == 404


def test_a_round_replay_is_served_to_who_may_see_the_match(
    match_id: uuid.UUID, tmp_path: Path
) -> None:
    replays = build_replays(fixtures.read(FIXTURE))
    prefix = f"matches/{match_id}"
    (tmp_path / prefix / "replay").mkdir(parents=True)
    (tmp_path / prefix / "replay" / "11.json.gz").write_bytes(to_json_gz(replays[11]))
    with psycopg.connect(URL, autocommit=True) as conn:
        conn.execute("UPDATE match SET parquet_prefix = %s WHERE id = %s", (prefix, match_id))
    settings = Settings(
        database_url=URL,
        public_url="http://testserver",
        web_url="http://web",
        cookie_secure=False,
        store_dir=str(tmp_path),
    )
    with TestClient(create_app(settings)) as client:
        me = as_player(client, ME)
        answer = me.get(f"/matches/{match_id}/rounds/11/replay")
        assert answer.status_code == 200
        assert answer.headers["content-encoding"] == "gzip"
        body = answer.json()  # the client unzips it
        assert (body["round"], len(body["players"])) == (11, 10)
        version = body["version"]
        assert me.get(f"/matches/{match_id}/rounds/11/replay?v={version}").status_code == 200
        newer = me.get(f"/matches/{match_id}/rounds/11/replay?v={version + 1}")
        assert (newer.status_code, newer.headers["cache-control"]) == (404, "no-store")
        assert me.get(f"/matches/{match_id}/rounds/12/replay").status_code == 404
        stranger = as_player(client, STRANGER)
        assert stranger.get(f"/matches/{match_id}/rounds/11/replay").status_code == 404


def test_a_round_replay_revalidates_with_its_etag(match_id: uuid.UUID, tmp_path: Path) -> None:
    replays = build_replays(fixtures.read(FIXTURE))
    prefix = f"matches/{match_id}"
    (tmp_path / prefix / "replay").mkdir(parents=True)
    replay = tmp_path / prefix / "replay" / "11.json.gz"
    replay.write_bytes(to_json_gz(replays[11]))
    with psycopg.connect(URL, autocommit=True) as conn:
        conn.execute("UPDATE match SET parquet_prefix = %s WHERE id = %s", (prefix, match_id))
    settings = Settings(
        database_url=URL,
        public_url="http://testserver",
        web_url="http://web",
        cookie_secure=False,
        store_dir=str(tmp_path),
    )
    url = f"/matches/{match_id}/rounds/11/replay"
    with TestClient(create_app(settings)) as client:
        me = as_player(client, ME)
        first = me.get(url)
        etag = first.headers["etag"]
        assert etag.startswith('"')
        assert etag.endswith('"')
        assert me.get(url).headers["etag"] == etag  # stable
        assert first.headers["cache-control"] == "private, max-age=86400"
        assert first.headers["vary"] == "Cookie"
        same = me.get(url, headers={"If-None-Match": etag})
        assert (same.status_code, same.content) == (304, b"")
        assert (same.headers["etag"], same.headers["vary"]) == (etag, "Cookie")
        assert "content-encoding" not in same.headers
        weak = me.get(url, headers={"If-None-Match": f'"other", W/{etag}'})
        assert weak.status_code == 304  # as the web's relay sends it back
        other = me.get(url, headers={"If-None-Match": '"other"'})
        assert (other.status_code, other.headers["etag"]) == (200, etag)
        # A reanalysis rewrites the file: the old tag no longer matches.
        replay.write_bytes(to_json_gz(replays[next(n for n in sorted(replays) if n != 11)]))
        assert me.get(url, headers={"If-None-Match": etag}).status_code == 200
        # Someone who may not see the match learns nothing, whatever the header says.
        stranger = as_player(client, STRANGER)
        plain = stranger.get(url)
        for header in (etag, "*"):
            asked = stranger.get(url, headers={"If-None-Match": header})
            assert (asked.status_code, asked.json()) == (plain.status_code, plain.json())
            assert "etag" not in asked.headers
        assert plain.status_code == 404


LINE_KEYS = ("kills", "deaths", "adr", "kast", "hltv1", "untraded_deaths", "untraded")
"""The view's columns; the routes add `level`."""


def _wide_view(match_id: uuid.UUID) -> dict[str, dict[str, float | None]]:
    """The lines `metric_wide_current` gives (read as the owner, past row-level security): the
    routes read the same values without grouping the whole table, and must agree with it."""
    with psycopg.connect(URL, autocommit=True) as conn:
        rows = conn.execute(
            f"SELECT steam_id::text, {', '.join(LINE_KEYS)} FROM metric_wide_current "
            "WHERE match_id = %s AND scope = 'match'",
            (match_id,),
        ).fetchall()
    return {r[0]: dict(zip(LINE_KEYS, r[1:], strict=True)) for r in rows}


def test_the_lines_are_those_of_the_wide_view(client: TestClient, match_id: uuid.UUID) -> None:
    view = _wide_view(match_id)
    assert len(view) == 10
    me = as_player(client, ME)
    detail = me.get(f"/matches/{match_id}").json()
    lines = {p["steam_id"]: p["line"] for p in detail["players"]}
    assert {s: {k: line[k] for k in LINE_KEYS} for s, line in lines.items()} == view
    assert all(line["level"] is not None for line in lines.values())
    mine = {k: detail["my_line"][k] for k in LINE_KEYS}
    assert mine == view[str(ME)]
    listed = me.get("/matches").json()["items"][0]["my_line"]
    assert {k: listed[k] for k in LINE_KEYS} == view[str(ME)]
    assert listed["level"] == detail["my_line"]["level"]


def test_a_match_without_lines_and_a_hidden_one(client: TestClient, match_id: uuid.UUID) -> None:
    """A second match the user played, where only player 2 has values (copied from the first),
    and a third the user may not see, with the same values."""
    with psycopg.connect(URL, autocommit=True) as conn:
        added = []
        for day in (18, 20):  # before and after the first match
            row = conn.execute(
                "INSERT INTO match (mode, status, played_at) VALUES ('premier', 'parsing', %s) "
                "RETURNING id",
                (dt.datetime(2026, 10, day, tzinfo=dt.UTC),),
            ).fetchone()
            assert row is not None
            added.append(uuid.UUID(str(row[0])))
            conn.execute(
                "INSERT INTO match_source (match_id, kind, external_id) "
                "VALUES (%s, 'valve_bot', %s)",
                (row[0], str(row[0])),
            )
        quiet, hidden = added
        conn.execute(
            "INSERT INTO match_player (match_id, steam_id, team, name, rounds_on_team) "
            "VALUES (%s, %s, 'A', 'me', 0), (%s, 2, 'A', 'two', 0), (%s, 2, 'A', 'two', 0)",
            (quiet, ME, quiet, hidden),
        )
        for target in (quiet, hidden):
            conn.execute(
                "INSERT INTO metric_value (match_id, steam_id, scope, metric_id, version, "
                "params_hash, value) SELECT %s, steam_id, scope, metric_id, version, "
                "params_hash, value FROM metric_value WHERE match_id = %s AND steam_id = 2",
                (target, match_id),
            )
        refresh_access(conn, quiet)
        refresh_access(conn, hidden)
    try:
        me = as_player(client, ME)
        items = me.get("/matches").json()["items"]
        assert [m["id"] for m in items] == [str(match_id), str(quiet)]
        assert (items[1]["my_team"], items[1]["my_result"], items[1]["my_line"]) == (
            "A",
            None,
            None,
        )
        page = me.get("/matches", params={"limit": 1, "offset": 1}).json()["items"]
        assert [m["id"] for m in page] == [str(quiet)]
        detail = me.get(f"/matches/{quiet}").json()
        assert detail["my_line"] is None
        lines = {p["steam_id"]: p["line"] for p in detail["players"]}
        assert {k: lines["2"][k] for k in LINE_KEYS} == _wide_view(match_id)["2"]
        assert lines[str(ME)] == dict.fromkeys([*LINE_KEYS, "level"])
        assert set(lines) == {"2", str(ME)}
        # The player with a rating comes first in the team.
        assert [p["steam_id"] for p in detail["players"]] == ["2", str(ME)]
        assert me.get(f"/matches/{hidden}").status_code == 404
        assert me.get(f"/matches/{hidden}/players/2").status_code == 404
    finally:
        with psycopg.connect(URL, autocommit=True) as conn:
            conn.execute("DELETE FROM match WHERE id = ANY(%s)", (added,))
