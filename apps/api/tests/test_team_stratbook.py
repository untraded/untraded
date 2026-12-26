# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A team's stratbook (lineups, strats, execs) against PostgreSQL (UNTRADED_TEST_DATABASE_URL;
skipped otherwise), through the API as the API role (row-level security, no BYPASSRLS), and the
database's own guards called directly as that role."""

from __future__ import annotations

import uuid
from pathlib import Path
from typing import Any

import psycopg
import pytest
import test_team_routes as base
from test_team_matches import VIEWER, setup_team
from test_team_review import ONE, TWO, detail, name, team_two
from test_team_routes import MEMBER, NEWCOMER, OTHER, OWNER, URL, People, as_api, outcome, role

from untraded_worker.erase import erase_player
from untraded_worker.store import LocalStore

client, db, people = base.client, base.db, base.people

pytestmark = [
    pytest.mark.db,
    pytest.mark.skipif(not URL, reason="UNTRADED_TEST_DATABASE_URL is not set"),
]
BOOK = f"{ONE}/stratbook"
BOOK_TWO = f"{TWO}/stratbook"
TABLES = ("team_lineup", "team_strat", "team_strat_step", "team_exec", "team_exec_task")


def lineup(**changes: Any) -> dict[str, Any]:
    return {
        "map": "de_mirage",
        "side": "T",
        "site": "A",
        "grenade": "smoke",
        "throw": "jump",
        "title": "Window",
        "from_text": "T spawn, against the bin",
        "aim_text": "Top of the antenna",
        **changes,
    }


def strat(**changes: Any) -> dict[str, Any]:
    return {"map": "de_mirage", "side": "T", "kind": "default", "title": "Slow A", **changes}


def execute(**changes: Any) -> dict[str, Any]:
    return {"map": "de_mirage", "side": "T", "site": "A", "title": "A split", **changes}


def post(people: People, steam_id: int, url: str, body: dict[str, Any]) -> dict[str, Any]:
    created = people.call(steam_id, "POST", url, json=body)
    assert created.status_code == 201, created.text
    found: dict[str, Any] = created.json()
    return found


def listed(people: People, steam_id: int, url: str, map_id: str = "de_mirage") -> list[Any]:
    got = people.call(steam_id, "GET", url, params={"map": map_id})
    assert got.status_code == 200, got.text
    found: list[Any] = got.json()
    return found


def team_uuid(people: People, slug: str) -> str:
    row = people.db.execute("SELECT id FROM workspace WHERE slug = %s", (slug,)).fetchone()
    assert row is not None
    return str(row[0])


def add_clip(db: psycopg.Connection[Any], team: str, *, ready: bool = False) -> str:
    """A clip of the team as the API records it (`pending`), or as the worker leaves it."""
    clip = str(uuid.uuid4())
    if ready:
        db.execute(
            "INSERT INTO team_clip (id, workspace_id, status, container, size_bytes, "
            "duration_ms, sha256, video_key, thumb_key, ready_at) "
            "VALUES (%s, %s, 'ready', 'mp4', 10, 12000, %s, %s, %s, now())",
            (clip, team, "ab" * 32, f"clips/{team}/{clip}.mp4", f"clips/{team}/{clip}.jpg"),
        )
    else:
        db.execute(
            "INSERT INTO team_clip (id, workspace_id, container, size_bytes) "
            "VALUES (%s, %s, 'mp4', 10)",
            (clip, team),
        )
    return clip


def count(db: psycopg.Connection[Any], table: str) -> int:
    row = db.execute(f"SELECT count(*) FROM {table}").fetchone()
    assert row is not None
    return int(row[0])


# ===========================================================================================
# Lineups
# ===========================================================================================


def test_an_editor_writes_a_lineup_and_the_team_reads_it(people: People) -> None:
    setup_team(people)
    name(people.db, OWNER, "Owner")
    made = post(
        people,
        OWNER,
        f"{BOOK}/lineups",
        lineup(
            title="  Window   smoke ",
            setpos=" setpos 1296.000000 -352.000000 -103.968750;setang -5.000000  90.000000 0;",
            video_url=" https://www.youtube.com/watch?v=abc&t=10s ",
        ),
    )
    assert (made["title"], made["map"], made["side"], made["site"]) == (
        "Window smoke",
        "de_mirage",
        "T",
        "A",
    )
    assert (made["grenade"], made["throw"]) == ("smoke", "jump")
    assert (made["from_text"], made["aim_text"]) == (
        "T spawn, against the bin",
        "Top of the antenna",
    )
    assert (
        made["setpos"] == "setpos 1296.000000 -352.000000 -103.968750; setang -5.000000 90.000000 0"
    )
    assert made["video_url"] == "https://www.youtube.com/watch?v=abc&t=10s"
    assert (made["clip_id"], made["clip"], made["author_name"]) == (None, None, "Owner")
    assert made["created_at"] == made["updated_at"]

    # Whoever reads the team's matches reads it; only the editors may write.
    assert listed(people, VIEWER, f"{BOOK}/lineups") == [made]
    assert listed(people, VIEWER, f"{BOOK}/lineups", "de_nuke") == []
    book = people.call(OWNER, "GET", BOOK).json()
    assert book["can_edit"] is True
    assert [m["map"] for m in book["maps"]] == [
        "de_ancient",
        "de_anubis",
        "de_cache",
        "de_dust2",
        "de_inferno",
        "de_mirage",
        "de_nuke",
        "de_overpass",
        "de_train",
        "de_vertigo",
    ]
    assert {m["map"]: (m["lineups"], m["strats"], m["execs"]) for m in book["maps"]} == {
        **{m["map"]: (0, 0, 0) for m in book["maps"]},
        "de_mirage": (1, 0, 0),
    }
    assert {p["user_id"] for p in book["roster"]} == {
        people.user_id(s) for s in (OWNER, MEMBER, NEWCOMER)
    }
    assert "Owner" in {p["name"] for p in book["roster"]}
    for reader in (VIEWER, MEMBER):
        assert people.call(reader, "GET", BOOK).json()["can_edit"] is False

    # A write replaces the lineup whole: what is not sent is emptied.
    changed = people.call(
        OWNER, "PUT", f"{BOOK}/lineups/{made['id']}", json=lineup(title="Jungle", site="mid")
    )
    assert changed.status_code == 200, changed.text
    after = changed.json()
    assert (after["title"], after["site"], after["setpos"], after["video_url"]) == (
        "Jungle",
        "mid",
        None,
        None,
    )
    assert (after["id"], after["created_at"]) == (made["id"], made["created_at"])
    assert after["updated_at"] != made["updated_at"]

    assert people.call(OWNER, "DELETE", f"{BOOK}/lineups/{made['id']}").status_code == 204
    assert listed(people, OWNER, f"{BOOK}/lineups") == []
    again = people.call(OWNER, "DELETE", f"{BOOK}/lineups/{made['id']}")
    assert detail(again) == (404, "lineup_not_found")
    gone = people.call(OWNER, "PUT", f"{BOOK}/lineups/{made['id']}", json=lineup())
    assert detail(gone) == (404, "lineup_not_found")


