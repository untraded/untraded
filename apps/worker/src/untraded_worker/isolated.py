# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Reading a demo in a child process, with a deadline and nothing of the worker's.

A demo comes from a player or a server we do not control. The parser (native code) could hang
on a strange one, or eat all the memory: in the worker's own process, that would stop the whole
queue, or have the kernel kill the worker. In a child process, work past its deadline is
killed and the job fails like any other; a child killed for memory (the worker's `mem_limit` in
compose.yaml) fails the job the same way, and the worker goes on.

Three things run there: the header of a demo a player sent (`server_name`), its parse
(`IsolatedParse`), and the analysis of its tables with the 2D replays (`IsolatedAnalysis`).

The child is a Python of its own (`python -m untraded_worker.isolated`). It gets the few
environment variables Python and Polars need (`environment`): no database address, no key. The
two processes talk through files in a temporary directory, JSON and Parquet: the worker never
unpickles what a child wrote, follows none of its links, and counts the rows of its tables before
it reads them. On Linux the size of a file it writes is limited (`FILE_BYTES`).

It is the same system user as the worker, with the same network and volumes: this protects from a
parser that fails, and keeps the secrets out of its reach (`hide_environment`); it is not a
sandbox.

The worker sweeps the temporary directories of children it could not clean up (killed with it)
when it starts (`sweep_leftovers`).
"""

from __future__ import annotations

import datetime as dt
import importlib
import json
import logging
import os
import shutil
import subprocess
import sys
import tempfile
import traceback
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import polars as pl

from untraded.metrics import REGISTRY
from untraded.parsing import CanonicalMatch, UnsupportedModeError, parse_demo
from untraded.parsing.header import read_header
from untraded.replay import build_replays, to_json_gz
from untraded_worker.analysis import Analysis, analyze

VARIABLE = "UNTRADED_PARSE_TIMEOUT_SECONDS"
DEFAULT_TIMEOUT = 600.0
"""A parse takes about a minute on the beta server: ten is a demo the parser is stuck on."""
HEADER_TIMEOUT = 60.0
"""Starting Python included: the header itself is read at once."""
MAX_ROWS = 50_000_000
"""Rows in the tables of a match, all together. A long match has a few millions."""
FILE_BYTES = 8_000_000_000
"""The largest file a child may write, a decompressed demo included (about 1 GB)."""
OUTCOME_BYTES = 100_000
"""What the worker reads of a child's outcome."""
ERROR_CHARS = 10_000
"""The end of a traceback, which a child reports: it fits in its outcome."""
REPLAY_BYTES = 500_000_000
"""The replays of a match, all together: a few MB in practice."""

log = logging.getLogger("untraded.worker")


class ParseError(RuntimeError):
    """The child did not finish: killed (out of memory), or crashed."""


class ParseTimeoutError(ParseError):
    """The work went past its deadline: the demo is one the parser gets stuck on, so trying
    again would only hold the queue as long again."""


PREFIX = "untraded-parse-"
INHERITED = ("PATH", "LANG", "LC_ALL", "SYSTEMROOT", "LD_LIBRARY_PATH")
TUNING = ("POLARS_", "RAYON_", "MALLOC_", "PYTHONMALLOC")
"""Settings of the libraries (threads, memory), by the start of their name."""


def sweep_leftovers() -> int:
    """Deletes the temporary directories of parses that died with their worker; returns how
    many. Only one worker runs per container: none of them is in use as it starts."""
    root = Path(tempfile.gettempdir())
    gone = 0
    for leftover in root.glob(f"{PREFIX}*"):
        shutil.rmtree(leftover, ignore_errors=True)
        gone += 1
    return gone


def configured_timeout() -> float:
    value = os.environ.get(VARIABLE, "").strip()
    seconds = float(value) if value else DEFAULT_TIMEOUT
    if seconds <= 0:
        raise ValueError(f"{VARIABLE} must be > 0, got {value}")
    return seconds


def hide_environment() -> None:
    """Linux: other processes of the same user cannot read this one's environment (`/proc`), nor
    attach to it. For the worker, whose environment holds its secrets."""
    if sys.platform != "linux":
        return
    import ctypes

    if ctypes.CDLL(None, use_errno=True).prctl(4, 0, 0, 0, 0) != 0:  # PR_SET_DUMPABLE
        log.warning("the worker's environment stays readable by its child processes")


