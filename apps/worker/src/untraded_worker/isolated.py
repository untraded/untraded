# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Reading a demo in a child process, with a deadline and without the worker's environment.

A demo comes from a player or a server we do not control. The parser (native code) could hang
on a strange one, or eat all the memory: in the worker's own process, that would stop the whole
queue, or have the kernel kill the worker. In a child process, work past its deadline is
killed and the job fails like any other; short of memory (the worker's `mem_limit` in
compose.yaml), the kernel is told to pick the child, which fails the job the same way.

Three things run there: the header of a demo a player sent (`server_name`), its parse
(`IsolatedParse`), and the analysis of its tables with the 2D replays (`IsolatedAnalysis`).

The child is a Python of its own (`python -m untraded_worker.isolated`). It gets the few
environment variables Python and Polars need (`environment`): no database address, no key. The
two processes talk through files in a temporary directory, JSON and Parquet: the worker never
unpickles what a child wrote, follows none of its links, takes only the tables it expects, and
counts their rows before it reads them. On Linux the size of a file it writes is limited
(`FILE_BYTES`).

It runs as the same system user as the worker: this protects from a parser that fails, and keeps
the worker's environment to itself (`hide_environment`); it is not a sandbox.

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
import signal
import subprocess
import sys
import tempfile
import traceback
from collections.abc import Callable, Iterable, Iterator, Mapping
from contextlib import contextmanager, suppress
from dataclasses import dataclass, field, fields
from pathlib import Path
from typing import IO, Any, cast

import polars as pl

from untraded.derive.schema import TABLES as DERIVED
from untraded.metrics import REGISTRY
from untraded.parsing import CanonicalMatch, UnsupportedModeError, parse_demo
from untraded.parsing.header import read_header
from untraded.parsing.schema import conform
from untraded.parsing.validate import validate
from untraded.replay import build_replays, to_json_gz
from untraded_worker.analysis import Analysis, analyze

VARIABLE = "UNTRADED_PARSE_TIMEOUT_SECONDS"
DEFAULT_TIMEOUT = 600.0
"""A parse takes about a minute on the beta server: ten is a demo the parser is stuck on."""
HEADER_TIMEOUT = 60.0
"""Starting Python included: the header itself is read at once."""
MAX_ROWS = 1_000_000
"""Rows of a table. A long match has about a million positions, and far fewer of anything else."""
MORE_ROWS = {"player_tick": 10_000_000, "grenade_path": 3_000_000}
"""The tables of positions, which may have more."""
ALL_ROWS = 15_000_000
"""Rows of the tables a child gives back at once."""
PARQUET_BYTES = 500_000_000
"""Their files, all together: about 10 MB for a match."""
TABLE_BYTES = 2_000_000_000
"""The tables a child gives back, all together once read: a long match has about 100 MB."""
TEXT_CHARS = 1000
"""The longest text in a table: names, places, weapons."""
FILE_BYTES = 4_000_000_000
"""The largest file a child may write, a decompressed demo included (about 1 GB)."""
OUTCOME_BYTES = 100_000
"""What the worker reads of a child's outcome."""
OUTPUT_BYTES = 2000
"""The end of what a child printed, for the log."""
ERROR_CHARS = 10_000
"""The end of a traceback, which a child reports: it fits in its outcome."""
REPLAY_BYTES = 500_000_000
"""The replays of a match, all together: a few MB in practice."""

CANONICAL = tuple(f.name for f in fields(CanonicalMatch))
VALUES = {
    "players": ("scope", "steamid", "metric", "version", "value"),
    "teams": ("team", "metric", "version", "key", "sub_key", "cases", "hits"),
}
"""The columns of an analysis's values (`analysis`)."""

log = logging.getLogger("untraded.worker")


class ParseError(RuntimeError):
    """The demo could not be read: the child died on it (out of memory, a crash), reported an
    error, or gave back something else than a match."""


class ChildSystemError(OSError):
    """The child reported an error of the machine (a full disk), not of the demo:
    trying again later may do."""