def test_the_newest_lineup_comes_first(people: People) -> None:
    setup_team(people)
    first = post(people, OWNER, f"{BOOK}/lineups", lineup(title="first"))
    second = post(people, OWNER, f"{BOOK}/lineups", lineup(title="second"))
    post(people, OWNER, f"{BOOK}/lineups", lineup(title="elsewhere", map="de_nuke"))
    people.db.execute(
        "UPDATE team_lineup SET created_at = now() - interval '1 hour' WHERE id = %s",
        (first["id"],),
    )
    assert [e["id"] for e in listed(people, OWNER, f"{BOOK}/lineups")] == [
        second["id"],
        first["id"],
    ]


@pytest.mark.parametrize(
    ("changes", "code"),
    [
        ({"map": "de_office"}, "map_invalid"),
        ({"map": "de_nuke_lower"}, "map_invalid"),
        ({"map": ""}, "map_invalid"),
        ({"side": "t"}, "map_invalid"),
        ({"site": "C"}, "map_invalid"),
        ({"grenade": "decoy"}, "text_invalid"),
        ({"throw": "crouch"}, "text_invalid"),
        ({"title": "   "}, "title_invalid"),
        ({"title": "x" * 81}, "title_invalid"),
        ({"title": "safe‮evil"}, "title_invalid"),
        ({"from_text": "x" * 201}, "text_invalid"),
        ({"aim_text": "x" * 201}, "text_invalid"),
        ({"aim_text": "a\x00b"}, "text_invalid"),
        ({"setpos": "setpos 1 2 3"}, "setpos_invalid"),
        ({"setpos": "setpos 1 2 3; setang 4 5; quit"}, "setpos_invalid"),
        ({"setpos": "setpos 1 2 3; setang 4 5\nbind x quit"}, "setpos_invalid"),
        ({"setpos": "setpos a b c; setang 4 5"}, "setpos_invalid"),
        ({"setpos": "setpos 1 2 3; setang 4 5 6 7"}, "setpos_invalid"),
        ({"setpos": "say hello"}, "setpos_invalid"),
        ({"setpos": "setpos 1 2 3; setang 4 5" + " " * 300}, "setpos_invalid"),
        ({"video_url": "http://example.com/clip"}, "url_invalid"),
        ({"video_url": "javascript:alert(1)"}, "url_invalid"),
        ({"video_url": "https://"}, "url_invalid"),
        ({"video_url": "https://exa mple.com"}, "url_invalid"),
        ({"video_url": 'https://example.com/"onmouseover="x'}, "url_invalid"),
        ({"video_url": "https://example.com/<script>"}, "url_invalid"),
        ({"video_url": "https://user@example.com/"}, "url_invalid"),
        ({"video_url": "https://example.com/\njavascript:alert(1)"}, "url_invalid"),
        ({"video_url": "https://example.com/" + "a" * 281}, "url_invalid"),
    ],
)
def test_a_lineup_that_breaks_a_rule_is_refused(
    people: People, changes: dict[str, Any], code: str
) -> None:
    setup_team(people)
    refused = people.call(OWNER, "POST", f"{BOOK}/lineups", json=lineup(**changes))
    assert detail(refused) == (422, code)
    assert count(people.db, "team_lineup") == 0
    # The same rule holds when a lineup is replaced, which then stays as it was.
    made = post(people, OWNER, f"{BOOK}/lineups", lineup())
    refused = people.call(OWNER, "PUT", f"{BOOK}/lineups/{made['id']}", json=lineup(**changes))
    assert detail(refused) == (422, code)
    assert listed(people, OWNER, f"{BOOK}/lineups") == [made]


def test_what_may_be_left_empty(people: People) -> None:
    setup_team(people)
    made = post(
        people,
        OWNER,
        f"{BOOK}/lineups",
        {
            "map": "de_nuke",
            "side": "CT",
            "site": "B",
            "grenade": "he",
            "throw": "stand",
            "title": "x",
            "setpos": "  ",
            "video_url": "",
        },
    )
    assert (made["from_text"], made["aim_text"], made["setpos"], made["video_url"]) == (
        "",
        "",
        None,
        None,
    )
    longest = "https://example.com/" + "a" * 280
    assert post(people, OWNER, f"{BOOK}/lineups", lineup(video_url=longest))["video_url"] == longest


def test_the_lists_need_a_known_map(people: People) -> None:
    setup_team(people)
    for kind in ("lineups", "strats", "execs"):
        unknown = people.call(OWNER, "GET", f"{BOOK}/{kind}", params={"map": "de_office"})
        assert detail(unknown) == (422, "map_invalid")
        assert people.call(OWNER, "GET", f"{BOOK}/{kind}").status_code == 422
        nul = people.call(OWNER, "GET", f"{BOOK}/{kind}", params={"map": "de_\x00"})
        assert detail(nul) == (422, "map_invalid")


# ===========================================================================================
# Who reads, who writes
# ===========================================================================================


