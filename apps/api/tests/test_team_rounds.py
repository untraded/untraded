# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A team's rounds against PostgreSQL (UNTRADED_TEST_DATABASE_URL; skipped otherwise), read
through the API as the API role (row-level security, no BYPASSRLS): above all, that every number
of the team's stats that counts rounds opens on exactly that many rounds."""

from __future__ import annotations

import threading
import time
import urllib.parse
import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import httpx
import psycopg
import pytest
import test_team_matches as matches
from round_factory import add_rounds
from test_team_matches import STRANGERS, VIEWER, add_match, setup_team
from test_team_review import ONE, THIRD, TWO, detail, team_two
from test_team_routes import LATECOMER, MEMBER, NEWCOMER, OTHER, OWNER, URL, People, join

from untraded import fixtures
from untraded_worker.analysis import analyze
from untraded_worker.load import load_match

client, db, people = matches.client, matches.db, matches.people

pytestmark = [
    pytest.mark.db,
    pytest.mark.skipif(not URL, reason="UNTRADED_TEST_DATABASE_URL is not set"),
]
ROSTER = [OWNER, MEMBER, NEWCOMER]
FIXTURES = Path(__file__).parents[3] / "packages/untraded-py/tests/fixtures"
BUYS = ["pistol", "eco", "semi", "force", "full"]


def rounds(people: People, who: int = MEMBER, base: str = ONE, **query: Any) -> dict[str, Any]:
    response = people.call(who, "GET", f"{base}/rounds?{urllib.parse.urlencode(query)}")
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def every_round(people: People, **query: Any) -> list[dict[str, Any]]:
    """Every page of the list, one after the other."""
    found: list[dict[str, Any]] = []
    while True:
        body = rounds(people, limit=7, offset=len(found), **query)
        found += body["items"]
        if not body["items"]:
            assert body["total"] == len(found)
            return found


def numbers(stats: dict[str, Any]) -> Iterator[tuple[dict[str, str], dict[str, int]]]:
    """Every number of the stats that counts rounds, with the filters of its list
    (`docs`: the site's links, `lib/team-rounds.ts`, follow the same table)."""
    for row in stats["sites"]:
        yield {"map": row["map"], "side": "T", "plant": row["site"]}, row
    for side, name in (("T", "post_plant"), ("CT", "retakes")):
        block = stats[name]
        yield {"side": side, "plant": "any"}, block
        for row in block["by_site"]:
            yield {"side": side, "plant": row["site"]}, row
        for row in block["by_situation"]:
            yield {"side": side, "situation": f"{row['us']}v{row['them']}"}, row
    for row in stats["economy"]:
        yield {"buy": row["buy"]}, row
        for against in row["against"]:
            yield {"buy": row["buy"], "enemy_buy": against["buy"]}, against


def assert_same_numbers(people: People, **selection: Any) -> int:
    """Every number of the stats of this selection against its list; how many were not zero."""
    query = urllib.parse.urlencode(selection)
    stats = people.call(MEMBER, "GET", f"{ONE}/stats?{query}").json()
    everything = rounds(people, **selection)
    assert everything["total"] == stats["rounds"]
    assert everything["pending"] == stats["pending"]
    assert everything["maps"] == stats["maps"]
    assert everything["matches"] == stats["matches"]
    checked = 0
    for filters, count in numbers(stats):
        listed = rounds(people, **{**selection, **filters})
        assert (listed["total"], listed["won"]) == (count["rounds"], count["won"]), filters
        checked += count["rounds"] > 0
    return checked


