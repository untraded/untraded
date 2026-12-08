# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Files being received at the same time (`POST /uploads`): their places, their space on the disk,
their pace. Without a database: who sends, and the record of what is received, are replaced."""

from __future__ import annotations

import asyncio
import dataclasses
import json
import threading
import uuid
from collections.abc import Callable, Coroutine, Iterator
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi import FastAPI, Request
from test_faceit_fetch import DEMO, Server, refused, server  # noqa: F401 (a fixture)

from untraded_api import clips, transfers, uploads
from untraded_api.app import create_app
from untraded_api.deps import current_user, signed_in
from untraded_api.settings import Settings

HEAD = b"\x28\xb5\x2f\xfd"  # what a FACEIT demo starts with
SIZE = 400_000_000
MIN_FREE = 5_000_000_000
QUERY = b"name=match.dem.zst&mode=faceit&played_at=2026-10-24T20:00:00Z"
ONE, TWO, THREE, FOUR = (uuid.UUID(int=n) for n in range(1, 5))
BUSY, DISK_FULL = (429, {"reason": "busy"}), (507, {"reason": "disk_full"})
CUT = (400, "upload interrupted")


class Disk:
    free = 100_000_000_000


@pytest.fixture
def disk(monkeypatch: pytest.MonkeyPatch) -> Iterator[Disk]:
    found = Disk()
    monkeypatch.setattr(transfers, "free_bytes", lambda _: found.free)
    yield found
    # Whatever happened, every place and every promise was given back.
    assert transfers._promises == set()
    assert uploads.RECEIVING._taken.total() == 0
    assert clips.RECEIVING == {}


@pytest.fixture
def folder(tmp_path: Path) -> Path:
    found = tmp_path / "uploads"
    found.mkdir()
    return found


@pytest.fixture
def app(folder: Path, disk: Disk, monkeypatch: pytest.MonkeyPatch) -> FastAPI:
    monkeypatch.setattr(uploads, "_refusal", lambda _db, _user, _settings, team: (None, team))
    monkeypatch.setattr(uploads, "_record", lambda *_: None)
    found = create_app(
        Settings("postgresql://", "http://api", "http://web", uploads_dir=str(folder)),
        steam_client=httpx.Client(),
    )

    def sender(request: Request) -> uuid.UUID:
        return uuid.UUID(request.headers["x-user"])

    found.dependency_overrides[signed_in] = sender
    found.dependency_overrides[current_user] = lambda: None
    return found


class Sending:
    """A request under way: its body is sent as the test says."""

    def __init__(
        self, app: FastAPI, user: uuid.UUID, size: int | None = SIZE, query: bytes = QUERY
    ) -> None:
        headers = [(b"x-user", str(user).encode())]
        if size is not None:
            headers.append((b"content-length", str(size).encode()))
        scope = {
            "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "POST",
            "scheme": "http", "path": "/uploads", "raw_path": b"/uploads", "query_string": query,
            "root_path": "", "headers": headers, "server": ("api", 80), "client": ("c", 1),
        }  # fmt: skip
        self.messages: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self.sent: list[dict[str, Any]] = []

        async def send(message: Any) -> None:
            self.sent.append(message)

        self.task = asyncio.create_task(app(scope, self.messages.get, send))

    def chunk(self, data: bytes, *, more: bool = True) -> None:
        self.messages.put_nowait({"type": "http.request", "body": data, "more_body": more})

    def leave(self) -> None:
        self.messages.put_nowait({"type": "http.disconnect"})

    async def answer(self) -> tuple[int, Any]:
        await asyncio.wait_for(asyncio.shield(self.task), 10)
        body = b"".join(m.get("body", b"") for m in self.sent)
        return self.sent[0]["status"], json.loads(body).get("detail")


async def until(done: Callable[[], bool]) -> None:
    for _ in range(500):
        if done():
            return
        await asyncio.sleep(0.01)
    raise AssertionError("never happened")


async def receiving(folder: Path, sending: Sending, count: int) -> Sending:
    """Waits until the demo is being received, the `count`th."""
    sending.chunk(HEAD)
    await until(lambda: len(list(folder.iterdir())) == count)
    return sending


def run(test: Coroutine[Any, Any, None]) -> None:
    asyncio.run(test)


def test_a_player_sends_two_files_at_once(app: FastAPI, folder: Path) -> None:
    async def test() -> None:
        first = await receiving(folder, Sending(app, ONE), 1)
        # For a team too: it is the sender's place.
        second = await receiving(folder, Sending(app, ONE, query=QUERY + b"&team=t"), 2)
        assert await Sending(app, ONE).answer() == BUSY  # its body is not read
        assert not uploads.RECEIVING.free(ONE)
        assert uploads.RECEIVING.free(TWO)
        first.chunk(b"", more=False)
        assert await first.answer() == (202, None)
        third = await receiving(folder, Sending(app, ONE), 3)  # the first's file stays
        for sending in (second, third):
            sending.leave()
            assert await sending.answer() == CUT

    run(test())


def test_many_players_share_the_places(app: FastAPI, folder: Path) -> None:
    async def test() -> None:
        senders = [uuid.UUID(int=10 + n // 2) for n in range(uploads.RECEIVING.total)]
        under_way = [
            await receiving(folder, Sending(app, user), n + 1) for n, user in enumerate(senders)
        ]
        assert await Sending(app, FOUR).answer() == BUSY
        under_way[0].leave()
        assert await under_way[0].answer() == CUT
        fifth = await receiving(folder, Sending(app, FOUR), len(senders))
        for sending in [*under_way[1:], fifth]:
            sending.leave()
            await sending.answer()

    run(test())
    assert list(folder.iterdir()) == []


def test_a_place_comes_back_however_it_ends(
    app: FastAPI, folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def test() -> None:
        wrong = Sending(app, ONE)
        wrong.chunk(b"<html>")
        assert await wrong.answer() == (422, {"reason": "not_a_demo"})
        long = Sending(app, ONE, size=10)  # more than it said
        long.chunk(HEAD + bytes(100))
        assert await long.answer() == (413, {"reason": "too_large"})
        cancelled = await receiving(folder, Sending(app, ONE), 1)
        cancelled.task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await cancelled.task

        def broken(*_: object) -> None:
            raise RuntimeError("no database")

        monkeypatch.setattr(uploads, "_record", broken)
        unrecorded = Sending(app, ONE)
        unrecorded.chunk(HEAD, more=False)
        with pytest.raises(RuntimeError):
            await unrecorded.answer()
        monkeypatch.setattr(uploads, "_record", lambda *_: "quota")
        over = Sending(app, ONE)
        over.chunk(HEAD, more=False)
        assert await over.answer() == (429, {"reason": "quota"})

    run(test())
    assert list(folder.iterdir()) == []
    assert uploads.RECEIVING._taken.total() == 0


def test_the_space_promised_is_taken(app: FastAPI, folder: Path, disk: Disk) -> None:
    disk.free = MIN_FREE + SIZE + SIZE // 2

    async def test() -> None:
        first = await receiving(folder, Sending(app, ONE), 1)
        assert await Sending(app, TWO).answer() == DISK_FULL
        assert await Sending(app, TWO, size=None).answer() == DISK_FULL  # it may be the largest
        small = await receiving(folder, Sending(app, TWO, size=SIZE // 4), 2)
        # What a transfer has written is on the disk, no longer promised.
        first.chunk(bytes(50_000_000))
        await until(lambda: sum(p.left for p in transfers._promises) < SIZE * 5 // 4 - 50_000_000)
        await until(lambda: all(p.written for p in transfers._promises))
        disk.free -= 50_000_000 + 2 * len(HEAD)
        assert not transfers.has_room(folder, SIZE // 4 + 1, MIN_FREE)
        assert transfers.has_room(folder, SIZE // 4, MIN_FREE)
        for sending in (first, small):
            sending.leave()
            await sending.answer()

    run(test())


def test_a_file_is_cut_when_the_disk_fills_meanwhile(
    app: FastAPI, folder: Path, disk: Disk
) -> None:
    async def test() -> None:
        sending = await receiving(folder, Sending(app, ONE), 1)
        sending.chunk(bytes(transfers.STEP))
        await until(lambda: any(p.written > transfers.STEP for p in transfers._promises))
        disk.free = MIN_FREE - 1  # the worker, the database
        sending.chunk(bytes(transfers.STEP))
        assert await sending.answer() == DISK_FULL
        assert await Sending(app, ONE).answer() == DISK_FULL

    run(test())
    assert list(folder.iterdir()) == []


def test_a_file_that_stops_arriving_is_given_up(
    app: FastAPI, folder: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(transfers, "STEP_S", 1.0)
    monkeypatch.setattr(transfers, "STEP", 1000)

    async def test() -> None:
        silent = Sending(app, ONE)
        trickle = Sending(app, TWO)
        slow = Sending(app, THREE)  # slow, but it arrives
        slow.chunk(HEAD)
        trickle.chunk(HEAD)
        for _ in range(20):
            await asyncio.sleep(0.1)
            trickle.chunk(b"\0")
            slow.chunk(bytes(600))
        assert silent.task.done()
        assert trickle.task.done()
        assert not slow.task.done()
        slow.chunk(b"", more=False)
        assert await silent.answer() == CUT
        assert await trickle.answer() == CUT
        assert await slow.answer() == (202, None)

    run(test())
    assert len(list(folder.iterdir())) == 1


def test_files_and_faceit_downloads_share_the_space(
    app: FastAPI,
    folder: Path,
    disk: Disk,
    server: type[Server],  # noqa: F811
    tmp_path: Path,
) -> None:
    app.state.settings = dataclasses.replace(app.state.settings, upload_min_free_bytes=0)
    disk.free = len(DEMO) + SIZE - 5000  # just short of both

    async def file_first() -> None:
        sending = await receiving(folder, Sending(app, ONE, size=SIZE), 1)
        reason = await asyncio.to_thread(refused, tmp_path / "d")
        assert reason == "download_failed"
        assert not (tmp_path / "d").exists()  # refused before it writes
        sending.leave()
        await sending.answer()

    run(file_first())

    server.stall_after = 1000
    reasons: list[str] = []
    link = threading.Thread(target=lambda: reasons.append(refused(tmp_path / "d", deadline_s=2)))
    link.start()

    async def link_first() -> None:
        await until(lambda: len(transfers._promises) == 1)
        assert await Sending(app, ONE, size=SIZE).answer() == DISK_FULL

    run(link_first())
    link.join()
    assert reasons == ["download_failed"]


def test_a_faceit_download_is_cut_when_the_disk_fills(
    disk: Disk,
    server: type[Server],  # noqa: F811
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    looks = iter([1_000_000, -1])
    monkeypatch.setattr(transfers, "free_bytes", lambda _: next(looks, -1))
    monkeypatch.setattr(transfers, "STEP", 1000)
    assert refused(tmp_path / "d") == "download_failed"
    assert len(server.seen) == 1
