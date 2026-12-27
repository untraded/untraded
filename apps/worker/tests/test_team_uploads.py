# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Demos a team sends for itself (migration 0018), against PostgreSQL: the roster rule at the
parse, the team's access, and what an erasure or the team's deletion leaves. The `premier-half`
fixture has players 1 to 5 on side A and 6 to 10 on side B."""

from __future__ import annotations

import dataclasses
import datetime as dt
import hashlib
import uuid
from pathlib import Path
from typing import Any

import polars as pl
import psycopg
import pytest
from compression import zstd
from test_team_access import _agree_team

from untraded.demofile import DEMO_MAGIC
from untraded.parsing import CanonicalMatch
from untraded_worker import queue
from untraded_worker.erase import drop_team_matches, erase_player
from untraded_worker.jobs import ParseJob
from untraded_worker.store import LocalStore
from untraded_worker.team_access import refresh_matches
from untraded_worker.uploads import IngestUploadJob

pytestmark = pytest.mark.db
SHA = "cd" * 32
COACH = 500  # not a player of the fixture


@pytest.fixture
def db(conn: psycopg.Connection[Any]) -> psycopg.Connection[Any]:
    conn.execute(
        "TRUNCATE match, player, app_user, workspace, metric_definition, metric_current, "
        "invitation CASCADE"
    )
    return conn


@dataclasses.dataclass
class FakeParser:
    canonical: CanonicalMatch

    def __call__(self, path: Path, **_: Any) -> CanonicalMatch:
        return self.canonical


@pytest.fixture
def fake(canonical: CanonicalMatch) -> FakeParser:
    match = canonical.match.with_columns(pl.lit(SHA).alias("match_id"))
    return FakeParser(dataclasses.replace(canonical, match=match))


def _user(db: psycopg.Connection[Any], steam_id: int, *, consents: bool = True) -> uuid.UUID:
    db.execute(
        "INSERT INTO player (steam_id, last_name) VALUES (%s, 'p') ON CONFLICT DO NOTHING",
        (steam_id,),
    )
    row = db.execute(
        "INSERT INTO app_user (steam_id, display_name) VALUES (%s, %s) RETURNING id",
        (steam_id, f"user {steam_id}"),
    ).fetchone()
    assert row is not None
    db.execute(
        "INSERT INTO workspace (kind, name, slug, created_by) VALUES ('personal', 'w', %s, %s)",
        (f"u-{steam_id}", row[0]),
    )
    db.execute(
        "INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by) "
        "VALUES (%s, '2', %s, false, 'test')",
        (row[0], consents),
    )
    return uuid.UUID(str(row[0]))


def _team(
    db: psycopg.Connection[Any], roster: list[int], *, since: str = "2020-01-01"
) -> uuid.UUID:
    """A team as `create_team` makes it, owned by the coach, with `roster` (registered players)
    on its roster since `since`."""
    row = db.execute("SELECT create_team('Team', 'team', %s)", (COACH,)).fetchone()
    assert row is not None
    team = uuid.UUID(str(row[0]))
    for steam_id in roster:
        db.execute(
            "INSERT INTO roster_member (roster_id, steam_id, valid_from) "
            "SELECT id, %s, %s FROM roster WHERE workspace_id = %s",
            (steam_id, since, team),
        )
    _agree_team(db, team, COACH, *roster)
    return team


def _as(db: psycopg.Connection[Any], user: uuid.UUID | None) -> None:
    db.execute("SELECT set_config('app.user_id', %s, false)", (str(user) if user else "",))


def _recorded(db: psycopg.Connection[Any], team: uuid.UUID, sender: uuid.UUID) -> uuid.UUID:
    """What `add_team_upload` records, as `sender`."""
    upload = uuid.uuid4()
    _as(db, sender)
    refused = db.execute(
        "SELECT add_team_upload(%s, %s, 'x.dem', 'scrim', %s, 0, 0)",
        (team, upload, dt.datetime(2026, 11, 1, 20, tzinfo=dt.UTC)),
    ).fetchone()
    _as(db, None)
    assert refused == (None,)
    db.execute("DELETE FROM job")
    return upload


def _team_upload(
    db: psycopg.Connection[Any], team: uuid.UUID, sender: uuid.UUID, demo: str = "demos/a.dem"
) -> uuid.UUID:
    """An upload, then the demo in the store (as `ingest_upload` leaves it)."""
    upload = _recorded(db, team, sender)
    db.execute("UPDATE match SET demo_key = %s, status = 'parsing' WHERE id = %s", (demo, upload))
    return upload


def _parse(
    db: psycopg.Connection[Any], store: LocalStore, fake: FakeParser, match: uuid.UUID
) -> None:
    ParseJob(store, fake)(db, queue.Job(1, "parse", {"match_id": str(match)}, 1, 5))


def _store(tmp_path: Path, *names: str) -> LocalStore:
    (tmp_path / "demos").mkdir(exist_ok=True)
    for name in names:
        (tmp_path / "demos" / name).write_bytes(b"demo")
    return LocalStore(tmp_path)


def _state(db: psycopg.Connection[Any], match: uuid.UUID) -> tuple[Any, ...] | None:
    return db.execute(
        "SELECT m.status::text, m.error, ms.rejected FROM match m "
        "JOIN match_source ms ON ms.match_id = m.id WHERE m.id = %s",
        (match,),
    ).fetchone()


def _access(db: psycopg.Connection[Any], match: uuid.UUID) -> set[tuple[str, str]]:
    rows = db.execute(
        "SELECT w.slug::text, wm.reason::text FROM workspace_match wm "
        "JOIN workspace w ON w.id = wm.workspace_id WHERE wm.match_id = %s",
        (match,),
    ).fetchall()
    return {(row[0], row[1]) for row in rows}


def _side(db: psycopg.Connection[Any], match: uuid.UUID) -> str | None:
    """Our side in the team's match, as the worker wrote it."""
    row = db.execute(
        "SELECT wm.our_team FROM workspace_match wm JOIN workspace w ON w.id = wm.workspace_id "
        "WHERE wm.match_id = %s AND w.kind = 'team'",
        (match,),
    ).fetchone()
    return None if row is None else row[0]