class ParseTimeoutError(ParseError):
    """The work went past its deadline: the demo is one the parser gets stuck on, so trying
    again would only hold the queue as long again."""


PREFIX = "untraded-parse-"
INHERITED = (
    "PATH",
    "LANG",
    "LC_ALL",
    "LD_LIBRARY_PATH",
    # Windows: Python starts with the first, Polars looks for the processor in the others.
    "SYSTEMROOT",
    "PROCESSOR_ARCHITECTURE",
    "PROCESSOR_ARCHITEW6432",
)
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
    # The modules the worker itself sees (`-P`: not those of the directory the child starts in).
    kept["PYTHONPATH"] = os.pathsep.join(p for p in sys.path if p)
    kept["PYTHONDONTWRITEBYTECODE"] = "1"
    return kept | dict.fromkeys(("TMPDIR", "TEMP", "TMP"), str(tmp))


def _run(task: str, request: Mapping[str, Any], tmp: Path, timeout: float) -> str:
    """Runs `task` in a child, in `tmp`; returns what it says. Raises what it could not do."""
    (tmp / "request.json").write_text(json.dumps(request), encoding="utf-8")
    command = [sys.executable, "-P", "-X", "utf8", "-m", "untraded_worker.isolated", task, str(tmp)]
    with (tmp / "output.txt").open("w+b") as output:
        code = _finished(command, tmp, output, timeout)
        if said := _tail(output):  # what the libraries logged, which nothing else would show
            log.warning("the %s (exit code %s) said: %s", task, code, said)
        outcome, detail = _outcome(tmp / "outcome.json")
        if outcome == "ok" and (code == 0 or task == "analysis"):
            return detail  # an analysis is there before its replays: see `_analysis`
        if outcome == "unsupported":
            raise UnsupportedModeError(detail)
        if outcome in ("error", "system"):
            cause = detail.strip().splitlines()[-1] if detail.strip() else "?"
            # The cause first: the job's recorded error is cut at 4000 characters.
            message = f"the {task} failed: {cause}\n{detail}"
            raise ChildSystemError(message) if outcome == "system" else ParseError(message)
    if code is None:
        raise ParseTimeoutError(f"the {task} took over {timeout:.0f} s: stopped")
    raise ParseError(f"the {task} died (exit code {code}; out of memory if -9)")


def _finished(command: list[str], tmp: Path, output: IO[bytes], timeout: float) -> int | None:
    """Runs `command` to its end and returns its exit code; None past the deadline. Neither it nor
    the processes it started outlive this call (Linux, macOS: those of its session)."""
    child = subprocess.Popen(
        command,
        stdin=subprocess.DEVNULL,
        stdout=output,
        stderr=subprocess.STDOUT,
        env=environment(tmp),
        start_new_session=True,  # Ctrl+C is for the worker, which stops the child here
    )
    try:
        return child.wait(timeout)
    except subprocess.TimeoutExpired:
        return None
    finally:
        if sys.platform == "win32":
            child.kill()
        else:
            with suppress(ProcessLookupError, PermissionError):
                os.killpg(child.pid, signal.SIGKILL)
        child.wait()


def _tail(output: IO[bytes]) -> str:
    """The end of what the child printed, on one line."""
    size = output.seek(0, os.SEEK_END)
    output.seek(max(size - OUTPUT_BYTES, 0))
    return " | ".join(printable(output.read().decode("utf-8", "replace")).split("\n")).strip()


def printable(text: str) -> str:
    """`text` without what PostgreSQL refuses (NUL, lone surrogates) or a log should not hold
    (other control characters)."""
    text = text.encode("utf-8", "replace").decode("utf-8")
    return "".join(c for c in text if c in "\n\t" or c.isprintable())


def _outcome(path: Path) -> tuple[str, str]:
    """What the child wrote last; an empty outcome when it did not get there."""
    if path.is_symlink() or not path.is_file():
        return "", ""
    with path.open("rb") as file:
        text = file.read(OUTCOME_BYTES)
    try:
        said = json.loads(text)
        return str(said["outcome"]), printable(str(said["detail"]))
    except (ValueError, KeyError, TypeError, RecursionError):
        return "", ""