def test_reading_takes_matches_read_and_writing_takes_stratbook_edit(people: People) -> None:
    team = setup_team(people)
    made = post(people, OWNER, f"{BOOK}/lineups", lineup())
    plan = post(people, OWNER, f"{BOOK}/strats", strat())
    split = post(people, OWNER, f"{BOOK}/execs", execute())

    # A player reads the matches, so the stratbook; the role does not write it.
    for kind, body, element in (
        ("lineups", lineup(), made),
        ("strats", strat(), plan),
        ("execs", execute(), split),
    ):
        assert listed(people, MEMBER, f"{BOOK}/{kind}") == [element]
        assert detail(people.call(MEMBER, "POST", f"{BOOK}/{kind}", json=body)) == (
            403,
            "forbidden",
        )
        replaced = people.call(MEMBER, "PUT", f"{BOOK}/{kind}/{element['id']}", json=body)
        assert detail(replaced) == (403, "forbidden")
        deleted = people.call(MEMBER, "DELETE", f"{BOOK}/{kind}/{element['id']}")
        assert detail(deleted) == (403, "forbidden")
        # Someone who is not a member learns nothing, not even that the team exists.
        assert detail(people.call(OTHER, "GET", f"{BOOK}/{kind}", params={"map": "de_mirage"})) == (
            404,
            "team_not_found",
        )
        assert detail(people.call(OTHER, "POST", f"{BOOK}/{kind}", json=body)) == (
            404,
            "team_not_found",
        )
        gone = people.call(OTHER, "DELETE", f"{BOOK}/{kind}/{element['id']}")
        assert detail(gone) == (404, "team_not_found")
    assert detail(people.call(OTHER, "GET", BOOK)) == (404, "team_not_found")

    # The database says the same to the API role, whatever a route would do.
    member, outsider = people.user_id(MEMBER), people.user_id(OTHER)
    save = (
        "SELECT save_team_lineup(%s, NULL, 'de_mirage', 'T', 'A', 'smoke', 'stand', 'x', '', '', "
        "NULL, NULL, NULL)"
    )
    assert outcome(member, save, (team["id"],)) == "forbidden"
    assert outcome(outsider, save, (team["id"],)) == "team_not_found"
    assert outcome(member, "SELECT delete_team_lineup(%s, %s)", (team["id"], made["id"])) == (
        "forbidden"
    )
    assert outcome(member, "SELECT delete_team_strat(%s, %s)", (team["id"], plan["id"])) == (
        "forbidden"
    )
    assert outcome(member, "SELECT delete_team_exec(%s, %s)", (team["id"], split["id"])) == (
        "forbidden"
    )
    for table in TABLES:
        assert outcome(member, f"DELETE FROM {table}") == "denied", table
        assert outcome(member, f"UPDATE {table} SET workspace_id = workspace_id") == "denied", table
    assert (
        outcome(
            member,
            "INSERT INTO team_lineup (workspace_id, map, side, site, grenade, throw, title) "
            "VALUES (%s, 'de_mirage', 'T', 'A', 'smoke', 'stand', 'x')",
            (team["id"],),
        )
        == "denied"
    )
    for helper in (
        "SELECT team_stratbook_who(%s, NULL, '{}', '{}')",
        "SELECT team_stratbook_clip(%s, NULL, NULL)",
    ):
        assert outcome(member, helper, (team["id"],)) == "denied", helper
    with as_api(outsider) as conn:
        for table in TABLES:
            assert conn.execute(f"SELECT count(*) FROM {table}").fetchone() == (0,), table

    # A role that does not read the team's matches reads no stratbook.
    people.db.execute(
        "INSERT INTO workspace_role (workspace_id, name, permissions) "
        "VALUES (%s, 'scheduler', '{roster.edit}')",
        (team["id"],),
    )
    people.db.execute(
        "UPDATE membership SET role_id = (SELECT id FROM workspace_role "
        "WHERE workspace_id = %s AND name = 'scheduler') WHERE workspace_id = %s AND user_id = %s",
        (team["id"], team["id"], people.user_id(VIEWER)),
    )
    assert detail(people.call(VIEWER, "GET", BOOK)) == (403, "forbidden")
    for kind in ("lineups", "strats", "execs"):
        blind = people.call(VIEWER, "GET", f"{BOOK}/{kind}", params={"map": "de_mirage"})
        assert detail(blind) == (403, "forbidden")
    assert detail(people.call(VIEWER, "POST", f"{BOOK}/lineups", json=lineup())) == (
        403,
        "forbidden",
    )
    with as_api(people.user_id(VIEWER)) as conn:
        for table in TABLES:
            assert conn.execute(f"SELECT count(*) FROM {table}").fetchone() == (0,), table
    assert outcome(people.user_id(VIEWER), save, (team["id"],)) == "forbidden"


