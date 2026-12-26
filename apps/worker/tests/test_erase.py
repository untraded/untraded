# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Erasing a player (`erase_player`), against PostgreSQL."""

from __future__ import annotations

import dataclasses
import time
import uuid
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import polars as pl
import psycopg
import pytest
from psycopg.types.json import Jsonb

from untraded_worker import queue, replays, swings
from untraded_worker.analysis import Analysis
from untraded_worker.erase import ErasePlayerJob, erase_player
from untraded_worker.load import forget_names, load_match, refresh_access
from untraded_worker.store import LocalStore

pytestmark = pytest.mark.db
GONE, OTHER, STRANGER = 76561198000000011, 76561198000000012, 76561198000000013


@pytest.fixture
def db(conn: psycopg.Connection[Any]) -> psycopg.Connection[Any]:
    conn.execute("TRUNCATE match, app_user, player, invitation CASCADE")
    return conn


def user(db: psycopg.Connection[Any], steam_id: int) -> uuid.UUID:
    row = db.execute(
        "INSERT INTO app_user (steam_id, display_name) VALUES (%s, 'u') RETURNING id", (steam_id,)
    ).fetchone()
    assert row is not None
    space = db.execute(
        "INSERT INTO workspace (kind, name, slug, created_by) VALUES ('personal', 'w', %s, %s) "
        "RETURNING id",
        (f"u-{steam_id}", row[0]),
    ).fetchone()
    assert space is not None
    role = db.execute(
        "INSERT INTO workspace_role (workspace_id, name, permissions) "
        "VALUES (%s, 'owner', ARRAY['*']) RETURNING id",
        (space[0],),
    ).fetchone()
    assert role is not None
    db.execute(
        "INSERT INTO membership (workspace_id, user_id, role_id) VALUES (%s, %s, %s)",
        (space[0], row[0], role[0]),
    )
    db.execute(
        "INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by) "
        "VALUES (%s, '1', true, true, 'test')",
        (row[0],),
    )
    db.execute(
        "INSERT INTO ingest_source (user_id, kind, secret) VALUES (%s, 'valve_bot', 'x')",
        (row[0],),
    )
    return uuid.UUID(str(row[0]))


def match(
    db: psycopg.Connection[Any], store: LocalStore, players: list[int], demo: str
) -> uuid.UUID:
    row = db.execute(
        "INSERT INTO match (mode, status, demo_key) VALUES ('premier', 'ready', %s) RETURNING id",
        (demo,),
    ).fetchone()
    assert row is not None
    match_id = uuid.UUID(str(row[0]))
    db.execute(
        "INSERT INTO match_source (match_id, kind, external_id) VALUES (%s, 'valve_bot', %s)",
        (match_id, str(match_id)),
    )
    prefix = f"matches/{match_id}"
    db.execute("UPDATE match SET parquet_prefix = %s WHERE id = %s", (prefix, match_id))
    for steam_id in players:
        db.execute(
            "INSERT INTO player (steam_id, last_name) VALUES (%s, 'p') ON CONFLICT DO NOTHING",
            (steam_id,),
        )
        db.execute(
            "INSERT INTO match_player (match_id, steam_id, team, name, rounds_on_team) "
            "VALUES (%s, %s, 'A', 'p', 5)",
            (match_id, steam_id),
        )
    store.path(f"{prefix}/round.parquet").parent.mkdir(parents=True, exist_ok=True)
    store.path(f"{prefix}/round.parquet").write_bytes(b"parquet")
    store.path(demo).parent.mkdir(parents=True, exist_ok=True)
    store.path(demo).write_bytes(b"demo")
    return match_id


