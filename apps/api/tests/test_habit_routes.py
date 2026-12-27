# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The habit routes against PostgreSQL (UNTRADED_TEST_DATABASE_URL; skipped otherwise): ten
Premier matches of a player who dies untraded far more than their band, always in the same zone,
and ten FACEIT matches, confirmed by FACEIT's statistics, of another who does the same."""

from __future__ import annotations

import datetime as dt
import json
import os
import uuid
from collections.abc import Iterator

import psycopg
import pytest
from fastapi.testclient import TestClient
from helpers import add_user, agree, follow
from psycopg.types.json import Jsonb

from untraded_api import habits
from untraded_api.app import COOKIE, create_app
from untraded_api.db import Database
from untraded_api.settings import Settings
from untraded_worker.load import refresh_access

URL = os.environ.get("UNTRADED_TEST_DATABASE_URL", "").replace(
    "postgresql+psycopg://", "postgresql://", 1
)
pytestmark = [
    pytest.mark.db,
    pytest.mark.skipif(not URL, reason="UNTRADED_TEST_DATABASE_URL is not set"),
]
ME, MATE, STRANGER, DEMO, FAN = 1, 2, 99, 77, 3
TRADED, DEATHS = "trade.traded_death_pct", "base.deaths"
TOKENS: dict[int, str] = {}


