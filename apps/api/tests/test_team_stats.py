# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A team's tactical numbers against PostgreSQL (UNTRADED_TEST_DATABASE_URL; skipped otherwise),
read through the API as the API role (row-level security, no BYPASSRLS). The matches and the
team's access are those of the team's matches tests; the team metrics are written as the worker
writes them, per side of a match."""

from __future__ import annotations

import json
import uuid
from pathlib import Path
from typing import Any

import psycopg
import pytest
import test_team_matches as matches
from test_team_matches import STRANGERS, VIEWER, add_match, roster_since, setup_team
from test_team_routes import MEMBER, NEWCOMER, OTHER, OWNER, URL, People

from untraded_worker.erase import erase_player
from untraded_worker.load import refresh_access
from untraded_worker.store import LocalStore

# The teams' fixtures: a clean database, the API, and signed-in people.
client, db, people = matches.client, matches.db, matches.people

pytestmark = [
    pytest.mark.db,
    pytest.mark.skipif(not URL, reason="UNTRADED_TEST_DATABASE_URL is not set"),
]
ROSTER = [OWNER, MEMBER, NEWCOMER]
METRICS = (
    "team.buy",
    "team.post_plant",
    "team.retake",
    "team.site_t",
    "team.take_t",
    "team.trades",
)


def register(db: psycopg.Connection[Any]) -> None:
    for metric in METRICS:
        params = {"trade.window_s": 5.0} if metric == "team.trades" else {}
        db.execute(
            "INSERT INTO metric_definition (metric_id, version, name, unit, kind, params, doc) "
            "VALUES (%s, '1.0.0', %s, 'table', 'team', %s, '') ON CONFLICT DO NOTHING",
            (metric, metric, json.dumps(params)),
        )
        db.execute(
            "INSERT INTO metric_current (metric_id, version) VALUES (%s, '1.0.0') "
            "ON CONFLICT DO NOTHING",
            (metric,),
        )


def put(
    db: psycopg.Connection[Any],
    match: str,
    team: str,
    rows: list[tuple[str, str | int, str | int, int, int]],
) -> None:
    """Team rows of one side: (metric, key, sub_key, cases, hits)."""
    for metric, key, sub_key, cases, hits in rows:
        db.execute(
            "INSERT INTO team_metric_value (match_id, team, metric_id, version, params_hash, key, "
            "sub_key, cases, hits) VALUES (%s, %s, %s, '1.0.0', 'default', %s, %s, %s, %s)",
            (match, team, metric, str(key), str(sub_key), cases, hits),
        )


def name(steam_id: int) -> str:
    return f"n{steam_id % 1000}"


def stats(people: People, query: str = "", who: int = MEMBER) -> dict[str, Any]:
    response = people.call(who, "GET", f"/teams/team-one/stats{query}")
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def two_matches(people: People) -> tuple[str, str]:
    """A Nuke match where we are B, and a Mirage match where we are A."""
    setup_team(people)
    db = people.db
    register(db)
    nuke = add_match(db, {"A": [], "B": ROSTER}, days_ago=1, score=(7, 13))
    stand_in = STRANGERS[5]  # our fifth player on Nuke, not registered
    put(db, nuke, "B", [
        ("team.site_t", "A", "", 4, 3),
        ("team.site_t", "none", "", 6, 2),
        ("team.post_plant", "A", "3v2", 2, 2),
        ("team.post_plant", "A", "2v3", 2, 0),
        ("team.retake", "B", "1v2", 3, 1),
        ("team.buy", "pistol", "pistol", 2, 1),
        ("team.buy", "full", "eco", 8, 4),
        ("team.trades", OWNER, "", 3, 2),
        ("team.trades", OWNER, MEMBER, 3, 1),
        ("team.trades", OWNER, stand_in, 3, 1),
        ("team.trades", MEMBER, "", 2, 0),
        ("team.trades", stand_in, "", 4, 1),
        ("team.trades", stand_in, OWNER, 4, 1),
        ("team.take_t", "A", "", 4, 3),
        ("team.take_t", "A", "early", 3, 2),
        ("team.take_t", "A", "late", 1, 1),
        ("team.take_t", "A", "early_smoke", 2, 2),
        ("team.take_t", "none", "", 6, 2),
    ])  # fmt: skip
    # The other side's rows are the opponents': never ours.
    put(db, nuke, "A", [("team.site_t", "A", "", 5, 5), ("team.buy", "full", "", 10, 10)])
    mirage = add_match(db, {"A": ROSTER, "B": []}, days_ago=3, score=(13, 4))
    db.execute("UPDATE match SET map = 'de_mirage' WHERE id = %s", (mirage,))
    put(db, mirage, "A", [
        ("team.site_t", "B", "", 3, 1),
        ("team.post_plant", "B", "3v2", 1, 1),
        ("team.buy", "eco", "full", 3, 1),
        ("team.trades", OWNER, "", 1, 1),
        ("team.trades", OWNER, NEWCOMER, 1, 1),
        ("team.take_t", "B", "", 3, 1),
        ("team.take_t", "B", "late", 3, 1),
        ("team.take_t", "B", "late_smoke", 1, 0),
    ])  # fmt: skip
    return nuke, mirage


def test_the_team_reads_its_side_of_its_matches_added_up(people: People) -> None:
    two_matches(people)
    body = stats(people)
    assert (body["map"], body["days"], body["type"]) == (None, 30, "all")
    assert body["maps"] == ["de_mirage", "de_nuke"]
    assert (body["matches"], body["rounds"], body["pending"]) == (2, 13, 0)
    assert body["trade_window_s"] == 5.0
    assert [m["id"] for m in body["metrics"]] == sorted(METRICS)
    assert body["sites"] == [
        {"map": "de_mirage", "site": "B", "rounds": 3, "won": 1},
        {"map": "de_nuke", "site": "A", "rounds": 4, "won": 3},
        {"map": "de_nuke", "site": "none", "rounds": 6, "won": 2},
    ]
    assert body["post_plant"] == {
        "rounds": 5,
        "won": 3,
        "by_site": [{"site": "A", "rounds": 4, "won": 2}, {"site": "B", "rounds": 1, "won": 1}],
        "by_situation": [
            {"us": 3, "them": 2, "rounds": 3, "won": 3},
            {"us": 2, "them": 3, "rounds": 2, "won": 0},
        ],
    }
    assert body["retakes"]["rounds"] == 3
    assert body["retakes"]["by_site"] == [
        {"site": "A", "rounds": 0, "won": 0},
        {"site": "B", "rounds": 3, "won": 1},
    ]
    assert body["retakes"]["by_situation"] == [{"us": 1, "them": 2, "rounds": 3, "won": 1}]
    buys = ("pistol", "eco", "semi", "force", "full")
    met = {("pistol", "pistol"): (2, 1), ("eco", "full"): (3, 1), ("full", "eco"): (8, 4)}
    assert body["economy"] == [
        {
            "buy": buy,
            "rounds": sum(met.get((buy, enemy), (0, 0))[0] for enemy in buys),
            "won": sum(met.get((buy, enemy), (0, 0))[1] for enemy in buys),
            "against": [
                {
                    "buy": enemy,
                    "rounds": met.get((buy, enemy), (0, 0))[0],
                    "won": met.get((buy, enemy), (0, 0))[1],
                }
                for enemy in buys
            ],
        }
        for buy in buys
    ]
    none = {"rounds": 0, "won": 0, "smokes": 0, "smokes_won": 0, "gap": None}
    assert body["takes"] == [
        {
            "map": "de_mirage",
            "rounds": 3,
            "won": 1,
            "sites": [
                {
                    "site": "B",
                    "all": {"rounds": 3, "won": 1, "smokes": 1, "smokes_won": 0, "gap": None},
                    "early": none,
                    "late": {"rounds": 3, "won": 1, "smokes": 1, "smokes_won": 0, "gap": None},
                }
            ],
        },
        {
            "map": "de_nuke",
            "rounds": 10,
            "won": 5,
            "sites": [
                {
                    "site": "A",
                    "all": {"rounds": 4, "won": 3, "smokes": 2, "smokes_won": 2, "gap": None},
                    "early": {"rounds": 3, "won": 2, "smokes": 2, "smokes_won": 2, "gap": None},
                    "late": {"rounds": 1, "won": 1, "smokes": 0, "smokes_won": 0, "gap": None},
                },
                {
                    "site": "none",
                    "all": {"rounds": 6, "won": 2, "smokes": 0, "smokes_won": 0, "gap": None},
                    "early": None,
                    "late": None,
                },
            ],
        },
    ]
    assert body["takes_unavailable"] == []


def test_takes_need_a_zone_table_and_wait_for_the_backfill(people: People) -> None:
    nuke, _ = two_matches(people)
    db = people.db
    vertigo = add_match(db, {"A": ROSTER, "B": []}, days_ago=2, score=(13, 9))
    db.execute("UPDATE match SET map = 'de_vertigo' WHERE id = %s", (vertigo,))
    put(db, vertigo, "A", [("team.site_t", "A", "", 2, 1), ("team.buy", "full", "full", 9, 5)])
    # The Nuke match was parsed before the takes: it waits; Vertigo has no zone table, no takes.
    db.execute(
        "DELETE FROM team_metric_value WHERE match_id = %s AND metric_id = 'team.take_t'", (nuke,)
    )
    body = stats(people)
    assert (body["matches"], body["pending"]) == (2, 1)
    assert [t["map"] for t in body["takes"]] == ["de_mirage", "de_nuke"]
    assert body["takes"][1] == {"map": "de_nuke", "rounds": 0, "won": 0, "sites": []}
    assert body["takes_unavailable"] == ["de_vertigo"]
    assert stats(people, "?map=de_vertigo")["takes"] == []


def test_the_trade_network_names_the_teams_players_only(people: People) -> None:
    two_matches(people)
    trades = stats(people)["trades"]
    # The stand-in is neither named nor counted, and their links go nowhere; OWNER's death they
    # traded still counts in OWNER's total. NEWCOMER only traded: no deaths.
    assert trades["players"] == [
        {"steam_id": str(OWNER), "name": name(OWNER), "deaths": 4, "traded": 3},
        {"steam_id": str(MEMBER), "name": name(MEMBER), "deaths": 2, "traded": 0},
        {"steam_id": str(NEWCOMER), "name": name(NEWCOMER), "deaths": 0, "traded": 0},
    ]
    assert trades["links"] == sorted(
        [
            {"trader": str(MEMBER), "victim": str(OWNER), "count": 1},
            {"trader": str(NEWCOMER), "victim": str(OWNER), "count": 1},
        ],
        key=lambda link: (link["trader"], link["victim"]),
    )
    assert str(STRANGERS[5]) not in json.dumps(trades)


def test_filters_by_map_period_and_type(people: People) -> None:
    nuke, mirage = two_matches(people)
    db = people.db
    old = add_match(db, {"A": ROSTER, "B": []}, days_ago=40, score=(13, 4))
    put(db, old, "A", [("team.buy", "full", "full", 20, 10), ("team.take_t", "none", "", 20, 10)])
    # A match that would count but whose team metrics are not written yet.
    add_match(db, {"A": ROSTER, "B": []}, days_ago=2, score=(13, 4))
    # A shared solo match: no side of ours, never counted.
    shared = add_match(db, {"A": [VIEWER], "B": []}, days_ago=1, score=(13, 4))
    put(db, shared, "A", [("team.buy", "full", "full", 30, 30)])

    body = stats(people)
    assert (body["matches"], body["rounds"], body["pending"]) == (2, 13, 1)
    longer = stats(people, "?days=60")
    assert (longer["matches"], longer["rounds"]) == (3, 33)

    nuke_only = stats(people, "?map=de_nuke")
    assert (nuke_only["matches"], nuke_only["rounds"], nuke_only["pending"]) == (1, 10, 1)
    assert nuke_only["maps"] == ["de_mirage", "de_nuke"]  # the choices stay
    assert {s["map"] for s in nuke_only["sites"]} == {"de_nuke"}

    db.execute("UPDATE match SET mode = 'scrim' WHERE id = %s", (mirage,))
    scrims = stats(people, "?type=scrim")
    assert (scrims["matches"], scrims["rounds"], scrims["maps"]) == (1, 3, ["de_mirage"])
    official = stats(people, "?type=official")
    assert (official["matches"], official["rounds"]) == (1, 10)
    assert stats(people, "?map=de_inferno")["matches"] == 0

    for query in ("?days=0", "?days=366", "?type=premier", "?map=de_nuke%27", "?map=DE_NUKE"):
        refused = people.call(MEMBER, "GET", f"/teams/team-one/stats{query}")
        assert refused.status_code == 422, query
    assert nuke  # used above through the team's rows


def test_only_members_who_may_read_matches_see_the_stats(people: People) -> None:
    team = setup_team(people)
    refused = people.call(OTHER, "GET", "/teams/team-one/stats")
    assert (refused.status_code, refused.json()["detail"]) == (404, "team_not_found")
    people.db.execute(
        "WITH r AS (INSERT INTO workspace_role (workspace_id, name, permissions) "
        "VALUES (%s, 'scheduler', '{roster.edit}') RETURNING id) "
        "UPDATE membership SET role_id = (SELECT id FROM r) "
        "WHERE workspace_id = %s AND user_id = %s",
        (team["id"], team["id"], people.user_id(VIEWER)),
    )
    forbidden = people.call(VIEWER, "GET", "/teams/team-one/stats")
    assert (forbidden.status_code, forbidden.json()["detail"]) == (403, "forbidden")
    # Without any match, the numbers are empty, not missing.
    empty = stats(people, who=OWNER)
    assert (empty["matches"], empty["rounds"], empty["sites"]) == (0, 0, [])
    assert empty["trades"] == {"players": [], "links": []}


def test_the_team_reads_its_matches_only(people: People) -> None:
    """A match with our side, which OWNER sees through their personal space and the team does
    not, never counts."""
    team = setup_team(people)
    db = people.db
    register(db)
    mine = add_match(db, {"A": ROSTER, "B": []}, days_ago=1, score=(13, 4))
    put(db, mine, "A", [("team.buy", "full", "full", 17, 13), ("team.take_t", "none", "", 8, 4)])
    assert stats(people, who=OWNER)["matches"] == 1
    db.execute(
        "DELETE FROM workspace_match WHERE workspace_id = %s AND match_id = %s", (team["id"], mine)
    )
    assert people.call(OWNER, "GET", f"/matches/{mine}").status_code == 200
    body = stats(people, who=OWNER)
    assert (body["matches"], body["rounds"], body["pending"], body["maps"]) == (0, 0, 0, [])


def test_a_match_with_an_older_version_waits_for_the_backfill(people: People) -> None:
    nuke, _ = two_matches(people)
    db = people.db
    # A new formula of `team.trades`: the Nuke match still holds 1.0.0 until it is filled again.
    db.execute(
        "INSERT INTO metric_definition (metric_id, version, name, unit, kind, params, doc) "
        "VALUES ('team.trades', '1.1.0', 'team.trades', 'table', 'team', '{}', '')"
    )
    db.execute("UPDATE metric_current SET version = '1.1.0' WHERE metric_id = 'team.trades'")
    db.execute(
        "UPDATE team_metric_value SET version = '1.1.0' WHERE metric_id = 'team.trades' "
        "AND match_id <> %s",
        (nuke,),
    )
    body = stats(people)
    assert (body["matches"], body["rounds"], body["pending"]) == (1, 3, 1)
    assert [p["steam_id"] for p in body["trades"]["players"]] == [str(OWNER), str(NEWCOMER)]


def send_for_the_team(db: psycopg.Connection[Any], match: str) -> None:
    """The match becomes `team-one`'s own upload."""
    team_row = db.execute("SELECT id FROM workspace WHERE slug = 'team-one'").fetchone()
    assert team_row is not None
    source = db.execute(
        "INSERT INTO ingest_source (workspace_id, kind) VALUES (%s, 'upload') RETURNING id",
        (team_row[0],),
    ).fetchone()
    assert source is not None
    # The team's own upload, and nothing else: it counts for nobody's account.
    db.execute("DELETE FROM match_source WHERE match_id = %s", (match,))
    db.execute(
        "INSERT INTO match_source (match_id, kind, external_id, source_id) "
        "VALUES (%s, 'upload', %s, %s)",
        (match, match, source[0]),
    )