def environment(tmp: Path) -> dict[str, str]:
    """What a child inherits. Every temporary file it makes goes under `tmp`, which the worker
    deletes even when it kills the child (a killed process cleans nothing up)."""
    kept = {
        name: value
        for name, value in os.environ.items()
        if name.upper() in INHERITED or name.upper().startswith(TUNING)
    }
    # The modules the worker itself sees, and never those of the directory it runs in.
    kept["PYTHONPATH"] = os.pathsep.join(p for p in sys.path if p)
    kept["PYTHONDONTWRITEBYTECODE"] = "1"
    return kept | dict.fromkeys(("TMPDIR", "TEMP", "TMP"), str(tmp))


def _run(task: str, request: Mapping[str, Any], tmp: Path, timeout: float) -> str:
    """Runs `task` in a child, in `tmp`; returns what it says. Raises what it could not do."""
    (tmp / "request.json").write_text(json.dumps(request), encoding="utf-8")
    command = [sys.executable, "-P", "-X", "utf8", "-m", "untraded_worker.isolated", task, str(tmp)]
    try:
        # `run` kills the child past the deadline, and on any exception here.
        done = subprocess.run(
            command,
            stdin=subprocess.DEVNULL,
            env=environment(tmp),
            timeout=timeout,
            check=False,
        )
    except subprocess.TimeoutExpired:
        raise ParseTimeoutError(f"the {task} took over {timeout:.0f} s: stopped") from None
    outcome, detail = _outcome(tmp / "outcome.json")
    if outcome == "unsupported":
        raise UnsupportedModeError(detail)
    if outcome == "error":
        cause = detail.strip().splitlines()[-1] if detail.strip() else "?"
        # The cause first: the job's recorded error is cut at 4000 characters.
        raise ParseError(f"the {task} failed: {cause}\n{detail}")
    if outcome != "ok" or done.returncode != 0:
        raise ParseError(
            f"the {task} died (exit code {done.returncode}; out of memory if -9)"
        ) from None
    return detail


def _outcome(path: Path) -> tuple[str, str]:
    """What the child wrote last; an empty outcome when it did not get there."""
    if path.is_symlink() or not path.is_file():
        return "", ""
    with path.open("rb") as file:
        text = file.read(OUTCOME_BYTES)
    try:
        said = json.loads(text)
        return str(said["outcome"]), str(said["detail"])
    except (ValueError, KeyError, TypeError):
        return "", ""


def _checked(files: Mapping[str, Path]) -> None:
    """Refuses files that are not the child's own, and those too large to read."""
    for file in files.values():
        if file.is_symlink() or not file.is_file():
            raise ParseError(f"not a file: {file.name}")
    if sum(f.stat().st_size for f in files.values() if f.suffix == ".gz") > REPLAY_BYTES:
        raise ParseError(f"the replays weigh over {REPLAY_BYTES} bytes")
    rows = 0
    for name, file in files.items():
        if file.suffix == ".parquet":  # from its footer: the rows are not read
            rows += int(pl.scan_parquet(file).select(pl.len()).collect().item())
            if rows > MAX_ROWS:
                raise ParseError(f"the tables have over {MAX_ROWS} rows (at {name})")


def _files(folder: Path, suffix: str) -> dict[str, Path]:
    """The child's files of `folder`, by name without `suffix`."""
    if folder.is_symlink() or not folder.is_dir():
        raise ParseError(f"the child wrote no {folder.name}")
    files = {f.name.removesuffix(suffix): f for f in folder.iterdir() if f.name.endswith(suffix)}
    _checked(files)
    return files


@dataclass(frozen=True)
class IsolatedParse:
    """`parse_demo` in a child process (same arguments), killed after `timeout` seconds."""

    parse: Callable[..., CanonicalMatch] = parse_demo
    """A function of a module: the child imports it by name."""
    timeout: float = field(default_factory=configured_timeout)

    def __call__(self, path: Path, **kwargs: Any) -> CanonicalMatch:
        day = kwargs.get("played_at")
        request = {
            "function": f"{self.parse.__module__}:{self.parse.__qualname__}",
            "path": str(path),
            "arguments": {**kwargs, "played_at": day.isoformat() if day else None},
        }
        with tempfile.TemporaryDirectory(prefix=PREFIX) as tmp:
            _run("parse", request, Path(tmp), self.timeout)
            matches = _directories(Path(tmp) / "matches")
            if len(matches) != 1:
                raise ParseError(f"the parser wrote {len(matches)} matches, not one")
            _files(matches[0], ".parquet")
            return CanonicalMatch.read(matches[0])


def _directories(root: Path) -> list[Path]:
    if root.is_symlink() or not root.is_dir():
        return []
    return [d for d in root.iterdir() if d.is_dir() and not d.is_symlink()]


