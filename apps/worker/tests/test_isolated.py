# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The parse in a child process: its tables come back, and a stuck, dying or failing parser
fails the job instead of stopping the worker."""

from __future__ import annotations

import datetime as dt
import gzip
import json
import os
import pickle
import subprocess
import sys
import tempfile
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import polars as pl
import psycopg
import pytest
from polars.testing import assert_frame_equal

from untraded import fixtures
from untraded.parsing import CanonicalMatch, UnsupportedModeError
from untraded.replay import build_replays, to_json_gz
from untraded_worker import isolated, queue
from untraded_worker.analysis import Analysis
from untraded_worker.isolated import (
    PREFIX,
    ChildSystemError,
    IsolatedAnalysis,
    IsolatedParse,
    ParseError,
    ParseTimeoutError,
    configured_timeout,
    server_name,
    sweep_leftovers,
)
from untraded_worker.jobs import ParseJob
from untraded_worker.runner import Worker
from untraded_worker.store import LocalStore

FIXTURE = Path(__file__).parents[3] / "packages/untraded-py/tests/fixtures/premier-half"


# Module-level: the child process imports them by name.
def fixture_parse(path: Path, **_: Any) -> CanonicalMatch:
    return CanonicalMatch(**fixtures.read(FIXTURE))


def stuck_parse(path: Path, **_: Any) -> CanonicalMatch:
    time.sleep(60)
    raise AssertionError("not stopped")


def dying_parse(path: Path, **_: Any) -> CanonicalMatch:
    # A decompressed demo on its way, then killed, as the kernel's out-of-memory kill would.
    (Path(tempfile.mkdtemp()) / "big.dem").write_bytes(b"x" * 1000)
    os._exit(137)


def wrong_mode(path: Path, **_: Any) -> CanonicalMatch:
    raise UnsupportedModeError("mode 'wingman' is not analysed")


def full_disk(path: Path, **_: Any) -> CanonicalMatch:
    raise OSError(28, "No space left on device")


def leaving_parse(path: Path, **_: Any) -> CanonicalMatch:
    left = subprocess.Popen(["sleep", "60"])
    raise ValueError(f"left process {left.pid}")


def broken_parse(path: Path, **_: Any) -> CanonicalMatch:
    raise ValueError("corrupt demo")


def telling_parse(path: Path, **kwargs: Any) -> CanonicalMatch:
    said = {"environment": sorted(os.environ), "arguments": repr(kwargs)}
    raise ValueError(json.dumps(said))


def lying_parse(path: Path, **_: Any) -> CanonicalMatch:
    # A child taken over: a pickle, or anything else that is not its JSON, is only refused.
    out = Path(tempfile.gettempdir())
    (out / "outcome.json").write_bytes(pickle.dumps(Planted(str(path))))
    os._exit(0)


class Planted:
    def __init__(self, path: str) -> None:
        self.path = path

    def __reduce__(self) -> tuple[Any, ...]:
        return (open, (self.path, "w"))


def linking_parse(path: Path, **_: Any) -> CanonicalMatch:
    match = fixture_parse(path)
    written = match.write(Path(tempfile.gettempdir()))
    (written / "kill.parquet").unlink()
    (written / "kill.parquet").symlink_to(path)
    (Path(tempfile.gettempdir()) / "outcome.json").write_text('{"outcome": "ok", "detail": ""}')
    os._exit(0)


def test_the_child_gets_nothing_of_the_workers(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    secrets = ("UNTRADED_DATABASE_URL", "UNTRADED_SECRET_KEY", "FACEIT_API_KEY", "PGPASSWORD")
    for name in secrets:
        monkeypatch.setenv(name, "not for the child")
    monkeypatch.setenv("POLARS_MAX_THREADS", "2")
    day = dt.date(2026, 10, 5)
    with pytest.raises(ParseError) as failed:
        IsolatedParse(telling_parse, timeout=120)(tmp_path / "a.dem", played_at=day, mode="esea")
    assert "not for the child" not in str(failed.value)
    said = json.loads(str(failed.value).splitlines()[0].partition("ValueError: ")[2])
    assert not {n for n in said["environment"] if n.startswith(("UNTRADED", "FACEIT", "PG"))}
    assert "POLARS_MAX_THREADS" in said["environment"]
    assert said["arguments"] == repr({"played_at": day, "mode": "esea"})


def test_what_the_child_writes_is_never_run(tmp_path: Path) -> None:
    with pytest.raises(ParseError, match="died"):
        IsolatedParse(lying_parse, timeout=120)(tmp_path / "planted")
    assert not (tmp_path / "planted").exists()


@pytest.mark.skipif(sys.platform == "win32", reason="links need a privilege on Windows")
def test_the_childs_links_are_not_followed(tmp_path: Path) -> None:
    (tmp_path / "a.dem").write_bytes(b"the worker's")
    with pytest.raises(ParseError, match="not a file: kill"):
        IsolatedParse(linking_parse, timeout=120)(tmp_path / "a.dem")


def test_tables_too_large_are_not_read(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(isolated, "MAX_ROWS", 100)
    with pytest.raises(ParseError, match="over 100 rows"):
        IsolatedParse(fixture_parse, timeout=120)(tmp_path / "a.dem")


def test_tables_too_heavy_are_refused(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(isolated, "TABLE_BYTES", 1000)
    with pytest.raises(ParseError, match="over 1000 bytes"):
        IsolatedParse(fixture_parse, timeout=120)(tmp_path / "a.dem")


def test_a_text_too_long_is_refused(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(isolated, "TEXT_CHARS", 3)
    with pytest.raises(ParseError, match="over 3 characters"):
        IsolatedParse(fixture_parse, timeout=120)(tmp_path / "a.dem")


def test_only_the_tables_expected_are_read(tmp_path: Path) -> None:
    (tmp_path / "kill.parquet").write_bytes(b"not Parquet")
    with pytest.raises(ParseError, match="not the tables expected"):
        isolated._tables(tmp_path, ["kill", "damage"])
    with pytest.raises(ParseError, match="unreadable tables"), isolated._reading():
        isolated._tables(tmp_path, ["kill"])


def test_an_outcome_is_only_text(tmp_path: Path) -> None:
    outcome = tmp_path / "outcome.json"
    outcome.write_text(json.dumps({"outcome": "error", "detail": "a\0b\udc80\x1b[1mc\nd"}))
    assert isolated._outcome(outcome) == ("error", "ab?[1mc\nd")
    outcome.write_text("[" * 50_000)
    assert isolated._outcome(outcome) == ("", "")


def test_the_analysis_comes_back(
    tmp_path: Path, canonical: CanonicalMatch, analysis: Analysis, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    found = IsolatedAnalysis(timeout=120)(canonical)
    # The order of tied rows changes from a process to another.
    assert found.analysis.tables.keys() == analysis.tables.keys()
    for name, table in analysis.tables.items():
        assert_frame_equal(found.analysis.tables[name], table, check_row_order=False)
    assert_frame_equal(found.analysis.values, analysis.values, check_row_order=False)
    assert_frame_equal(found.analysis.team_values, analysis.team_values, check_row_order=False)
    assert list(found.analysis.table_values) == list(analysis.table_values)
    for name, table in analysis.table_values.items():
        assert_frame_equal(found.analysis.table_values[name], table, check_row_order=False)
    built = {n: to_json_gz(r) for n, r in build_replays(found.analysis.tables).items()}
    assert found.replays is not None
    assert {n: gzip.decompress(r) for n, r in found.replays.items()} == {
        n: gzip.decompress(r) for n, r in built.items()
    }
    assert list(tmp_path.iterdir()) == []


def test_an_analysis_stands_without_its_replays(
    canonical: CanonicalMatch, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(isolated, "REPLAY_BYTES", 10)
    found = IsolatedAnalysis(timeout=120)(canonical)
    assert found.replays is None
    assert found.analysis.values.height > 0


def in_this_process(code: int | None, change: Callable[[Path], None]) -> Any:
    """In place of the child: its analysis here, then what `change` does to its files."""

    def finished(command: list[str], tmp: Path, output: Any, timeout: float) -> int | None:
        isolated._analysis(json.loads((tmp / "request.json").read_text("utf-8")), tmp)
        change(tmp)
        return code

    return finished


@pytest.mark.parametrize("code", [None, -9])
def test_an_analysis_stands_when_its_replays_do_not_end(
    canonical: CanonicalMatch, monkeypatch: pytest.MonkeyPatch, code: int | None
) -> None:
    monkeypatch.setattr(isolated, "_finished", in_this_process(code, lambda tmp: None))
    found = IsolatedAnalysis(timeout=120)(canonical)
    assert found.replays is None
    assert found.analysis.values.height > 0


def test_a_panic_in_the_replays_leaves_the_analysis(
    tmp_path: Path, canonical: CanonicalMatch, monkeypatch: pytest.MonkeyPatch
) -> None:
    class Panic(BaseException):
        pass

    def panic(_: Any) -> Any:
        raise Panic("out of bounds")

    given = tmp_path / "given"
    given.mkdir()
    for name, table in canonical.tables().items():
        table.write_parquet(given / f"{name}.parquet")
    monkeypatch.setattr(isolated, "build_replays", panic)
    assert "out of bounds" in isolated._analysis({"tables": str(given)}, tmp_path)


def test_only_what_the_match_has_is_taken(
    canonical: CanonicalMatch, monkeypatch: pytest.MonkeyPatch
) -> None:
    def another_round(tmp: Path) -> None:
        (tmp / "replays" / "99.json.gz").write_bytes(b"x")
        isolated._say(tmp, "ok", "")

    def another_column(tmp: Path) -> None:
        file = tmp / "derived" / "death.parquet"
        pl.read_parquet(file).with_columns(more=pl.lit(1)).write_parquet(file)

    monkeypatch.setattr(isolated, "_finished", in_this_process(0, another_round))
    assert IsolatedAnalysis(timeout=120)(canonical).replays is None
    monkeypatch.setattr(isolated, "_finished", in_this_process(0, another_column))
    with pytest.raises(ParseError, match="table death does not have its columns"):
        IsolatedAnalysis(timeout=120)(canonical)


def test_texts_in_lists_are_bounded_too() -> None:
    assert isolated._longest(pl.Series([["ab", "abcd"], [], None])) == 4
    assert isolated._longest(pl.Series(["abc", None])) == 3
    assert isolated._longest(pl.Series([1, 2])) == 0


@pytest.mark.skipif(sys.platform == "win32", reason="processes have no group on Windows")
def test_nothing_the_child_started_outlives_it(tmp_path: Path) -> None:
    with pytest.raises(ParseError) as failed:
        IsolatedParse(leaving_parse, timeout=60)(tmp_path / "a.dem")
    left = int(str(failed.value).splitlines()[0].rpartition(" ")[2])
    for _ in range(50):
        try:
            os.kill(left, 0)
        except ProcessLookupError:
            return
        time.sleep(0.1)  # killed: its parent, now init, has yet to collect it
    raise AssertionError(f"process {left} still runs")


@pytest.mark.db
def test_the_parse_job_with_its_processes(conn: psycopg.Connection[Any], tmp_path: Path) -> None:
    conn.execute("TRUNCATE match CASCADE")
    row = conn.execute(
        "INSERT INTO match (mode, played_at, demo_key) VALUES ('premier', now(), 'demos/a.dem') "
        "RETURNING id"
    ).fetchone()
    assert row is not None
    queue.enqueue(conn, "parse", {"match_id": str(row[0])})
    store = LocalStore(tmp_path)
    assert Worker("", {"parse": ParseJob(store, IsolatedParse(fixture_parse))}).step(conn)
    assert conn.execute("SELECT status::text FROM match").fetchall() == [("ready",)]
    assert store.exists(f"matches/{row[0]}/replay/11.json.gz")


READS_ITS_PARENT = "import os; open(f'/proc/{os.getppid()}/environ', 'rb').read()"


@pytest.mark.skipif(
    sys.platform != "linux" or os.geteuid() == 0, reason="Linux, and a user who is not root"
)
def test_a_child_does_not_read_the_workers_environment() -> None:
    script = (
        "import subprocess, sys\n"
        "from untraded_worker.isolated import hide_environment\n"
        "read = lambda: subprocess.run([sys.executable, '-c', sys.argv[1]]).returncode\n"
        "before = read(); hide_environment(); sys.exit(0 if before == 0 and read() != 0 else 1)"
    )
    assert subprocess.run([sys.executable, "-c", script, READS_ITS_PARENT]).returncode == 0


def test_an_unreadable_header_is_an_error_like_another(tmp_path: Path) -> None:
    (tmp_path / "a.dem").write_bytes(b"PBDEMS2\x00" + bytes(100))
    with pytest.raises(ParseError, match="the header"):
        server_name(tmp_path / "a.dem")


def test_the_tables_come_back(tmp_path: Path) -> None:
    parsed = IsolatedParse(fixture_parse, timeout=120)(tmp_path / "a.dem", mode="premier")
    expected = CanonicalMatch(**fixtures.read(FIXTURE))
    assert parsed.match_id == expected.match_id
    for name, table in expected.tables().items():
        assert parsed.tables()[name].equals(table), name


def test_a_stuck_parse_is_stopped(tmp_path: Path) -> None:
    started = time.monotonic()
    with pytest.raises(ParseTimeoutError, match="took over"):
        IsolatedParse(stuck_parse, timeout=3)(tmp_path / "a.dem")
    assert time.monotonic() - started < 30


def test_a_dead_or_failing_parser_fails_the_job(tmp_path: Path) -> None:
    with pytest.raises(ParseError, match="died"):
        IsolatedParse(dying_parse, timeout=60)(tmp_path / "a.dem")
    with pytest.raises(ParseError, match="corrupt demo"):
        IsolatedParse(broken_parse, timeout=60)(tmp_path / "a.dem")
    with pytest.raises(ChildSystemError, match="No space left"):
        IsolatedParse(full_disk, timeout=60)(tmp_path / "a.dem")
    with pytest.raises(UnsupportedModeError, match="wingman"):
        IsolatedParse(wrong_mode, timeout=60)(tmp_path / "a.dem")


def test_the_timeout_comes_from_the_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("UNTRADED_PARSE_TIMEOUT_SECONDS", raising=False)
    assert configured_timeout() == 600
    monkeypatch.setenv("UNTRADED_PARSE_TIMEOUT_SECONDS", "90")
    assert configured_timeout() == 90
    monkeypatch.setenv("UNTRADED_PARSE_TIMEOUT_SECONDS", "0")
    with pytest.raises(ValueError, match="> 0"):
        configured_timeout()


def test_a_killed_parse_leaves_nothing_behind(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    with pytest.raises(ParseError, match="died"):
        IsolatedParse(dying_parse, timeout=60)(tmp_path / "a.dem")
    assert list(tmp_path.iterdir()) == []  # the child's files were under the parse's directory
    (tmp_path / f"{PREFIX}left").mkdir()  # one that died with its worker
    assert sweep_leftovers() == 1
    assert list(tmp_path.iterdir()) == []
