# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The free space guard (downloads and parses wait for disk space, without failing) and the
sweep of leftover download files. Tests marked `db` run against PostgreSQL."""

from __future__ import annotations

import datetime as dt
import os
import re
import tempfile
import time
import uuid
from pathlib import Path
from typing import Any, cast

import psycopg
import pytest
from psycopg.types.json import Jsonb

from untraded_worker import disk, faceit_links, queue
from untraded_worker.disk import DiskGuard, sweep_copies, sweep_incoming
from untraded_worker.jobs import DownloadJob, ParseJob, handlers
from untraded_worker.queue import Job
from untraded_worker.runner import Periodic, Postponed, Worker
from untraded_worker.store import LocalStore
from untraded_worker.uploads import IngestUploadJob

GB = 1_000_000_000
NO_DB = cast("psycopg.Connection[Any]", object())
"""A connection a test expects never to be used."""


def _free(gigabytes: float) -> Any:
    return lambda _path: int(gigabytes * GB)


@pytest.mark.parametrize(
    ("value", "expected"), [(None, 5 * GB), ("", 5 * GB), ("8", 8 * GB), ("0", 0), ("2.5", 2.5e9)]
)
def test_the_threshold_comes_from_the_environment(
    monkeypatch: pytest.MonkeyPatch, value: str | None, expected: float
) -> None:
    if value is None:
        monkeypatch.delenv(disk.VARIABLE, raising=False)
    else:
        monkeypatch.setenv(disk.VARIABLE, value)
    assert disk.min_free_bytes() == int(expected)


@pytest.mark.parametrize("value", ["-1", "nan", "inf", "five"])
def test_a_wrong_threshold_stops_the_worker(monkeypatch: pytest.MonkeyPatch, value: str) -> None:
    monkeypatch.setenv(disk.VARIABLE, value)
    with pytest.raises(ValueError, match=disk.VARIABLE + "|could not convert"):
        disk.min_free_bytes()


def test_the_guard_postpones_below_the_threshold(tmp_path: Path) -> None:
    DiskGuard(5 * GB, (tmp_path,), free=_free(5)).check()  # exactly enough
    with pytest.raises(Postponed, match=r"low disk space: 4\.9 GB free") as postponed:
        DiskGuard(5 * GB, (tmp_path,), free=_free(4.9)).check()
    assert postponed.value.delay == disk.RETRY_AFTER


def test_every_disk_of_the_guard_counts(tmp_path: Path) -> None:
    store, temporary = tmp_path / "store", tmp_path / "tmp"
    free = {store: 50 * GB, temporary: 1 * GB}
    guard = DiskGuard(5 * GB, (store, temporary), free=lambda path: free.get(path, 50 * GB))
    store.mkdir()
    temporary.mkdir()
    with pytest.raises(Postponed, match=re.escape(f"for {temporary}")):
        guard.check()


def test_a_missing_folder_is_measured_on_its_parent(tmp_path: Path) -> None:
    seen: list[Path] = []

    def free(path: Path) -> int:
        seen.append(path)
        return 50 * GB

    DiskGuard(5 * GB, (tmp_path / "store" / "not-yet",), free=free).check()
    assert seen == [tmp_path]


def test_no_threshold_no_guard(tmp_path: Path) -> None:
    def free(path: Path) -> int:
        raise AssertionError("not measured")

    DiskGuard(0, (tmp_path,), free=free).check()


def test_the_real_disk_is_measured(tmp_path: Path) -> None:
    DiskGuard(1, (tmp_path,)).check()  # any disk has a byte free


def test_a_parse_waits_before_touching_anything(tmp_path: Path) -> None:
    def parse(*_args: object, **_kwargs: object) -> Any:
        raise AssertionError("not parsed")

    job = ParseJob(LocalStore(tmp_path), parse, space=DiskGuard(5 * GB, (tmp_path,), _free(1)))
    with pytest.raises(Postponed):
        job(NO_DB, Job(1, "parse", {"match_id": str(uuid.uuid4())}, 1, 5))


def test_the_worker_guards_downloads_and_parses(tmp_path: Path) -> None:
    store = LocalStore(tmp_path / "store")
    found = handlers(store, tmp_path / "uploads", None, min_free=7 * GB)
    download, parse = found["download"], found["parse"]
    assert isinstance(download, DownloadJob)
    assert isinstance(parse, ParseJob)
    assert download.space is not None
    assert download.space.min_free == 7 * GB
    assert list(download.space.paths) == [store.root]
    assert parse.space is not None
    assert parse.space.min_free == disk.PARSE_MIN_FREE
    # The demo is decompressed in the temporary directory.
    assert list(parse.space.paths) == [store.root, Path(tempfile.gettempdir())]
    ingest = found["ingest_upload"]
    assert isinstance(ingest, IngestUploadJob)
    assert ingest.space is not None
    assert ingest.space.min_free == disk.PARSE_MIN_FREE
    assert list(ingest.space.paths) == [store.root]
    unguarded = handlers(store, tmp_path / "uploads", None)["download"]
    assert isinstance(unguarded, DownloadJob)
    assert unguarded.space is not None
    assert unguarded.space.min_free == 0


@pytest.mark.parametrize(
    ("min_free", "expected"),
    [(5 * GB, 2.5e9), (20 * GB, 2.5e9), (2.5e9, 2.5e9), (1 * GB, 1e9), (0, 0)],
)
def test_parses_stop_after_what_they_empty(min_free: float, expected: float) -> None:
    # A disk filled by demos waiting for their parse, down to the downloads' threshold, must not
    # stop the parses: retention frees only the demos already parsed.
    assert disk.parse_min_free(int(min_free)) == int(expected)


def test_a_held_kind_is_not_claimed() -> None:
    worker = Worker("", {"download": lambda _conn, _job: None})
    worker.held_until["download"] = time.monotonic() + 60
    assert not worker.step(NO_DB)  # nothing claimed: the connection is not used


def _postponing(_conn: psycopg.Connection[Any], _job: Job) -> None:
    raise Postponed("low disk space: test", dt.timedelta(minutes=5))


@pytest.mark.db
def test_a_postponed_job_waits_without_using_an_attempt(
    conn: psycopg.Connection[Any], conninfo: str
) -> None:
    conn.execute("TRUNCATE job")
    done: list[int] = []
    worker = Worker(
        conninfo,
        {"download": _postponing, "session": lambda _c, job: done.append(job.id)},
        name="test",
    )
    first = queue.enqueue(conn, "download")
    conn.execute("UPDATE job SET last_error = 'an older failure' WHERE id = %s", (first,))
    second = queue.enqueue(conn, "download")
    assert worker.step(conn)  # the oldest download, postponed
    rows = {
        row[0]: row[1:]
        for row in conn.execute(
            "SELECT id, status::text, attempts, locked_by, run_at > now() + interval '4 minutes', "
            "last_error FROM job"
        )
    }
    # Back in the queue for 5 minutes, the attempt not counted, the older failure kept.
    assert rows[first] == ("queued", 0, None, True, "an older failure")
    # The other download is not claimed (it would wait for the same reason); the rest runs.
    # Queued only now: a session outranks a download (migration 0024), and would go first.
    session = queue.enqueue(conn, "session")
    assert worker.step(conn)
    assert done == [session]
    assert not worker.step(conn)
    status = conn.execute("SELECT status::text, attempts FROM job WHERE id = %s", (second,))
    assert status.fetchone() == ("queued", 0)


@pytest.mark.db
def test_a_download_waits_for_space_before_fetching(
    conn: psycopg.Connection[Any], tmp_path: Path
) -> None:
    conn.execute("TRUNCATE match CASCADE")
    row = conn.execute("INSERT INTO match (mode) VALUES ('premier') RETURNING id").fetchone()
    assert row is not None

    def fetch(url: str, target: Path) -> object:
        raise AssertionError("not fetched")

    store = LocalStore(tmp_path)
    job = DownloadJob(store, fetch, space=DiskGuard(5 * GB, (store.root,), _free(0.5)))
    payload = {"match_id": str(row[0]), "url": "http://replay1.valve.net/730/1_2.dem.bz2"}
    with pytest.raises(Postponed):
        job(conn, Job(1, "download", payload, 1, 5))


def _incoming(store: LocalStore, name: str, *, age: dt.timedelta) -> Path:
    path = store.path(f"{disk.INCOMING}/{name}")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"part of a demo")
    stamp = time.time() - age.total_seconds()
    os.utime(path, (stamp, stamp))
    return path


@pytest.mark.db
def test_leftover_download_files_are_swept(conn: psycopg.Connection[Any], tmp_path: Path) -> None:
    conn.execute("TRUNCATE job")
    store = LocalStore(tmp_path)
    old, recent = dt.timedelta(days=2), dt.timedelta(hours=1)
    waiting, retrying, running, orphan, finished = (uuid.uuid4() for _ in range(5))
    for match_id, status in (
        (waiting, "queued"),
        (retrying, "queued"),
        (running, "running"),
        (finished, "dead"),
    ):
        conn.execute(
            "INSERT INTO job (kind, status, payload) VALUES ('download', %s, %s)",
            (status, Jsonb({"match_id": str(match_id)})),
        )
    conn.execute(
        "INSERT INTO job (kind, payload) VALUES ('parse', %s)", (Jsonb({"match_id": str(orphan)}),)
    )
    kept = [
        _incoming(store, f"{waiting}.dem.bz2.part", age=old),
        _incoming(store, f"{retrying}.dem.bz2", age=old),
        _incoming(store, f"{running}.dem.bz2.part", age=old),
        _incoming(store, f"{uuid.uuid4()}.dem.bz2.part", age=recent),  # may still be written
        _incoming(store, "something-else.part", age=old),  # not the worker's
    ]
    gone = [
        _incoming(store, f"{orphan}.dem.bz2.part", age=old),  # no download job: a parse is not
        _incoming(store, f"{finished}.dem.bz2.part", age=old),  # its download is dead
    ]
    assert sweep_incoming(conn, store) == len(gone)
    assert all(path.exists() for path in kept)
    assert not any(path.exists() for path in gone)
    assert sweep_incoming(conn, store) == 0


def test_no_incoming_folder_nothing_to_sweep(tmp_path: Path) -> None:
    assert sweep_incoming(NO_DB, LocalStore(tmp_path)) == 0


def test_interrupted_copies_are_swept(tmp_path: Path) -> None:
    store = LocalStore(tmp_path)
    assert sweep_copies(store) == 0
    sha = "0a" * 32
    folder = tmp_path / "demos"
    folder.mkdir()
    cut, recent, whole, other = (
        folder / name
        for name in (f"{sha}.dem.zst.part", f"{sha}.dem.part", f"{sha}.dem.zst", "notes.part")
    )
    for path in (cut, recent, whole, other):
        path.write_bytes(b"x")
        if path != recent:
            os.utime(path, (0, 0))
    assert sweep_copies(store) == 1
    assert sorted(folder.iterdir()) == sorted([recent, whole, other])


def test_recent_incoming_files_need_no_query(tmp_path: Path) -> None:
    store = LocalStore(tmp_path)
    _incoming(store, f"{uuid.uuid4()}.dem.bz2.part", age=dt.timedelta(minutes=5))
    assert sweep_incoming(NO_DB, store) == 0


@pytest.mark.db
def test_the_housekeeping_runs_while_jobs_wait_for_space(
    conn: psycopg.Connection[Any], conninfo: str
) -> None:
    swept: list[object] = []
    worker = Worker(
        conninfo,
        {"download": _postponing, "parse": _postponing},
        periodic=[Periodic(dt.timedelta(minutes=10), swept.append)],  # e.g. the retention sweep
        name="test",
    )
    for kind in ("download", "download", "parse", "parse"):
        queue.enqueue(conn, kind)
    assert worker.run(once=True) == 2  # one of each kind postponed, the others left alone
    assert len(swept) == 1


@pytest.mark.db
def test_an_upload_put_off_is_not_swept_as_nobodys(
    conn: psycopg.Connection[Any], tmp_path: Path
) -> None:
    name = f"{uuid.uuid4()}.dem.zst"
    path = tmp_path / name
    path.write_bytes(b"a demo")
    stamp = time.time() - dt.timedelta(days=2).total_seconds()
    os.utime(path, (stamp, stamp))
    queue.enqueue(conn, "ingest_upload", {"match_id": str(uuid.uuid4()), "file": name})
    job = queue.claim(conn, ["ingest_upload"], "test")
    assert job is not None
    queue.postpone(conn, job, disk.RETRY_AFTER)
    faceit_links.Sweep(tmp_path)(conn)
    assert path.exists()