@pytest.fixture(scope="module")
def session_id() -> uuid.UUID:
    now = dt.datetime.now(dt.UTC)
    with psycopg.connect(URL, autocommit=True) as conn:
        conn.execute("TRUNCATE match, app_user, player, metric_definition CASCADE")
        for metric, unit in ((TRADED, "pct"), (DEATHS, "count")):
            conn.execute(
                "INSERT INTO metric_definition (metric_id, version, name, unit, kind, params, doc) "
                "VALUES (%s, '1.0.0', %s, %s, 'value', '{}', '')",
                (metric, metric, unit),
            )
            conn.execute("INSERT INTO metric_current VALUES (%s, '1.0.0')", (metric,))
        for steam in (ME, MATE, STRANGER, DEMO, FAN):
            conn.execute("INSERT INTO player (steam_id, last_name) VALUES (%s, 'p')", (steam,))
        for i in range(10):
            played = now - dt.timedelta(days=i + 1)
            match = conn.execute(
                "INSERT INTO match (mode, status, played_at, map) "
                "VALUES ('premier', 'ready', %s, 'de_mirage') RETURNING id",
                (played,),
            ).fetchone()
            assert match is not None
            conn.execute(
                "INSERT INTO match_source (match_id, kind, external_id) "
                "VALUES (%s, 'valve_bot', %s)",
                (match[0], str(match[0])),
            )
            for steam in (ME, MATE):
                conn.execute(
                    "INSERT INTO match_player (match_id, steam_id, team, name, rounds_on_team, "
                    "rank) VALUES (%s, %s, 'A', 'p', 24, 21000)",
                    (match[0], steam),
                )
            for metric, value in ((TRADED, 30.0), (DEATHS, 15.0)):
                conn.execute(
                    "INSERT INTO metric_value (match_id, steam_id, scope, metric_id, version, "
                    "params_hash, value) VALUES (%s, %s, 'match', %s, '1.0.0', 'default', %s)",
                    (match[0], ME, metric, value),
                )
            for r in range(1, 5):
                for steam, dead in ((ME, True), (MATE, False)):
                    conn.execute(
                        """
                        INSERT INTO round_player (match_id, round, steam_id, team, side, kills,
                            deaths, assists, flash_assists, damage, survived, death_tick,
                            opening_kill, opening_death, setup_place, team_won)
                        VALUES (%s, %s, %s, 'A', 'T', 0, %s, 0, 0, 0, %s, %s, false, false,
                                'Palace', false)
                        """,
                        (match[0], r, steam, int(dead), not dead, 100 * r if dead else None),
                    )
                conn.execute(
                    """
                    INSERT INTO kill (match_id, tick, round, seq, attacker, victim, victim_bot,
                        flash_assist, weapon, headshot, wallbang, through_smoke, attacker_blind,
                        is_team_kill, is_suicide, victim_place)
                    VALUES (%s, %s, %s, 0, 5, %s, false, false, 'ak47', false, false, false,
                            false, false, false, 'Palace')
                    """,
                    (match[0], 100 * r, r, ME),
                )
        for band in (17_500, 20_000):
            conn.execute(
                """
                INSERT INTO level_reference (mode, band_low, band_high, used_low, used_high,
                    metric_id, version, basis, value, p10, p90, mean, within_var, between_var,
                    variance_players, player_matches, players, rounds)
                VALUES ('premier', %s, %s, %s, %s, %s, '1.0.0', 'value', 60, 44, 76, 60, 100, 25,
                        80, 400, 275, 9000)
                """,
                (band, band + 2500, band, band + 2500, TRADED),
            )
        for i in range(10):
            played = now - dt.timedelta(days=i + 1)
            match = conn.execute(
                "INSERT INTO match (mode, status, played_at, map) "
                "VALUES ('faceit', 'ready', %s, 'de_mirage') RETURNING id",
                (played,),
            ).fetchone()
            assert match is not None
            conn.execute(
                "INSERT INTO match_source (match_id, kind, external_id) VALUES (%s, 'upload', %s)",
                (match[0], str(match[0])),
            )
            # The first one disagrees with FACEIT's statistics: it is the player's, but
            # compared with no level.
            conn.execute(
                "INSERT INTO faceit_match_check (match_id, faceit_id, verified, reason) "
                "VALUES (%s, '1-00000000-0000-0000-0000-000000000001', %s, %s)",
                (match[0], i > 0, None if i > 0 else "kills"),
            )
            conn.execute(
                "INSERT INTO match_player (match_id, steam_id, team, name, rounds_on_team, "
                "faceit_elo, faceit_elo_at) VALUES (%s, %s, 'A', 'p', 24, 2300, %s)",
                (match[0], FAN, played),
            )
            for metric, value in ((TRADED, 30.0), (DEATHS, 15.0)):
                conn.execute(
                    "INSERT INTO metric_value (match_id, steam_id, scope, metric_id, version, "
                    "params_hash, value) VALUES (%s, %s, 'match', %s, '1.0.0', 'default', %s)",
                    (match[0], FAN, metric, value),
                )
        for band in (2_250, 2_500):
            conn.execute(
                """
                INSERT INTO level_reference (mode, band_low, band_high, used_low, used_high,
                    metric_id, version, basis, value, p10, p90, mean, within_var, between_var,
                    variance_players, player_matches, players, rounds)
                VALUES ('faceit', %s, %s, %s, %s, %s, '1.0.0', 'value', 60, 44, 76, 60, 100, 25,
                        80, 400, 120, 9000)
                """,
                (band, band + 250, band, band + 250, TRADED),
            )
        TOKENS.update({s: add_user(conn, s) for s in (ME, STRANGER, DEMO, FAN)})
        follow(conn, ME)
        # FAN sent their FACEIT matches themselves.
        conn.execute(
            """
            WITH sent AS (
                INSERT INTO ingest_source (user_id, kind)
                SELECT id, 'upload' FROM app_user WHERE steam_id = %s RETURNING id
            )
            UPDATE match_source SET source_id = (SELECT id FROM sent)
            WHERE match_id IN (SELECT id FROM match WHERE mode = 'faceit')
            """,
            (FAN,),
        )
        # A match ME's team sent for itself, the most recent, at another rank: ME sees it, but it
        # is the team's alone, so it counts neither in the habits nor for the band.
        user = conn.execute("SELECT id FROM app_user WHERE steam_id = %s", (ME,)).fetchone()
        assert user is not None
        team = conn.execute(
            "INSERT INTO workspace (kind, name, slug, created_by) "
            "VALUES ('team', 't', 'team-habits', %s) RETURNING id",
            (user[0],),
        ).fetchone()
        assert team is not None
        role = conn.execute(
            "INSERT INTO workspace_role (workspace_id, name, permissions) "
            "VALUES (%s, 'owner', ARRAY['*']) RETURNING id",
            (team[0],),
        ).fetchone()
        assert role is not None
        conn.execute(
            "INSERT INTO membership (workspace_id, user_id, role_id) VALUES (%s, %s, %s)",
            (team[0], user[0], role[0]),
        )
        agree(conn, team[0], ME)
        source = conn.execute(
            "INSERT INTO ingest_source (workspace_id, kind) VALUES (%s, 'upload') RETURNING id",
            (team[0],),
        ).fetchone()
        assert source is not None
        sent = conn.execute(
            "INSERT INTO match (mode, status, played_at, map) "
            "VALUES ('premier', 'ready', %s, 'de_mirage') RETURNING id",
            (now - dt.timedelta(hours=1),),
        ).fetchone()
        assert sent is not None
        conn.execute(
            "INSERT INTO match_source (match_id, kind, external_id, source_id) "
            "VALUES (%s, 'upload', %s, %s)",
            (sent[0], str(sent[0]), source[0]),
        )
        conn.execute(
            "INSERT INTO match_player (match_id, steam_id, team, name, rounds_on_team, rank) "
            "VALUES (%s, %s, 'A', 'p', 24, 5000)",
            (sent[0], ME),
        )
        for (match_id,) in conn.execute("SELECT id FROM match").fetchall():
            refresh_access(conn, match_id)
        assert conn.execute(
            "SELECT reason FROM workspace_match WHERE match_id = %s", (sent[0],)
        ).fetchall() == [("team",)]
        with conn.transaction():
            conn.execute("SET LOCAL ROLE untraded_api")
            conn.execute("SELECT set_config('app.user_id', %s, true)", (str(user[0]),))
            assert conn.execute(
                "SELECT count(*) FROM match WHERE id = %s", (sent[0],)
            ).fetchone() == (1,)  # ME sees it: what leaves it out is that it is the team's
        session = conn.execute(
            """
            INSERT INTO play_session (steam_id, started_at, ended_at, matches, rounds,
                reference_from, reference_to, reference_matches, reference_rounds, enough, params)
            VALUES (%s, %s, %s, 1, 24, %s, %s, 6, 140, true, %s) RETURNING id
            """,
            (ME, now, now, now.date(), now.date(), Jsonb({"min_matches": 5})),
        ).fetchone()
        assert session is not None
    return uuid.UUID(str(session[0]))