def test_a_team_reads_and_touches_nothing_of_another(people: People) -> None:
    one = setup_team(people)
    two = team_two(people)
    ours = post(people, OWNER, f"{BOOK}/lineups", lineup(title="ours"))
    theirs = post(people, OTHER, f"{BOOK_TWO}/lineups", lineup(title="theirs"))
    their_clip = add_clip(people.db, two["id"])
    their_exec = post(
        people,
        OTHER,
        f"{BOOK_TWO}/execs",
        execute(
            tasks=[{"who": None, "text": "their smoke", "lineup_id": theirs["id"]}],
            clip_id=their_clip,
        ),
    )
    their_strat = post(
        people, OTHER, f"{BOOK_TWO}/strats", strat(steps=[{"who": None, "text": "their plan"}])
    )

    # The owner of team one is not in team two: its routes do not exist for them.
    for kind in ("lineups", "strats", "execs"):
        hidden = people.call(OWNER, "GET", f"{BOOK_TWO}/{kind}", params={"map": "de_mirage"})
        assert detail(hidden) == (404, "team_not_found")
    assert detail(people.call(OWNER, "GET", BOOK_TWO)) == (404, "team_not_found")
    # Nor do team two's elements exist under team one's address.
    assert [e["id"] for e in listed(people, OWNER, f"{BOOK}/lineups")] == [ours["id"]]
    assert listed(people, OWNER, f"{BOOK}/execs") == []
    assert listed(people, OWNER, f"{BOOK}/strats") == []
    for kind, element, body, code in (
        ("lineups", theirs, lineup(), "lineup_not_found"),
        ("strats", their_strat, strat(), "strat_not_found"),
        ("execs", their_exec, execute(), "exec_not_found"),
    ):
        replaced = people.call(OWNER, "PUT", f"{BOOK}/{kind}/{element['id']}", json=body)
        assert detail(replaced) == (404, code)
        deleted = people.call(OWNER, "DELETE", f"{BOOK}/{kind}/{element['id']}")
        assert detail(deleted) == (404, code)
    # A clip or a lineup of another team cannot be borrowed, carried or not.
    spare = add_clip(people.db, two["id"])
    for clip in (their_clip, spare):
        borrowed = people.call(OWNER, "POST", f"{BOOK}/lineups", json=lineup(clip_id=clip))
        assert detail(borrowed) == (404, "clip_not_found")
    linked = people.call(
        OWNER,
        "POST",
        f"{BOOK}/execs",
        json=execute(tasks=[{"text": "x", "lineup_id": theirs["id"]}]),
    )
    assert detail(linked) == (422, "lineup_invalid")
    named = people.call(
        OWNER,
        "POST",
        f"{BOOK}/strats",
        json=strat(
            steps=[{"who": {"kind": "player", "user_id": people.user_id(OTHER)}, "text": "x"}]
        ),
    )
    assert detail(named) == (422, "who_invalid")

    # Under row-level security, as the API role: only one's own team's rows.
    owner_one = people.user_id(OWNER)
    with as_api(owner_one) as conn:
        assert conn.execute("SELECT title FROM team_lineup").fetchall() == [("ours",)]
        for table in ("team_strat", "team_strat_step", "team_exec", "team_exec_task"):
            assert conn.execute(f"SELECT count(*) FROM {table}").fetchone() == (0,), table
    with as_api(people.user_id(OTHER)) as conn:
        assert conn.execute("SELECT title FROM team_lineup").fetchall() == [("theirs",)]
        assert conn.execute("SELECT body FROM team_exec_task").fetchall() == [("their smoke",)]
        assert conn.execute("SELECT body FROM team_strat_step").fetchall() == [("their plan",)]
    save = (
        "SELECT save_team_lineup(%s, %s, 'de_mirage', 'T', 'A', 'smoke', 'stand', 'x', '', '', "
        "NULL, NULL, NULL)"
    )
    assert outcome(owner_one, save, (two["id"], None)) == "team_not_found"
    assert outcome(owner_one, save, (one["id"], theirs["id"])) == "lineup_not_found"
    assert outcome(owner_one, "SELECT delete_team_exec(%s, %s)", (two["id"], their_exec["id"])) == (
        "team_not_found"
    )
    assert outcome(owner_one, "SELECT delete_team_exec(%s, %s)", (one["id"], their_exec["id"])) == (
        "exec_not_found"
    )

    # A member of both teams reads each stratbook under its own address only.
    assert [e["title"] for e in listed(people, VIEWER, f"{BOOK}/lineups")] == ["ours"]
    assert [e["title"] for e in listed(people, VIEWER, f"{BOOK_TWO}/lineups")] == ["theirs"]
    assert count(people.db, "team_lineup") == 2


# ===========================================================================================
# Strats
# ===========================================================================================


def test_a_strat_keeps_its_steps_in_order_and_who_each_is_for(people: People) -> None:
    setup_team(people)
    name(people.db, MEMBER, "Member")
    member = people.user_id(MEMBER)
    made = post(
        people,
        OWNER,
        f"{BOOK}/strats",
        strat(
            kind="pistol",
            steps=[
                {"who": None, "text": " default  spread "},
                {"who": {"kind": "role", "role": "awp"}, "text": "hold mid"},
                {
                    "who": {"kind": "player", "user_id": member.upper(), "name": "ignored"},
                    "text": "lurk",
                },
                {"text": "regroup at 0:40"},
            ],
            notes="  first line\r\nsecond <b>line</b>\n ",
            tags=["Anti  eco", "slow"],
        ),
    )
    assert made["kind"] == "pistol"
    assert made["steps"] == [
        {"who": None, "text": "default spread"},
        {"who": {"kind": "role", "role": "awp"}, "text": "hold mid"},
        {"who": {"kind": "player", "user_id": member, "name": "Member"}, "text": "lurk"},
        {"who": None, "text": "regroup at 0:40"},
    ]
    assert made["notes"] == "first line\nsecond <b>line</b>"
    assert made["tags"] == ["Anti eco", "slow"]
    assert listed(people, VIEWER, f"{BOOK}/strats") == [made]

    # Replaced whole: the steps sent are the steps kept.
    changed = people.call(
        OWNER,
        "PUT",
        f"{BOOK}/strats/{made['id']}",
        json=strat(steps=[{"who": {"kind": "role", "role": "igl"}, "text": "call it"}]),
    )
    assert changed.status_code == 200, changed.text
    after = changed.json()
    assert after["steps"] == [{"who": {"kind": "role", "role": "igl"}, "text": "call it"}]
    assert (after["kind"], after["notes"], after["tags"]) == ("default", "", [])
    assert count(people.db, "team_strat_step") == 1
    assert people.call(OWNER, "DELETE", f"{BOOK}/strats/{made['id']}").status_code == 204
    assert count(people.db, "team_strat_step") == 0
    assert detail(people.call(OWNER, "DELETE", f"{BOOK}/strats/{made['id']}")) == (
        404,
        "strat_not_found",
    )


def bad_strats() -> list[tuple[dict[str, Any], str]]:
    step = {"who": None, "text": "x"}
    return [
        ({"map": "de_office"}, "map_invalid"),
        ({"side": "both"}, "map_invalid"),
        ({"kind": "rush"}, "text_invalid"),
        ({"title": ""}, "title_invalid"),
        ({"notes": "x" * 2001}, "text_invalid"),
        ({"notes": "a‮b"}, "text_invalid"),
        ({"tags": ["a"] * 2}, "text_invalid"),
        ({"tags": ["Slow", "slow"]}, "text_invalid"),
        ({"tags": [str(n) for n in range(9)]}, "text_invalid"),
        ({"tags": ["x" * 25]}, "text_invalid"),
        ({"tags": [" "]}, "text_invalid"),
        ({"steps": [step] * 13}, "text_invalid"),
        ({"steps": [{"who": None, "text": " "}]}, "text_invalid"),
        ({"steps": [{"who": None, "text": "x" * 201}]}, "text_invalid"),
        ({"steps": [{"who": {"kind": "role", "role": "coach"}, "text": "x"}]}, "who_invalid"),
        ({"steps": [{"who": {"kind": "role"}, "text": "x"}]}, "who_invalid"),
        ({"steps": [{"who": {"kind": "team"}, "text": "x"}]}, "who_invalid"),
        ({"steps": [{"who": {"kind": "player"}, "text": "x"}]}, "who_invalid"),
        ({"steps": [{"who": {"kind": "player", "user_id": "me"}, "text": "x"}]}, "who_invalid"),
        (
            {"steps": [{"who": {"kind": "player", "user_id": str(uuid.uuid4())}, "text": "x"}]},
            "who_invalid",
        ),
        ({"video_url": "ftp://example.com/x"}, "url_invalid"),
    ]