def test_a_coach_who_did_not_play_sends_the_teams_match(
    db: psycopg.Connection[Any], tmp_path: Path, fake: FakeParser
) -> None:
    coach = _user(db, COACH)
    for steam_id in (1, 2, 3):
        _user(db, steam_id)
    team = _team(db, [1, 2, 3])
    store = _store(tmp_path, "a.dem")
    match = _team_upload(db, team, coach)
    _parse(db, store, fake, match)
    assert _state(db, match) == ("ready", None, None)
    # The team's alone: neither the players' own spaces nor their sessions see it.
    assert _access(db, match) == {("team", "team")}
    assert db.execute("SELECT count(*) FROM job WHERE kind = 'session'").fetchone() == (0,)
    sender = db.execute(
        "SELECT u.steam_id FROM upload_sender us JOIN app_user u ON u.id = us.user_id"
    ).fetchall()
    assert sender == [(COACH,)]

    side = _side(db, match)
    assert side in ("A", "B")

    # Leaving the roster later takes neither the match nor its side back from the team.
    db.execute("UPDATE roster_member SET valid_to = '2020-06-01'")
    refresh_matches(db, [match])
    assert _access(db, match) == {("team", "team")}
    assert _side(db, match) == side


def test_three_of_the_roster_on_both_sides_are_refused(
    db: psycopg.Connection[Any], tmp_path: Path, fake: FakeParser
) -> None:
    coach = _user(db, COACH)
    for steam_id in (1, 2, 6, 7):
        _user(db, steam_id)  # three registered players on side B would pass: only two are listed
    team = _team(db, [1, 2, 6])
    store = _store(tmp_path, "a.dem")
    match = _team_upload(db, team, coach)
    _parse(db, store, fake, match)
    assert _state(db, match) == ("unavailable", "not_enough_roster", "not_enough_roster")
    assert not store.exists("demos/a.dem")
    assert _access(db, match) == set()


