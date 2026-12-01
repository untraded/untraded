# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The clip store: keys, the local backend, the cache and its eviction, the SFTP backend against
a fake session, and its settings."""

from __future__ import annotations

import errno
import logging
import os
import uuid
from dataclasses import dataclass, field
from pathlib import Path

import pytest

from untraded_store import clips
from untraded_store.clips import (
    ClipCache,
    ClipMissingError,
    ClipStoreError,
    LocalClipStore,
    SftpClipStore,
    SftpFiles,
    SftpSettings,
)

TEAM, CLIP = uuid.uuid4(), uuid.uuid4()
KEY = clips.key(TEAM, CLIP, "mp4")


def write(path: Path, size: int, fill: bytes = b"x") -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(fill * size)
    return path


@pytest.mark.parametrize(
    "bad",
    [
        "clips/../../etc/passwd",
        f"clips/{TEAM}/{CLIP}.html",
        f"/clips/{TEAM}/{CLIP}.mp4",
        f"clips/{TEAM}/../{CLIP}.mp4",
        f"demos/{TEAM}/{CLIP}.mp4",
        f"clips/{TEAM}/{CLIP}.mp4/",
        f"clips\\{TEAM}\\{CLIP}.mp4",
        f"clips/{TEAM}/{str(CLIP).upper()}.mp4",
        f"clips/{TEAM}/{CLIP}.mp4\n",
    ],
)
def test_only_clip_keys_are_accepted(tmp_path: Path, bad: str) -> None:
    with pytest.raises(ValueError, match="invalid clip key"):
        LocalClipStore(tmp_path).path(bad)
    with pytest.raises(ValueError, match="invalid clip key"):
        ClipCache(tmp_path).path(bad)
    with pytest.raises(ValueError, match="extension"):
        clips.key(TEAM, CLIP, "html")


def test_the_local_store_keeps_deletes_and_serves_a_clip(tmp_path: Path) -> None:
    store = LocalClipStore(tmp_path / "store")
    source = write(tmp_path / "in.mp4", 10)
    with pytest.raises(ClipMissingError):
        store.local_file(KEY)
    store.put(KEY, source)
    served = store.local_file(KEY)
    assert served == tmp_path / "store" / "clips" / str(TEAM) / f"{CLIP}.mp4"
    assert served.read_bytes() == b"x" * 10
    assert not list(served.parent.glob("*.part"))
    store.delete(KEY)
    store.delete(KEY)  # twice: nothing
    with pytest.raises(ClipMissingError):
        store.local_file(KEY)


@dataclass
class Clock:
    now: float = 1_000_000.0

    def __call__(self) -> float:
        return self.now


def cached(cache: ClipCache, n: int, size: int, clock: Clock) -> str:
    """Adds a clip of `size` bytes to the cache at the clock's time; returns its key."""
    found = clips.key(TEAM, uuid.UUID(int=n), "mp4")
    with cache.filling(found) as partial:
        partial.write_bytes(b"x" * size)
    return found


def test_the_cache_evicts_the_least_recently_read_first(tmp_path: Path) -> None:
    clock = Clock()
    cache = ClipCache(tmp_path / "cache", max_bytes=300, clock=clock)
    first = cached(cache, 1, 100, clock)
    clock.now += 1000
    second = cached(cache, 2, 100, clock)
    clock.now += 1000
    third = cached(cache, 3, 100, clock)
    clock.now += 1000
    assert cache.get(first) is not None  # read again: now the most recent
    clock.now += 1000
    fourth = cached(cache, 4, 100, clock)  # 400 bytes: one must go, the least recently read
    assert cache.get(second) is None
    assert all(cache.get(k) is not None for k in (first, third, fourth))


def test_the_cache_keeps_what_was_just_read(tmp_path: Path) -> None:
    """A copy read in the last two minutes may be being streamed: it stays, even over the cap."""
    clock = Clock()
    cache = ClipCache(tmp_path / "cache", max_bytes=150, clock=clock)
    first = cached(cache, 1, 100, clock)
    clock.now += 10
    second = cached(cache, 2, 100, clock)
    assert cache.get(first) is not None
    assert cache.get(second) is not None
    clock.now += clips.GRACE_SECONDS + 1
    assert cache.trim() == 1
    assert cache.get(first) is None or cache.get(second) is None


