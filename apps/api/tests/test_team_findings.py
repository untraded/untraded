# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""What stands out in a team's rounds: the statistics alone, on drawn teams, then the route
against PostgreSQL (UNTRADED_TEST_DATABASE_URL; skipped otherwise)."""

from __future__ import annotations

import random
import urllib.parse
import uuid
from statistics import NormalDist
from typing import Any

import psycopg
import pytest
import test_team_matches as matches_tests
from round_factory import add_rounds
from test_team_matches import VIEWER, add_match, setup_team
from test_team_review import ONE, detail
from test_team_routes import MEMBER, NEWCOMER, OTHER, OWNER, URL, People

from untraded_api import team_findings as findings
from untraded_api.team_findings import Comparison, Count, add_up, overdispersion, read, wilson

client, db, people = matches_tests.client, matches_tests.db, matches_tests.people

ROSTER = [OWNER, MEMBER, NEWCOMER]
MAPS = ("de_ancient", "de_dust2", "de_inferno", "de_mirage", "de_nuke", "de_train")
Rows = list[tuple[uuid.UUID, str | None, str, str, str, int, int]]


def season(
    rng: random.Random,
    matches: int,
    *,
    maps: tuple[str, ...] = MAPS,
    often: tuple[int, ...] | None = None,
    level: float = 0.5,
    spread: float = 0.0,
    lean: float = 0.0,
    shift: dict[tuple[str, ...], float] | None = None,
) -> Rows:
    """The team metrics of drawn matches. `often`: how often each map is played (all alike when not
    given). `spread`: how much a whole match goes better or worse (standard deviation of the chance
    of a round); `lean`: how much a map favours a side, and a site its defence, for everybody;
    `shift`: what the team really does better or worse, by (`T`/`CT`, map) or (`pistol`,)."""
    shift = shift or {}
    favours_ct = {m: rng.gauss(0, lean) for m in maps}
    holds = {(m, s): rng.gauss(0, lean) for m in maps for s in "AB"}
    rows: Rows = []
    for _ in range(matches):
        match, map_ = uuid.UUID(int=rng.getrandbits(128)), rng.choices(maps, often)[0]
        day = rng.gauss(0, spread)
        counts: dict[tuple[str, str, str], list[int]] = {}

        def count(metric: str, key: str, sub_key: str, won: bool, into: Any = counts) -> None:
            cell = into.setdefault((metric, key, sub_key), [0, 0])
            cell[0] += 1
            cell[1] += won

        for side in ("CT", "T"):
            change = shift.get((side, map_), 0.0)
            for n in range(rng.randint(9, 12)):
                own = day + (favours_ct[map_] if side == "CT" else -favours_ct[map_]) + change
                site = rng.choices(["A", "B", "none"], [30, 27, 43])[0]
                after = 0.72 if side == "T" else 0.28
                if site != "none":
                    chance = after + own + (-1 if side == "T" else 1) * holds[map_, site]
                else:
                    chance = (level - 0.57 * after) / 0.43 + own
                if n == 0:
                    chance = level + day + shift.get(("pistol",), 0.0)
                won = rng.random() < min(0.97, max(0.03, chance))
                buy = "pistol" if n == 0 else rng.choices(["full", "force", "eco"], [6, 3, 2])[0]
                enemy = "pistol" if n == 0 else rng.choices(["full", "force", "eco"], [6, 3, 2])[0]
                count("team.buy", buy, enemy, won)
                if side == "T":
                    count("team.site_t", site, "", won)
                if site != "none":
                    count("team.post_plant" if side == "T" else "team.retake", site, "3v3", won)
        rows += [(match, map_, m, k, s, n, w) for (m, k, s), (n, w) in counts.items()]
    return rows


def found(rows: Rows) -> list[findings.Finding]:
    said = read(findings.pools_of(rows))
    return [*said.work, *said.strengths]


def false_alarms(matches: int, draws: int = 200, **drawn: Any) -> float:
    """The share of teams with nothing to find that are shown something."""
    rng = random.Random(f"{matches}{sorted(drawn.items())}")
    return sum(bool(found(season(rng, matches, **drawn))) for _ in range(draws)) / draws


# --- Chance ----------------------------------------------------------------------------------


@pytest.mark.parametrize("matches", [6, 15, 40, 90])
@pytest.mark.parametrize("spread", [0.0, 0.08])
def test_chance_alone_rarely_shows_anything(matches: int, spread: float) -> None:
    """Teams that win every kind of round alike, whose matches go better or worse as a whole: one
    selection in 20 at most shows a finding (0.09 leaves room for 200 draws)."""
    assert false_alarms(matches, spread=spread) <= 0.09


def test_a_map_that_favours_a_side_for_everybody_is_not_a_weakness() -> None:
    """Over a long period a small lean of the map is certain: the margin keeps it out."""
    assert false_alarms(90, spread=0.08, lean=0.03) <= 0.09


def test_without_its_guards_the_test_would_show_noise(monkeypatch: pytest.MonkeyPatch) -> None:
    """What each guard is there for: 95 % intervals read one by one, rounds taken as independent."""
    monkeypatch.setattr(findings, "overdispersion", lambda matches: 1.0)
    monkeypatch.setattr(findings, "MARGIN", 0.0)

    def one_by_one(tests: list[Comparison]) -> tuple[list[Comparison], float]:
        z = NormalDist().inv_cdf(0.975)
        return [test for test in tests if test.stands_out(z)], z

    monkeypatch.setattr(findings, "stand_out", one_by_one)
    assert false_alarms(40, draws=60, spread=0.08, lean=0.03) > 0.5


def test_a_real_weakness_is_found() -> None:
    rng = random.Random(3)
    drawn = [
        read(
            findings.pools_of(
                season(
                    rng,
                    60,
                    maps=MAPS[:4],
                    spread=0.06,
                    shift={("T", "de_dust2"): -0.25, ("pistol",): -0.2},
                )
            )
        )
        for _ in range(40)
    ]
    pistols = [any(f.kind == "pistol" for f in said.work) for said in drawn]
    dust2 = [any((f.map, f.side) == ("de_dust2", "T") for f in said.work) for said in drawn]
    assert sum(pistols) > 24
    assert sum(dust2) > 12
    # And never the other way round.
    assert not any(f.kind == "pistol" for said in drawn for f in said.strengths)


@pytest.mark.parametrize("maps", [2, 3, 5])
def test_one_weak_map_does_not_make_the_others_strong(maps: int) -> None:
    rng = random.Random(maps)
    weak: dict[tuple[str, ...], float] = {("T", "de_ancient"): -0.25}
    drawn = [
        read(findings.pools_of(season(rng, 60, maps=MAPS[:maps], spread=0.06, shift=weak)))
        for _ in range(100)
    ]
    shown = [any((f.map, f.side) == ("de_ancient", "T") for f in said.work) for said in drawn]
    echoes = [any((f.kind, f.side) == ("side", "T") for f in said.strengths) for said in drawn]
    assert sum(shown) > 25
    assert sum(echoes) <= 5


# --- The parts -------------------------------------------------------------------------------


def test_wilson_and_the_gap() -> None:
    low, high = wilson(0.5, 100, 1.96)
    assert (round(low, 3), round(high, 3)) == (0.404, 0.596)
    assert wilson(0.0, 20, 1.96)[0] == pytest.approx(0.0)
    # Newcombe (1998), table II, 56/70 against 48/80: 0.0524 to 0.3339.
    test = Comparison(("side", "de_nuke", "T", None), Count(70, 56, 9), Count(80, 48), 1.0)
    low, high = test.gap(NormalDist().inv_cdf(0.975))
    assert (round(low, 4), round(high, 4)) == (0.0524, 0.3339)
    # Matches that differ more than independent rounds would widen it.
    wider = Comparison(test.situation, test.count, test.others, 2.0).gap(1.96)
    assert wider[0] < low < high < wider[1]


def test_overdispersion_is_the_matches_own_spread() -> None:
    nuke: findings.Group = ("de_nuke", None)
    alike = [{nuke: (12, 6)}] * 6
    assert overdispersion(alike) == 1.0
    apart = [{nuke: (12, 12)}, {nuke: (12, 0)}] * 3
    assert overdispersion(apart) == pytest.approx(14.4)
    # Nothing to tell from: one match a group, or a group always won.
    assert overdispersion([{nuke: (12, 5)}]) == 1.0
    assert overdispersion([{nuke: (12, 12)}, {nuke: (9, 9)}]) == 1.0
    assert overdispersion([]) == 1.0


def test_the_ct_rounds_are_those_that_are_not_t() -> None:
    match = uuid.uuid4()
    pools = findings.pools_of(
        [
            (match, "de_nuke", "team.site_t", "A", "", 4, 3),
            (match, "de_nuke", "team.site_t", "none", "", 6, 1),
            (match, "de_nuke", "team.buy", "full", "full", 15, 9),
            (match, "de_nuke", "team.buy", "pistol", "pistol", 2, 1),
            (match, "de_nuke", "team.buy", "full", "eco", 4, 4),
            (match, "de_nuke", "team.take_t", "A", "", 5, 3),
            (match, "de_nuke", "team.trades", "765", "766", 5, 3),
        ]
    )
    nuke = ("de_nuke", None)
    assert pools["side", "T"][match] == {nuke: (10, 4)}
    assert pools["side", "CT"][match] == {nuke: (11, 10)}
    assert pools["pistol", None][match] == {(None, None): (2, 1)}
    assert pools["full_buys", None][match] == {(None, None): (15, 9)}
    assert len(pools) == 4


def test_a_group_the_list_cannot_show_only_counts_among_the_others() -> None:
    rows: Rows = []
    for n in range(8):
        match = uuid.UUID(int=n)
        rows += [
            (match, "de_nuke", "team.retake", "A", "3v3", 5, 5),
            (match, "de_nuke", "team.retake", "unknown", "3v3", 5, 0),
            (match, None, "team.retake", "B", "3v3", 5, 0),
            (match, "Workshop/de nuke", "team.retake", "B", "3v3", 5, 0),
        ]
    said = read(findings.pools_of(rows))
    assert said.compared == 1
    (only,) = said.strengths
    assert (only.kind, only.map, only.side, only.site) == ("retake", "de_nuke", "CT", "A")
    assert (only.rounds, only.won, only.matches) == (40, 40, 8)
    assert (only.others_rounds, only.others_won, only.against) == (120, 0, "same_kind")


def test_what_weighs_most_comes_first() -> None:
    rows: Rows = []
    for n in range(20):
        match = uuid.UUID(int=n)
        rows += [
            (match, MAPS[n % 2], "team.buy", "pistol", "pistol", 2, 0),
            (match, MAPS[n % 2], "team.buy", "full", "full", 12, 2),
        ]
    said = read(findings.pools_of(rows))
    assert [f.kind for f in said.work] == ["full_buys", "pistol"]
    assert all(f.gap[1] < 0 and f.against == "even" and f.map is None for f in said.work)
    assert not said.strengths


def test_with_two_maps_one_gap_is_shown_once_as_what_to_work_on() -> None:
    def said(train: int, nuke: int) -> findings.Read:
        """T rounds on Train all lost, on Nuke all won."""
        return read(
            findings.pools_of(
                (uuid.UUID(int=n), map_, "team.site_t", "none", "", rounds, won)
                for n, (map_, rounds, won) in enumerate(
                    [("de_train", train, 0), ("de_nuke", nuke, nuke)] * 6
                )
            )
        )

    # Whichever has more rounds, so weighs more.
    for of in (said(12, 6), said(6, 12)):
        assert [(f.kind, f.map, f.side) for f in of.work] == [("side", "de_train", "T")]
        assert not of.strengths


def test_the_map_played_most_does_not_hide_a_weak_one() -> None:
    """Dust2 is the weak map; Nuke, normal, weighs more since it is played far more."""
    maps = [("de_dust2", 3)] * 8 + [("de_nuke", 6)] * 25 + [("de_inferno", 5)] * 3
    said = read(
        findings.pools_of(
            (uuid.UUID(int=n), map_, "team.site_t", "none", "", 12, won)
            for n, (map_, won) in enumerate(maps)
        )
    )
    assert [f.map for f in said.work] == ["de_dust2"]
    assert not said.strengths


def test_one_strong_map_does_not_make_the_others_weak() -> None:
    maps = [("de_nuke", 10), ("de_dust2", 5), ("de_inferno", 5)] * 12
    said = read(
        findings.pools_of(
            (uuid.UUID(int=n), map_, "team.site_t", "none", "", 12, won)
            for n, (map_, won) in enumerate(maps)
        )
    )
    assert [f.map for f in said.strengths] == ["de_nuke"]
    assert not said.work


def test_two_weak_sites_of_a_map_outweigh_the_one_that_looks_strong() -> None:
    played = [("de_dust2", "A", 4), ("de_dust2", "B", 4), ("de_nuke", "A", 8), ("de_nuke", "B", 7)]
    said = read(
        findings.pools_of(
            (uuid.UUID(int=n), map_, "team.post_plant", site, "3v3", 12, won)
            for n in range(12)
            for map_, site, won in played
        )
    )
    # Nuke A stands out too, but only against Dust2; one map on each side, so what to work on stays.
    assert {(f.map, f.site) for f in said.work} == {("de_dust2", "A"), ("de_dust2", "B")}
    assert not said.strengths


def test_two_opposite_findings_that_stand_on_their_own_are_both_shown() -> None:
    rows: Rows = [
        (uuid.UUID(int=n), map_, "team.site_t", "none", "", 12, won)
        for n, (map_, won) in enumerate([("de_train", 1), ("de_nuke", 11), ("de_dust2", 6)] * 8)
    ]
    said = read(findings.pools_of(rows))
    assert [f.map for f in said.work] == ["de_train"]
    assert [f.map for f in said.strengths] == ["de_nuke"]


def test_the_only_map_played_is_never_the_closest() -> None:
    """More rounds on it would not give it anything to be compared with."""
    rows: Rows = [
        (uuid.UUID(int=1), "de_nuke", "team.site_t", "none", "", 12, 6),
        (uuid.UUID(int=1), "de_nuke", "team.buy", "pistol", "pistol", 2, 1),
        (uuid.UUID(int=1), "de_nuke", "team.buy", "full", "eco", 22, 11),
    ]
    said = read(findings.pools_of(rows))
    assert said.closest is not None
    assert said.closest.kind == "pistol"


def test_too_few_rounds_say_what_is_closest() -> None:
    assert read(findings.pools_of([])) == findings.Read(0, [], [], None)
    rows: Rows = [
        (uuid.UUID(int=n), "de_nuke", "team.buy", "full", "full", 8, 8 * (n % 2)) for n in range(2)
    ]
    said = read(findings.pools_of(rows))
    assert (said.compared, said.work, said.strengths) == (0, [], [])
    assert said.closest is not None
    assert (said.closest.kind, said.closest.rounds, said.closest.matches) == ("full_buys", 16, 2)
    assert said.closest.others_rounds is None
    assert add_up([]) == {}


# --- The route -------------------------------------------------------------------------------

against_postgres = pytest.mark.skipif(not URL, reason="UNTRADED_TEST_DATABASE_URL is not set")


def get(people: People, page: str, who: int = MEMBER, **query: Any) -> dict[str, Any]:
    response = people.call(who, "GET", f"{ONE}/{page}?{urllib.parse.urlencode(query)}")
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def listed(finding: dict[str, Any]) -> dict[str, str]:
    """The filters of a finding's round list (the site's `lib/team-findings.ts` follows the same
    table)."""
    if finding["kind"] == "pistol":
        return {"buy": "pistol"}
    if finding["kind"] == "full_buys":
        return {"buy": "full", "enemy_buy": "full"}
    filters = {"map": finding["map"], "side": finding["side"]}
    return filters | ({"plant": finding["site"]} if finding["site"] else {})


def play(db: psycopg.Connection[Any], maps: list[str], ct_wins: dict[str, float]) -> list[str]:
    """One match a day on these maps, our side one way then the other."""
    ids = []
    for n, map_ in enumerate(maps):
        ours = "A" if n % 2 else "B"
        sides: dict[str, list[int]] = {"A": [], "B": [], ours: ROSTER}
        match = add_match(db, sides, days_ago=n + 1, score=(13, 9))
        db.execute(
            "UPDATE match SET map = %s, mode = %s WHERE id = %s",
            (map_, ["premier", "scrim"][n % 3 == 0], match),
        )
        players: dict[str, list[int]] = {"A": [], "B": []}
        for team, steam_id in db.execute(
            "SELECT team, steam_id FROM match_player WHERE match_id = %s ORDER BY steam_id",
            (match,),
        ):
            players[team].append(steam_id)
        add_rounds(db, match, players, seed=n, rounds=24, ct_wins=ct_wins.get(map_))
        ids.append(match)
    return ids


@pytest.mark.db
@against_postgres
def test_every_situation_opens_on_as_many_rounds(
    people: People, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Whatever stands out: here, everything compared is shown."""
    setup_team(people)
    play(people.db, ["de_train", "de_vertigo", "de_train", "de_overpass"] * 4, {})
    monkeypatch.setattr(findings.Comparison, "stands_out", lambda self, z, below=None: True)
    monkeypatch.setattr(findings, "MIN_ROUNDS", 4)
    monkeypatch.setattr(findings, "MIN_MATCHES", 1)
    kinds = set()
    selections: tuple[dict[str, Any], ...] = (
        {},
        {"days": 7},
        {"days": 90, "type": "scrim"},
        {"days": 90, "map": "de_train"},
    )
    for selection in selections:
        body = get(people, "findings", **selection)
        everything = get(people, "rounds", **selection)
        assert body["rounds"] == everything["total"]
        assert (body["matches"], body["pending"]) == (everything["matches"], 0)
        shown = body["work"] + body["strengths"]
        assert 0 < len(shown) <= body["compared"]
        for finding in shown:
            kinds.add(finding["kind"])
            of = get(people, "rounds", **{**selection, **listed(finding)})
            assert (of["total"], of["won"], of["matches"]) == (
                finding["rounds"],
                finding["won"],
                finding["matches"],
            ), finding
            if finding["kind"] in ("side", "post_plant", "retake"):
                alike = {"side": finding["side"]}
                if finding["site"]:
                    alike["plant"] = "any"
                pool = get(people, "rounds", **{**selection, **alike})
                assert pool["total"] == finding["rounds"] + finding["others_rounds"], finding
                assert pool["won"] == finding["won"] + finding["others_won"], finding
    assert kinds == {"side", "post_plant", "retake", "pistol", "full_buys"}


