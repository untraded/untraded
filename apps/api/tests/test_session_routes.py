# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The session routes against PostgreSQL (UNTRADED_TEST_DATABASE_URL; skipped otherwise): the
`premier-half` fixture loaded as the worker would, and a session report written as the worker
writes it."""

from __future__ import annotations

import datetime as dt
import os
import uuid
from collections.abc import Iterator
from dataclasses import replace
from pathlib import Path

import psycopg
import pytest
from fastapi.testclient import TestClient
from helpers import add_user, follow
from psycopg.types.json import Jsonb

from untraded import fixtures
from untraded.metrics import REGISTRY
from untraded_api.app import COOKIE, create_app
from untraded_api.sessions import HEADLINES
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
ME, STRANGER = 1, 99
START = dt.datetime(2026, 10, 19, 20, tzinfo=dt.UTC)
COMPARED = (*HEADLINES, "base.kills", "base.deaths", "base.kd_diff", "trade.traded_death_pct")
TOTALS = ("base.kills", "base.deaths", "base.kd_diff", "trade.untraded_deaths")
TOKENS: dict[int, str] = {}
FACEIT_ID = "1-00000000-0000-4000-8000-000000000001"


@pytest.fixture(scope="module")
def session_id() -> uuid.UUID:
    analysis = analyze(fixtures.read(FIXTURE))
    with psycopg.connect(URL, autocommit=True) as conn:
        conn.execute("TRUNCATE match, app_user, player, metric_definition CASCADE")
        row = conn.execute(
            "INSERT INTO match (mode, status, played_at, ended_at) "
            "VALUES ('premier', 'ready', %s, %s) RETURNING id",
            (START, START + dt.timedelta(minutes=40)),
        ).fetchone()
        assert row is not None
        match_id = row[0]
        conn.execute(
            "INSERT INTO match_source (match_id, kind, external_id) VALUES (%s, 'valve_bot', %s)",
            (match_id, str(match_id)),
        )
        load_match(conn, match_id, analysis)
        TOKENS.update({steam_id: add_user(conn, steam_id) for steam_id in (ME, STRANGER)})
        follow(conn, ME)
        refresh_access(conn, match_id)
        found = {}
        for steam_id in (ME, 2):  # player 2 is not a user: their session stays hidden
            session = conn.execute(
                """
                INSERT INTO play_session (steam_id, started_at, ended_at, matches, rounds,
                    reference_from, reference_to, reference_matches, reference_rounds, enough,
                    params)
                VALUES (%s, %s, %s, 1, 5, '2026-09-19', '2026-10-18', 6, 140, true, %s)
                RETURNING id
                """,
                (steam_id, START, START + dt.timedelta(minutes=40), Jsonb({"min_matches": 5})),
            ).fetchone()
            assert session is not None
            conn.execute(
                "INSERT INTO play_session_match (session_id, match_id) VALUES (%s, %s)",
                (session[0], match_id),
            )
            for metric in COMPARED:
                basis = "per_round" if metric in TOTALS else "value"
                conn.execute(
                    "INSERT INTO play_session_metric (session_id, metric_id, version, basis, "
                    "session, reference, delta, reference_p10, reference_p90) "
                    "VALUES (%s, %s, %s, %s, 1.5, 1.0, 0.5, 0.25, 1.75)",
                    (session[0], metric, REGISTRY[metric].version, basis),
                )
            found[steam_id] = session[0]
        workspace = conn.execute(
            "SELECT w.id FROM workspace w JOIN app_user u ON u.id = w.created_by "
            "WHERE u.steam_id = %s",
            (ME,),
        ).fetchone()
        assert workspace is not None
        evidence = [{"match_id": str(match_id), "round": 12, "tick": 64000, "goto_tick": 63680}]
        conn.execute(
            """
            INSERT INTO advice (steam_id, workspace_id, session_from, session_to, rule_id,
                rule_version, priority, message_key, message_args, evidence, session_id, cost,
                events, rounds_touched, rounds_lost)
            VALUES (%s, %s, %s, %s, 'trade.untraded_deaths', '1.0.0', 1,
                'advice.trade.untraded_deaths', %s, %s, %s, 3.5, 4, 4, 3)
            """,
            (
                ME,
                workspace[0],
                START,
                START,
                Jsonb({"events": 4, "actions": ["adjust.trade_distance"]}),
                Jsonb(evidence),
                found[ME],
            ),
        )
        conn.execute(
            """
            INSERT INTO advice (steam_id, workspace_id, session_from, session_to, rule_id,
                rule_version, priority, message_key, message_args, evidence, session_id, cost)
            VALUES (%s, %s, %s, %s, 'util.team_flashes', '1.0.0', 4,
                'advice.util.team_flashes', %s, %s, %s, 1.5)
            """,
            (
                ME,
                workspace[0],
                START,
                START,
                Jsonb({"events": 3, "actions": ["adjust.call_your_flashes"]}),
                Jsonb(evidence),
                found[ME],
            ),
        )
        # The day before: a session that raised a priority on untraded deaths (2.0 per round).
        before = conn.execute(
            """
            INSERT INTO play_session (steam_id, started_at, ended_at, matches, rounds,
                reference_from, reference_to, reference_matches, reference_rounds, enough, params)
            VALUES (%s, %s, %s, 1, 5, '2026-09-18', '2026-10-17', 5, 120, true, '{}')
            RETURNING id
            """,
            (ME, START - dt.timedelta(days=1), START - dt.timedelta(days=1, minutes=-40)),
        ).fetchone()
        assert before is not None
        untraded = REGISTRY["trade.untraded_deaths"]
        conn.execute(
            "INSERT INTO play_session_metric (session_id, metric_id, version, basis, session, "
            "reference, delta) VALUES (%s, %s, %s, 'per_round', 2.0, 1.0, 1.0)",
            (before[0], untraded.id, untraded.version),
        )
        conn.execute(
            """
            INSERT INTO advice (steam_id, workspace_id, session_from, session_to, rule_id,
                rule_version, priority, message_key, message_args, evidence, session_id)
            VALUES (%s, %s, %s, %s, 'trade.untraded_deaths', '1.0.0', 1,
                'advice.trade.untraded_deaths', %s, '[]', %s)
            """,
            (
                ME,
                workspace[0],
                START,
                START,
                Jsonb({"indicator": untraded.id}),
                before[0],
            ),
        )
        # Another finding of that session, not a priority: the next report does not follow it.
        conn.execute(
            """
            INSERT INTO advice (steam_id, workspace_id, session_from, session_to, rule_id,
                rule_version, priority, message_key, message_args, evidence, session_id)
            VALUES (%s, %s, %s, %s, 'trade.isolated_deaths', '1.0.0', 4,
                'advice.trade.isolated_deaths', %s, '[]', %s)
            """,
            (
                ME,
                workspace[0],
                START,
                START,
                Jsonb({"indicator": untraded.id}),
                before[0],
            ),
        )
    return uuid.UUID(str(found[ME]))


SETTINGS = Settings(
    database_url=URL, public_url="http://testserver", web_url="http://web", cookie_secure=False
)


@pytest.fixture
def client(session_id: uuid.UUID) -> Iterator[TestClient]:
    with TestClient(create_app(SETTINGS)) as client:
        yield client


@pytest.fixture
def faceit_client(session_id: uuid.UUID) -> Iterator[TestClient]:
    """An instance that checks FACEIT matches."""
    with TestClient(create_app(replace(SETTINGS, faceit_api_key="key"))) as client:
        yield client


def as_player(client: TestClient, steam_id: int) -> TestClient:
    client.cookies.set(COOKIE, TOKENS[steam_id])
    return client


def test_my_sessions(client: TestClient, session_id: uuid.UUID) -> None:
    body = as_player(client, ME).get("/sessions").json()
    assert body["items"][0]["id"] == str(session_id)  # most recent first
    session = body["items"][0]
    assert (session["matches"], session["wins"], session["losses"], session["ties"]) == (1, 0, 1, 0)
    assert [h["metric_id"] for h in session["headlines"]] == list(HEADLINES)
    assert session["headlines"][0]["delta"] == 0.5
    # What a list of sessions shows of each one: its maps and its first priority.
    [played] = session["maps"]
    assert (played["map"], played["result"]) == ("de_cache", "loss")
    assert played["my_score"] < played["their_score"]
    top = session["top_priority"]
    assert (top["rule_id"], top["cost"], top["rounds_touched"], top["rounds_lost"]) == (
        "trade.untraded_deaths",
        3.5,
        4,
        3,
    )
    assert top["args"]["events"] == 4


def test_a_page_of_sessions_counts_its_own_results(
    client: TestClient, session_id: uuid.UUID
) -> None:
    # The second session, alone on its page: the day before, without a match row.
    body = as_player(client, ME).get("/sessions", params={"limit": 1, "offset": 1}).json()
    [before] = body["items"]
    assert before["id"] != str(session_id)
    assert (before["wins"], before["losses"], before["ties"], before["maps"]) == (0, 0, 0, [])
    assert before["top_priority"]["rule_id"] == "trade.untraded_deaths"
    assert as_player(client, ME).get("/sessions", params={"offset": 2}).json()["items"] == []


def test_the_report_lists_its_matches_as_the_match_list_does(
    client: TestClient, session_id: uuid.UUID
) -> None:
    # The report reads the player's line per match, not through the wide view: same values.
    me = as_player(client, ME)
    report = me.get(f"/sessions/{session_id}").json()
    listed = {m["id"]: m for m in me.get("/matches").json()["items"]}
    assert report["match_list"] == [listed[m["id"]] for m in report["match_list"]]
    line = report["match_list"][0]["my_line"]
    assert line is not None
    assert line["kills"] is not None
    assert line["untraded"] is not None


def test_session_report(client: TestClient, session_id: uuid.UUID) -> None:
    report = as_player(client, ME).get(f"/sessions/{session_id}").json()
    assert report["reference"] == {
        "kind": "self",
        "modes": [],  # computed before they were noted
        "level_low": None,
        "level_high": None,
        "since": "2026-09-19",
        "until": "2026-10-18",
        "matches": 6,
        "rounds": 140,
        "enough": True,
        "min_matches": 5,
        "min_rounds": 0,
        "level_pending": False,
    }
    assert [m["map"] for m in report["match_list"]] == ["de_cache"]
    assert report["modes"] == ["premier"]
    assert report["match_list"][0]["my_result"] == "loss"
    metrics = {m["metric_id"]: m for m in report["metrics"]}
    assert set(metrics) == set(COMPARED)
    assert metrics["base.kills"]["basis"] == "per_round"
    assert metrics["base.adr"]["name"] == REGISTRY["base.adr"].name
    assert metrics["trade.untraded_deaths"]["better"] == "lower"
    # What each rate stands on: the 5 rounds, or the deaths (1.5 per round, so 8).
    assert metrics["base.kast"]["cases"] == 5
    assert metrics["trade.traded_death_pct"]["cases"] == 8
    assert metrics["base.kills"]["cases"] is None
    assert [m for m, c in metrics.items() if c["signed"]] == ["base.kd_diff"]


@pytest.mark.parametrize(
    ("kind", "stored", "modes"),
    [
        ("self", ["faceit"], ["faceit"]),
        ("self", ["faceit", "premier"], ["faceit", "premier"]),
        ("level", ["faceit"], ["faceit"]),
        ("level", None, ["premier"]),  # before the modes were noted, only Premier had levels
        ("none", [], []),
    ],
)
def test_the_reference_names_its_modes(
    client: TestClient,
    session_id: uuid.UUID,
    kind: str,
    stored: list[str] | None,
    modes: list[str],
) -> None:
    change = (
        "UPDATE play_session SET reference_kind = %s, "
        "params = jsonb_strip_nulls("
        "jsonb_build_object('min_matches', 5, 'reference_modes', %s::jsonb)) "
        "WHERE id = %s"
    )
    with psycopg.connect(URL, autocommit=True) as conn:
        value = None if stored is None else Jsonb(stored)
        conn.execute(change, (kind, value, session_id))
        try:
            report = as_player(client, ME).get(f"/sessions/{session_id}").json()
        finally:
            conn.execute(change, ("self", None, session_id))
    assert (report["reference"]["kind"], report["reference"]["modes"]) == (kind, modes)


def test_a_first_faceit_report_says_that_its_level_may_come(
    client: TestClient, faceit_client: TestClient, session_id: uuid.UUID
) -> None:
    """Without a reference: pending while FACEIT has not confirmed the match, or just did and the
    report is about to be computed again; never once refused, too old, computed again, or with
    nobody published at the player's level."""

    def pending(of: TestClient = faceit_client) -> bool:
        report = as_player(of, ME).get(f"/sessions/{session_id}").json()
        found: bool = report["reference"]["level_pending"]
        return found

    with psycopg.connect(URL, autocommit=True) as conn:
        row = conn.execute(
            "SELECT match_id FROM play_session_match WHERE session_id = %s", (session_id,)
        ).fetchone()
        assert row is not None
        match_id = row[0]
        band = REGISTRY["base.adr"]

        def check(verified: bool, age: str = "0 min") -> None:
            conn.execute("DELETE FROM faceit_match_check WHERE match_id = %s", (match_id,))
            conn.execute(
                "INSERT INTO faceit_match_check (match_id, faceit_id, verified, reason, "
                "checked_at) VALUES (%s, %s, %s, %s, now() - %s::interval)",
                (match_id, FACEIT_ID, verified, None if verified else "score", age),
            )

        def level(low: int, age: str = "30 min") -> None:
            conn.execute("DELETE FROM level_reference WHERE mode = 'faceit'")
            conn.execute(
                "INSERT INTO level_reference (mode, band_low, band_high, used_low, used_high, "
                "metric_id, version, basis, value, player_matches, players, rounds, computed_at) "
                "VALUES ('faceit', %(low)s, %(low)s + 250, %(low)s, %(low)s + 250, 'base.adr', "
                "%(version)s, 'value', 80, 400, 200, 8000, now() - %(age)s::interval)",
                {"low": low, "version": band.version, "age": age},
            )

        kept = conn.execute(
            "SELECT reference_kind, enough FROM play_session WHERE id = %s", (session_id,)
        ).fetchone()
        assert kept is not None
        try:
            conn.execute("UPDATE match SET mode = 'faceit' WHERE id = %s", (match_id,))
            assert not pending()  # it has a reference
            conn.execute(
                "UPDATE play_session SET reference_kind = 'none', enough = false WHERE id = %s",
                (session_id,),
            )
            assert not pending()  # no level is published at all
            level(2000)
            assert not pending()  # they do not consent to the analysis: nothing is computed again
            agree = (
                "INSERT INTO consent (user_id, text_version, analysis, research_corpus, "
                "recorded_by) SELECT id, %s, true, false, 'test' FROM app_user "
                "WHERE steam_id = %s"
            )
            conn.execute(agree, ("2", ME))
            assert not pending()  # to a text that says nothing of FACEIT: it is not asked
            conn.execute(agree, ("3", ME))
            assert pending()
            assert not pending(client)  # an instance without a FACEIT key checks nothing
            conn.execute("UPDATE match SET mode = 'premier' WHERE id = %s", (match_id,))
            assert not pending()  # a Premier rating is in the demo: nothing to wait for
            conn.execute("UPDATE match SET mode = 'faceit' WHERE id = %s", (match_id,))
            conn.execute(
                "UPDATE match SET created_at = now() - interval '2 hours' WHERE id = %s",
                (match_id,),
            )
            assert not pending()  # nobody answered for long
            check(verified=False)
            assert not pending()
            check(verified=True)
            assert not pending()  # confirmed, but the player's ELO is not known
            conn.execute(
                "INSERT INTO faceit_elo (steam_id, elo) VALUES (%s, 2100)",
                (ME,),
            )
            computed = "UPDATE play_session SET computed_at = now() - %s::interval WHERE id = %s"
            conn.execute(computed, ("10 min", session_id))
            assert pending()  # confirmed: the report is being computed again
            conn.execute(computed, ("0 min", session_id))
            check(verified=True, age="5 min")
            assert not pending()  # it was, and still has no reference
            conn.execute(computed, ("3 hours", session_id))
            level(2000, age="3 hours")
            check(verified=True, age="2 hours")
            assert not pending()
            check(verified=True, age="5 min")
            level(2000, age="0 min")
            assert not pending()  # their level was published after the check: nothing is queued
            level(3000)
            assert not pending()  # nobody to compare them with at their level
            conn.execute("DELETE FROM faceit_match_check WHERE match_id = %s", (match_id,))
            conn.execute("UPDATE match SET created_at = now() WHERE id = %s", (match_id,))
            assert not pending()  # known before FACEIT is even asked
            level(2000)
            assert pending()
        finally:
            conn.execute("DELETE FROM faceit_match_check WHERE match_id = %s", (match_id,))
            conn.execute("DELETE FROM level_reference WHERE mode = 'faceit'")
            conn.execute("DELETE FROM faceit_elo WHERE steam_id = %s", (ME,))
            conn.execute("DELETE FROM consent")
            conn.execute(
                "UPDATE match SET mode = 'premier', created_at = now() WHERE id = %s", (match_id,)
            )
            conn.execute(
                "UPDATE play_session SET reference_kind = %s, enough = %s, computed_at = now() "
                "WHERE id = %s",
                (*kept, session_id),
            )