@pytest.mark.parametrize(("changes", "code"), bad_strats())
def test_a_strat_that_breaks_a_rule_is_refused(
    people: People, changes: dict[str, Any], code: str
) -> None:
    setup_team(people)
    refused = people.call(OWNER, "POST", f"{BOOK}/strats", json=strat(**changes))
    assert detail(refused) == (422, code)
    assert (count(people.db, "team_strat"), count(people.db, "team_strat_step")) == (0, 0)


def test_a_strat_at_its_limits_is_kept(people: People) -> None:
    setup_team(people)
    made = post(
        people,
        OWNER,
        f"{BOOK}/strats",
        strat(
            title="x" * 80,
            steps=[{"who": None, "text": "x" * 200}] * 12,
            notes="x" * 2000,
            tags=[f"{n}" + "x" * 23 for n in range(8)],
        ),
    )
    assert (len(made["steps"]), len(made["tags"]), len(made["notes"])) == (12, 8, 2000)


def test_a_step_is_given_to_a_player_of_the_roster_only(people: People) -> None:
    setup_team(people)
    name(people.db, MEMBER, "Member")
    member = people.user_id(MEMBER)

    def given_to(steam_id: int) -> dict[str, Any]:
        who = {"kind": "player", "user_id": people.user_id(steam_id)}
        return strat(steps=[{"who": who, "text": "x"}])

    # A member who is not on the roster, and someone who is not in the team.
    for steam_id in (VIEWER, OTHER):
        refused = people.call(OWNER, "POST", f"{BOOK}/strats", json=given_to(steam_id))
        assert detail(refused) == (422, "who_invalid")
    made = post(people, OWNER, f"{BOOK}/strats", given_to(MEMBER))
    assert made["steps"][0]["who"] == {"kind": "player", "user_id": member, "name": "Member"}

    # While they are on the roster, a write takes their name as it is now.
    name(people.db, MEMBER, "Member II")
    again = people.call(OWNER, "PUT", f"{BOOK}/strats/{made['id']}", json=given_to(MEMBER))
    assert again.json()["steps"][0]["who"]["name"] == "Member II"

    # Off the roster, the step stays theirs, under the name it had, through later writes of the
    # same strat; they can be given nothing new.
    assert people.call(OWNER, "DELETE", f"{ONE}/roster/{MEMBER}").status_code == 204
    name(people.db, MEMBER, "Member III")
    assert listed(people, OWNER, f"{BOOK}/strats")[0]["steps"][0]["who"]["name"] == "Member II"
    kept = people.call(
        OWNER,
        "PUT",
        f"{BOOK}/strats/{made['id']}",
        json=strat(title="renamed", steps=given_to(MEMBER)["steps"] * 2),
    )
    assert kept.status_code == 200, kept.text
    assert [s["who"] for s in kept.json()["steps"]] == [
        {"kind": "player", "user_id": member, "name": "Member II"}
    ] * 2
    fresh = people.call(OWNER, "POST", f"{BOOK}/strats", json=given_to(MEMBER))
    assert detail(fresh) == (422, "who_invalid")
    assert member not in {p["user_id"] for p in people.call(OWNER, "GET", BOOK).json()["roster"]}
    # Once the step is someone else's, they cannot be put back.
    people.call(OWNER, "PUT", f"{BOOK}/strats/{made['id']}", json=strat())
    back = people.call(OWNER, "PUT", f"{BOOK}/strats/{made['id']}", json=given_to(MEMBER))
    assert detail(back) == (422, "who_invalid")


def test_a_step_is_given_to_a_player_who_agreed_to_the_team(people: People) -> None:
    setup_team(people)
    name(people.db, MEMBER, "Member")
    member = people.user_id(MEMBER)

    def given(title: str) -> dict[str, Any]:
        who = {"kind": "player", "user_id": member}
        return strat(title=title, steps=[{"who": who, "text": "x"}])

    def offered(reader: int) -> set[str]:
        return {p["user_id"] for p in people.call(reader, "GET", BOOK).json()["roster"]}

    made = post(people, OWNER, f"{BOOK}/strats", given("one"))
    assert member in offered(OWNER)
    assert offered(VIEWER) == set()  # listed to those who may write
    people.db.execute("UPDATE membership SET agreed_version = NULL WHERE user_id = %s", (member,))
    assert offered(OWNER) == {people.user_id(OWNER), people.user_id(NEWCOMER)}
    fresh = people.call(OWNER, "POST", f"{BOOK}/strats", json=given("two"))
    assert detail(fresh) == (422, "who_invalid")
    # The step already theirs stays, through later writes.
    kept = people.call(OWNER, "PUT", f"{BOOK}/strats/{made['id']}", json=given("renamed"))
    assert kept.status_code == 200, kept.text
    assert kept.json()["steps"][0]["who"]["user_id"] == member


# ===========================================================================================
# Execs
# ===========================================================================================