def test_a_team_sent_match_keeps_its_side_and_numbers_once_a_player_is_erased(
    people: People, tmp_path: Path
) -> None:
    """NEWCOMER, one of the 3 roster players of a match the team sent itself, is erased: their
    rows of the roster go, and the match keeps our side, its result, its place in the record of
    the last 30 days and in the team's numbers (migration 0025)."""
    setup_team(people)
    db = people.db
    register(db)
    sent = add_match(db, {"A": [], "B": ROSTER}, days_ago=2, score=(7, 13))
    send_for_the_team(db, sent)
    refresh_access(db, uuid.UUID(sent))
    put(db, sent, "B", [
        ("team.site_t", "A", "", 4, 3),
        ("team.buy", "pistol", "pistol", 2, 1),
        ("team.take_t", "A", "", 4, 3),
    ])  # fmt: skip

    def seen() -> tuple[Any, ...]:
        listed = people.call(MEMBER, "GET", "/teams/team-one/matches").json()["items"]
        overview = people.call(MEMBER, "GET", "/teams/team-one/overview").json()
        body = stats(people)
        return (
            [(m["id"], m["reason"], m["our_team"], m["our_result"]) for m in listed],
            overview["record"],
            (body["matches"], body["sites"]),
        )

    before = seen()
    assert before == (
        [(sent, "team", "B", "win")],
        {"days": 30, "wins": 1, "losses": 0, "ties": 0},
        (1, [{"map": "de_nuke", "site": "A", "rounds": 4, "won": 3}]),
    )
    erase_player(db, LocalStore(tmp_path), NEWCOMER)
    assert db.execute(
        "SELECT count(*) FROM roster_member WHERE steam_id = %s", (NEWCOMER,)
    ).fetchone() == (0,)
    assert seen() == before
    refresh_access(db, uuid.UUID(sent))  # `untraded-worker refresh-access` keeps it too
    assert seen() == before