def test_the_same_demo_is_analysed_once_they_agreed(
    db: psycopg.Connection[Any], tmp_path: Path, fake: FakeParser
) -> None:
    """Sent again, the same file: a refused match keeps neither its demo nor what identifies it."""
    coach = _user(db, COACH)
    for steam_id in (1, 2, 3):
        _user(db, steam_id)
    team = _team(db, [1, 2, 3])
    store, folder = _store(tmp_path), tmp_path / "uploads"
    folder.mkdir()

    demo = DEMO_MAGIC + b"a scrim" * 1000
    sha = pl.lit(hashlib.sha256(demo).hexdigest())
    match = fake.canonical.match.with_columns(sha.alias("match_id"))
    fake.canonical = dataclasses.replace(fake.canonical, match=match)

    def send() -> uuid.UUID:
        upload = _recorded(db, team, coach)
        (folder / f"{upload}.dem.zst").write_bytes(zstd.compress(demo))
        return upload

    def analyse(upload: uuid.UUID) -> None:
        payload = {"match_id": str(upload), "file": f"{upload}.dem.zst"}
        IngestUploadJob(store, folder)(db, queue.Job(1, "ingest_upload", payload, 1, 3))
        _parse(db, store, fake, upload)

    first = send()
    db.execute(
        "DELETE FROM team_agreement WHERE user_id = (SELECT id FROM app_user WHERE steam_id = 3)"
    )
    analyse(first)
    assert _state(db, first) == ("unavailable", "roster_not_agreed", "roster_not_agreed")
    known = db.execute("SELECT sha256, demo_key FROM match WHERE id = %s", (first,)).fetchone()
    assert known is not None
    assert known[0] is None
    assert not store.exists(known[1])

    _agree_team(db, team, 3)
    second = send()
    analyse(second)
    assert _state(db, second) == ("ready", None, None)
    assert _access(db, second) == {("team", "team")}
    assert _state(db, first) == ("unavailable", "roster_not_agreed", "roster_not_agreed")


def test_a_teams_match_needs_three_who_agreed_to_it(
    db: psycopg.Connection[Any], tmp_path: Path, fake: FakeParser
) -> None:
    coach = _user(db, COACH)
    for steam_id in (1, 2, 3):
        _user(db, steam_id)
    team = _team(db, [1, 2, 3])
    store = _store(tmp_path, "a.dem", "b.dem")
    first, second = (_team_upload(db, team, coach, f"demos/{n}.dem") for n in "ab")
    db.execute(
        "DELETE FROM team_agreement WHERE user_id = (SELECT id FROM app_user WHERE steam_id = 3)"
    )
    _parse(db, store, fake, first)
    # 3 of the roster played on one side: what is missing is an agreement.
    assert _state(db, first) == ("unavailable", "roster_not_agreed", "roster_not_agreed")
    _agree_team(db, team, 3)
    _parse(db, store, fake, second)
    assert _state(db, second) == ("ready", None, None)
    side = _side(db, second)
    assert side in ("A", "B")
    # Admitted once, it stays the team's, with its side, whatever becomes of the agreements.
    db.execute("DELETE FROM team_agreement")
    refresh_matches(db, [second])
    assert _access(db, second) == {("team", "team")}
    assert _side(db, second) == side


def test_too_few_of_the_roster_is_said_whatever_the_agreements(
    db: psycopg.Connection[Any], tmp_path: Path, fake: FakeParser
) -> None:
    coach = _user(db, COACH)
    for steam_id in (1, 2, 6):
        _user(db, steam_id)
    team = _team(db, [1, 2, 6])
    store = _store(tmp_path, "a.dem")
    match = _team_upload(db, team, coach)
    # Two of the roster on one side, one of whom has yet to agree: an agreement would not do.
    db.execute(
        "DELETE FROM team_agreement WHERE user_id = (SELECT id FROM app_user WHERE steam_id = 2)"
    )
    _parse(db, store, fake, match)
    assert _state(db, match) == ("unavailable", "not_enough_roster", "not_enough_roster")