@dataclass(frozen=True)
class Analysed:
    analysis: Analysis
    replays: dict[int, bytes] | None
    """The 2D viewer's file of each round (`untraded.replay`); None when they failed."""


@dataclass(frozen=True)
class IsolatedAnalysis:
    """`analyze` and the round replays, in a child process killed after `timeout` seconds."""

    timeout: float = field(default_factory=configured_timeout)

    def __call__(self, canonical: CanonicalMatch) -> Analysed:
        with tempfile.TemporaryDirectory(prefix=PREFIX) as tmp:
            root = Path(tmp)
            given = root / "given"
            given.mkdir()
            for name, table in canonical.tables().items():
                table.write_parquet(given / f"{name}.parquet", compression="lz4")
            said = _run("analysis", {"tables": str(given)}, root, self.timeout)
            tables = _files(root / "tables", ".parquet")
            values = _files(root / "values", ".parquet")
            table_values = _files(root / "table_values", ".parquet")
            known = {m.id for m in REGISTRY.values() if m.kind == "table"}
            if set(table_values) != known or set(values) != {"players", "teams"}:
                raise ParseError("the analysis is incomplete")
            analysis = Analysis(
                tables={name: pl.read_parquet(file) for name, file in tables.items()},
                values=pl.read_parquet(values["players"]),
                table_values={name: pl.read_parquet(file) for name, file in table_values.items()},
                team_values=pl.read_parquet(values["teams"]),
            )
            if said:  # the viewer's files are derived: the analysis stands without them
                log.error("the round replays failed; `untraded-worker replays` retries: %s", said)
                return Analysed(analysis, None)
            rounds = _files(root / "replays", ".json.gz")
            return Analysed(analysis, {int(n): file.read_bytes() for n, file in rounds.items()})


def server_name(path: Path, timeout: float = HEADER_TIMEOUT) -> str:
    """What the header of a demo says of its server (free text)."""
    with tempfile.TemporaryDirectory(prefix=PREFIX) as tmp:
        return _run("header", {"path": str(path)}, Path(tmp), timeout)


# The child's side, from here on.


def _parse(request: Mapping[str, Any], out: Path) -> str:
    module, _, name = request["function"].partition(":")
    arguments = dict(request["arguments"])
    if arguments.get("played_at"):
        arguments["played_at"] = dt.date.fromisoformat(arguments["played_at"])
    parse: Callable[..., CanonicalMatch] = getattr(importlib.import_module(module), name)
    parse(Path(request["path"]), **arguments).write(out)
    return ""


def _analysis(request: Mapping[str, Any], out: Path) -> str:
    analysis = analyze(CanonicalMatch.read(Path(request["tables"])).tables())
    written = {
        "tables": analysis.tables,
        "values": {"players": analysis.values, "teams": analysis.team_values},
        "table_values": analysis.table_values,
    }
    for folder, tables in written.items():
        (out / folder).mkdir()
        for name, table in tables.items():
            table.write_parquet(out / folder / f"{name}.parquet", compression="lz4")
    try:
        (out / "replays").mkdir()
        for number, replay in build_replays(analysis.tables).items():
            (out / "replays" / f"{number}.json.gz").write_bytes(to_json_gz(replay))
    except Exception:
        return traceback.format_exc()[-ERROR_CHARS:]
    return ""


def _header(request: Mapping[str, Any], out: Path) -> str:
    return read_header(Path(request["path"])).server_name


TASKS = {"parse": _parse, "analysis": _analysis, "header": _header}


def _limits() -> None:
    if sys.platform == "win32":
        return
    import resource

    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_FSIZE, (FILE_BYTES, FILE_BYTES))


def main(task: str, out: Path) -> None:
    """The child: does what `request.json` asks, then writes `outcome.json`."""
    _limits()
    try:
        request = json.loads((out / "request.json").read_text(encoding="utf-8"))
        said = {"outcome": "ok", "detail": TASKS[task](request, out)}
    except UnsupportedModeError as error:
        said = {"outcome": "unsupported", "detail": str(error)}
    except BaseException:  # a Rust panic too: everything goes back to the worker, as text
        said = {"outcome": "error", "detail": traceback.format_exc()[-ERROR_CHARS:]}
    partial = out / "outcome.part"
    partial.write_text(json.dumps(said), encoding="utf-8")
    partial.replace(out / "outcome.json")


if __name__ == "__main__":
    main(sys.argv[1], Path(sys.argv[2]))
