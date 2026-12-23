# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The mode and map filters of the player's matches and of a team's, against PostgreSQL
(UNTRADED_TEST_DATABASE_URL; skipped otherwise), read through the API as the API role (row-level
security). Who sees a match is the worker's own rule (`refresh_access`)."""

from __future__ import annotations

from typing import Any

import pytest
import test_team_routes as base
from test_team_matches import VIEWER, add_match, ids, setup_team
from test_team_routes import MEMBER, NEWCOMER, OTHER, OWNER, URL, People

# The teams' fixtures: a clean database, the API, and signed-in people.
client, db, people = base.client, base.db, base.people

pytestmark = [
    pytest.mark.db,
    pytest.mark.skipif(not URL, reason="UNTRADED_TEST_DATABASE_URL is not set"),
]
ROSTER = [OWNER, MEMBER, NEWCOMER]


def played(
    people: People, players: list[int], days_ago: int, mode: str, map_: str | None = "de_nuke"
) -> str:
    """A match of `players` on the same side; without a map, one not parsed yet."""
    match_id = add_match(people.db, {"A": players, "B": []}, days_ago=days_ago, score=(13, 7))
    people.db.execute(
        "UPDATE match SET mode = %s::match_mode, map = %s, "
        "status = (CASE WHEN %s::text IS NULL THEN 'parsing' ELSE 'ready' END)::match_status "
        "WHERE id = %s",
        (mode, map_, map_, match_id),
    )
    return match_id


def listed(people: People, who: int, path: str = "/matches", **params: Any) -> dict[str, Any]:
    response = people.call(who, "GET", path, params=params)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def test_the_players_matches_by_mode_and_map(people: People) -> None:
    faceit = played(people, [OWNER], 1, "faceit", "de_nuke")
    waiting = played(people, [OWNER], 2, "faceit", None)
    premier = played(people, [OWNER], 3, "premier", "de_nuke")
    scrim = played(people, [OWNER], 4, "scrim", "de_mirage")

    everything = listed(people, OWNER)
    assert ids(everything) == [faceit, waiting, premier, scrim]
    assert everything["total"] == 4
    assert everything["modes"] == ["premier", "faceit", "scrim"]  # the ones played, in order
    assert everything["maps"] == ["de_mirage", "de_nuke"]

    by_mode = listed(people, OWNER, mode="faceit")
    assert ids(by_mode) == [faceit, waiting]
    assert by_mode["total"] == 2
    assert by_mode["modes"] == everything["modes"]  # the other modes stay offered
    assert by_mode["maps"] == ["de_nuke"]  # only the maps with a match of this mode

    by_map = listed(people, OWNER, map="de_nuke")
    assert ids(by_map) == [faceit, premier]
    assert (by_map["total"], by_map["maps"]) == (2, ["de_mirage", "de_nuke"])

    assert ids(listed(people, OWNER, mode="premier", map="de_nuke")) == [premier]


def test_a_filter_without_a_match_is_an_empty_list(people: People) -> None:
    played(people, [OWNER], 1, "premier", "de_nuke")
    for params in (
        {"mode": "faceit"},
        {"map": "de_train"},
        {"mode": "esea", "map": "de_nuke"},
    ):
        body = listed(people, OWNER, **params)
        assert (body["items"], body["total"], body["modes"]) == ([], 0, ["premier"])
    nobody = listed(people, OTHER)
    assert (nobody["items"], nobody["total"], nobody["modes"], nobody["maps"]) == ([], 0, [], [])


def test_the_pages_of_a_filtered_list(people: People) -> None:
    wanted = [played(people, [OWNER], 2 * n + 1, "faceit") for n in range(5)]
    for n in range(5):
        played(people, [OWNER], 2 * n + 2, "premier")
    pages = [
        listed(people, OWNER, mode="faceit", limit=2, offset=offset) for offset in (0, 2, 4, 6)
    ]
    assert [match for page in pages for match in ids(page)] == wanted
    assert [len(page["items"]) for page in pages] == [2, 2, 1, 0]
    assert {page["total"] for page in pages} == {5}  # past the end too


def test_the_order_is_total(people: People) -> None:
    """Matches of the same date and without one: every page is cut in the same order."""
    matches = [played(people, [OWNER], 1, "faceit") for _ in range(6)]
    db = people.db
    db.execute("UPDATE match SET played_at = '2026-10-19T20:00Z', created_at = '2026-10-19T21:00Z'")
    db.execute("UPDATE match SET played_at = NULL WHERE id = ANY(%s::uuid[])", (matches[:3],))
    paged = [
        ids(listed(people, OWNER, mode="faceit", limit=1, offset=offset))[0] for offset in range(6)
    ]
    assert paged == sorted(matches[3:]) + sorted(matches[:3])  # those without a date come last
    assert ids(listed(people, OWNER)) == paged