def test_an_exec_keeps_its_tasks_their_lineups_and_its_steps(people: People) -> None:
    setup_team(people)
    name(people.db, NEWCOMER, "Newcomer")
    smoke = post(people, OWNER, f"{BOOK}/lineups", lineup(title="Stairs"))
    flash = post(people, OWNER, f"{BOOK}/lineups", lineup(title="Pop", grenade="flash"))
    elsewhere = post(people, OWNER, f"{BOOK}/lineups", lineup(map="de_nuke"))
    newcomer = people.user_id(NEWCOMER)
    made = post(
        people,
        OWNER,
        f"{BOOK}/execs",
        execute(
            timing=" 1:20 ",
            tasks=[
                {
                    "who": {"kind": "role", "role": "support"},
                    "text": "smoke stairs",
                    "lineup_id": smoke["id"],
                },
                {
                    "who": {"kind": "player", "user_id": newcomer},
                    "text": "pop flash",
                    "lineup_id": flash["id"].upper(),
                },
                {"who": None, "text": "go on the flash", "lineup_id": None},
            ],
            steps=["  smokes  land ", "flash", "plant for long"],
            notes="trade the entry",
        ),
    )
    assert (made["site"], made["timing"], made["notes"]) == ("A", "1:20", "trade the entry")
    assert made["tasks"] == [
        {
            "who": {"kind": "role", "role": "support"},
            "text": "smoke stairs",
            "lineup_id": smoke["id"],
        },
        {
            "who": {"kind": "player", "user_id": newcomer, "name": "Newcomer"},
            "text": "pop flash",
            "lineup_id": flash["id"],
        },
        {"who": None, "text": "go on the flash", "lineup_id": None},
    ]
    assert made["steps"] == ["smokes land", "flash", "plant for long"]
    assert listed(people, VIEWER, f"{BOOK}/execs") == [made]

    # A lineup of another map, or one that does not exist, is not a task's.
    for wrong in (elsewhere["id"], str(uuid.uuid4()), "not-a-lineup"):
        refused = people.call(
            OWNER,
            "PUT",
            f"{BOOK}/execs/{made['id']}",
            json=execute(tasks=[{"text": "x", "lineup_id": wrong}]),
        )
        assert detail(refused) == (422, "lineup_invalid")
    assert listed(people, OWNER, f"{BOOK}/execs") == [made]

    # A deleted lineup leaves the task, without it; so does one that moves to another map.
    assert people.call(OWNER, "DELETE", f"{BOOK}/lineups/{smoke['id']}").status_code == 204
    moved = people.call(
        OWNER,
        "PUT",
        f"{BOOK}/lineups/{flash['id']}",
        json=lineup(title="Pop", grenade="flash", map="de_nuke"),
    )
    assert moved.status_code == 200, moved.text
    [after] = listed(people, OWNER, f"{BOOK}/execs")
    assert [(t["text"], t["lineup_id"]) for t in after["tasks"]] == [
        ("smoke stairs", None),
        ("pop flash", None),
        ("go on the flash", None),
    ]
    # A lineup changed on its own map keeps its tasks.
    stay = post(people, OWNER, f"{BOOK}/lineups", lineup(title="Stay"))
    people.call(
        OWNER,
        "PUT",
        f"{BOOK}/execs/{made['id']}",
        json=execute(tasks=[{"text": "x", "lineup_id": stay["id"]}]),
    )
    people.call(OWNER, "PUT", f"{BOOK}/lineups/{stay['id']}", json=lineup(title="Stays"))
    assert listed(people, OWNER, f"{BOOK}/execs")[0]["tasks"][0]["lineup_id"] == stay["id"]

    assert people.call(OWNER, "DELETE", f"{BOOK}/execs/{made['id']}").status_code == 204
    assert count(people.db, "team_exec_task") == 0
    assert detail(people.call(OWNER, "DELETE", f"{BOOK}/execs/{made['id']}")) == (
        404,
        "exec_not_found",
    )


@pytest.mark.parametrize(
    ("changes", "code"),
    [
        ({"map": "de_office"}, "map_invalid"),
        ({"site": "long"}, "map_invalid"),
        ({"title": "x" * 81}, "title_invalid"),
        ({"timing": "x" * 41}, "text_invalid"),
        ({"notes": "x" * 2001}, "text_invalid"),
        ({"steps": ["x"] * 13}, "text_invalid"),
        ({"steps": [""]}, "text_invalid"),
        ({"steps": ["x" * 201]}, "text_invalid"),
        ({"tasks": [{"text": "x"}] * 13}, "text_invalid"),
        ({"tasks": [{"text": ""}]}, "text_invalid"),
        ({"tasks": [{"text": "x", "who": {"kind": "role", "role": "boss"}}]}, "who_invalid"),
        ({"video_url": "https://example.com/ x"}, "url_invalid"),
    ],
)
def test_an_exec_that_breaks_a_rule_is_refused(
    people: People, changes: dict[str, Any], code: str
) -> None:
    setup_team(people)
    refused = people.call(OWNER, "POST", f"{BOOK}/execs", json=execute(**changes))
    assert detail(refused) == (422, code)
    assert (count(people.db, "team_exec"), count(people.db, "team_exec_task")) == (0, 0)


# ===========================================================================================
# Clips
# ===========================================================================================


def test_a_clip_is_carried_by_one_element_and_goes_with_it(people: People) -> None:
    team = setup_team(people)
    pending = add_clip(people.db, team["id"])
    ready = add_clip(people.db, team["id"], ready=True)
    made = post(people, OWNER, f"{BOOK}/lineups", lineup(clip_id=pending))
    assert made["clip_id"] == pending
    assert made["clip"] == {
        "id": pending,
        "status": "pending",
        "duration_ms": None,
        "has_thumbnail": False,
    }

    # Carried already: no other element takes it, of any kind.
    for kind, body in (("lineups", lineup()), ("strats", strat()), ("execs", execute())):
        taken = people.call(OWNER, "POST", f"{BOOK}/{kind}", json={**body, "clip_id": pending})
        assert detail(taken) == (409, "clip_in_use")
    other = post(people, OWNER, f"{BOOK}/strats", strat())
    taken = people.call(OWNER, "PUT", f"{BOOK}/strats/{other['id']}", json=strat(clip_id=pending))
    assert detail(taken) == (409, "clip_in_use")
    unknown = people.call(OWNER, "POST", f"{BOOK}/lineups", json=lineup(clip_id=str(uuid.uuid4())))
    assert detail(unknown) == (404, "clip_not_found")

    # Written again with the same clip, the lineup keeps it.
    same = people.call(
        OWNER, "PUT", f"{BOOK}/lineups/{made['id']}", json=lineup(title="same", clip_id=pending)
    )
    assert same.json()["clip_id"] == pending
    assert count(people.db, "team_clip") == 2

    # Given another clip, the one it carried is deleted (no file yet: nothing to queue).
    people.db.execute("DELETE FROM job")
    swapped = people.call(OWNER, "PUT", f"{BOOK}/lineups/{made['id']}", json=lineup(clip_id=ready))
    assert swapped.json()["clip"] == {
        "id": ready,
        "status": "ready",
        "duration_ms": 12000,
        "has_thumbnail": True,
    }
    assert people.db.execute("SELECT id::text FROM team_clip").fetchall() == [(ready,)]
    assert count(people.db, "job") == 0

    # Deleted, the lineup takes its clip, whose files the worker deletes next.
    assert people.call(OWNER, "DELETE", f"{BOOK}/lineups/{made['id']}").status_code == 204
    assert count(people.db, "team_clip") == 0
    assert people.db.execute("SELECT kind, payload FROM job").fetchall() == [
        (
            "delete_clip_files",
            {"keys": sorted(f"clips/{team['id']}/{ready}.{e}" for e in ("jpg", "mp4"))},
        )
    ]