def test_the_team_names_only_players_who_consent_to_the_analysis(people: People) -> None:
    """NEWCOMER withdraws their consent: the match the team sent itself and the one where 3 others
    of the roster played stay, with their side and their numbers, and name them nowhere as one of
    the team's players."""
    setup_team(people)
    db = people.db
    register(db)
    people.call(OWNER, "PUT", f"/teams/team-one/roster/{VIEWER}", json={"role": "standin"})
    roster_since(db, VIEWER, 365)
    sent = add_match(db, {"A": [], "B": ROSTER}, days_ago=2, score=(7, 13))
    send_for_the_team(db, sent)
    refresh_access(db, uuid.UUID(sent))
    four = add_match(db, {"A": [*ROSTER, VIEWER], "B": []}, days_ago=3, score=(13, 4))
    put(db, sent, "B", [
        ("team.buy", "full", "full", 20, 13),
        ("team.take_t", "none", "", 10, 5),
        ("team.site_t", "A", "", 4, 3),
        ("team.trades", OWNER, "", 3, 2),
        ("team.trades", OWNER, NEWCOMER, 3, 2),
        ("team.trades", NEWCOMER, "", 2, 1),
    ])  # fmt: skip
    put(db, four, "A", [
        ("team.buy", "full", "full", 17, 13),
        ("team.take_t", "none", "", 12, 9),
        ("team.trades", NEWCOMER, "", 5, 1),
        ("team.trades", OWNER, "", 1, 0),
    ])  # fmt: skip

    def matches() -> list[Any]:
        listed = people.call(MEMBER, "GET", "/teams/team-one/matches").json()["items"]
        return [(m["id"], m["reason"], m["our_team"], m["our_result"]) for m in listed]

    def named() -> list[bool]:
        """Whether the list, each match's page, the overview and the stats name NEWCOMER as the
        team's."""
        listed = people.call(MEMBER, "GET", "/teams/team-one/matches").json()["items"]
        pages = [
            people.call(MEMBER, "GET", f"/teams/team-one/matches/{m}").json() for m in (sent, four)
        ]
        overview = people.call(MEMBER, "GET", "/teams/team-one/overview").json()
        return [
            *(str(NEWCOMER) in json.dumps(m["team_players"]) for m in listed),
            *(
                any(p["steam_id"] == str(NEWCOMER) and p["member"] for p in page["players"])
                for page in pages
            ),
            str(NEWCOMER) in json.dumps(overview),
            str(NEWCOMER) in json.dumps(stats(people)),
        ]

    before = matches()
    assert before == [(sent, "team", "B", "win"), (four, "roster", "A", "win")]
    assert named() == [True] * 6
    sites = stats(people)["sites"]

    withdraw = {"text_version": "3", "analysis": False, "research_corpus": False}
    assert people.call(NEWCOMER, "POST", "/me/consent", json=withdraw).status_code == 204
    assert named() == [False] * 6  # at once, before the worker's turn
    for match in (sent, four):
        refresh_access(db, uuid.UUID(match))
    assert named() == [False] * 6
    assert matches() == before
    body = stats(people)
    assert body["sites"] == sites
    assert [(p["steam_id"], p["deaths"]) for p in body["trades"]["players"]] == [(str(OWNER), 4)]
    assert body["trades"]["links"] == []
    # They remain one of the match's ten players, as someone who is not registered.
    page = people.call(MEMBER, "GET", f"/teams/team-one/matches/{four}").json()
    assert [p["member"] for p in page["players"] if p["steam_id"] == str(NEWCOMER)] == [False]
