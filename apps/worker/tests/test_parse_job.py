# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The `parse` job against PostgreSQL, with the canonical tables of a fixture standing in for
the parser (no demo in the repository)."""

from __future__ import annotations

import dataclasses
import shutil
import uuid
from pathlib import Path
from typing import Any

import polars as pl
import psycopg
import pytest

from untraded.parsing import CanonicalMatch, UnsupportedModeError
from untraded_worker import queue, reanalyze, replays, swings, team_stats
from untraded_worker.analysis import Analysis
from untraded_worker.isolated import ChildSystemError, ParseError, ParseTimeoutError
from untraded_worker.jobs import ON_DEAD, JobError, ParseJob
from untraded_worker.load import load_match, refresh_access, sql_frames
from untraded_worker.runner import Worker
from untraded_worker.store import LocalStore

SHA = "ab" * 32
pytestmark = pytest.mark.db


@pytest.fixture
def db(conn: psycopg.Connection[Any]) -> psycopg.Connection[Any]:
    conn.execute(
        "TRUNCATE match, player, app_user, workspace, metric_definition, metric_current CASCADE"
    )
    return conn


def _match(conn: psycopg.Connection[Any], demo_key: str | None = "demos/a.dem") -> uuid.UUID:
    row = conn.execute(
        "INSERT INTO match (mode, played_at, demo_key) VALUES ('premier', now(), %s) RETURNING id",
        (demo_key,),
    ).fetchone()
    assert row is not None
    return uuid.UUID(str(row[0]))


def test_a_reload_keeps_the_faceit_elo(db: psycopg.Connection[Any], analysis: Analysis) -> None:
    match_id = _match(db)
    load_match(db, match_id, analysis)
    db.execute(
        "UPDATE match_player SET faceit_elo = 2100, faceit_elo_at = now() "
        "WHERE match_id = %s AND steam_id = 1",
        (match_id,),
    )
    load_match(db, match_id, analysis)  # FACEIT's ELO is not the demo's: it stays
    assert db.execute(
        "SELECT steam_id, faceit_elo FROM match_player "
        "WHERE match_id = %s AND faceit_elo IS NOT NULL",
        (match_id,),
    ).fetchall() == [(1, 2100)]


def _count(conn: psycopg.Connection[Any], table: str, match_id: uuid.UUID) -> int:
    row = conn.execute(f"SELECT count(*) FROM {table} WHERE match_id = %s", (match_id,)).fetchone()
    assert row is not None
    return int(row[0])


def test_load_is_complete_and_idempotent(db: psycopg.Connection[Any], analysis: Analysis) -> None:
    match_id = _match(db)
    for _ in range(2):  # a reparse replaces the rows
        load_match(db, match_id, analysis)
    for table, frame in sql_frames(analysis).items():
        assert _count(db, table, match_id) == frame.height, table
    assert _count(db, "metric_value", match_id) == analysis.values.height
    tables = sum(1 for f in analysis.table_values.values() for _ in f.group_by("steamid"))
    assert _count(db, "metric_table_value", match_id) == tables
    assert _count(db, "team_metric_value", match_id) == analysis.team_values.height > 0
    kinds = dict(db.execute("SELECT metric_id, kind FROM metric_definition").fetchall())
    assert kinds["team.trades"] == "team"
    wide = db.execute(
        "SELECT count(*) FROM metric_wide_current WHERE match_id = %s AND scope = 'match' "
        "AND kills IS NOT NULL",
        (match_id,),
    ).fetchone()
    assert wide == (analysis.tables["player"].height,)  # metric_current is set
    directions = dict(db.execute("SELECT metric_id, better FROM metric_definition").fetchall())
    assert directions["base.deaths"] == "lower"
    assert directions["base.adr"] == "higher"
    cases = dict(db.execute("SELECT metric_id, cases FROM metric_definition").fetchall())
    assert cases["duel.opening_success_pct"] == ["duel.opening_attempts"]
    assert cases["base.kast"] == ["rounds"]
    assert cases["base.kills"] == []
    row = db.execute(
        "SELECT map, rounds_played, parser_version FROM match WHERE id = %s", (match_id,)
    ).fetchone()
    assert row == ("de_cache", 5, "demoparser2 0.42.0")


def test_a_blinded_bot_is_loaded(db: psycopg.Connection[Any], analysis: Analysis) -> None:
    # A flash on a bot nobody controls: the parser has no steamid for its victim.
    blind = analysis.tables["blind"]
    assert blind.height > 0
    bot = blind.with_columns(
        pl.when(pl.int_range(pl.len()) == 0).then(None).otherwise(pl.col("victim")).alias("victim")
    )
    match_id = _match(db)
    load_match(
        db, match_id, dataclasses.replace(analysis, tables={**analysis.tables, "blind": bot})
    )
    rows = db.execute(
        "SELECT count(*), count(victim) FROM blind WHERE match_id = %s", (match_id,)
    ).fetchone()
    assert rows == (blind.height, blind.height - 1)


def _workspace(db: psycopg.Connection[Any], kind: str, steam_id: int) -> uuid.UUID:
    user = db.execute(
        "INSERT INTO app_user (steam_id, display_name) VALUES (%s, 'u') RETURNING id",
        (steam_id + 1000 if kind == "team" else steam_id,),
    ).fetchone()
    assert user is not None
    row = db.execute(
        "INSERT INTO workspace (kind, name, slug, created_by) VALUES (%s, 'w', %s, %s) "
        "RETURNING id",
        (kind, f"{kind}-{steam_id}", user[0]),
    ).fetchone()
    assert row is not None
    return uuid.UUID(str(row[0]))


def test_access(db: psycopg.Connection[Any], analysis: Analysis) -> None:
    match_id = _match(db)
    db.execute(
        "INSERT INTO match_source (match_id, kind, external_id) VALUES (%s, 'valve_bot', 'v')",
        (match_id,),
    )
    load_match(db, match_id, analysis)
    own = _workspace(db, "personal", 1)  # player 1 played
    _workspace(db, "personal", 99)  # did not
    team = _workspace(db, "team", 1)
    # Roster players count only as users who consent to the analysis.
    for steam_id in (2, 3):
        db.execute("INSERT INTO app_user (steam_id, display_name) VALUES (%s, 'u')", (steam_id,))
    db.execute(
        "INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by) "
        "SELECT id, '2', true, false, 'test' FROM app_user WHERE steam_id IN (1, 2, 3)"
    )
    roster = db.execute(
        "INSERT INTO roster (workspace_id, name) VALUES (%s, 'main') RETURNING id", (team,)
    ).fetchone()
    assert roster is not None
    for steam_id in (1, 2):
        db.execute(
            "INSERT INTO roster_member (roster_id, steam_id, valid_from) "
            "VALUES (%s, %s, '2020-01-01')",
            (roster[0], steam_id),
        )
    assert refresh_access(db, match_id) == 1  # two roster members are not enough
    db.execute(
        "INSERT INTO roster_member (roster_id, steam_id, valid_from) VALUES (%s, 3, '2020-01-01')",
        (roster[0],),
    )
    assert refresh_access(db, match_id) == 1  # nor are three who have not agreed to the team
    db.execute(
        "INSERT INTO team_agreement (user_id, workspace_id, text_version, accepted, recorded_by) "
        "SELECT id, %s, '1', true, 'test' FROM app_user WHERE steam_id IN (1, 2, 3)",
        (team,),
    )
    assert refresh_access(db, match_id) == 2
    reasons = dict(
        db.execute(
            "SELECT workspace_id, reason::text FROM workspace_match WHERE match_id = %s",
            (match_id,),
        ).fetchall()
    )
    assert reasons == {own: "own", team: "roster"}


@dataclasses.dataclass
class FakeParser:
    canonical: CanonicalMatch
    calls: list[Path] = dataclasses.field(default_factory=list)

    def __call__(self, path: Path, **_: Any) -> CanonicalMatch:
        self.calls.append(path)
        return self.canonical


@pytest.fixture
def fake(canonical: CanonicalMatch) -> FakeParser:
    match = canonical.match.with_columns(pl.lit(SHA).alias("match_id"))
    return FakeParser(dataclasses.replace(canonical, match=match))


def test_parse_job_end_to_end(
    db: psycopg.Connection[Any], tmp_path: Path, fake: FakeParser
) -> None:
    store = LocalStore(tmp_path)
    match_id = _match(db)
    queue.enqueue(db, "parse", {"match_id": str(match_id)})
    worker = Worker("", {"parse": ParseJob(store, fake)}, on_dead=ON_DEAD)
    assert worker.step(db)
    assert fake.calls == [store.path("demos/a.dem")]
    row = db.execute(
        "SELECT status::text, sha256, parquet_prefix FROM match WHERE id = %s", (match_id,)
    ).fetchone()
    assert row == ("ready", SHA, f"matches/{match_id}")
    assert store.exists(f"matches/{match_id}/round_player.parquet")
    assert store.exists(f"matches/{match_id}/kill.parquet")
    # The 2D viewer's replays, one per round.
    assert store.exists(f"matches/{match_id}/replay/11.json.gz")
    assert store.exists(f"matches/{match_id}/replay/15.json.gz")

    # Matches parsed before replays existed get them from `untraded-worker replays`.
    shutil.rmtree(store.path(f"matches/{match_id}/replay"))
    assert replays.backfill(db, store) == 1
    assert store.exists(f"matches/{match_id}/replay/11.json.gz")
    assert replays.backfill(db, store) == 0  # nothing left to do
    assert replays.backfill(db, store, force=True) == 1

    # The swings are derived with the rest; matches parsed before them get them from
    # `untraded-worker swings`.
    swing = f"matches/{match_id}/swing.parquet"
    assert store.exists(swing)
    store.delete(swing)
    assert swings.backfill(db, store) == 1
    assert store.read_table(f"matches/{match_id}", "swing").height > 0
    assert swings.backfill(db, store) == 0

    # A match parsed before a metric existed gets it from `untraded-worker reanalyze`, which
    # also queues its sessions again.
    db.execute(
        "DELETE FROM metric_value WHERE match_id = %s AND metric_id = 'rating.untraded'",
        (match_id,),
    )
    db.execute("DELETE FROM job WHERE kind = 'session'")
    assert reanalyze.backfill(db, store) == 1
    queued = db.execute("SELECT count(*) FROM job WHERE kind = 'session'").fetchone()
    invited = db.execute(
        "SELECT count(*) FROM match_player mp JOIN app_user u ON u.steam_id = mp.steam_id "
        "WHERE mp.match_id = %s",
        (match_id,),
    ).fetchone()
    assert queued == invited
    rating = db.execute(
        "SELECT count(*) FROM metric_value WHERE match_id = %s AND metric_id = 'rating.untraded'",
        (match_id,),
    ).fetchone()
    assert rating is not None
    assert rating[0] > 0
    assert reanalyze.backfill(db, store) == 0  # nothing stale left
    assert reanalyze.backfill(db, store, force=True) == 1

    # Matches parsed before the team metrics get them from `untraded-worker
    # backfill-team-stats`, which recomputes nothing else (no session is queued).
    team_rows = _count(db, "team_metric_value", match_id)
    assert team_rows > 0
    db.execute("DELETE FROM team_metric_value WHERE match_id = %s", (match_id,))
    db.execute("DELETE FROM job WHERE kind = 'session'")
    assert team_stats.backfill(db, store) == 1
    assert _count(db, "team_metric_value", match_id) == team_rows
    assert db.execute("SELECT count(*) FROM job WHERE kind = 'session'").fetchone() == (0,)
    assert team_stats.backfill(db, store) == 0  # nothing left to do
    # A match parsed before the takes (a map with a zone table) gets them.
    takes = db.execute(
        "DELETE FROM team_metric_value WHERE match_id = %s AND metric_id = 'team.take_t'",
        (match_id,),
    ).rowcount
    assert takes > 0
    assert team_stats.backfill(db, store) == 1
    assert _count(db, "team_metric_value", match_id) == team_rows
    assert team_stats.backfill(db, store) == 0
    # A row of a version that is no longer the current one (a new formula) is filled again.
    db.execute(
        "INSERT INTO metric_definition (metric_id, version, name, unit, kind, params, doc) "
        "VALUES ('team.trades', '0.9.0', 'old', 'table', 'team', '{}', '')"
    )
    db.execute(
        "UPDATE team_metric_value SET version = '0.9.0' "
        "WHERE match_id = %s AND metric_id = 'team.trades'",
        (match_id,),
    )
    assert team_stats.backfill(db, store) == 1
    old = db.execute(
        "SELECT count(*) FROM team_metric_value WHERE match_id = %s AND version = '0.9.0'",
        (match_id,),
    ).fetchone()
    assert old == (0,)
    assert _count(db, "team_metric_value", match_id) == team_rows


def test_a_known_demo_is_merged_into_its_match(
    db: psycopg.Connection[Any], tmp_path: Path, fake: FakeParser
) -> None:
    store = LocalStore(tmp_path)
    (tmp_path / "demos").mkdir()
    (tmp_path / "demos" / "b.dem").write_bytes(b"same demo, other copy")
    job = ParseJob(store, fake)
    first, second = _match(db), _match(db, "demos/b.dem")
    for match_id, external in ((first, "m1"), (second, "m2")):
        db.execute(
            "INSERT INTO match_source (match_id, kind, external_id) VALUES (%s, 'upload', %s)",
            (match_id, external),
        )
        if match_id == second:  # what a first try left, before the other match was here
            left = tmp_path / "matches" / str(second) / "round.parquet"
            left.parent.mkdir(parents=True)
            left.write_bytes(b"parquet")
        job(db, queue.Job(1, "parse", {"match_id": str(match_id)}, 1, 5))
    assert not left.parent.exists()
    assert store.exists(f"matches/{first}/round.parquet")
    assert db.execute("SELECT id FROM match").fetchall() == [(first,)]
    sources = db.execute("SELECT match_id FROM match_source").fetchall()
    assert sources == [(first,), (first,)]
    assert not store.exists("demos/b.dem")


def test_the_download_of_a_merged_match_follows_it(
    db: psycopg.Connection[Any], tmp_path: Path, fake: FakeParser
) -> None:
    # Someone sent the demo first; Valve gave it to the collector later. The report of the session
    # is due because the demo came late, which only its download says (`notify.LATE_DEMO`).
    job = ParseJob(LocalStore(tmp_path), fake)
    known, late = _match(db), _match(db)
    for match_id in (known, late):
        db.execute(
            "INSERT INTO job (kind, payload, status, finished_at) VALUES "
            "('download', jsonb_build_object('match_id', %s::text), 'done', now())",
            (match_id,),
        )
        job(db, queue.Job(1, "parse", {"match_id": str(match_id)}, 1, 5))
    assert db.execute("SELECT id FROM match").fetchall() == [(known,)]
    downloads = db.execute("SELECT payload->>'match_id' FROM job WHERE kind = 'download'")
    assert downloads.fetchall() == [(str(known),), (str(known),)]


def test_a_demo_another_parse_waits_for_survives_a_merge(
    db: psycopg.Connection[Any], tmp_path: Path, fake: FakeParser
) -> None:
    """Retention took the demo of a match, then two players send it again: the first copy merged
    must not delete the file the second one waits for."""
    store = LocalStore(tmp_path)
    job = ParseJob(store, fake)

    def parse(match_id: uuid.UUID) -> None:
        job(db, queue.Job(1, "parse", {"match_id": str(match_id)}, 1, 5))

    known = _match(db)
    parse(known)
    db.execute("UPDATE match SET demo_deleted_at = now() WHERE id = %s", (known,))
    (tmp_path / "demos").mkdir(exist_ok=True)
    (tmp_path / "demos" / "a.dem").write_bytes(b"sent again")
    second, third = _match(db), _match(db)
    parse(second)
    assert store.exists("demos/a.dem")
    parse(third)
    assert not store.exists("demos/a.dem")
    assert db.execute("SELECT id FROM match").fetchall() == [(known,)]


def test_a_dead_parse_marks_the_match_failed(
    db: psycopg.Connection[Any], tmp_path: Path, fake: FakeParser
) -> None:
    match_id = _match(db, demo_key=None)
    queue.enqueue(db, "parse", {"match_id": str(match_id)}, max_attempts=1)
    worker = Worker("", {"parse": ParseJob(LocalStore(tmp_path), fake)}, on_dead=ON_DEAD)
    assert worker.step(db)
    row = db.execute("SELECT status::text, error FROM match WHERE id = %s", (match_id,)).fetchone()
    assert row is not None
    assert row[0] == "failed"
    assert row[1].startswith(JobError.__name__)


@pytest.mark.parametrize(
    ("kind", "error", "attempts"),
    [
        ("upload", ParseTimeoutError("the parse took over 600 s: stopped"), 1),
        ("valve_bot", ParseTimeoutError("the parse took over 600 s: stopped"), 2),
        ("upload", ParseError("the parse died"), 3),
        ("upload", ValueError("no round"), 3),
        ("valve_bot", ParseError("the parse died"), 5),
        ("upload", ChildSystemError("no space left on device"), 5),
    ],
)
def test_a_parser_that_dies_does_not_hold_the_queue(
    db: psycopg.Connection[Any], tmp_path: Path, kind: str, error: Exception, attempts: int
) -> None:
    def failing(path: Path, **_: Any) -> CanonicalMatch:
        raise error

    match_id = _match(db)
    db.execute(
        "INSERT INTO match_source (match_id, kind, external_id) VALUES (%s, %s, 'x')",
        (match_id, kind),
    )
    queue.enqueue(db, "parse", {"match_id": str(match_id)})
    worker = Worker("", {"parse": ParseJob(LocalStore(tmp_path), failing)}, on_dead=ON_DEAD)
    ran = 0
    while worker.step(db):
        ran += 1
        db.execute("UPDATE job SET run_at = now()")
    assert ran == attempts
    # Dead, not done: `untraded-worker retry-failed` finds it once the parser is fixed.
    assert db.execute("SELECT status::text, attempts FROM job").fetchall() == [("dead", attempts)]
    row = db.execute("SELECT status::text, error FROM match WHERE id = %s", (match_id,)).fetchone()
    assert row is not None
    assert row[0] == "failed"
    assert str(error) in row[1]


def test_the_parser_does_not_choose_the_match(
    db: psycopg.Connection[Any], tmp_path: Path, canonical: CanonicalMatch
) -> None:
    match_id = _match(db, f"demos/{'0' * 64}.dem")
    queue.enqueue(db, "parse", {"match_id": str(match_id)})
    worker = Worker("", {"parse": ParseJob(LocalStore(tmp_path), lambda *_, **__: canonical)})
    assert worker.step(db)
    row = db.execute("SELECT last_error FROM job").fetchone()
    assert row is not None
    assert "another match than this demo's" in row[0]
    assert db.execute("SELECT sha256 FROM match").fetchall() == [(None,)]


def test_a_match_stands_without_its_replays(
    db: psycopg.Connection[Any],
    tmp_path: Path,
    canonical: CanonicalMatch,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def full(store: LocalStore, prefix: str, _: Any) -> int:
        store.write_bytes(replays.replay_key(prefix, 11), b"the first one")
        raise OSError("no space left on device")

    monkeypatch.setattr(replays, "keep", full)
    store = LocalStore(tmp_path)
    match_id = _match(db)
    queue.enqueue(db, "parse", {"match_id": str(match_id)})
    worker = Worker("", {"parse": ParseJob(store, lambda *_, **__: canonical)})
    assert worker.step(db)
    assert db.execute("SELECT status::text FROM match").fetchall() == [("ready",)]
    # None left: `untraded-worker replays` writes those of the matches that have none.
    assert not store.path(f"matches/{match_id}/replay").exists()


def test_a_failure_with_any_text_is_recorded(db: psycopg.Connection[Any], tmp_path: Path) -> None:
    def failing(path: Path, **_: Any) -> CanonicalMatch:
        raise ParseError("a name\0 with \udc80")

    queue.enqueue(db, "parse", {"match_id": str(_match(db))})
    worker = Worker("", {"parse": ParseJob(LocalStore(tmp_path), failing)}, on_dead=ON_DEAD)
    assert worker.step(db)
    row = db.execute("SELECT last_error FROM job").fetchone()
    assert row is not None
    assert "ParseError: a name with ?" in row[0]


def test_a_match_of_another_mode_is_set_aside(db: psycopg.Connection[Any], tmp_path: Path) -> None:
    def competitive(path: Path, **_: Any) -> CanonicalMatch:
        raise UnsupportedModeError("not a Premier match: rank type 12 (Competitive)")

    store = LocalStore(tmp_path)
    (tmp_path / "demos").mkdir()
    (tmp_path / "demos" / "a.dem").write_bytes(b"demo")
    match_id = _match(db)
    ParseJob(store, competitive)(db, queue.Job(1, "parse", {"match_id": str(match_id)}, 1, 5))
    row = db.execute(
        "SELECT status::text, error, demo_deleted_at IS NOT NULL FROM match WHERE id = %s",
        (match_id,),
    ).fetchone()
    assert row == ("unavailable", "not a Premier match: rank type 12 (Competitive)", True)
    assert not store.exists("demos/a.dem")


def _sent_by(db: psycopg.Connection[Any], match_id: uuid.UUID, steam_id: int) -> None:
    """The match is a demo `steam_id` sent from the site."""
    user = db.execute(
        "INSERT INTO app_user (steam_id, display_name) VALUES (%s, 'u') RETURNING id", (steam_id,)
    ).fetchone()
    assert user is not None
    source = db.execute(
        "INSERT INTO ingest_source (user_id, kind) VALUES (%s, 'upload') RETURNING id", (user[0],)
    ).fetchone()
    assert source is not None
    db.execute(
        "INSERT INTO match_source (match_id, kind, external_id, source_id) "
        "VALUES (%s, 'upload', %s, %s)",
        (match_id, str(match_id), source[0]),
    )


def test_a_demo_sent_by_someone_who_did_not_play_is_not_analysed(
    db: psycopg.Connection[Any], tmp_path: Path, fake: FakeParser
) -> None:
    store = LocalStore(tmp_path)
    (tmp_path / "demos").mkdir()
    (tmp_path / "demos" / "a.dem").write_bytes(b"demo")
    match_id = _match(db)
    _sent_by(db, match_id, 99)  # the fixture's players are 1 to 10
    ParseJob(store, fake)(db, queue.Job(1, "parse", {"match_id": str(match_id)}, 1, 5))
    row = db.execute(
        "SELECT m.status::text, m.error, ms.rejected FROM match m "
        "JOIN match_source ms ON ms.match_id = m.id WHERE m.id = %s",
        (match_id,),
    ).fetchone()
    assert row == ("unavailable", "not_a_player", "not_a_player")
    assert not store.exists("demos/a.dem")
    assert _count(db, "match_player", match_id) == 0


def test_a_sender_without_a_round_did_not_play(
    db: psycopg.Connection[Any], tmp_path: Path, fake: FakeParser
) -> None:
    """A name the demo lists without a round (a coach on a team) is not a player of the match."""
    rounds = pl.when(pl.col("steamid") == 1).then(0).otherwise(pl.col("rounds_on_team"))
    listed = fake.canonical.player.with_columns(rounds.cast(pl.Int16).alias("rounds_on_team"))
    coach = FakeParser(dataclasses.replace(fake.canonical, player=listed))
    for sender, expected in ((1, ("unavailable", "not_a_player")), (2, ("ready", None))):
        match_id = _match(db)
        _sent_by(db, match_id, sender)
        ParseJob(LocalStore(tmp_path / str(sender)), coach)(
            db, queue.Job(1, "parse", {"match_id": str(match_id)}, 1, 5)
        )
        row = db.execute(
            "SELECT m.status::text, ms.rejected FROM match m "
            "JOIN match_source ms ON ms.match_id = m.id WHERE m.id = %s",
            (match_id,),
        ).fetchone()
        assert row == expected


def test_a_demo_sent_by_one_of_its_players_is_analysed(
    db: psycopg.Connection[Any], tmp_path: Path, fake: FakeParser
) -> None:
    match_id = _match(db)
    _sent_by(db, match_id, 1)
    ParseJob(LocalStore(tmp_path), fake)(
        db, queue.Job(1, "parse", {"match_id": str(match_id)}, 1, 5)
    )
    row = db.execute(
        "SELECT m.status::text, ms.rejected FROM match m "
        "JOIN match_source ms ON ms.match_id = m.id WHERE m.id = %s",
        (match_id,),
    ).fetchone()
    assert row == ("ready", None)
