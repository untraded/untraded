# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The `download` job and raw demo retention, against PostgreSQL (no network: `fetch` writes
a small bz2 demo)."""

from __future__ import annotations

import bz2
import datetime as dt
import hashlib
import os
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import psycopg
import pytest

from untraded.demofile import DEMO_MAGIC, CorruptDemoError, NotADemoError
from untraded_worker import faceit_links, queue, retention
from untraded_worker.download import BlockedAddressError, DemoGone
from untraded_worker.jobs import DownloadJob, JobError, match_failed
from untraded_worker.store import LocalStore

pytestmark = pytest.mark.db
URL = "http://replay123.valve.net/730/003712345678901234567_0123456789.dem.bz2"
PLAIN = DEMO_MAGIC + b"a match"
SHA = hashlib.sha256(PLAIN).hexdigest()


@dataclass
class FakeFetch:
    content: bytes | None = bz2.compress(PLAIN)
    """None: the server says the demo is gone."""
    calls: list[str] = field(default_factory=list)

    def __call__(self, url: str, target: Path) -> object:
        self.calls.append(url)
        if self.content is None:
            raise DemoGone(404)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(self.content)
        return None


@pytest.fixture
def db(conn: psycopg.Connection[Any]) -> psycopg.Connection[Any]:
    conn.execute("TRUNCATE match CASCADE")
    return conn


def _match(db: psycopg.Connection[Any]) -> uuid.UUID:
    row = db.execute("INSERT INTO match (mode) VALUES ('premier') RETURNING id").fetchone()
    assert row is not None
    return uuid.UUID(str(row[0]))


def _job(match_id: uuid.UUID, url: str = URL) -> queue.Job:
    return queue.Job(1, "download", {"match_id": str(match_id), "url": url}, 1, 5)


def _row(db: psycopg.Connection[Any], match_id: uuid.UUID) -> tuple[Any, ...]:
    row = db.execute(
        "SELECT status::text, demo_key, error FROM match WHERE id = %s", (match_id,)
    ).fetchone()
    assert row is not None
    return tuple(row)


def test_the_demo_is_stored_by_its_sha256_and_parsed_next(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    store = LocalStore(tmp_path)
    match_id = _match(db)
    DownloadJob(store, FakeFetch())(db, _job(match_id))
    key = f"demos/{SHA}.dem.bz2"
    assert _row(db, match_id) == ("parsing", key, None)
    assert bz2.decompress(store.path(key).read_bytes()) == PLAIN
    assert not list((tmp_path / "incoming").iterdir())
    job = queue.claim(db, ["parse"], "test")
    assert job is not None
    assert job.payload == {"match_id": str(match_id)}


def test_a_match_erased_during_its_download_leaves_no_demo(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    match_id = _match(db)
    download = FakeFetch()

    def fetch(url: str, target: Path) -> object:
        db.execute("DELETE FROM match WHERE id = %s", (match_id,))  # by the other worker
        return download(url, target)

    DownloadJob(LocalStore(tmp_path), fetch)(db, _job(match_id))
    assert [path for path in tmp_path.rglob("*") if path.is_file()] == []
    assert queue.claim(db, ["parse"], "test") is None


def test_the_same_demo_twice_is_stored_once(db: psycopg.Connection[Any], tmp_path: Path) -> None:
    store = LocalStore(tmp_path)
    job = DownloadJob(store, FakeFetch())
    first, second = _match(db), _match(db)
    job(db, _job(first))
    job(db, _job(second))
    assert _row(db, first)[1] == _row(db, second)[1]
    assert len(list((tmp_path / "demos").iterdir())) == 1


def test_a_downloaded_match_is_not_fetched_again(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    fetch = FakeFetch()
    job = DownloadJob(LocalStore(tmp_path), fetch)
    match_id = _match(db)
    job(db, _job(match_id))
    job(db, _job(match_id))
    assert len(fetch.calls) == 1


def test_a_gone_demo_makes_the_match_unavailable(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    match_id = _match(db)
    DownloadJob(LocalStore(tmp_path), FakeFetch(content=None))(db, _job(match_id))
    status, key, error = _row(db, match_id)
    assert (status, key) == ("unavailable", None)
    assert "404" in error


def _request(db: psycopg.Connection[Any], match_id: uuid.UUID, hours_ago: float, asks: int) -> None:
    """What the collector keeps of a match whose link the worker tries."""
    db.execute("TRUNCATE app_user CASCADE")
    db.execute(
        """
        WITH u AS (INSERT INTO app_user (steam_id, display_name) VALUES (1, 'p') RETURNING id),
             s AS (INSERT INTO ingest_source (user_id, kind) SELECT id, 'valve_bot' FROM u
                   RETURNING id)
        INSERT INTO demo_request (match_id, source_id, sealed_code, asks, found_at)
        SELECT %s, id, 'x', %s, now() - %s FROM s
        """,
        (match_id, asks, dt.timedelta(hours=hours_ago)),
    )
    db.execute("UPDATE match SET status = 'downloading' WHERE id = %s", (match_id,))


def _next_ask(db: psycopg.Connection[Any], match_id: uuid.UUID) -> list[dt.timedelta]:
    return [
        row[0]
        for row in db.execute(
            "SELECT next_ask_at - now() FROM demo_request WHERE match_id = %s", (match_id,)
        ).fetchall()
    ]


def test_a_dead_link_goes_back_to_the_collector(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    match_id = _match(db)
    _request(db, match_id, hours_ago=1, asks=2)
    DownloadJob(LocalStore(tmp_path), FakeFetch(content=None))(db, _job(match_id))
    assert _row(db, match_id) == ("pending", None, None)
    [wait] = _next_ask(db, match_id)
    assert dt.timedelta(minutes=19) < wait <= dt.timedelta(minutes=20, seconds=5)
    assert db.execute("SELECT count(*) FROM job").fetchone() == (0,)


def test_a_dead_link_goes_to_another_player_who_waits_for_the_match(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    """The one who brought it was removed while the link was tried: their request went."""
    match_id = _match(db)
    _request(db, match_id, hours_ago=1, asks=2)
    db.execute(
        """
        WITH u AS (INSERT INTO app_user (steam_id, display_name) VALUES (2, 'q') RETURNING id),
             s AS (INSERT INTO ingest_source (user_id, kind) SELECT id, 'valve_bot' FROM u
                   RETURNING id)
        INSERT INTO match_follower (match_id, source_id, sealed_code) SELECT %s, id, 'y' FROM s
        """,
        (match_id,),
    )
    db.execute(
        "DELETE FROM ingest_source s USING app_user u WHERE u.id = s.user_id AND steam_id = 1"
    )
    DownloadJob(LocalStore(tmp_path), FakeFetch(content=None))(db, _job(match_id))
    assert _row(db, match_id) == ("pending", None, None)
    [wait] = _next_ask(db, match_id)
    assert dt.timedelta(minutes=9) < wait <= dt.timedelta(minutes=10, seconds=5)
    assert db.execute("SELECT sealed_code FROM demo_request").fetchone() == (b"y",)


def test_a_dead_link_is_final_after_48_hours(db: psycopg.Connection[Any], tmp_path: Path) -> None:
    match_id = _match(db)
    _request(db, match_id, hours_ago=48, asks=9)
    DownloadJob(LocalStore(tmp_path), FakeFetch(content=None))(db, _job(match_id))
    assert _row(db, match_id)[0] == "unavailable"
    assert _next_ask(db, match_id) == []


def test_a_settled_match_keeps_no_share_code(db: psycopg.Connection[Any], tmp_path: Path) -> None:
    match_id = _match(db)
    _request(db, match_id, hours_ago=1, asks=1)
    DownloadJob(LocalStore(tmp_path), FakeFetch())(db, _job(match_id))
    assert _row(db, match_id)[0] == "parsing"
    assert _next_ask(db, match_id) == []
    failed = _match(db)
    _request(db, failed, hours_ago=1, asks=1)
    match_failed(db, _job(failed), "DownloadError: timed out")
    assert _row(db, failed)[0] == "failed"
    assert _next_ask(db, failed) == []


def test_a_url_to_a_private_address_fails_the_job(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    def blocked(url: str, target: Path) -> object:
        raise BlockedAddressError("10.0.0.5 is not a public address")

    match_id = _match(db)
    with pytest.raises(JobError, match="not a public address"):
        DownloadJob(LocalStore(tmp_path), blocked)(db, _job(match_id))
    assert _row(db, match_id)[1] is None


def test_a_file_that_is_not_a_demo_is_dropped(db: psycopg.Connection[Any], tmp_path: Path) -> None:
    match_id = _match(db)
    for content in (b"<html>", bz2.compress(b"<html>")):  # not bz2 at all; bz2, not a demo
        with pytest.raises((CorruptDemoError, NotADemoError)):
            DownloadJob(LocalStore(tmp_path), FakeFetch(content=content))(db, _job(match_id))
        assert not list((tmp_path / "incoming").iterdir())


def _parsed(db: psycopg.Connection[Any], store: LocalStore, key: str, days_ago: float) -> uuid.UUID:
    match_id = _match(db)
    store.path(key).parent.mkdir(parents=True, exist_ok=True)
    store.path(key).write_bytes(b"demo")
    db.execute(
        "UPDATE match SET status = 'ready', demo_key = %s, parsed_at = now() - %s WHERE id = %s",
        (key, dt.timedelta(days=days_ago), match_id),
    )
    return match_id


def test_retention_deletes_old_raw_demos_only(db: psycopg.Connection[Any], tmp_path: Path) -> None:
    store = LocalStore(tmp_path)
    old = _parsed(db, store, "demos/old.dem.bz2", 40)
    recent = _parsed(db, store, "demos/recent.dem.bz2", 2)
    assert retention.sweep(db, store, dt.timedelta(days=30)) == 1
    assert not store.exists("demos/old.dem.bz2")
    assert store.exists("demos/recent.dem.bz2")
    deleted = dict(db.execute("SELECT id, demo_deleted_at IS NOT NULL FROM match").fetchall())
    assert deleted == {old: True, recent: False}
    assert retention.sweep(db, store, dt.timedelta(days=30)) == 0


def test_retention_keeps_a_demo_another_match_still_needs(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    store = LocalStore(tmp_path)
    _parsed(db, store, "demos/shared.dem.bz2", 40)
    waiting = _match(db)
    db.execute(
        "UPDATE match SET status = 'parsing', demo_key = 'demos/shared.dem.bz2' WHERE id = %s",
        (waiting,),
    )
    assert retention.sweep(db, store, dt.timedelta(0)) == 0
    assert store.exists("demos/shared.dem.bz2")


def test_slow_kinds_are_not_taken_back_early(conn: psycopg.Connection[Any]) -> None:
    queue.enqueue(conn, "download")
    parse = queue.enqueue(conn, "parse")
    for _ in range(2):
        assert queue.claim(conn, ["download", "parse"], "w1") is not None
    conn.execute("UPDATE job SET locked_at = now() - interval '1 hour'")
    with conn.transaction():
        assert [job.id for job in queue.abandoned(conn)] == [parse]


def test_the_demos_players_send_may_be_kept_less_time(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    store = LocalStore(tmp_path)

    def sent(key: str, *kinds: str) -> str:
        match_id = _parsed(db, store, key, 3)
        # `_match` may have given it a source already: only these count here.
        db.execute("DELETE FROM match_source WHERE match_id = %s", (match_id,))
        for kind in kinds:
            db.execute(
                "INSERT INTO match_source (match_id, kind, external_id) VALUES (%s, %s, %s)",
                (match_id, kind, str(uuid.uuid4())),
            )
        return key

    upload = sent("demos/upload.dem.zst", "upload")
    both = sent("demos/both.dem.zst", "upload", "valve_bot")
    valve = sent("demos/valve.dem.bz2", "valve_bot")
    days = dt.timedelta
    assert retention.sweep(db, store, days(7)) == 0  # unset: like the others
    assert retention.sweep(db, store, None, days(4)) == 0
    assert retention.sweep(db, store, days(7), days(30)) == 0  # the shorter of the two
    assert retention.sweep(db, store, None, days(2)) == 1
    assert [store.exists(k) for k in (upload, both, valve)] == [False, True, True]
    assert retention.sweep(db, store, days(1), days(2)) == 2


def test_what_the_api_did_not_finish_goes(db: psycopg.Connection[Any], tmp_path: Path) -> None:
    old, recent = (tmp_path / f"{uuid.uuid4()}.dem.zst.part" for _ in range(2))
    clip = tmp_path / f"{uuid.uuid4()}.clip.part"
    other = tmp_path / "notes.part"
    orphan, waiting = (tmp_path / f"{uuid.uuid4()}.dem.zst" for _ in range(2))
    queue.enqueue(db, "ingest_upload", {"match_id": str(uuid.uuid4()), "file": waiting.name})
    for path in (old, clip, recent, other, orphan, waiting):
        path.write_bytes(b"x")
        if path != recent:
            os.utime(path, (0, 0))
    faceit_links.Sweep(tmp_path)(db)
    assert sorted(tmp_path.iterdir()) == sorted([recent, other, waiting])
    faceit_links.Sweep(tmp_path / "missing")(db)