def test_a_session_gives_the_modes_of_its_matches(
    client: TestClient, session_id: uuid.UUID
) -> None:
    """The most played first, in the list as in the report."""
    with psycopg.connect(URL, autocommit=True) as conn:
        added = [
            row[0]
            for minutes in (45, 90)
            for row in conn.execute(
                "INSERT INTO match (mode, status, played_at) VALUES ('faceit', 'ready', %s) "
                "RETURNING id",
                (START + dt.timedelta(minutes=minutes),),
            )
        ]
        for match_id in added:
            conn.execute(
                "INSERT INTO match_source (match_id, kind, external_id) "
                "VALUES (%s, 'valve_bot', %s)",
                (match_id, str(match_id)),
            )
            conn.execute(
                "INSERT INTO match_player (match_id, steam_id, team, name, rounds_on_team) "
                "VALUES (%s, %s, 'A', 'me', 20)",
                (match_id, ME),
            )
            refresh_access(conn, match_id)
            conn.execute(
                "INSERT INTO play_session_match (session_id, match_id) VALUES (%s, %s)",
                (session_id, match_id),
            )
        try:
            me = as_player(client, ME)
            report = me.get(f"/sessions/{session_id}").json()
            listed = me.get("/sessions").json()["items"][0]
        finally:
            conn.execute("DELETE FROM match WHERE id = ANY(%s)", (added,))
    assert report["modes"] == listed["modes"] == ["faceit", "premier"]


