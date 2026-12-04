# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Disk space: the worker's guard, and the leftovers of interrupted downloads.

On one server, PostgreSQL usually shares its disk with the store: a disk that fills up stops the
database, and the whole site with it. So a `download` (a Valve demo: up to about 250 MB) or a
`parse` (the demo decompressed in a temporary directory: over 1 GB) does not start while the
store's disk has less than `UNTRADED_WORKER_MIN_FREE_GB` free (5 by default; 0 turns the guard
off). For a parse, the temporary directory counts too when it is on the same filesystem: a
`/tmp` in memory, smaller than the threshold, must not hold every parse. In a container, `/tmp`
is on the overlay filesystem, never the store's volume, even on the same physical disk: there
the threshold on the store leaves room for the decompressed demo (1.5 GB at most).
The job is not failed: it goes back to the queue, without counting as an attempt, and comes
back after `RETRY_AFTER`;
meanwhile the worker claims no other job of that kind and runs the rest (the retention sweep and
an erasure free space). The API reads the same variable for the admin's health page.

A download writes `incoming/{match_id}{suffix}.part` and keeps it between attempts, to resume.
When its match no longer waits for that download (deleted, gone from Valve's servers, its job
dead), nothing takes it back: `sweep_incoming` deletes it once it is old enough, with the
complete files a worker cut before it moved them into the store.
"""

from __future__ import annotations

import datetime as dt
import logging
import math
import os
import shutil
import time
import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import psycopg

from untraded_worker.runner import Postponed
from untraded_worker.store import LocalStore

VARIABLE = "UNTRADED_WORKER_MIN_FREE_GB"
DEFAULT_GB = 5.0
RETRY_AFTER = dt.timedelta(minutes=5)
"""How long a job postponed for disk space waits, and its kind with it."""
INCOMING = "incoming"
"""Where downloads land in the store, before they move under `demos/`."""
LEFTOVER_AFTER = dt.timedelta(hours=24)
"""An incoming file untouched for this long, whose match waits for no download, is a leftover.
A transfer writes to its file all the time; a job waiting to retry, or held by the guard, keeps
its file whatever its age."""
SWEEP_EVERY = dt.timedelta(hours=1)

log = logging.getLogger("untraded.worker")


def min_free_bytes() -> int:
    """`UNTRADED_WORKER_MIN_FREE_GB`, in bytes; 0 turns the guard off."""
    value = os.environ.get(VARIABLE, "").strip()
    gigabytes = float(value) if value else DEFAULT_GB
    if not (math.isfinite(gigabytes) and gigabytes >= 0):
        raise ValueError(f"{VARIABLE} must be >= 0, got {value}")
    return int(gigabytes * 1e9)


def _existing(path: Path) -> Path:
    """`path`, or its nearest parent that exists: a store not created yet is measured on the
    disk it will be created on."""
    for candidate in (path, *path.parents):
        if candidate.exists():
            return candidate
    return path


def same_disk(path: Path, other: Path) -> bool:
    """Whether two paths (or their nearest existing parents) are on the same filesystem."""
    return _existing(path).stat().st_dev == _existing(other).stat().st_dev


def parse_paths(store_root: Path, temporary: Path) -> tuple[Path, ...]:
    """What a parse's guard measures: the store, and the temporary directory if it is on the same
    disk (a parse fills it for a minute)."""
    if temporary != store_root and same_disk(temporary, store_root):
        return (store_root, temporary)
    return (store_root,)


@dataclass(frozen=True)
class DiskGuard:
    """Postpones a job while one of `paths` is on a disk with less than `min_free` bytes free."""

    min_free: int
    paths: Sequence[Path]
    free: Callable[[Path], int] = field(default=lambda path: shutil.disk_usage(path).free)
    """The free bytes of a path's disk; tests replace it."""

    def check(self) -> None:
        """Raises `Postponed` when a disk is short of space."""
        if self.min_free <= 0:
            return
        for path in self.paths:
            free = self.free(_existing(path))
            if free < self.min_free:
                raise Postponed(
                    f"low disk space: {free / 1e9:.1f} GB free for {path}, the worker waits for "
                    f"{self.min_free / 1e9:.1f} GB ({VARIABLE})",
                    RETRY_AFTER,
                )


def _match_of(name: str) -> uuid.UUID | None:
    """The match of an incoming file, `{match_id}{suffix}[.part]`; None for another name."""
    try:
        return uuid.UUID(name[:36])
    except ValueError:
        return None


def sweep_incoming(
    conn: psycopg.Connection[Any],
    store: LocalStore,
    *,
    older_than: dt.timedelta = LEFTOVER_AFTER,
    now: float | None = None,
) -> int:
    """Deletes the incoming files no download will take back, untouched for `older_than`;
    returns how many. A file whose match has a `download` job queued or running stays, and so
    does a file not named after a match (not the worker's)."""
    folder = store.path(INCOMING)
    if not folder.is_dir():
        return 0
    limit = (time.time() if now is None else now) - older_than.total_seconds()
    old: dict[Path, uuid.UUID] = {}
    for entry in folder.iterdir():
        try:
            match_id = _match_of(entry.name)
            if match_id is not None and entry.is_file() and entry.stat().st_mtime < limit:
                old[entry] = match_id
        except FileNotFoundError:  # moved into the store meanwhile
            continue
    if not old:
        return 0
    matches = sorted({str(m) for m in old.values()})
    waiting = {
        uuid.UUID(row[0])
        for row in conn.execute(
            "SELECT DISTINCT payload ->> 'match_id' FROM job "
            "WHERE kind = 'download' AND status IN ('queued', 'running') "
            "AND payload ->> 'match_id' = ANY(%s)",
            (matches,),
        )
    }
    deleted = 0
    for entry, match_id in old.items():
        if match_id in waiting:
            continue
        try:
            entry.unlink()
        except FileNotFoundError:
            continue
        deleted += 1
    if deleted:
        log.info("%s leftover download file(s) deleted", deleted)
    return deleted


@dataclass(frozen=True)
class SweepIncoming:
    """`sweep_incoming` as a periodic task of the worker."""

    store: LocalStore

    def __call__(self, conn: psycopg.Connection[Any]) -> int:
        return sweep_incoming(conn, self.store)