def test_every_number_of_the_stats_opens_on_as_many_rounds(people: People) -> None:
    """On drawn matches with awkward rounds, both of our sides, several maps and types."""
    setup_team(people)
    db = people.db
    for n in range(6):
        ours = "A" if n % 2 else "B"
        sides: dict[str, list[int]] = {"A": [], "B": [], ours: ROSTER}
        match = add_match(db, sides, days_ago=n * 9 + 1, score=(13, 9))
        db.execute(
            "UPDATE match SET map = %s, mode = %s WHERE id = %s",
            (["de_train", "de_vertigo"][n % 3 == 0], ["premier", "scrim"][n % 2], match),
        )
        players: dict[str, list[int]] = {"A": [], "B": []}
        for team, steam_id in db.execute(
            "SELECT team, steam_id FROM match_player WHERE match_id = %s ORDER BY steam_id",
            (match,),
        ):
            players[team].append(steam_id)
        add_rounds(db, match, players, seed=n, rounds=24)
    assert assert_same_numbers(people, days=90) > 40
    assert assert_same_numbers(people) > 30
    assert assert_same_numbers(people, days=90, type="scrim") > 30
    assert assert_same_numbers(people, days=90, type="official", map="de_vertigo") > 10
    # The pages hold each round once, in order, and each keeps to the filters.
    found = every_round(people, days=90, side="T", plant="any", result="lost")
    keys = [(r["match_id"], r["round"]) for r in found]
    assert len(set(keys)) == len(keys) > 10
    assert found == sorted(found, key=lambda r: (r["played_at"], -r["round"]), reverse=True)
    assert all(r["side"] == "T" and r["plant"] != "none" and not r["won"] for r in found)


@pytest.mark.parametrize("fixture", sorted(p.name for p in FIXTURES.iterdir()))
def test_the_numbers_hold_on_analysed_demos(people: People, fixture: str) -> None:
    """Real rounds (anonymized extracts: bots, an abandoned match), loaded by the worker."""
    setup_team(people)
    db = people.db
    match = add_match(db, {"A": ROSTER, "B": []}, days_ago=1, score=(1, 0))
    load_match(db, uuid.UUID(match), analyze(fixtures.read(FIXTURES / fixture)))
    for side in ("A", "B"):
        db.execute(
            "UPDATE workspace_match SET our_team = %s WHERE match_id = %s AND our_team IS NOT NULL",
            (side, match),
        )
        assert assert_same_numbers(people) > 0
        for r in every_round(people):
            assert r["buy"] in BUYS
            assert r["enemy_buy"] in BUYS


def one_round(db: psycopg.Connection[Any], match: str, number: int, **fields: Any) -> None:
    row = {
        "winner_team": "A",
        "ct_team": "A",
        "score_a": 1,
        "score_b": 0,
        "bomb_planted_tick": None,
        "bomb_site": None,
    } | fields
    db.execute(
        "INSERT INTO round (match_id, round, start_tick, freeze_end_tick, end_tick, winner_team, "
        "reason, ct_team, score_a, score_b, is_overtime, bomb_planted_tick, bomb_site) VALUES "
        "(%(m)s, %(n)s, 0, 100, 9000, %(winner_team)s, 'elimination', %(ct_team)s, %(score_a)s, "
        "%(score_b)s, false, %(bomb_planted_tick)s, %(bomb_site)s)",
        {"m": match, "n": number, **row},
    )


def player_round(
    db: psycopg.Connection[Any], match: str, number: int, steam_id: int, team: str, **fields: Any
) -> None:
    row = {"death": None, "ok": False, "od": False, "buy": "full"} | fields
    db.execute(
        "INSERT INTO round_player (match_id, round, steam_id, team, side, kills, deaths, assists, "
        "flash_assists, damage, survived, death_tick, opening_kill, opening_death, team_won, "
        "buy_type) VALUES (%(m)s, %(n)s, %(s)s, %(t)s, 'CT', 0, 0, 0, 0, 0, false, %(death)s, "
        "%(ok)s, %(od)s, false, %(buy)s)",
        {"m": match, "n": number, "s": steam_id, "t": team, **row},
    )


def current(db: psycopg.Connection[Any], *match_ids: str) -> None:
    """The matches' team metrics are current: their rounds are counted."""
    db.execute(
        "INSERT INTO metric_definition (metric_id, version, name, unit, kind, params, doc) "
        "VALUES ('team.buy', '1.0.0', 'b', 'table', 'team', '{}', '') ON CONFLICT DO NOTHING"
    )
    db.execute(
        "INSERT INTO metric_current (metric_id, version) VALUES ('team.buy', '1.0.0') "
        "ON CONFLICT DO NOTHING"
    )
    for match in match_ids:
        db.execute("UPDATE match SET map = 'de_train' WHERE id = %s", (match,))
        db.execute(
            "INSERT INTO team_metric_value (match_id, team, metric_id, version, params_hash, key, "
            "sub_key, cases, hits) VALUES (%s, 'A', 'team.buy', '1.0.0', 'default', 'full', "
            "'full', 1, 1)",
            (match,),
        )