def make_client(faceit_api_key: str | None) -> TestClient:
    settings = Settings(
        database_url=URL,
        public_url="http://testserver",
        web_url="http://web",
        cookie_secure=False,
        demo_steam_id=DEMO,
        faceit_api_key=faceit_api_key,
    )
    return TestClient(create_app(settings))


@pytest.fixture
def client(session_id: uuid.UUID) -> Iterator[TestClient]:
    with make_client("a-key") as client:  # never used to call FACEIT: the API does not
        yield client


def as_player(client: TestClient, steam_id: int) -> TestClient:
    client.cookies.set(COOKIE, TOKENS[steam_id])
    return client


def test_my_habits(client: TestClient) -> None:
    body = as_player(client, ME).get("/me/habits").json()
    assert (body["window_days"], body["matches"], body["compared_matches"]) == (30, 10, 10)
    assert body["min_matches"] == 8
    assert (body["mode"], body["modes"]) == ("premier", {"premier": 10, "faceit": 0})
    assert body["faceit_available"] is True
    assert body["band"] == {
        "low": 20_000,
        "high": 22_500,
        "unit": "rating",
        "source": "premier",
        "used_low": 20_000,
        "used_high": 22_500,
        "players": 275,
    }
    assert body["reference"] == "level"
    ids = [h["id"] for h in body["habits"]]
    assert ids == [TRADED, "pos.recurring_death_spot:de_mirage:t:Palace"]
    traded = body["habits"][0]
    assert traded["value"] == pytest.approx(0.30)
    assert traded["median"] == pytest.approx(0.60)
    assert traded["percentile"] == 0
    assert traded["percentile_reason"] is None
    assert traded["cases"] == 150
    assert traded["cost"] == pytest.approx(45.0)
    assert len(traded["evidence"]) == 6  # untraded deaths, most recent first
    spot = body["habits"][1]
    assert (spot["map"], spot["side"], spot["zone"], spot["value"]) == (
        "de_mirage",
        "T",
        "Palace",
        1.0,
    )
    assert spot["percentile"] is None
    # Metrics without a reference are listed with the reason.
    assert {"id": "duel.isolated_death_pct", "reason": "no_reference"} in body["not_enough"]


def test_the_band_above_is_capped_at_the_highest_published(client: TestClient) -> None:
    body = as_player(client, ME).get("/me/habits?reference=above").json()
    assert body["reference"] == "above"
    assert (body["band"]["low"], body["band"]["used_low"]) == (20_000, 20_000)
    assert body["reference_fallback"] is True  # nothing published above 20,000
    assert as_player(client, ME).get("/me/habits").json()["reference_fallback"] is False
    assert as_player(client, ME).get("/me/habits?reference=other").status_code == 422


def test_a_stranger_has_no_habits_of_mine(client: TestClient) -> None:
    body = as_player(client, STRANGER).get("/me/habits").json()
    assert (body["matches"], body["habits"], body["band"]["low"]) == (0, [], None)