def test_a_strat_and_an_exec_carry_a_clip_too(people: People) -> None:
    team = setup_team(people)
    first, second, third = (add_clip(people.db, team["id"]) for _ in range(3))
    plan = post(people, OWNER, f"{BOOK}/strats", strat(clip_id=first))
    split = post(people, OWNER, f"{BOOK}/execs", execute(clip_id=second))
    assert (plan["clip"]["id"], split["clip"]["id"]) == (first, second)
    # Sent without its clip, an element lets it go: the clip is deleted.
    bare = people.call(OWNER, "PUT", f"{BOOK}/strats/{plan['id']}", json=strat())
    assert (bare.json()["clip_id"], bare.json()["clip"]) == (None, None)
    swapped = people.call(OWNER, "PUT", f"{BOOK}/execs/{split['id']}", json=execute(clip_id=third))
    assert swapped.json()["clip_id"] == third
    assert people.db.execute("SELECT id::text FROM team_clip").fetchall() == [(third,)]
    assert people.call(OWNER, "DELETE", f"{BOOK}/execs/{split['id']}").status_code == 204
    assert count(people.db, "team_clip") == 0


def test_a_clip_deleted_on_its_own_leaves_its_element(people: People) -> None:
    team = setup_team(people)
    clip = add_clip(people.db, team["id"])
    made = post(people, OWNER, f"{BOOK}/lineups", lineup(clip_id=clip))
    assert people.call(OWNER, "DELETE", f"{ONE}/clips/{clip}").status_code == 204
    [after] = listed(people, OWNER, f"{BOOK}/lineups")
    assert (after["id"], after["clip_id"], after["clip"]) == (made["id"], None, None)


# ===========================================================================================
# Caps
# ===========================================================================================


def test_a_stratbook_holds_so_many_elements(people: People) -> None:
    team = setup_team(people)
    db = people.db
    db.execute(
        "INSERT INTO team_lineup (workspace_id, map, side, site, grenade, throw, title) "
        "SELECT %s, 'de_nuke', 'T', 'A', 'smoke', 'stand', 'x' FROM generate_series(1, 299)",
        (team["id"],),
    )
    db.execute(
        "INSERT INTO team_strat (workspace_id, map, side, kind, title) "
        "SELECT %s, 'de_nuke', 'T', 'eco', 'x' FROM generate_series(1, 149)",
        (team["id"],),
    )
    db.execute(
        "INSERT INTO team_exec (workspace_id, map, side, site, title) "
        "SELECT %s, 'de_nuke', 'T', 'A', 'x' FROM generate_series(1, 149)",
        (team["id"],),
    )
    for kind, body, table, cap in (
        ("lineups", lineup(), "team_lineup", 300),
        ("strats", strat(), "team_strat", 150),
        ("execs", execute(), "team_exec", 150),
    ):
        last = post(people, OWNER, f"{BOOK}/{kind}", body)
        full = people.call(OWNER, "POST", f"{BOOK}/{kind}", json=body)
        assert detail(full) == (409, "stratbook_full"), kind
        assert count(db, table) == cap
        # Full, the stratbook can still be changed, and a place freed is a place to take.
        assert (
            people.call(OWNER, "PUT", f"{BOOK}/{kind}/{last['id']}", json=body).status_code == 200
        )
        assert people.call(OWNER, "DELETE", f"{BOOK}/{kind}/{last['id']}").status_code == 204
        post(people, OWNER, f"{BOOK}/{kind}", body)
    counts = people.call(OWNER, "GET", BOOK).json()["maps"]
    assert {m["map"]: (m["lineups"], m["strats"], m["execs"]) for m in counts if m["lineups"]} == {
        "de_nuke": (299, 149, 149),
        "de_mirage": (1, 1, 1),
    }
    # Another team's stratbook does not count.
    team_two(people)
    post(people, OTHER, f"{BOOK_TWO}/lineups", lineup())


# ===========================================================================================
# Leaving, erasure, the team's deletion
# ===========================================================================================