@pytest.mark.db
@against_postgres
def test_a_side_the_team_loses_is_what_it_works_on(people: People) -> None:
    setup_team(people)
    play(people.db, ["de_train", "de_vertigo", "de_overpass"] * 6, {"de_train": 0.97})
    body = get(people, "findings")
    first = body["work"][0]
    assert (first["kind"], first["map"], first["side"]) == ("side", "de_train", "T")
    assert first["against"] == "same_kind"
    assert first["gap"][0] < first["gap"][1] < -body["margin"]
    assert ("side", "de_train", "CT") in [
        (f["kind"], f["map"], f["side"]) for f in body["strengths"]
    ]
    assert body["closest"] is None
    # Not a name, not a SteamID: neither ours nor theirs.
    text = people.call(MEMBER, "GET", f"{ONE}/findings").text
    assert "steam" not in text
    assert "name" not in text


@pytest.mark.db
@against_postgres
def test_rounds_drawn_even_show_nothing(people: People) -> None:
    setup_team(people)
    play(people.db, ["de_train", "de_vertigo", "de_overpass"] * 5, {})
    body = get(people, "findings")
    assert body["compared"] >= 6
    assert (body["work"], body["strengths"], body["closest"]) == ([], [], None)


@pytest.mark.db
@against_postgres
def test_a_new_team_has_nothing_to_compare(people: People) -> None:
    setup_team(people)
    body = get(people, "findings")
    assert body == {
        "map": None,
        "days": 30,
        "type": "all",
        "matches": 0,
        "rounds": 0,
        "pending": 0,
        "compared": 0,
        "work": [],
        "strengths": [],
        "closest": None,
        "min_rounds": 20,
        "min_matches": 3,
        "margin": 0.05,
    }
    play(people.db, ["de_train"], {})
    # A match whose team metrics wait is said, not counted.
    add_match(people.db, {"A": ROSTER, "B": []}, days_ago=1, score=(13, 4))
    body = get(people, "findings")
    assert (body["matches"], body["pending"], body["compared"]) == (1, 1, 0)
    assert body["closest"]["matches"] == 1