def test_a_stranger_sees_no_session(client: TestClient, session_id: uuid.UUID) -> None:
    stranger = as_player(client, STRANGER)
    assert stranger.get("/sessions").json()["items"] == []
    assert stranger.get(f"/sessions/{session_id}").status_code == 404


def test_anonymous_and_unknown(client: TestClient) -> None:
    assert client.get("/sessions").status_code == 401
    me = as_player(client, ME)
    assert me.get(f"/sessions/{uuid.uuid4()}").status_code == 404
    assert me.get("/sessions", params={"limit": 101}).status_code == 422


def test_the_report_carries_its_priorities(client: TestClient, session_id: uuid.UUID) -> None:
    me = as_player(client, ME)
    (advice,) = me.get(f"/sessions/{session_id}").json()["advice"]
    assert (advice["rule_id"], advice["priority"], advice["my_vote"]) == (
        "trade.untraded_deaths",
        1,
        None,
    )
    assert advice["evidence"][0]["goto_tick"] == 63680
    assert advice["args"]["actions"] == ["adjust.trade_distance"]

    url = f"/advice/{advice['id']}/feedback"
    assert me.post(url, json={"vote": 1}).status_code == 204
    assert me.get(f"/sessions/{session_id}").json()["advice"][0]["my_vote"] == 1
    assert me.post(url, json={"vote": -1}).status_code == 204
    assert me.get(f"/sessions/{session_id}").json()["advice"][0]["my_vote"] == -1
    assert me.post(url, json={"vote": 0}).status_code == 204
    assert me.get(f"/sessions/{session_id}").json()["advice"][0]["my_vote"] is None
    assert me.post(url, json={"vote": 2}).status_code == 422

    stranger = as_player(client, STRANGER)
    assert stranger.post(url, json={"vote": 1}).status_code == 404
    client.cookies.clear()
    assert client.post(url, json={"vote": 1}).status_code == 401