def test_an_author_who_leaves_stays_named_and_an_erased_one_does_not(
    people: People, tmp_path: Path
) -> None:
    team = setup_team(people)
    name(people.db, MEMBER, "Member")
    name(people.db, OWNER, "Owner")
    member = people.user_id(MEMBER)
    promoted = people.call(
        OWNER, "PATCH", f"{ONE}/members/{member}", json={"role_id": role(team, "coach")}
    )
    assert promoted.status_code == 200, promoted.text
    theirs = {"who": {"kind": "player", "user_id": member}, "text": "Member lurks"}
    written = {
        "lineups": post(people, MEMBER, f"{BOOK}/lineups", lineup(title="by Member")),
        "strats": post(people, MEMBER, f"{BOOK}/strats", strat(steps=[theirs])),
        "execs": post(people, MEMBER, f"{BOOK}/execs", execute(tasks=[theirs])),
    }
    by_owner = post(
        people, OWNER, f"{BOOK}/strats", strat(title="by Owner", steps=[theirs, theirs])
    )
    assert {e["author_name"] for e in written.values()} == {"Member"}

    # Another editor's write leaves the author; the author's own refreshes their name.
    edited = people.call(
        OWNER, "PUT", f"{BOOK}/lineups/{written['lineups']['id']}", json=lineup(title="edited")
    )
    assert (edited.json()["title"], edited.json()["author_name"]) == ("edited", "Member")
    name(people.db, MEMBER, "Member II")
    renamed = people.call(
        MEMBER, "PUT", f"{BOOK}/lineups/{written['lineups']['id']}", json=lineup(title="mine")
    )
    assert renamed.json()["author_name"] == "Member II"

    # Leaving changes nothing: the elements stay signed, the steps stay theirs.
    assert people.call(MEMBER, "DELETE", f"{ONE}/members/{member}").status_code == 204
    assert detail(people.call(MEMBER, "GET", BOOK)) == (404, "team_not_found")
    assert listed(people, OWNER, f"{BOOK}/lineups")[0]["author_name"] == "Member II"
    for kind, steps in (("strats", "steps"), ("execs", "tasks")):
        for element in listed(people, OWNER, f"{BOOK}/{kind}"):
            assert element["author_name"] == (
                "Owner" if element["title"] == "by Owner" else "Member"
            )
            assert {s["who"]["name"] for s in element[steps]} == {"Member"}

    # Erased: no author, no name, the steps are the whole team's; the texts stay as written.
    assert people.call(MEMBER, "POST", "/me/erase", json={"confirm": True}).status_code == 202
    erase_player(people.db, LocalStore(tmp_path), MEMBER)
    [anonymous] = listed(people, OWNER, f"{BOOK}/lineups")
    assert (anonymous["author_name"], anonymous["title"]) == (None, "mine")
    for kind, steps in (("strats", "steps"), ("execs", "tasks")):
        for element in listed(people, OWNER, f"{BOOK}/{kind}"):
            assert element["author_name"] == ("Owner" if element["title"] == "by Owner" else None)
            assert [(s["who"], s["text"]) for s in element[steps]] == [
                (None, "Member lurks")
            ] * len(element[steps])
    for table in ("team_lineup", "team_strat", "team_exec"):
        rows = people.db.execute(
            f"SELECT count(*) FROM {table} WHERE author_id = %s OR author_name LIKE 'Member%%'",
            (member,),
        ).fetchone()
        assert rows == (0,), table
    for table in ("team_strat_step", "team_exec_task"):
        rows = people.db.execute(
            f"SELECT count(*) FROM {table} WHERE who_user IS NOT NULL OR who_name IS NOT NULL"
        ).fetchone()
        assert rows == (0,), table
    assert count(people.db, "team_strat_step") == 3
    assert people.db.execute(
        "SELECT count(*) FROM app_user WHERE steam_id = %s", (MEMBER,)
    ).fetchone() == (0,)
    # The stratbook is still the team's to change.
    kept = people.call(
        OWNER, "PUT", f"{BOOK}/strats/{by_owner['id']}", json=strat(title="by Owner")
    )
    assert kept.status_code == 200, kept.text
    back = people.call(OWNER, "PUT", f"{BOOK}/strats/{by_owner['id']}", json=strat(steps=[theirs]))
    assert detail(back) == (422, "who_invalid")


def test_a_name_cannot_outlive_its_account(people: People) -> None:
    """The tables' own checks, for whoever writes them: a name without its account is refused,
    so an account cannot be deleted while one of its names stays in a stratbook."""
    team = setup_team(people)
    member = people.user_id(MEMBER)
    who = {"who": {"kind": "player", "user_id": member}, "text": "x"}
    post(people, OWNER, f"{BOOK}/strats", strat(steps=[who]))
    post(people, OWNER, f"{BOOK}/execs", execute(tasks=[who]))
    for statement in (
        "UPDATE team_strat SET author_id = NULL",
        "UPDATE team_exec SET author_id = NULL",
        "UPDATE team_strat_step SET who_user = NULL",
        "UPDATE team_exec_task SET who_user = NULL",
        "UPDATE team_strat_step SET who_role = 'igl'",
        "UPDATE team_exec_task SET who_role = 'igl'",
    ):
        with pytest.raises(psycopg.errors.CheckViolation):
            people.db.execute(statement)
    for statement in (
        "UPDATE team_strat SET video_url = 'javascript:alert(1)'",
        "INSERT INTO team_lineup (workspace_id, map, side, site, grenade, throw, title, setpos) "
        f"VALUES ('{team['id']}', 'de_mirage', 'T', 'A', 'smoke', 'stand', 'x', 'quit')",
    ):
        with pytest.raises(psycopg.errors.CheckViolation):
            people.db.execute(statement)


def test_deleting_the_team_deletes_its_stratbook_and_its_clips(people: People) -> None:
    team = setup_team(people)
    two = team_two(people)
    clip = add_clip(people.db, team["id"], ready=True)
    smoke = post(people, OWNER, f"{BOOK}/lineups", lineup(clip_id=clip))
    who = {"kind": "player", "user_id": people.user_id(MEMBER)}
    post(people, OWNER, f"{BOOK}/strats", strat(steps=[{"who": who, "text": "x"}]))
    post(
        people,
        OWNER,
        f"{BOOK}/execs",
        execute(tasks=[{"who": who, "text": "x", "lineup_id": smoke["id"]}], steps=["x"]),
    )
    kept = post(people, OTHER, f"{BOOK_TWO}/lineups", lineup(title="kept"))
    kept_clip = add_clip(people.db, two["id"])

    people.db.execute("DELETE FROM job")
    assert people.call(OWNER, "DELETE", ONE).status_code == 202
    assert people.db.execute("SELECT id::text FROM team_lineup").fetchall() == [(kept["id"],)]
    for table in TABLES[1:]:
        assert count(people.db, table) == 0, table
    assert people.db.execute("SELECT id::text FROM team_clip").fetchall() == [(kept_clip,)]
    jobs = people.db.execute("SELECT payload FROM job WHERE kind = 'delete_clip_files'").fetchall()
    assert jobs == [({"keys": sorted(f"clips/{team['id']}/{clip}.{e}" for e in ("jpg", "mp4"))},)]
