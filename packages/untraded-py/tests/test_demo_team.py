# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: MIT
"""The demo's team: the demo's own matches with the same roster on the protagonist's side,
fresh opponents in every match, and nothing of the solo demo's identities but the protagonist."""

from __future__ import annotations

import datetime as dt
import itertools
import json
from pathlib import Path

import polars as pl
import pytest

from untraded import demo, demo_team, fixtures
from untraded.parsing import CanonicalMatch

FIXTURES = Path(__file__).parent / "fixtures"
REAL = 76561199000000000


@pytest.fixture(scope="module")
def solo(tmp_path_factory: pytest.TempPathFactory) -> list[demo.DemoMatch]:
    matches = []
    for day, name in enumerate(("premier-half", "premier-abandon", "faceit-bots"), start=1):
        tables = fixtures.read(FIXTURES / name)
        ids = tables["player"]["steamid"].to_list()
        tables = fixtures.replace_players(tables, {i: REAL + i for i in ids})
        tables["match"] = tables["match"].with_columns(
            pl.lit(dt.date(2026, 10, day)).alias("played_at")
        )
        matches.append(tables)
    built = demo.build(matches, REAL + 1, dt.datetime(2026, 10, 31, 12, tzinfo=dt.UTC))
    root = tmp_path_factory.mktemp("demo")
    demo.write(built, root)
    return demo.read(root)  # as `untraded demo team` reads it


def test_the_team_has_the_same_roster_and_new_opponents(solo: list[demo.DemoMatch]) -> None:
    team = demo_team.build(solo)
    roster = {p.steam_id for p in demo_team.PEOPLE if p.roster is not None}
    solo_ids = {s for m in solo for s in m.tables["player"]["steamid"].to_list()}
    opponents: list[set[int]] = []
    assert len(team.matches) == len(solo)
    for match, source in zip(team.matches, solo, strict=True):
        players = match.tables["player"]
        side = players.filter(pl.col("steamid") == demo.PROTAGONIST)["team"][0]
        ours = set(players.filter(pl.col("team") == side)["steamid"].to_list())
        theirs = set(players.filter(pl.col("team") != side)["steamid"].to_list())
        assert demo.PROTAGONIST in ours
        assert ours <= roster
        assert all(demo_team.OPPONENT_BASE <= s < demo.REAL_LOWEST for s in theirs)
        # Nobody of the solo demo but the protagonist, in any table holding a steamid.
        for table, columns in fixtures.PLAYER_COLUMNS.items():
            for column in columns:
                values = match.tables[table][column]
                values = values.explode() if values.dtype == pl.List else values
                assert not (set(values.drop_nulls().to_list()) & solo_ids) - {demo.PROTAGONIST, 0}
        opponents.append(theirs)
        # The real match: same rounds, kills and damage.
        for table in ("round", "kill", "damage", "grenade", "shot"):
            assert match.tables[table].height == source.tables[table].height
        assert match.match_id != source.match_id
        # The same evening as its solo match: the team's space and the solo one agree.
        assert match.played_at == source.played_at
        info = match.tables["match"].row(0, named=True)
        assert info["mode"] == match.mode
        assert info["played_at"] == match.played_at.date()
        others = players.filter(pl.col("steamid") != demo.PROTAGONIST)
        assert others["rank"].null_count() == others.height
    for a, b in itertools.pairwise(opponents):
        assert not a & b  # an opponent is never met twice
    # The same build gives the same ids: the import is replayable.
    assert [m.match_id for m in demo_team.build(solo).matches] == [m.match_id for m in team.matches]


def test_invented_names_are_not_the_solo_demos() -> None:
    solo_names = set(demo.PSEUDOS) | {demo.PROTAGONIST_NAME}
    team_names = {p.name for p in demo_team.PEOPLE if p is not demo_team.OWNER}
    assert not team_names & solo_names
    assert not set(demo_team.OPPONENT_NAMES) & (solo_names | team_names)
    ids = [p.steam_id for p in demo_team.PEOPLE]
    assert len(set(ids)) == len(ids)
    assert all(demo.FAKE_STEAM_BASE < i < demo.REAL_LOWEST for i in ids)


def test_the_review_points_at_real_rounds(solo: list[demo.DemoMatch], tmp_path: Path) -> None:
    team = demo_team.build(solo)
    manifest = json.loads(demo_team.write(team, tmp_path).read_text(encoding="utf-8"))
    rounds = {}
    for entry in manifest["matches"]:
        read = CanonicalMatch.read(tmp_path / "matches" / entry["match_id"])
        assert read.match_id == entry["match_id"]
        rounds[entry["match_id"]] = {
            r["round"]: (r["start_tick"], r["end_tick"])
            for r in read.tables()["round"].iter_rows(named=True)
        }
    people = {p["steam_id"]: p for p in manifest["people"]}
    assert manifest["comments"]
    for c in manifest["comments"]:
        start, end = rounds[c["match_id"]][c["round"]]
        assert c["tick"] is None or start <= c["tick"] <= end
        assert people[c["author"]]["role"] in ("coach", "player")
        assert 1 <= len(c["body"]) <= 2000
    for t in manifest["tags"]:
        assert t["round"] in rounds[t["match_id"]]
        assert all(1 <= len(label) <= 32 for label in t["labels"])
    assert [p["name"] for p in manifest["playlists"]] == [p[0][0] for p in demo_team.PLAYLISTS]
    for p in manifest["playlists"]:
        assert all(r["round"] in rounds[r["match_id"]] for r in p["rounds"])
    assert {m["sent_by"] for m in manifest["matches"]} <= set(people)