def test_the_report_carries_the_other_findings_apart(
    client: TestClient, session_id: uuid.UUID
) -> None:
    me = as_player(client, ME)
    report = me.get(f"/sessions/{session_id}").json()
    assert [a["rule_id"] for a in report["advice"]] == ["trade.untraded_deaths"]
    (other,) = report["other_findings"]
    assert (other["rule_id"], other["priority"], other["cost"]) == ("util.team_flashes", 4, 1.5)
    assert other["evidence"][0]["goto_tick"] == 63680
    assert other["args"]["actions"] == ["adjust.call_your_flashes"]
    assert report["top_priority"]["rule_id"] == "trade.untraded_deaths"

    # The vote works as on a priority.
    url = f"/advice/{other['id']}/feedback"
    assert me.post(url, json={"vote": 1}).status_code == 204
    assert me.get(f"/sessions/{session_id}").json()["other_findings"][0]["my_vote"] == 1
    assert as_player(client, STRANGER).post(url, json={"vote": 1}).status_code == 404


def test_the_previous_priorities_are_followed(client: TestClient, session_id: uuid.UUID) -> None:
    (follow,) = as_player(client, ME).get(f"/sessions/{session_id}").json()["follow_up"]
    assert follow["rule_id"] == "trade.untraded_deaths"
    assert (follow["indicator"], follow["better"], follow["basis"]) == (
        "trade.untraded_deaths",
        "lower",
        "per_round",
    )
    assert (follow["then"], follow["now"], follow["reference"]) == (2.0, 1.5, 1.0)
    assert [p["value"] for p in follow["history"]] == [2.0, 1.5]  # oldest first
    assert follow["history"][-1]["session_id"] == str(session_id)