def test_the_settings(client: TestClient) -> None:
    me = as_player(client, ME)
    assert me.put("/me/settings/habits", json={"reference": "level", "band": 15_000}).json() == {
        "detail": "band_invalid"
    }
    assert (
        me.put("/me/settings/habits", json={"reference": "level", "band": 1234}).status_code == 422
    )
    assert (
        me.put("/me/settings/habits", json={"reference": "above", "band": 17_500}).status_code
        == 204
    )
    body = me.get("/me/habits").json()
    assert (body["reference"], body["band"]["low"], body["band"]["source"]) == (
        "above",
        17_500,
        "manual",
    )
    assert body["band"]["used_low"] == 20_000  # the band above 17,500
    assert body["reference_fallback"] is False
    assert (
        me.put("/me/settings/habits", json={"reference": "level", "band": None}).status_code == 204
    )
    assert me.get("/me/habits").json()["band"]["source"] == "premier"


def test_the_report_recalls_the_costliest_habit(client: TestClient, session_id: uuid.UUID) -> None:
    report = as_player(client, ME).get(f"/sessions/{session_id}").json()
    assert report["top_habit"]["id"] == TRADED


def test_anonymous_and_demo(client: TestClient) -> None:
    client.cookies.clear()
    assert client.get("/me/habits").status_code == 401
    assert (
        client.put("/me/settings/habits", json={"reference": "level", "band": None}).status_code
        == 401
    )
    demo = as_player(client, DEMO)
    assert demo.get("/me/habits").status_code == 200
    assert (
        demo.put("/me/settings/habits", json={"reference": "level", "band": None}).status_code
        == 403
    )


