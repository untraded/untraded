# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The files being received (demos and clips players send, FACEIT downloads), so that together they
never fill the disk: PostgreSQL usually shares it, and a full disk stops the whole site.

- **Space**: a transfer promises the bytes it may write before it writes any, and what the others
  may still write counts as taken (`promise`, `has_room`). The disk is looked at again as bytes
  arrive, since others write to it too (the worker, the database).
- **Places**: so many at once, and so many per player (`Places`).
- **Pace**: a body must keep arriving (`body`), so that nobody keeps a place or space for nothing.

All of it is in this process's memory, which is enough because the API runs as one process
(`untraded_api.cli` starts no other). With several, each would count only its own transfers.
"""

from __future__ import annotations

import asyncio
import shutil
import threading
import uuid
from collections import Counter
from collections.abc import AsyncIterator, Iterator
from contextlib import contextmanager
from pathlib import Path

from starlette.requests import ClientDisconnect, Request

STEP = 2_000_000
STEP_S = 120.0
"""A body brings `STEP` bytes every `STEP_S` at least, or is given up. 17 KB/s: far below the
slowest lines, and it bounds the whole transfer too (400 MB: under 7 hours). One that sends a byte
from time to time would otherwise keep its place forever."""


class NoRoomError(Exception):
    """The disk has no room for the transfer, or has none left."""


class NoPlaceError(Exception):
    """Too many transfers are under way."""


class InterruptedBodyError(Exception):
    """The sender left, or sends too slowly."""


def free_bytes(folder: Path) -> int:
    return shutil.disk_usage(folder).free


class Promise:
    """The bytes a transfer may write, of which `written` are on the disk."""

    def __init__(self, folder: Path, size: int, min_free: int) -> None:
        self.folder = folder
        self.size = size
        self.min_free = min_free
        self.written = 0
        self._checked = 0

    @property
    def left(self) -> int:
        return max(0, self.size - self.written)

    def wrote(self, count: int) -> bool:
        """Counts bytes written; every `STEP`, checks the disk (NoRoomError) and returns True."""
        self.written += count
        if self.written - self._checked < STEP:
            return False
        self._checked = self.written
        if free_bytes(self.folder) < self.min_free:
            raise NoRoomError
        return True


_lock = threading.Lock()  # FACEIT downloads run in threads
_promises: set[Promise] = set()


def has_room(folder: Path, size: int, min_free: int) -> bool:
    """Whether `size` more bytes would leave `min_free` free, once the transfers under way end."""
    with _lock:
        return _has_room(folder, size, min_free)


def _has_room(folder: Path, size: int, min_free: int) -> bool:
    return free_bytes(folder) - sum(p.left for p in _promises) - size >= min_free


@contextmanager
def promise(folder: Path, size: int, min_free: int) -> Iterator[Promise]:
    """Keeps `size` bytes of the disk for a transfer, until it ends; NoRoomError without them."""
    promised = Promise(folder, size, min_free)
    with _lock:
        if not _has_room(folder, size, min_free):
            raise NoRoomError
        _promises.add(promised)
    try:
        yield promised
    finally:
        with _lock:
            _promises.discard(promised)


class Places:
    """At most `total` transfers at once, `each` for one player. Used from the event loop and from
    the threads of the routes."""

    def __init__(self, total: int, each: int) -> None:
        self.total = total
        self.each = each
        self._lock = threading.Lock()
        self._taken: Counter[uuid.UUID] = Counter()

    def free(self, player: uuid.UUID) -> bool:
        with self._lock:
            return self._free(player)

    def _free(self, player: uuid.UUID) -> bool:
        return self._taken.total() < self.total and self._taken[player] < self.each

    @contextmanager
    def take(self, player: uuid.UUID) -> Iterator[None]:
        with self._lock:
            if not self._free(player):
                raise NoPlaceError
            self._taken[player] += 1
        try:
            yield
        finally:
            with self._lock:
                self._taken[player] -= 1
                if self._taken[player] <= 0:
                    del self._taken[player]


async def body(request: Request, promised: Promise) -> AsyncIterator[bytes]:
    """The request's body, for the caller to write chunk by chunk. Raises InterruptedBodyError, or
    NoRoomError once the disk has too little space left."""
    loop = asyncio.get_running_loop()
    chunks = aiter(request.stream())
    due = loop.time() + STEP_S
    while True:
        try:
            async with asyncio.timeout_at(due):
                chunk = await anext(chunks, None)
        except (TimeoutError, ClientDisconnect):
            raise InterruptedBodyError from None
        if chunk is None:
            return
        yield chunk
        if promised.wrote(len(chunk)):
            due = loop.time() + STEP_S