def test_the_cache_sweeps_partial_files_left_by_a_dead_process(tmp_path: Path) -> None:
    clock = Clock()
    cache = ClipCache(tmp_path / "cache", max_bytes=1000, clock=clock)
    old = write(tmp_path / "cache" / "clips" / str(TEAM) / f"{CLIP}.mp4.abc.part", 10)
    os.utime(old, (clock.now - clips.PARTIAL_MAX_AGE - 1,) * 2)
    fresh = write(tmp_path / "cache" / "clips" / str(TEAM) / f"{CLIP}.mp4.def.part", 10)
    os.utime(fresh, (clock.now,) * 2)
    cache.trim()
    assert not old.exists()
    assert fresh.exists()  # maybe being written right now


def test_a_failed_fill_leaves_nothing(tmp_path: Path) -> None:
    cache = ClipCache(tmp_path / "cache")

    def fill() -> None:
        with cache.filling(KEY) as partial:
            partial.write_bytes(b"half")
            raise RuntimeError("cut")

    with pytest.raises(RuntimeError):
        fill()
    assert cache.get(KEY) is None
    assert not [p for p in (tmp_path / "cache").rglob("*") if p.is_file()]


@dataclass
class FakeFiles:
    """An SFTP server in memory, which fails as told."""

    files: dict[str, bytes] = field(default_factory=dict)
    dirs: set[str] = field(default_factory=set)
    gets: int = 0
    broken: bool = False
    no_posix_rename: bool = False
    sessions: int = 0

    def _check(self) -> None:
        if self.broken:
            raise OSError(errno.EIO, "server error")

    def put(self, localpath: str, remotepath: str) -> object:
        self._check()
        parent = remotepath.rsplit("/", 1)[0]
        if parent not in self.dirs:
            raise OSError(errno.ENOENT, "no directory")
        self.files[remotepath] = Path(localpath).read_bytes()
        return None

    def get(self, remotepath: str, localpath: str) -> None:
        self._check()
        self.gets += 1
        if remotepath not in self.files:
            raise FileNotFoundError(errno.ENOENT, "missing")
        Path(localpath).write_bytes(self.files[remotepath])

    def remove(self, path: str) -> None:
        self._check()
        if path not in self.files:
            raise OSError(errno.ENOENT, "missing")  # paramiko's IOError, with its errno
        del self.files[path]

    def posix_rename(self, oldpath: str, newpath: str) -> None:
        self._check()
        if self.no_posix_rename:
            raise OSError("Operation unsupported")
        self.files[newpath] = self.files.pop(oldpath)

    def rename(self, oldpath: str, newpath: str) -> None:
        self._check()
        if newpath in self.files:
            raise OSError("exists")
        self.files[newpath] = self.files.pop(oldpath)

    def mkdir(self, path: str, mode: int = 0o777) -> None:
        self._check()
        self.dirs.add(path)

    def stat(self, path: str) -> object:
        if path not in self.dirs and path not in self.files:
            raise FileNotFoundError(errno.ENOENT, "missing")
        return object()


@dataclass
class FakeSession:
    files: SftpFiles
    closed: list[bool]

    def close(self) -> None:
        self.closed.append(True)


def opened(server: FakeFiles, closed: list[bool]) -> FakeSession:
    server.sessions += 1
    return FakeSession(server, closed)


def sftp(tmp_path: Path, server: FakeFiles, max_bytes: int = 10_000) -> SftpClipStore:
    closed: list[bool] = []
    settings = SftpSettings(
        host="box", user="u", key_file=tmp_path / "k", known_hosts=tmp_path / "h", directory="sb"
    )
    store = SftpClipStore(
        settings,
        ClipCache(tmp_path / "cache", max_bytes=max_bytes),
        connect=lambda: opened(server, closed),
    )
    store.closed = closed  # type: ignore[attr-defined]
    return store


def test_the_sftp_store_keeps_a_clip_on_the_server_and_warms_the_cache(tmp_path: Path) -> None:
    server = FakeFiles()
    store = sftp(tmp_path, server)
    store.put(KEY, write(tmp_path / "in.mp4", 10))
    assert server.files == {f"sb/{KEY}": b"x" * 10}
    assert {"sb", "sb/clips", f"sb/clips/{TEAM}"} <= server.dirs
    assert store.local_file(KEY).read_bytes() == b"x" * 10
    assert server.gets == 0  # served from the cache
    assert store.closed  # type: ignore[attr-defined]


def test_the_sftp_store_fetches_a_clip_once_then_serves_the_copy(tmp_path: Path) -> None:
    server = FakeFiles(files={f"sb/{KEY}": b"video"})
    store = sftp(tmp_path, server)
    assert store.local_file(KEY).read_bytes() == b"video"
    assert store.local_file(KEY).read_bytes() == b"video"
    assert server.gets == 1