@contextmanager
def _reading() -> Iterator[None]:
    """Files a child wrote that are not what they should be are an error of the demo, whatever
    Polars raises (a Rust panic is a BaseException)."""
    try:
        yield
    except (ParseError, OSError, KeyboardInterrupt, SystemExit):
        raise  # an OSError is the machine's
    except BaseException as error:
        raise ParseError(f"unreadable tables: {printable(str(error))}") from error


def _files(folder: Path, suffix: str) -> dict[str, Path]:
    """The child's files of `folder`, by name without `suffix`; refuses what is not a file."""
    if folder.is_symlink() or not folder.is_dir():
        raise ParseError(f"the child wrote no {folder.name}")
    files = {f.name.removesuffix(suffix): f for f in folder.iterdir() if f.name.endswith(suffix)}
    for file in files.values():
        if file.is_symlink() or not file.is_file():
            raise ParseError(f"not a file: {file.name}")
    return files


def _tables(folder: Path, names: Iterable[str]) -> dict[str, pl.DataFrame]:
    """The child's tables of `folder`: exactly `names`, and none that no match has (the worker
    loads them in the database)."""
    names = tuple(names)
    files = _files(folder, ".parquet")
    if set(files) != set(names):
        raise ParseError(f"not the tables expected in {folder.name}")
    if sum(file.stat().st_size for file in files.values()) > PARQUET_BYTES:
        raise ParseError(f"the files of the tables weigh over {PARQUET_BYTES} bytes")
    rows = 0
    for name, file in files.items():  # from their footer: the rows are not read yet
        count = pl.scan_parquet(file).select(pl.len()).collect().item()
        _count(name, count)
        rows += count
    if rows > ALL_ROWS:
        raise ParseError(f"the tables have over {ALL_ROWS} rows")
    tables: dict[str, pl.DataFrame] = {}
    weight = 0.0
    for name in names:
        table = tables[name] = pl.read_parquet(files[name])
        _count(name, table.height)
        weight += table.estimated_size()
        if weight > TABLE_BYTES:
            raise ParseError(f"the tables weigh over {TABLE_BYTES} bytes")
        if any(_longest(column) > TEXT_CHARS for column in table.get_columns()):
            raise ParseError(f"table {name} has a text over {TEXT_CHARS} characters")
    return tables


def _count(name: str, rows: int) -> None:
    limit = MORE_ROWS.get(name, MAX_ROWS)
    if rows > limit:
        raise ParseError(f"table {name} has over {limit} rows")


def _longest(column: pl.Series) -> int:
    """The length of the longest text of a column (of texts, or lists of texts)."""
    if column.dtype == pl.List(pl.String):
        column = column.explode()
    if column.dtype != pl.String or column.len() == 0:
        return 0
    return cast(int, column.str.len_chars().max() or 0)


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
        with _directory() as name:
            tmp = Path(name)
            _run("parse", request, tmp, self.timeout)
            matches = _directories(tmp / "matches")
            if len(matches) != 1:
                raise ParseError(f"the parser wrote {len(matches)} matches, not one")
            with _reading():
                tables = {n: conform(t, n) for n, t in _tables(matches[0], CANONICAL).items()}
                validate(tables)
                return CanonicalMatch(**tables)


def _directory() -> tempfile.TemporaryDirectory[str]:
    # What cannot be deleted now is swept at the next start, and must not hide the error.
    return tempfile.TemporaryDirectory(prefix=PREFIX, ignore_cleanup_errors=True)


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
        given = canonical.tables()
        with _directory() as name:
            root = Path(name)
            (root / "given").mkdir()
            for table_name, table in given.items():
                table.write_parquet(root / "given" / f"{table_name}.parquet", compression="lz4")
            said = _run("analysis", {"tables": str(root / "given")}, root, self.timeout)
            with _reading():
                analysis = _read_analysis(root, given)
            if said:  # the viewer's files are derived: the analysis stands without them
                log.error("the round replays failed; `untraded-worker replays` retries: %s", said)
                return Analysed(analysis, None)
            try:
                return Analysed(analysis, _read_replays(root / "replays", given["round"]))
            except (ParseError, OSError) as error:
                log.error("the round replays are not kept: %s", error)
                return Analysed(analysis, None)