def test_a_round_says_its_situation_from_our_side(people: People) -> None:
    setup_team(people)
    db = people.db
    match = add_match(db, {"A": [], "B": ROSTER}, days_ago=1, score=(7, 13))
    current(db, match)
    # We are B, on T, up 3 - 2, and lose a 2v1 after planting on A with a force buy.
    one_round(db, match, 6, score_a=3, score_b=3, bomb_planted_tick=5000, bomb_site="A")
    player_round(db, match, 6, OWNER, "B", buy="force", ok=True)
    player_round(db, match, 6, MEMBER, "B", buy="force", death=5001)
    player_round(db, match, 6, NEWCOMER, "B", buy="force", death=5000)
    player_round(db, match, 6, STRANGERS[0], "A", od=True, death=900)
    player_round(db, match, 6, STRANGERS[1], "A")
    # The bomb of round 7 is planted once it is over, its first kill made by someone who was not
    # there at freeze-time end; nobody of ours has a row in round 8; round 9 has no winner.
    one_round(db, match, 7, winner_team="B", score_a=3, score_b=4, bomb_planted_tick=9000)
    player_round(db, match, 7, OWNER, "B", od=True, death=400)
    one_round(db, match, 8, ct_team="B", bomb_planted_tick=5000)
    one_round(db, match, 9, winner_team=None)
    for label in ("retake", "Anti-eco"):
        people.db.execute(
            "INSERT INTO review_tag (workspace_id, match_id, round, label) "
            "SELECT id, %s, 6, %s FROM workspace WHERE slug = 'team-one'",
            (match, label),
        )
    said = people.call(MEMBER, "POST", f"{ONE}/matches/{match}/rounds/6/comments", json={"body": "x"})  # fmt: skip  # noqa: E501
    assert said.status_code == 201

    body = rounds(people)
    assert [r["round"] for r in body["items"]] == [6, 7, 8]
    assert (body["total"], body["won"], body["matches"], body["pending"]) == (3, 1, 1, 0)
    assert body["permissions"] == {"comment": True, "manage": False}
    six, seven, eight = body["items"]
    played_at = six.pop("played_at")
    assert played_at
    assert six == {
        "match_id": match,
        "round": 6,
        "map": "de_train",
        "mode": "premier",
        "match_score_us": 13,
        "match_score_them": 7,
        "score_us": 3,
        "score_them": 2,
        "side": "T",
        "won": False,
        "reason": "elimination",
        "buy": "force",
        "enemy_buy": "full",
        "plant": "A",
        "us": 2,
        "them": 1,
        "opening": "won",
        "tags": ["Anti-eco", "retake"],
        "comments": 1,
    }
    assert (seven["plant"], seven["us"], seven["them"]) == ("none", None, None)
    assert (seven["opening"], seven["won"], seven["score_us"]) == ("lost", True, 3)
    assert (eight["plant"], eight["us"], eight["them"]) == ("unknown", 0, 0)
    # The buys of a side with nobody are those the round model gives it: a force after a loss.
    assert (eight["buy"], eight["enemy_buy"]) == ("semi", "force")
    assert (eight["opening"], eight["side"]) == (None, "CT")

    def kept(**query: Any) -> list[int]:
        return [r["round"] for r in rounds(people, **query)["items"]]

    assert kept(situation="2v1") == [6]
    assert kept(situation="1v2") == []
    assert kept(opening="lost") == [7]
    assert kept(opening="won", result="lost", buy="force", enemy_buy="full") == [6]
    assert kept(plant="any") == [6, 8]
    assert kept(plant="unknown") == [8]
    assert kept(side="CT") == [8]
    assert kept(tag="RETAKE") == [6]
    assert kept(tag="ret%") == []
    past = rounds(people, offset=10)
    assert (past["items"], past["total"], past["won"]) == ([], 3, 1)


def test_filters_are_checked(people: People) -> None:
    setup_team(people)
    empty = rounds(people)
    assert (empty["items"], empty["total"], empty["maps"]) == ([], 0, [])
    for query in (
        "days=0", "days=366", "type=premier", "map=DE_NUKE", "side=t", "buy=rich", "enemy_buy=",
        "plant=C", "situation=5vs4", "situation=100v1", "opening=yes", "result=tie", "tag=",
        "tag=a%00b", f"tag={'x' * 33}", "limit=0", "limit=101", "offset=-1",
    ):  # fmt: skip
        refused = people.call(MEMBER, "GET", f"{ONE}/rounds?{query}")
        assert refused.status_code == 422, query