def test_the_sftp_store_says_what_is_missing_and_what_is_down(tmp_path: Path) -> None:
    server = FakeFiles()
    store = sftp(tmp_path, server)
    with pytest.raises(ClipMissingError):
        store.local_file(KEY)
    server.broken = True
    with pytest.raises(ClipStoreError) as raised:
        store.local_file(KEY)
    assert not isinstance(raised.value, ClipMissingError)
    with pytest.raises(ClipStoreError):
        store.put(KEY, write(tmp_path / "in.mp4", 1))

    def unreachable() -> FakeSession:
        raise TimeoutError("timed out")

    store.connect = unreachable
    with pytest.raises(ClipStoreError, match="unreachable"):
        store.local_file(KEY)
    assert not [p for p in (tmp_path / "cache").rglob("*") if p.is_file()]


def test_the_sftp_store_deletes_the_clip_and_its_copy(tmp_path: Path) -> None:
    server = FakeFiles()
    store = sftp(tmp_path, server)
    store.put(KEY, write(tmp_path / "in.mp4", 10))
    store.delete(KEY)
    store.delete(KEY)  # already gone: nothing
    assert server.files == {}
    assert store.cache.get(KEY) is None
    store.put(KEY, write(tmp_path / "in.mp4", 10))
    server.broken = True
    with pytest.raises(ClipStoreError):  # the job retries
        store.delete(KEY)
    assert store.cache.get(KEY) is None  # the copy went first


def test_the_sftp_store_deletes_many_in_one_session(tmp_path: Path) -> None:
    keys = [clips.key(TEAM, uuid.UUID(int=n), "mp4") for n in range(50)]
    server = FakeFiles(files={f"sb/{k}": b"v" for k in keys[:40]})
    store = sftp(tmp_path, server)
    store.delete_many(keys)
    assert (server.files, server.sessions) == ({}, 1)


def test_a_server_without_posix_rename_still_takes_a_clip(tmp_path: Path) -> None:
    server = FakeFiles(no_posix_rename=True)
    store = sftp(tmp_path, server)
    store.put(KEY, write(tmp_path / "in.mp4", 10))
    assert server.files == {f"sb/{KEY}": b"x" * 10}


def setting(tmp_path: Path, **extra: str) -> dict[str, str]:
    (tmp_path / "key").write_text("k")
    (tmp_path / "known_hosts").write_text("h")
    return {
        "UNTRADED_CLIPS_STORE": "sftp",
        "UNTRADED_CLIPS_SFTP_HOST": "u1.example",
        "UNTRADED_CLIPS_SFTP_USER": "u1",
        "UNTRADED_CLIPS_SFTP_KEY": str(tmp_path / "key"),
        "UNTRADED_CLIPS_SFTP_KNOWN_HOSTS": str(tmp_path / "known_hosts"),
        "UNTRADED_CLIPS_CACHE_DIR": str(tmp_path / "cache"),
        **extra,
    }


def test_the_settings_choose_the_backend(tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    assert clips.from_env({}) is None  # no store at all: clips are off
    local = clips.from_env({"UNTRADED_STORE_DIR": str(tmp_path)})
    assert local == LocalClipStore(tmp_path)
    assert clips.from_env(
        {"UNTRADED_STORE_DIR": "/a", "UNTRADED_CLIPS_DIR": str(tmp_path)}
    ) == LocalClipStore(tmp_path)

    found = clips.from_env(
        setting(tmp_path, UNTRADED_CLIPS_SFTP_PORT="23", UNTRADED_CLIPS_CACHE_GB="0.5")
    )
    assert isinstance(found, SftpClipStore)
    assert (found.settings.host, found.settings.port, found.settings.directory) == (
        "u1.example",
        23,
        ".",
    )
    assert found.cache.max_bytes == 500_000_000

    with caplog.at_level(logging.ERROR):
        assert clips.from_env({**setting(tmp_path), "UNTRADED_CLIPS_SFTP_HOST": ""}) is None
        assert "UNTRADED_CLIPS_SFTP_HOST" in caplog.text
        gone = setting(tmp_path, UNTRADED_CLIPS_SFTP_KNOWN_HOSTS=str(tmp_path / "nope"))
        assert clips.from_env(gone) is None
        assert clips.from_env(setting(tmp_path, UNTRADED_CLIPS_SFTP_PORT="x")) is None
        assert clips.from_env({"UNTRADED_CLIPS_STORE": "s3"}) is None