def _read_analysis(root: Path, given: Mapping[str, pl.DataFrame]) -> Analysis:
    """The child's analysis of the tables `given`: they stay the worker's own, and those it
    derived must be the ones we know, with their columns."""
    derived = _tables(root / "derived", DERIVED)
    for name, table in derived.items():
        if table.schema != DERIVED[name]:
            raise ParseError(f"table {name} does not have its columns")
    values = _tables(root / "values", VALUES)
    for name, table in values.items():
        if tuple(table.columns) != VALUES[name]:
            raise ParseError(f"the values of the {name} do not have their columns")
    return Analysis(
        tables={**given, **derived},
        values=values["players"],
        table_values=_tables(
            root / "table_values", [m.id for m in REGISTRY.values() if m.kind == "table"]
        ),
        team_values=values["teams"],
    )


def _read_replays(folder: Path, rounds: pl.DataFrame) -> dict[int, bytes]:
    files = _files(folder, ".json.gz")
    if not set(files) <= {str(number) for number in rounds["round"]}:
        raise ParseError("the replay of a round the match does not have")
    if sum(file.stat().st_size for file in files.values()) > REPLAY_BYTES:
        raise ParseError(f"the replays weigh over {REPLAY_BYTES} bytes")
    return {int(number): file.read_bytes() for number, file in files.items()}


def server_name(path: Path, timeout: float = HEADER_TIMEOUT) -> str:
    """What the header of a demo says of its server (free text)."""
    with _directory() as name:
        return _run("header", {"path": str(path)}, Path(name), timeout)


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
        "derived": {name: analysis.tables[name] for name in DERIVED},
        "values": {"players": analysis.values, "teams": analysis.team_values},
        "table_values": analysis.table_values,
    }
    for folder, tables in written.items():
        (out / folder).mkdir()
        for name, table in tables.items():
            table.write_parquet(out / folder / f"{name}.parquet", compression="lz4")
    # The analysis is complete: it stands even if the replays never end, or take the memory.
    _say(out, "ok", "stopped before their end")
    try:
        (out / "replays").mkdir()
        for number, replay in build_replays(analysis.tables).items():
            (out / "replays" / f"{number}.json.gz").write_bytes(to_json_gz(replay))
    except BaseException:  # a Rust panic too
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
    hard = resource.getrlimit(resource.RLIMIT_FSIZE)[1]
    size = FILE_BYTES if hard == resource.RLIM_INFINITY else min(hard, FILE_BYTES)
    resource.setrlimit(resource.RLIMIT_FSIZE, (size, size))
    if sys.platform == "linux":  # short of memory, this process goes, not the worker
        with suppress(OSError):
            Path("/proc/self/oom_score_adj").write_text("1000", encoding="ascii")


def _say(out: Path, outcome: str, detail: str) -> None:
    partial = out / "outcome.part"
    partial.write_text(json.dumps({"outcome": outcome, "detail": detail}), encoding="utf-8")
    partial.replace(out / "outcome.json")


def main(task: str, out: Path) -> None:
    """The child: does what `request.json` asks, then writes `outcome.json`."""
    try:
        _limits()
        request = json.loads((out / "request.json").read_text(encoding="utf-8"))
        said = ("ok", TASKS[task](request, out))
    except UnsupportedModeError as error:
        said = ("unsupported", str(error))
    except OSError:
        said = ("system", traceback.format_exc()[-ERROR_CHARS:])
    except BaseException:  # a Rust panic too: everything goes back to the worker, as text
        said = ("error", traceback.format_exc()[-ERROR_CHARS:])
    _say(out, *said)


if __name__ == "__main__":
    main(sys.argv[1], Path(sys.argv[2]))