def test_a_retake_and_a_post_plant_are_found() -> None:
    tables = fixtures.read(FIXTURES / "premier-half")
    rows = tables["round"]
    side = str(rows["ct_team"][0])
    found = demo_team.moments(tables, side)
    planted = rows.filter(pl.col("bomb_planted_tick").is_not_null())
    assert {m.round for m in found} >= set(planted["round"].to_list())
    for m in found:
        r = rows.filter(pl.col("round") == m.round).row(0, named=True)
        if m.kind.startswith("retake"):
            assert r["ct_team"] == side
            assert m.tick in (r["bomb_planted_tick"], None)
        if m.kind.startswith("post_plant"):
            assert r["t_team"] == side
        assert m.kind.endswith("_won") == (r["winner_team"] == side)


def test_a_reply_comes_after_its_message_the_same_evening(solo: list[demo.DemoMatch]) -> None:
    team = demo_team.build(solo)
    ends = {}
    for m in team.matches:
        info = m.tables["match"].row(0, named=True)
        ends[m.match_id] = (
            m.played_at + dt.timedelta(seconds=info["ticks"] / info["tickrate"]),
            m.played_at,
        )
    coach = demo_team.COACH.steam_id
    assert any(c.author != coach for c in team.comments)
    for previous, c in itertools.pairwise(team.comments):
        if c.author == coach:
            continue
        # The site orders a round's comments by instant, then by time: the reply sits on its
        # message's instant, written after it.
        assert previous.author == coach
        assert (previous.match_id, previous.round, previous.tick) == (c.match_id, c.round, c.tick)
        assert dt.datetime.fromisoformat(previous.at) < dt.datetime.fromisoformat(c.at)
    for c in team.comments:
        ended, played = ends[c.match_id]
        at = dt.datetime.fromisoformat(c.at)
        assert at > ended
        assert at.astimezone(dt.UTC).date() == played.astimezone(dt.UTC).date()


def test_a_late_match_is_reviewed_before_midnight() -> None:
    played = dt.datetime(2026, 10, 3, 22, 30, tzinfo=dt.UTC)
    ended = played + dt.timedelta(minutes=50)
    times = demo_team._times(ended, played, 2)
    assert times == sorted(times)
    assert times[0] >= ended
    assert times[-1] + demo_team.REPLIED_AFTER < dt.datetime(2026, 10, 4, tzinfo=dt.UTC)
    # Ending too late for that, never before the match ended.
    late = played + dt.timedelta(minutes=80)
    assert demo_team._times(late, played, 2)[0] == late


def test_playlists_name_distinct_rounds_of_the_right_kind(solo: list[demo.DemoMatch]) -> None:
    team = demo_team.build(solo)
    by_id = {m.match_id: m for m in team.matches}
    for playlist, (_, _, kind) in zip(team.playlists, demo_team.PLAYLISTS, strict=True):
        keys = [(r["match_id"], r["round"]) for r in playlist.rounds]
        assert len(keys) == len(set(keys))
        alike = [
            (str(by_id[m].tables["match"]["map"][0]), by_id[m].played_at.date(), r) for m, r in keys
        ]
        assert len(alike) == len(set(alike))
        assert len(keys) <= demo_team.PLAYLIST_ROUNDS
        for match_id in {m for m, _ in keys}:
            assert sum(m == match_id for m, _ in keys) <= demo_team.PLAYLIST_PER_MATCH
        for match_id, number in keys:
            match = by_id[match_id]
            players = match.tables["player"]
            side = players.filter(pl.col("steamid") == demo.PROTAGONIST)["team"][0]
            r = match.tables["round"].filter(pl.col("round") == number).row(0, named=True)
            # "Won" and "Lost" on the site are the team's: a post-plant that worked is won.
            assert (r["winner_team"] == side) == kind.endswith("_won")
            assert r["bomb_planted_tick"] is not None


def test_every_text_of_the_review_has_its_french(
    solo: list[demo.DemoMatch], tmp_path: Path
) -> None:
    french = demo_team.translations()
    manifest = json.loads(
        demo_team.write(demo_team.build(solo), tmp_path).read_text(encoding="utf-8")
    )
    texts = [c["body"] for c in manifest["comments"]]
    texts += [label for t in manifest["tags"] for label in t["labels"]]
    texts += [part for p in manifest["playlists"] for part in (p["name"], p["description"])]
    assert texts
    assert all(t in french for t in texts)
    for en, fr in french.items():
        assert fr
        assert len(fr) <= 2000
        if " " in en and en not in ("good example", "to drill"):
            assert fr != en  # a sentence, said in French
    written = json.loads(
        demo_team.write_translations(tmp_path / "fr.json").read_text(encoding="utf-8")
    )
    assert written == french
