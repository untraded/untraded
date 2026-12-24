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
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

import pytest
from polars.testing import assert_frame_equal

from untraded import fixtures
from untraded.parsing import CanonicalMatch, UnsupportedModeError
from untraded.replay import build_replays, to_json_gz
from untraded_worker import isolated
from untraded_worker.analysis import Analysis
from untraded_worker.isolated import (
    PREFIX,
    IsolatedAnalysis,
    IsolatedParse,
    ParseError,
    ParseTimeoutError,
    configured_timeout,
    server_name,
    sweep_leftovers,
)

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
    monkeypatch.setattr(isolated, "MAX_ROWS", 1000)
    with pytest.raises(ParseError, match="over 1000 rows"):
        IsolatedParse(fixture_parse, timeout=120)(tmp_path / "a.dem")


def test_the_analysis_comes_back(
    tmp_path: Path, canonical: CanonicalMatch, analysis: Analysis, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))
    found = IsolatedAnalysis(timeout=120)(canonical)
    assert found.analysis.tables.keys() == analysis.tables.keys()
    for name, table in analysis.tables.items():
        assert_frame_equal(found.analysis.tables[name], table)
    assert_frame_equal(found.analysis.values, analysis.values)
    assert_frame_equal(found.analysis.team_values, analysis.team_values)
    assert found.analysis.table_values.keys() == analysis.table_values.keys()
    for name, table in analysis.table_values.items():
        assert_frame_equal(found.analysis.table_values[name], table)
    built = {n: to_json_gz(r) for n, r in build_replays(analysis.tables).items()}
    assert found.replays is not None
    assert {n: gzip.decompress(r) for n, r in found.replays.items()} == {
        n: gzip.decompress(r) for n, r in built.items()
    }
    assert list(tmp_path.iterdir()) == []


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