def test_only_members_who_may_read_matches_see_the_rounds(people: People) -> None:
    team = setup_team(people)
    assert detail(people.call(OTHER, "GET", f"{ONE}/rounds")) == (404, "team_not_found")
    assert people.call(VIEWER, "GET", f"{ONE}/rounds").status_code == 200
    people.db.execute(
        "WITH r AS (INSERT INTO workspace_role (workspace_id, name, permissions) "
        "VALUES (%s, 'scheduler', '{roster.edit}') RETURNING id) "
        "UPDATE membership SET role_id = (SELECT id FROM r) "
        "WHERE workspace_id = %s AND user_id = %s",
        (team["id"], team["id"], people.user_id(VIEWER)),
    )
    assert detail(people.call(VIEWER, "GET", f"{ONE}/rounds")) == (403, "forbidden")
    # Someone who has left the team reads nothing of it any more.
    left = people.call(MEMBER, "DELETE", f"{ONE}/members/{people.user_id(MEMBER)}")
    assert left.status_code == 204
    assert detail(people.call(MEMBER, "GET", f"{ONE}/rounds")) == (404, "team_not_found")


def test_a_match_the_team_does_not_see_is_in_no_row_and_no_total(people: People) -> None:
    team = setup_team(people)
    db = people.db
    ours = add_match(db, {"A": ROSTER, "B": []}, days_ago=1, score=(13, 4))
    hidden = add_match(db, {"A": ROSTER, "B": []}, days_ago=2, score=(13, 4))
    shared = add_match(db, {"A": [VIEWER], "B": []}, days_ago=2, score=(13, 4))
    alone = add_match(db, {"A": [OWNER], "B": []}, days_ago=2, score=(13, 4))
    stale = add_match(db, {"A": ROSTER, "B": []}, days_ago=3, score=(13, 4))
    current(db, ours, hidden, shared, alone)
    for match in (ours, hidden, shared, alone, stale):
        one_round(db, match, 1)
    # OWNER still sees this one through their own space; the team does not.
    db.execute(
        "DELETE FROM workspace_match WHERE workspace_id = %s AND match_id = %s",
        (team["id"], hidden),
    )
    db.execute("UPDATE match SET map = 'de_nuke' WHERE id = %s", (hidden,))
    assert people.call(OWNER, "GET", f"/matches/{hidden}").status_code == 200
    body = rounds(people, who=OWNER)
    assert [r["match_id"] for r in body["items"]] == [ours]
    # A shared solo match has no side of ours; a match whose metrics wait is said, not listed.
    assert (body["total"], body["won"], body["matches"], body["pending"]) == (1, 1, 1, 1)
    # `stale` keeps the map `add_match` gives it.
    assert body["maps"] == ["de_nuke", "de_train"]
    assert rounds(people, who=OWNER, map="de_nuke")["total"] == 0


def test_two_teams_read_one_scrim_each_from_its_side_and_its_own_tags(people: People) -> None:
    setup_team(people)
    team_two(people)
    db = people.db
    scrim = add_match(db, {"A": ROSTER, "B": [OTHER, LATECOMER, THIRD]}, days_ago=1, score=(13, 4))
    current(db, scrim)
    one_round(db, scrim, 1)
    tag = people.call(OWNER, "PUT", f"{ONE}/matches/{scrim}/rounds/1/tags", json={"tags": ["ours"]})
    assert tag.status_code == 200, tag.text
    [one] = rounds(people)["items"]
    [two] = rounds(people, who=OTHER, base=TWO)["items"]
    assert (one["won"], one["side"], one["tags"]) == (True, "CT", ["ours"])
    assert (two["won"], two["side"], two["tags"]) == (False, "T", [])
    # VIEWER is in both teams: each space still keeps to its own review.
    assert rounds(people, who=VIEWER, base=TWO, tag="ours")["total"] == 0
    assert rounds(people, who=VIEWER, tag="ours")["total"] == 1