@pytest.mark.db
@against_postgres
def test_only_members_who_may_read_matches_see_the_findings(people: People) -> None:
    team = setup_team(people)
    assert detail(people.call(OTHER, "GET", f"{ONE}/findings")) == (404, "team_not_found")
    assert people.call(VIEWER, "GET", f"{ONE}/findings").status_code == 200
    people.db.execute(
        "WITH r AS (INSERT INTO workspace_role (workspace_id, name, permissions) "
        "VALUES (%s, 'scheduler', '{roster.edit}') RETURNING id) "
        "UPDATE membership SET role_id = (SELECT id FROM r) "
        "WHERE workspace_id = %s AND user_id = %s",
        (team["id"], team["id"], people.user_id(VIEWER)),
    )
    assert detail(people.call(VIEWER, "GET", f"{ONE}/findings")) == (403, "forbidden")
    for query in ("days=0", "days=366", "type=premier", "map=DE_NUKE"):
        assert people.call(MEMBER, "GET", f"{ONE}/findings?{query}").status_code == 422, query


@pytest.mark.db
@against_postgres
def test_a_match_the_team_does_not_see_counts_for_nothing(people: People) -> None:
    team = setup_team(people)
    ids = play(people.db, ["de_train"] * 4, {})
    before = get(people, "findings", who=OWNER)
    assert before["matches"] == 4
    people.db.execute(
        "DELETE FROM workspace_match WHERE workspace_id = %s AND match_id = %s",
        (team["id"], ids[0]),
    )
    after = get(people, "findings", who=OWNER)
    assert after["matches"] == 3
    assert after["rounds"] < before["rounds"]