def test_the_report_gives_the_spread_of_the_reference(
    client: TestClient, session_id: uuid.UUID
) -> None:
    report = as_player(client, ME).get(f"/sessions/{session_id}").json()
    for metric in report["metrics"]:
        assert (metric["reference_p10"], metric["reference_p90"]) == (0.25, 1.75)
    # The list of sessions shows it on its headlines too.
    [session] = as_player(client, ME).get("/sessions").json()["items"][:1]
    assert [(h["reference_p10"], h["reference_p90"]) for h in session["headlines"]] == [
        (0.25, 1.75)
    ] * len(HEADLINES)


def test_no_spread_without_a_reference_or_a_stored_spread(
    client: TestClient, session_id: uuid.UUID
) -> None:
    with psycopg.connect(URL, autocommit=True) as conn:
        conn.execute(
            "UPDATE play_session_metric SET reference = NULL, delta = NULL "
            "WHERE session_id = %s AND metric_id = 'base.adr'",
            (session_id,),
        )
        conn.execute(
            "UPDATE play_session_metric SET reference_p10 = NULL, reference_p90 = NULL "
            "WHERE session_id = %s AND metric_id = 'base.kast'",
            (session_id,),
        )
        try:
            metrics = {
                m["metric_id"]: m
                for m in as_player(client, ME).get(f"/sessions/{session_id}").json()["metrics"]
            }
        finally:
            conn.execute(
                "UPDATE play_session_metric SET reference = 1.0, delta = 0.5, "
                "reference_p10 = 0.25, reference_p90 = 1.75 WHERE session_id = %s "
                "AND metric_id IN ('base.adr', 'base.kast')",
                (session_id,),
            )
    # A band is never shown around a reference that is not shown, nor when it was not stored.
    assert (metrics["base.adr"]["reference"], metrics["base.adr"]["reference_p10"]) == (None, None)
    assert metrics["base.adr"]["reference_p90"] is None
    assert metrics["base.kast"]["reference"] == 1.0
    assert (metrics["base.kast"]["reference_p10"], metrics["base.kast"]["reference_p90"]) == (
        None,
        None,
    )