def test_a_player_is_erased_and_shared_matches_stay(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    store = LocalStore(tmp_path)
    gone = user(db, GONE)
    user(db, OTHER)
    alone = match(db, store, [GONE, STRANGER], "demos/a.dem.bz2")  # no other user: erased
    shared = match(db, store, [GONE, OTHER], "demos/b.dem.bz2")  # another user: kept
    db.execute(
        "INSERT INTO play_session (steam_id, started_at, ended_at, matches, rounds, "
        "reference_from, reference_to, reference_matches, reference_rounds, enough, params) "
        "VALUES (%s, now(), now(), 1, 5, current_date, current_date, 0, 0, false, %s)",
        (GONE, Jsonb({})),
    )
    db.execute("SELECT request_erasure(%s)", (GONE,))
    assert db.execute("SELECT kind FROM job").fetchall() == [("erase_player",)]
    assert db.execute(
        "SELECT deleted_at IS NOT NULL FROM app_user WHERE id = %s", (gone,)
    ).fetchone() == (True,)

    erased = erase_player(db, store, GONE)
    assert erased.matches == 1
    assert erased.files == 2  # the Parquet and the demo of the match only they brought

    assert db.execute("SELECT id FROM match ORDER BY created_at").fetchall() == [(shared,)]
    assert not store.path(f"matches/{alone}").exists()
    assert not store.exists("demos/a.dem.bz2")
    assert store.exists("demos/b.dem.bz2")
    assert store.path(f"matches/{shared}/round.parquet").exists()
    for table in ("app_user", "consent", "ingest_source", "play_session", "membership"):
        count = db.execute(
            f"SELECT count(*) FROM {table} t "
            + (
                "JOIN app_user u ON u.id = t.user_id WHERE u.steam_id = %s"
                if table in ("consent", "ingest_source", "membership")
                else "WHERE t.steam_id = %s"
            ),
            (GONE,),
        ).fetchone()
        assert count == (0,), table
    # In the shared match, they are a player like any other, out of the level references.
    assert db.execute(
        "SELECT last_name, benchmark_opt_out FROM player WHERE steam_id = %s", (GONE,)
    ).fetchone() == ("", True)
    assert db.execute("SELECT count(*) FROM workspace").fetchone() == (1,)  # OTHER's

    # Again: nothing left to do.
    assert erase_player(db, store, GONE).matches == 0


def test_a_demo_sent_again_after_its_retention_goes_with_them(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    store = LocalStore(tmp_path)
    user(db, GONE)
    user(db, OTHER)
    kept = match(db, store, [GONE, OTHER], "demos/a.dem.bz2")
    db.execute("UPDATE match SET demo_deleted_at = now() WHERE id = %s", (kept,))
    match(db, store, [GONE], "demos/a.dem.bz2")  # the same demo, back, waiting for its parse
    db.execute("SELECT request_erasure(%s)", (GONE,))
    erase_player(db, store, GONE)
    assert not store.exists("demos/a.dem.bz2")


def test_an_invitation_alone_is_withdrawn(db: psycopg.Connection[Any], tmp_path: Path) -> None:
    db.execute("INSERT INTO invitation (steam_id, display_name) VALUES (%s, 'i')", (GONE,))
    db.execute("SELECT request_erasure(%s)", (GONE,))
    erase_player(db, LocalStore(tmp_path), GONE)
    assert db.execute("SELECT count(*) FROM invitation").fetchone() == (0,)
    assert db.execute("SELECT count(*) FROM player").fetchone() == (0,)  # nothing to refuse


def test_with_no_match_left_only_the_refusal_stays(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    store = LocalStore(tmp_path)
    user(db, GONE)
    match(db, store, [GONE, STRANGER], "demos/a.dem.bz2")
    assert erase_player(db, store, GONE).matches == 1
    assert db.execute(
        "SELECT last_name, benchmark_opt_out FROM player WHERE steam_id = %s", (GONE,)
    ).fetchone() == ("", True)

    # A match parsed later for someone else named them, as `load_match` used to.
    db.execute(
        "INSERT INTO player (steam_id, last_name) VALUES (%s, 'back') "
        "ON CONFLICT (steam_id) DO UPDATE SET last_name = EXCLUDED.last_name",
        (GONE,),
    )
    assert db.execute(
        "SELECT benchmark_opt_out FROM player WHERE steam_id = %s", (GONE,)
    ).fetchone() == (True,)
    assert forget_names(db) == 1
    assert forget_names(db) == 0
    assert db.execute(
        "SELECT last_name, benchmark_opt_out FROM player WHERE steam_id = %s", (GONE,)
    ).fetchone() == ("", True)

    # Again, once the account is gone: the same.
    db.execute("UPDATE player SET last_name = 'back' WHERE steam_id = %s", (GONE,))
    erase_player(db, store, GONE)
    assert db.execute(
        "SELECT last_name, benchmark_opt_out FROM player WHERE steam_id = %s", (GONE,)
    ).fetchone() == ("", True)


def test_a_match_loaded_again_does_not_bring_the_name_back(
    db: psycopg.Connection[Any], tmp_path: Path, analysis: Analysis
) -> None:
    store = LocalStore(tmp_path)
    gone, out, stranger = 1, 2, 3  # players of the fixture
    user(db, gone)
    user(db, out)
    shared = match(db, store, [], "demos/a.dem.bz2")
    load_match(db, shared, analysis)
    # Out of the references, and still a user: not erased.
    db.execute("UPDATE player SET benchmark_opt_out = true WHERE steam_id = %s", (out,))

    def names() -> dict[int, str]:
        rows = db.execute(
            "SELECT steam_id, last_name FROM player WHERE steam_id = ANY(%s)",
            ([gone, out, stranger],),
        ).fetchall()
        return dict(rows)

    before = names()
    assert all(before.values())
    assert erase_player(db, store, gone).matches == 0  # the other user's match
    after = {**before, gone: ""}
    assert names() == after

    load_match(db, shared, analysis)  # `reanalyze`
    assert names() == after
    # Another shared match (its demo has a hash of its own).
    tables = dict(analysis.tables)
    tables["match"] = tables["match"].with_columns(pl.lit("cd" * 32).alias("match_id"))
    another = match(db, store, [], "demos/b.dem.bz2")
    load_match(db, another, dataclasses.replace(analysis, tables=tables))
    assert names() == after
    assert forget_names(db) == 0
    assert names() == after
    # In the match itself, they are one of the ten players, under the demo's name.
    assert db.execute(
        "SELECT name FROM match_player WHERE match_id = %s AND steam_id = %s", (shared, gone)
    ).fetchone() == (before[gone],)

    # They sign up again: a player like any other.
    user(db, gone)
    load_match(db, shared, analysis)
    assert names() == before


def test_a_player_without_a_match_keeps_the_refusal(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    user(db, GONE)  # signed up, and never played a match here
    erase_player(db, LocalStore(tmp_path), GONE)
    assert db.execute(
        "SELECT last_name, benchmark_opt_out FROM player WHERE steam_id = %s", (GONE,)
    ).fetchone() == ("", True)


def test_the_jobs_of_their_deleted_matches_go(db: psycopg.Connection[Any], tmp_path: Path) -> None:
    store = LocalStore(tmp_path)
    user(db, GONE)
    user(db, OTHER)
    alone = match(db, store, [GONE, STRANGER], "demos/a.dem.bz2")
    shared = match(db, store, [GONE, OTHER], "demos/b.dem.bz2")
    for match_id in (alone, shared):
        queue.enqueue(db, "download", {"match_id": str(match_id), "url": "https://demo"})
    erase_player(db, store, GONE)
    assert db.execute("SELECT payload->>'match_id' FROM job").fetchall() == [(str(shared),)]


def test_the_jobs_naming_them_go(db: psycopg.Connection[Any], tmp_path: Path) -> None:
    store = LocalStore(tmp_path)
    user(db, GONE)
    user(db, OTHER)
    for steam_id in (GONE, OTHER):
        queue.enqueue(db, "session", {"steam_id": str(steam_id), "match_id": str(uuid.uuid4())})
    running = queue.claim(db, ["session"], "another-worker")  # the oldest: GONE's
    assert running is not None
    assert running.payload["steam_id"] == str(GONE)
    queue.enqueue(db, "session", {"steam_id": str(GONE), "match_id": str(uuid.uuid4())})
    db.execute("SELECT request_erasure(%s)", (GONE,))
    job = queue.claim(db, ["erase_player"], "test")
    assert job is not None

    ErasePlayerJob(store)(db, job)
    queue.complete(db, job)  # as the runner does, on a row now gone

    left = db.execute("SELECT kind, status, payload->>'steam_id' FROM job ORDER BY id").fetchall()
    assert left == [("session", "running", str(GONE)), ("session", "queued", str(OTHER))]


def _brought(db: psycopg.Connection[Any], steam_id: int, match_id: uuid.UUID) -> None:
    db.execute(
        "INSERT INTO match_source (match_id, kind, external_id, source_id) "
        "SELECT %s, 'valve_bot', %s, s.id FROM ingest_source s "
        "JOIN app_user u ON u.id = s.user_id WHERE u.steam_id = %s",
        (match_id, f"{match_id}-{steam_id}", steam_id),
    )


def test_their_matches_never_parsed_go_too(db: psycopg.Connection[Any], tmp_path: Path) -> None:
    store = LocalStore(tmp_path)
    user(db, GONE)
    user(db, OTHER)
    ids = []
    for demo in ("demos/f.dem", "demos/g.dem"):
        row = db.execute(
            "INSERT INTO match (mode, status, demo_key) VALUES ('premier', 'failed', %s) "
            "RETURNING id",
            (demo,),
        ).fetchone()
        assert row is not None
        ids.append(uuid.UUID(str(row[0])))
        store.path(demo).parent.mkdir(parents=True, exist_ok=True)
        store.path(demo).write_bytes(b"demo")
    alone, shared = ids
    _brought(db, GONE, alone)  # failed: no players known, only their source brought it
    _brought(db, GONE, shared)
    _brought(db, OTHER, shared)  # another live user's source brought it too: kept
    # A parse writes its files before its rows: one that failed after that left them behind.
    for match_id in ids:
        left = store.path(f"matches/{match_id}/round.parquet")
        left.parent.mkdir(parents=True)
        left.write_bytes(b"parquet")
    db.execute("SELECT request_erasure(%s)", (GONE,))
    assert erase_player(db, store, GONE).matches == 1
    assert db.execute("SELECT id FROM match").fetchall() == [(shared,)]
    assert not store.exists("demos/f.dem")
    assert store.exists("demos/g.dem")
    assert not store.path(f"matches/{alone}").exists()
    assert store.exists(f"matches/{shared}/round.parquet")


def _waits(db: psycopg.Connection[Any], pid: int) -> None:
    """Returns once the backend `pid` waits for a lock."""
    for _ in range(200):
        row = db.execute(
            "SELECT wait_event_type FROM pg_stat_activity WHERE pid = %s", (pid,)
        ).fetchone()
        if row == ("Lock",):
            return
        time.sleep(0.05)
    raise AssertionError("it does not wait")


def test_an_erasure_and_an_analysis_of_a_shared_match_do_not_block_each_other(
    db: psycopg.Connection[Any], conninfo: str, tmp_path: Path, analysis: Analysis
) -> None:
    store = LocalStore(tmp_path)
    gone, other = 1, 2  # players of the fixture
    user(db, gone)
    user(db, other)
    shared = match(db, store, [], "demos/a.dem.bz2")
    load_match(db, shared, analysis)
    refresh_access(db, shared)
    with (
        psycopg.connect(conninfo, autocommit=True) as eraser,
        psycopg.connect(conninfo, autocommit=True) as analyst,
        ThreadPoolExecutor(1) as pool,
    ):
        with analyst.transaction():  # as `reanalyze` does, from its lock on
            analyst.execute("SELECT 1 FROM match WHERE id = %s FOR UPDATE", (shared,))
            erased = pool.submit(erase_player, eraser, store, gone)
            _waits(db, eraser.info.backend_pid)
            load_match(analyst, shared, analysis)
            refresh_access(analyst, shared)
        assert erased.result(timeout=30).matches == 0
    assert db.execute("SELECT steam_id FROM app_user").fetchall() == [(other,)]
    assert db.execute(
        "SELECT benchmark_opt_out FROM player WHERE steam_id = %s", (gone,)
    ).fetchone() == (True,)


def test_an_erasure_waits_for_a_parse_before_it_takes_their_other_matches(
    db: psycopg.Connection[Any], conninfo: str, tmp_path: Path
) -> None:
    # A parse holds its match, then takes the one its demo already is (`jobs.ParseJob`).
    store = LocalStore(tmp_path)
    user(db, GONE)
    user(db, OTHER)
    known = match(db, store, [GONE, OTHER], "demos/a.dem.bz2")
    pending = match(db, store, [], "demos/b.dem.bz2")
    _brought(db, GONE, pending)
    with (
        psycopg.connect(conninfo, autocommit=True) as eraser,
        psycopg.connect(conninfo, autocommit=True) as parser,
        ThreadPoolExecutor(1) as pool,
    ):
        with parser.transaction():
            parser.execute("SELECT 1 FROM match WHERE id = %s FOR UPDATE", (pending,))
            erased = pool.submit(erase_player, eraser, store, GONE)
            _waits(db, eraser.info.backend_pid)
            parser.execute("SELECT 1 FROM match WHERE id = %s FOR UPDATE NOWAIT", (known,))
        assert erased.result(timeout=30).matches == 1
    assert db.execute("SELECT id FROM match").fetchall() == [(known,)]


@pytest.mark.parametrize("backfill", [replays.backfill, swings.backfill])
def test_the_files_written_again_are_not_those_of_an_erased_match(
    db: psycopg.Connection[Any],
    conninfo: str,
    tmp_path: Path,
    analysis: Analysis,
    backfill: Callable[..., int],
) -> None:
    class Held(LocalStore):
        """Reads the tables of a match only while its row is held."""

        def read_tables(self, prefix: str) -> dict[str, pl.DataFrame]:
            with (
                psycopg.connect(conninfo, autocommit=True) as other,
                pytest.raises(psycopg.errors.LockNotAvailable),
            ):
                other.execute("SELECT 1 FROM match FOR UPDATE NOWAIT")
            return super().read_tables(prefix)

    store = Held(tmp_path)
    match_id = match(db, store, [GONE], "demos/a.dem.bz2")
    # One that is no longer ready by then is left alone.
    assert not replays.hold_ready(db, uuid.uuid4())
    store.path(f"matches/{match_id}/round.parquet").unlink()
    store.write_tables(f"matches/{match_id}", analysis.tables)
    assert backfill(db, store, force=True) == 1


def test_the_demos_still_asked_for_go_too(db: psycopg.Connection[Any], tmp_path: Path) -> None:
    user(db, GONE)
    user(db, OTHER)
    ids = {}
    for steam_id in (GONE, OTHER):
        row = db.execute(
            "INSERT INTO match (mode, status) VALUES ('premier', 'pending') RETURNING id"
        ).fetchone()
        assert row is not None
        ids[steam_id] = uuid.UUID(str(row[0]))
        _brought(db, steam_id, ids[steam_id])
        db.execute(
            "INSERT INTO demo_request (match_id, source_id, sealed_code, next_ask_at) "
            "SELECT match_id, source_id, 'x', now() FROM match_source WHERE match_id = %s",
            (ids[steam_id],),
        )
    db.execute("SELECT request_erasure(%s)", (GONE,))
    erase_player(db, LocalStore(tmp_path), GONE)
    assert db.execute("SELECT id FROM match").fetchall() == [(ids[OTHER],)]
    assert db.execute("SELECT match_id FROM demo_request").fetchall() == [(ids[OTHER],)]


@pytest.mark.parametrize("status", ["pending", "downloading", "parsing"])
def test_a_match_another_followed_player_waits_for_is_theirs(
    db: psycopg.Connection[Any], tmp_path: Path, status: str
) -> None:
    user(db, GONE)
    user(db, OTHER)
    row = db.execute(
        "INSERT INTO match (mode, status) VALUES ('premier', %s) RETURNING id", (status,)
    ).fetchone()
    assert row is not None
    _brought(db, GONE, row[0])
    if status != "parsing":
        db.execute(
            "INSERT INTO demo_request (match_id, source_id, sealed_code) "
            "SELECT match_id, source_id, 'gone' FROM match_source"
        )
    source = db.execute(
        "SELECT s.id FROM ingest_source s JOIN app_user u ON u.id = s.user_id "
        "WHERE u.steam_id = %s",
        (OTHER,),
    ).fetchone()
    assert source is not None
    db.execute(
        "INSERT INTO match_follower (match_id, source_id, sealed_code) VALUES (%s, %s, 'other')",
        (row[0], source[0]),
    )
    db.execute("SELECT request_erasure(%s)", (GONE,))
    erase_player(db, LocalStore(tmp_path), GONE)
    assert db.execute("SELECT id, status::text FROM match").fetchall() == [(row[0], status)]
    assert db.execute("SELECT source_id FROM match_source").fetchall() == [(source[0],)]
    assert db.execute("SELECT source_id, sealed_code FROM demo_request").fetchall() == (
        [] if status == "parsing" else [(source[0], b"other")]
    )


def test_their_review_comments_stay_anonymised(db: psycopg.Connection[Any], tmp_path: Path) -> None:
    store = LocalStore(tmp_path)
    gone = user(db, GONE)
    other = user(db, OTHER)
    shared = match(db, store, [GONE, OTHER], "demos/b.dem.bz2")  # kept: it counts for OTHER
    alone = match(db, store, [GONE, STRANGER], "demos/a.dem.bz2")  # deleted with its review
    team = db.execute(
        "INSERT INTO workspace (kind, name, slug) VALUES ('team', 't', 'team-t') RETURNING id"
    ).fetchone()
    assert team is not None
    for match_id, author, name, said in (
        (shared, gone, "Gone", "GONE: rotate earlier"),
        (shared, other, "Other", "agreed"),
        (alone, gone, "Gone", "on a match that goes"),
    ):
        db.execute(
            "INSERT INTO review_comment (workspace_id, match_id, round, body, author_id, "
            "author_name) VALUES (%s, %s, 1, %s, %s, %s)",
            (team[0], match_id, said, author, name),
        )

    erase_player(db, store, GONE)

    rows = db.execute(
        "SELECT body, author_id, author_name FROM review_comment ORDER BY created_at, body"
    ).fetchall()
    # The text is not rewritten, even when it names them; the other member's stays signed.
    assert sorted(rows, key=lambda r: r[0]) == [
        ("GONE: rotate earlier", None, None),
        ("agreed", other, "Other"),
    ]


def test_the_extension_token_and_faceit_ids_go(db: psycopg.Connection[Any], tmp_path: Path) -> None:
    store = LocalStore(tmp_path)
    gone = user(db, GONE)
    user(db, OTHER)
    shared = match(db, store, [GONE, OTHER], "demos/shared.dem")
    db.execute(
        "INSERT INTO match_source (match_id, kind, external_id) VALUES (%s, 'upload', %s)",
        (shared, str(uuid.uuid4())),
    )
    db.execute(
        "INSERT INTO upload_faceit (external_id, user_id, faceit_id) SELECT external_id, %s, %s "
        "FROM match_source WHERE kind = 'upload'",
        (gone, f"1-{uuid.uuid4()}"),
    )
    db.execute(
        "INSERT INTO extension_token (user_id, token_hash) VALUES (%s, sha256('x'))", (gone,)
    )
    erase_player(db, store, GONE)
    for table in ("upload_faceit", "extension_token"):
        assert db.execute(f"SELECT count(*) FROM {table}").fetchone() == (0,)
    assert db.execute("SELECT count(*) FROM match WHERE id = %s", (shared,)).fetchone() == (1,)


def test_their_faceit_elo_goes(db: psycopg.Connection[Any], tmp_path: Path) -> None:
    store = LocalStore(tmp_path)
    user(db, GONE)
    user(db, OTHER)
    shared = match(db, store, [GONE, OTHER], "demos/shared.dem")
    db.execute("UPDATE match_player SET faceit_elo = 2100, faceit_elo_at = now()")
    db.execute(
        "INSERT INTO faceit_elo (steam_id, elo) VALUES (%s, 2100), (%s, 1800)", (GONE, OTHER)
    )
    erase_player(db, store, GONE)
    assert db.execute(
        "SELECT steam_id, faceit_elo, faceit_elo_at IS NULL FROM match_player "
        "WHERE match_id = %s ORDER BY steam_id",
        (shared,),
    ).fetchall() == [(GONE, None, True), (OTHER, 2100, False)]
    assert db.execute("SELECT steam_id FROM faceit_elo").fetchall() == [(OTHER,)]