@pytest.mark.parametrize(
    "params",
    [
        {"mode": "wingman"},
        {"mode": "FACEIT"},
        {"mode": ""},
        {"map": ""},
        {"map": "DE_NUKE"},
        {"map": "de_nuke\n"},
        {"map": "de_nuke' OR true --"},
        {"map": "%"},
        {"map": "x" * 41},
    ],
)
def test_unknown_values_are_refused(people: People, params: dict[str, str]) -> None:
    setup_team(people)
    for path in ("/matches", "/teams/team-one/matches"):
        response = people.call(OWNER, "GET", path, params=params)
        assert response.status_code == 422, (path, params)
        assert response.json()["detail"][0]["loc"] == ["query", next(iter(params))]


def test_a_map_whose_name_the_filter_refuses_is_not_offered(people: People) -> None:
    odd = played(people, [OWNER], 1, "scrim", "workshop/123/de_Nuke")
    body = listed(people, OWNER)
    assert ids(body) == [odd]
    assert (body["total"], body["maps"]) == (1, [])


def test_the_filters_never_tell_of_a_match_the_user_may_not_see(people: People) -> None:
    """Neither the page, the total nor the choices: other players' matches, and in the player's
    own list the team matches they can read without having played them."""
    setup_team(people)
    theirs = played(people, [OTHER], 1, "esea", "de_train")
    team_match = played(people, ROSTER, 2, "faceit", "de_anubis")
    mine = played(people, [VIEWER], 3, "premier", "de_nuke")
    alone = played(people, [OWNER], 4, "scrim", "de_dust2")

    # VIEWER may read the team's match (they are a member) but did not play it.
    assert people.call(VIEWER, "GET", f"/teams/team-one/matches/{team_match}").status_code == 200
    own = listed(people, VIEWER)
    assert (ids(own), own["total"], own["modes"], own["maps"]) == (
        [mine],
        1,
        ["premier"],
        ["de_nuke"],
    )
    for params in ({"mode": "faceit"}, {"map": "de_anubis"}, {"mode": "esea"}, {"map": "de_train"}):
        hidden = listed(people, VIEWER, **params)
        assert (hidden["items"], hidden["total"]) == ([], 0)
        assert hidden["modes"] == ["premier"]

    # The team's list: its matches and VIEWER's shared one, not OWNER's own nor OTHER's.
    path = "/teams/team-one/matches"
    team = listed(people, OWNER, path)
    assert ids(team) == [team_match, mine]
    assert (team["total"], team["modes"], team["maps"]) == (
        2,
        ["premier", "faceit"],
        ["de_anubis", "de_nuke"],
    )
    for params in ({"mode": "scrim"}, {"map": "de_dust2"}, {"mode": "esea"}, {"map": "de_train"}):
        hidden = listed(people, OWNER, path, **params)
        assert (hidden["items"], hidden["total"]) == ([], 0)
    assert {theirs, alone}.isdisjoint(ids(team))
    refused = people.call(OTHER, "GET", path, params={"mode": "faceit"})
    assert (refused.status_code, refused.json()["detail"]) == (404, "team_not_found")


def test_the_teams_matches_by_mode_and_map(people: People) -> None:
    setup_team(people)
    path = "/teams/team-one/matches"
    nuke = played(people, ROSTER, 1, "scrim", "de_nuke")
    faceit = played(people, ROSTER, 2, "faceit", "de_nuke")
    mirage = played(people, ROSTER, 3, "scrim", "de_mirage")

    by_mode = listed(people, MEMBER, path, mode="scrim")
    assert (ids(by_mode), by_mode["total"]) == ([nuke, mirage], 2)
    assert by_mode["items"][0]["our_team"] == "A"  # the summary is the same as without a filter
    assert (by_mode["modes"], by_mode["maps"]) == (["faceit", "scrim"], ["de_mirage", "de_nuke"])
    both = listed(people, MEMBER, path, mode="faceit", map="de_nuke")
    assert (ids(both), both["total"], both["maps"]) == ([faceit], 1, ["de_nuke"])
    second = listed(people, MEMBER, path, mode="scrim", limit=1, offset=1)
    assert (ids(second), second["total"]) == ([mirage], 2)
    # The home's latest matches are not filtered.
    recent = people.call(MEMBER, "GET", "/teams/team-one/overview").json()["recent"]
    assert [m["id"] for m in recent] == [nuke, faceit, mirage]


def test_anonymous_requests_are_refused(people: People) -> None:
    people.client.cookies.clear()
    assert people.client.get("/matches", params={"mode": "faceit"}).status_code == 401