def test_the_report_holds_anonymous_aggregates_only(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(habits, "FIRST_REAL_STEAM_ID", 0)  # the test players have small ids
    db = Database(URL, max_size=1)
    db.open()
    try:
        found = habits.report(db)
    finally:
        db.close()
    assert found["users"] == 4
    assert found["bands_published"] == {"faceit": 2, "premier": 2}
    assert found["faceit_checks"] == {"kills": 1, "verified": 9, "unchecked": 0}
    premier, faceit = found["by_mode"]["premier"], found["by_mode"]["faceit"]
    assert premier["players_measured"] == faceit["players_measured"] == 2  # ME and FAN
    assert premier["errors"] == faceit["errors"] == 0
    assert premier["habits_per_player"] == {"0": 1, "2": 1}
    assert premier["fired"][TRADED] == 1
    assert premier["fired"]["pos.recurring_death_spot"] == 1
    assert premier["compared_matches"] == {"0": 1, "8+": 1}
    assert faceit["fired"][TRADED] == 1  # FAN's, by their ELO
    assert faceit["band_source"] == {"faceit": 1, "none": 1}
    assert "duel.isolated_death_pct" in premier["never_fired"]
    assert premier["not_enough"]["no_reference"]["duel.isolated_death_pct"] == 1  # ME
    assert premier["not_enough"]["no_band"][TRADED] == 1  # FAN, without a Premier rating
    text = json.dumps(found)
    with psycopg.connect(URL) as conn:
        users = conn.execute("SELECT id FROM app_user").fetchall()
    assert all(str(user_id) not in text for (user_id,) in users)
    assert "2300" not in text  # no ELO


def test_faceit_habits_by_elo(client: TestClient) -> None:
    fan = as_player(client, FAN)
    body = fan.get("/me/habits").json()
    # Nine verified FACEIT matches against none from Valve: FACEIT is compared.
    assert (body["mode"], body["modes"]) == ("faceit", {"premier": 0, "faceit": 9})
    assert (body["matches"], body["compared_matches"]) == (10, 9)
    # No ELO read from FACEIT for them: that of their latest verified match.
    assert body["band"] == {
        "low": 2_250,
        "high": 2_500,
        "unit": "elo",
        "source": "faceit",
        "used_low": 2_250,
        "used_high": 2_500,
        "players": 120,
    }
    traded = next(h for h in body["habits"] if h["id"] == TRADED)
    assert traded["cases"] == 135  # nine matches of 15 deaths: the one that disagrees is out
    above = fan.get("/me/habits?reference=above").json()
    assert (above["band"]["used_low"], above["reference_fallback"]) == (2_500, False)
    # Their ELO now, read by the worker, comes first.
    with psycopg.connect(URL, autocommit=True) as conn:
        conn.execute("INSERT INTO faceit_elo (steam_id, elo) VALUES (%s, 2_600)", (FAN,))
        try:
            assert fan.get("/me/habits").json()["band"]["low"] == 2_500
            conn.execute("UPDATE faceit_elo SET read_at = now() - interval '8 days'")
            assert fan.get("/me/habits").json()["band"]["low"] == 2_250  # too old
        finally:
            conn.execute("DELETE FROM faceit_elo")
    # Premier asked for: they have no rating, nothing compared.
    premier = fan.get("/me/habits?mode=premier").json()
    assert (premier["mode"], premier["compared_matches"], premier["band"]["low"]) == (
        "premier",
        0,
        None,
    )
    assert {"id": TRADED, "reason": "no_band"} in premier["not_enough"]


def test_without_a_faceit_key_faceit_is_not_compared(session_id: uuid.UUID) -> None:
    with make_client(None) as client:
        # FACEIT references published (the worker has the key): compared as usual.
        body = as_player(client, FAN).get("/me/habits").json()
        assert (body["band"]["low"], body["faceit_available"]) == (2_250, True)
        with psycopg.connect(URL) as conn:  # rolled back on leaving
            saved = conn.execute(
                "DELETE FROM level_reference WHERE mode = 'faceit' RETURNING *"
            ).fetchall()
            conn.commit()
            try:
                body = as_player(client, FAN).get("/me/habits").json()
                assert (body["mode"], body["band"]["low"], body["band"]["unit"]) == (
                    "faceit",
                    None,
                    "elo",
                )
                assert {"id": TRADED, "reason": "faceit_unavailable"} in body["not_enough"]
                # Its verified matches count for no comparison: FACEIT is played, not compared.
                assert (body["faceit_available"], body["modes"]["faceit"]) == (False, 0)
                assert body["compared_matches"] == 0
                assert not [h for h in body["habits"] if h["family"] != "positions"]
                # Premier players are not affected.
                assert as_player(client, ME).get("/me/habits").json()["mode"] == "premier"
            finally:
                columns = len(saved[0])
                conn.cursor().executemany(
                    "INSERT INTO level_reference VALUES (" + ", ".join(["%s"] * columns) + ")",
                    saved,
                )
                conn.commit()


def test_the_faceit_settings(client: TestClient) -> None:
    fan = as_player(client, FAN)
    assert fan.get("/me/habits").json()["settings"] == {
        "reference": "level",
        "mode": "auto",
        "band": None,
        "faceit_band": None,
    }
    put = fan.put
    for wrong in (2_300, 2_000, -250):  # not a multiple of 250, or not published
        answer = put("/me/settings/habits", json={"reference": "level", "faceit_band": wrong})
        assert (answer.status_code, answer.json()) == (422, {"detail": "faceit_band_invalid"})
    assert (
        put(
            "/me/settings/habits",
            json={"reference": "level", "mode": "faceit", "faceit_band": 2_500},
        ).status_code
        == 204
    )
    body = fan.get("/me/habits").json()
    assert (body["band"]["low"], body["band"]["source"]) == (2_500, "manual")
    assert body["settings"] == {
        "reference": "level",
        "mode": "faceit",
        "band": None,
        "faceit_band": 2_500,
    }
    # What the settings page sent before FACEIT keeps the mode and the FACEIT band.
    assert put("/me/settings/habits", json={"reference": "above", "band": None}).status_code == 204
    assert fan.get("/me/habits").json()["settings"]["mode"] == "faceit"
    assert fan.get("/me/habits").json()["settings"]["faceit_band"] == 2_500
    # A band that is no longer published, sent back unchanged with another mode, passes; absent,
    # it is kept.
    with psycopg.connect(URL, autocommit=True) as conn:
        conn.execute("UPDATE habits_setting SET faceit_band = 5_000")
    assert (
        put(
            "/me/settings/habits",
            json={"reference": "level", "mode": "faceit", "faceit_band": 5_000, "band": None},
        ).status_code
        == 204
    )
    assert put("/me/settings/habits", json={"reference": "level"}).status_code == 204
    assert fan.get("/me/habits").json()["settings"]["faceit_band"] == 5_000
    put("/me/settings/habits", json={"reference": "level", "faceit_band": 2_500})
    # Premier forced: the Premier band, none for them.
    put("/me/settings/habits", json={"reference": "level", "mode": "premier"})
    assert fan.get("/me/habits").json()["mode"] == "premier"
    assert (
        put(
            "/me/settings/habits",
            json={"reference": "level", "mode": "auto", "faceit_band": None},
        ).status_code
        == 204
    )
    body = fan.get("/me/habits").json()
    assert (body["mode"], body["band"]["source"]) == ("faceit", "faceit")
    assert put("/me/settings/habits", json={"reference": "level", "mode": "x"}).status_code == 422