def test_a_teams_date_gives_way_to_a_players_own_copy(
    db: psycopg.Connection[Any], tmp_path: Path, fake: FakeParser
) -> None:
    coach = _user(db, COACH)
    player = _user(db, 1)
    for steam_id in (2, 3):
        _user(db, steam_id)
    team = _team(db, [1, 2, 3])
    store = _store(tmp_path, "a.dem", "b.dem")
    sent = _team_upload(db, team, coach)
    _parse(db, store, fake, sent)
    # Player 1 sends the same demo from their own space, with the date they know.
    own = db.execute(
        "INSERT INTO match (mode, played_at, demo_key, status) "
        "VALUES ('faceit', '2026-10-05 20:00+00', 'demos/b.dem', 'parsing') RETURNING id"
    ).fetchone()
    assert own is not None
    source = db.execute(
        "INSERT INTO ingest_source (user_id, kind) VALUES (%s, 'upload') RETURNING id", (player,)
    ).fetchone()
    assert source is not None
    db.execute(
        "INSERT INTO match_source (match_id, kind, external_id, source_id) "
        "VALUES (%s, 'upload', 'own-copy', %s)",
        (own[0], source[0]),
    )
    _parse(db, store, fake, own[0])
    row = db.execute(
        "SELECT mode::text, played_at, ended_at > played_at, "
        "ended_at - played_at < interval '3 hours' FROM match WHERE id = %s",
        (sent,),
    ).fetchone()
    assert row == ("faceit", dt.datetime(2026, 10, 5, 20, tzinfo=dt.UTC), True, True)
    assert _access(db, sent) == {("team", "team"), ("u-1", "own")}


@pytest.mark.parametrize("kind", ["valve_bot", "upload"])
def test_valves_date_replaces_a_players(
    db: psycopg.Connection[Any], tmp_path: Path, fake: FakeParser, kind: str
) -> None:
    """A player sends a match before the collector finds it: it counts for the others at the date
    Valve gives. Only Valve's copy changes the date."""
    store = _store(tmp_path, "a.dem", "b.dem")
    said = dt.datetime(2025, 10, 5, 20, tzinfo=dt.UTC)
    valve = dt.datetime(2026, 10, 5, 20, tzinfo=dt.UTC)
    found = []
    copies = ((1, "upload", said, "a.dem"), (2, kind, valve, "b.dem"))
    for steam_id, source_kind, played_at, demo in copies:
        source = db.execute(
            "INSERT INTO ingest_source (user_id, kind) VALUES (%s, %s) RETURNING id",
            (_user(db, steam_id), source_kind),
        ).fetchone()
        match = db.execute(
            "INSERT INTO match (mode, played_at, demo_key, status) "
            "VALUES ('premier', %s, %s, 'parsing') RETURNING id",
            (played_at, f"demos/{demo}"),
        ).fetchone()
        assert source is not None
        assert match is not None
        db.execute(
            "INSERT INTO match_source (match_id, kind, external_id, source_id) "
            "VALUES (%s, %s, %s, %s)",
            (match[0], source_kind, demo, source[0]),
        )
        found.append(match[0])
    first, second = found
    _parse(db, store, fake, first)
    # The report of the first player, at the date they gave.
    db.execute(
        "WITH s AS (INSERT INTO play_session (steam_id, started_at, ended_at, matches, rounds, "
        "reference_from, reference_to, reference_matches, reference_rounds, enough, params, "
        "reference_kind) VALUES (1, %s, %s, 1, 20, current_date, current_date, 0, 0, false, "
        "'{}', 'none') RETURNING id) "
        "INSERT INTO play_session_match (session_id, match_id) SELECT id, %s FROM s",
        (said, said + dt.timedelta(hours=1), first),
    )
    before = db.execute("SELECT count(*) FROM job WHERE kind = 'session'").fetchone()
    _parse(db, store, fake, second)

    assert db.execute("SELECT id FROM match").fetchall() == [(first,)]
    row = db.execute(
        "SELECT played_at, ended_at > played_at, ended_at - played_at < interval '3 hours' "
        "FROM match WHERE id = %s",
        (first,),
    ).fetchone()
    assert row == (valve if kind == "valve_bot" else said, True, True)
    assert _access(db, first) == {("u-1", "own"), ("u-2", "own")}
    # Each player's session is computed once more, no more often than without a new date.
    after = db.execute("SELECT count(*) FROM job WHERE kind = 'session'").fetchone()
    assert before == (1,)
    assert after == (3,)