def test_several_rounds_join_a_playlist_all_or_none(people: People) -> None:
    team = setup_team(people)
    people.add(LATECOMER)
    join(people, LATECOMER, team, "coach")
    db = people.db
    match = add_match(db, {"A": ROSTER, "B": []}, days_ago=1, score=(13, 4))
    elsewhere = add_match(db, {"A": [OTHER], "B": []}, days_ago=1, score=(13, 4))
    for number in range(1, 6):
        one_round(db, match, number)
    one_round(db, elsewhere, 1)

    def refs(*numbers: int, of: str = match) -> list[dict[str, Any]]:
        return [{"match_id": of, "round": n} for n in numbers]

    def playlists() -> list[tuple[str, int]]:
        listed = people.call(MEMBER, "GET", f"{ONE}/playlists").json()
        return [(p["name"], p["rounds"]) for p in listed]

    made = people.call(
        LATECOMER, "POST", f"{ONE}/playlists", json={"name": "Retakes", "rounds": refs(4, 2, 4)}
    )
    assert made.status_code == 201, made.text
    assert [i["round"] for i in made.json()["items"]] == [4, 2]
    batch = f"{ONE}/playlists/{made.json()['id']}/rounds/batch"
    added = people.call(LATECOMER, "POST", batch, json={"rounds": refs(1, 2, 3)})
    assert added.status_code == 200, added.text
    assert [i["round"] for i in added.json()["items"]] == [4, 2, 1, 3]

    # One refusal and nothing is written, not even the new playlist.
    for bad, code in ((refs(5, 9), "round_not_found"), (refs(5) + refs(1, of=elsewhere), "match_not_found")):  # fmt: skip  # noqa: E501
        refused = people.call(LATECOMER, "POST", batch, json={"rounds": bad})
        assert detail(refused) == (404, code)
        refused = people.call(LATECOMER, "POST", f"{ONE}/playlists", json={"name": "No", "rounds": bad})  # fmt: skip  # noqa: E501
        assert detail(refused) == (404, code)
    assert playlists() == [("Retakes", 4)]

    # `review.manage` decides, in the database.
    assert detail(people.call(MEMBER, "POST", batch, json={"rounds": refs(5)})) == (
        403,
        "forbidden",
    )
    refused = people.call(MEMBER, "POST", f"{ONE}/playlists", json={"name": "No", "rounds": refs(5)})  # fmt: skip  # noqa: E501
    assert detail(refused) == (403, "forbidden")
    assert people.call(OTHER, "POST", batch, json={"rounds": refs(5)}).status_code == 404
    assert people.call(LATECOMER, "POST", batch, json={"rounds": []}).status_code == 422
    assert people.call(LATECOMER, "POST", batch, json={"rounds": refs(5) * 101}).status_code == 422
    assert playlists() == [("Retakes", 4)]


def test_a_batch_the_worker_crosses_can_be_sent_again(people: People) -> None:
    """The worker holds one match and waits for another the request already holds: the database
    ends the request, which says so and writes nothing."""
    setup_team(people)
    db = people.db
    first = add_match(db, {"A": ROSTER, "B": []}, days_ago=1, score=(13, 4))
    second = add_match(db, {"A": ROSTER, "B": []}, days_ago=2, score=(13, 4))
    for match in (first, second):
        one_round(db, match, 1)
    refs = [{"match_id": match, "round": 1} for match in (first, second)]
    answers: list[httpx.Response] = []

    def send() -> None:
        body = {"name": "Crossed", "rounds": refs}
        answers.append(people.call(OWNER, "POST", f"{ONE}/playlists", json=body))

    with psycopg.connect(URL) as worker:
        # The request looks for the deadlock well before this connection does.
        worker.execute("SET LOCAL deadlock_timeout = '30s'")
        worker.execute("SELECT 1 FROM match WHERE id = %s FOR UPDATE", (second,))
        request = threading.Thread(target=send)
        request.start()
        waiting = (
            "SELECT 1 FROM pg_stat_activity"
            " WHERE wait_event_type = 'Lock' AND datname = current_database()"
        )
        for _ in range(500):
            if db.execute(waiting).fetchone():
                break
            time.sleep(0.01)
        worker.execute("SELECT 1 FROM match WHERE id = %s FOR UPDATE", (first,))
        request.join(timeout=20)
    assert [detail(a) for a in answers] == [(503, "busy")]
    assert people.call(OWNER, "GET", f"{ONE}/playlists").json() == []
    assert people.call(OWNER, "POST", f"{ONE}/playlists", json={"name": "Again", "rounds": refs}).status_code == 201  # fmt: skip  # noqa: E501