def test_the_roster_on_the_date_of_the_match_and_consenting(
    db: psycopg.Connection[Any], tmp_path: Path, fake: FakeParser
) -> None:
    coach = _user(db, COACH)
    _user(db, 1)
    _user(db, 2)
    _user(db, 3, consents=False)  # does not consent to the analysis: not counted
    _user(db, 4)
    _user(db, 5)
    team = _team(db, [1, 2, 3, 5])  # 5 consents: the roster passes the check before the upload
    db.execute("UPDATE roster_member SET valid_to = '2026-10-01' WHERE steam_id = 5")
    db.execute(  # joined after the match (played on Nov 1)
        "INSERT INTO roster_member (roster_id, steam_id, valid_from) "
        "SELECT id, 4, '2026-11-10' FROM roster WHERE workspace_id = %s",
        (team,),
    )
    _agree_team(db, team, 4)
    store = _store(tmp_path, "a.dem")
    match = _team_upload(db, team, coach)
    _parse(db, store, fake, match)
    assert _state(db, match) == ("unavailable", "not_enough_roster", "not_enough_roster")


def test_an_erased_player_leaves_the_teams_match(
    db: psycopg.Connection[Any], tmp_path: Path, fake: FakeParser
) -> None:
    coach = _user(db, COACH)
    for steam_id in (1, 2, 3):
        _user(db, steam_id)
    team = _team(db, [1, 2, 3])
    store = _store(tmp_path, "a.dem")
    match = _team_upload(db, team, coach)
    _parse(db, store, fake, match)
    side = _side(db, match)
    assert side in ("A", "B")

    erased = erase_player(db, store, 1)
    assert erased.matches == 0  # it counted for nobody's account, yet it is the team's
    assert _access(db, match) == {("team", "team")}
    assert store.exists(f"matches/{match}/round.parquet")
    # Their rows of the roster went: the team keeps the side it was admitted with, and with it
    # the match's place in its numbers and record (migration 0025).
    assert db.execute("SELECT count(*) FROM roster_member WHERE steam_id = 1").fetchone() == (0,)
    assert _side(db, match) == side
    refresh_matches(db, [match])  # `untraded-worker refresh-access` too
    assert _side(db, match) == side

    # The sender is erased too (after handing the team over): the history no longer names them.
    db.execute(
        "UPDATE membership SET role_id = (SELECT id FROM workspace_role "
        "WHERE workspace_id = %s AND name = 'coach') WHERE workspace_id = %s",
        (team, team),
    )
    erase_player(db, store, COACH)
    assert db.execute("SELECT count(*) FROM upload_sender").fetchone() == (0,)
    assert _access(db, match) == {("team", "team")}


def test_a_deleted_teams_matches_go_unless_they_count_for_someone(
    db: psycopg.Connection[Any], tmp_path: Path, fake: FakeParser, canonical: CanonicalMatch
) -> None:
    coach = _user(db, COACH)
    player = _user(db, 1)
    for steam_id in (2, 3):
        _user(db, steam_id)
    team = _team(db, [1, 2, 3])
    store = _store(tmp_path, "a.dem", "b.dem")
    alone = _team_upload(db, team, coach)
    _parse(db, store, fake, alone)
    # Another match, which player 1 also sent from their own space: it counts for them.
    other_sha = FakeParser(
        dataclasses.replace(
            canonical, match=canonical.match.with_columns(pl.lit("ef" * 32).alias("match_id"))
        )
    )
    kept = _team_upload(db, team, coach, "demos/b.dem")
    source = db.execute(
        "INSERT INTO ingest_source (user_id, kind) VALUES (%s, 'upload') RETURNING id", (player,)
    ).fetchone()
    assert source is not None
    db.execute(
        "INSERT INTO match_source (match_id, kind, external_id, source_id) "
        "VALUES (%s, 'upload', 'own-copy', %s)",
        (kept, source[0]),
    )
    _parse(db, store, other_sha, kept)

    _as(db, coach)
    db.execute("SELECT delete_team(%s)", (team,))
    _as(db, None)
    job = db.execute("SELECT payload FROM job WHERE kind = 'drop_team_matches'").fetchone()
    assert job is not None
    assert sorted(job[0]["match_ids"]) == sorted([str(alone), str(kept)])

    dropped = drop_team_matches(db, store, [alone, kept])
    assert dropped.matches == 1
    remaining = db.execute("SELECT id FROM match").fetchall()
    assert remaining == [(kept,)]
    assert not store.exists(f"matches/{alone}/round.parquet")
    assert not store.exists("demos/a.dem")
    assert store.exists("demos/b.dem")
    assert _access(db, kept) == {("u-1", "own")}
    assert drop_team_matches(db, store, [alone, kept]).matches == 0  # harmless again
