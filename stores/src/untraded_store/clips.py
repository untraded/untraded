# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The clip store: a team's stratbook videos and their thumbnails.

Keys are `clips/{team_id}/{clip_id}.mp4|webm` and `clips/{team_id}/{clip_id}.jpg`, nothing else:
`key()` builds them, `check_key()` refuses any other, so no key can climb out of a store.

Two backends behind one interface (`ClipStore`):

- `local` (the default): a directory, the `store` volume of compose.yaml. The worker writes it;
  the API reads it (mounted read-only).
- `sftp`: a directory on an SFTP server (a Hetzner Storage Box in the hosted version), with a
  bounded local cache (`ClipCache`, 2 GB by default) shared by the API and the worker. A clip the
  API serves is fetched into the cache once, then served from it while it stays there; the least
  recently read go first. The server's host key is checked against a `known_hosts` file, never
  accepted on first sight.

The API never redirects a browser to the store: it checks the reader's rights, then streams the
file from `local_file()`.

`from_env()` reads the settings (`UNTRADED_CLIPS_*`). A backend that is set but incomplete turns
the clips off (None, with an error in the log) rather than stopping the service.
"""

from __future__ import annotations

import errno
import logging
import os
import re
import shutil
import threading
import time
import uuid
from collections.abc import Callable, Iterator, Mapping
from contextlib import contextmanager, suppress
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from typing import Protocol

import paramiko

log = logging.getLogger("untraded.clips")

EXTENSIONS = ("mp4", "webm", "jpg")
KEY = re.compile(
    r"clips/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/"
    r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:mp4|webm|jpg)"
)
DEFAULT_CACHE_BYTES = 2_000_000_000
GRACE_SECONDS = 120.0
"""A cached file read or written this recently is not evicted: it may be being streamed."""
FETCHES = 4
"""Clips fetched from an SFTP server at once by one process: more requests wait (each holds a
thread and a connection)."""
PARTIAL_MAX_AGE = 3600.0
"""A partial download older than this was left by a process that died: the cache sweeps it."""


class ClipStoreError(RuntimeError):
    """The store cannot be reached, or refused an operation."""


class ClipMissingError(ClipStoreError):
    """No object under that key."""


def key(team_id: uuid.UUID, clip_id: uuid.UUID, extension: str) -> str:
    if extension not in EXTENSIONS:
        raise ValueError(f"invalid clip extension: {extension!r}")
    return f"clips/{team_id}/{clip_id}.{extension}"


def check_key(found: str) -> str:
    """`found` if it is a clip key, ValueError otherwise."""
    if KEY.fullmatch(found) is None:
        raise ValueError(f"invalid clip key: {found!r}")
    return found


def _replace_from(source: Path, target: Path) -> None:
    """Copies `source` to `target` atomically: a reader never sees half a file."""
    target.parent.mkdir(parents=True, exist_ok=True)
    partial = target.with_name(f"{target.name}.{uuid.uuid4().hex}.part")
    try:
        shutil.copyfile(source, partial)
        partial.replace(target)
    finally:
        partial.unlink(missing_ok=True)


class ClipStore(Protocol):
    def put(self, key: str, source: Path) -> None:
        """Stores a copy of `source` under `key`, atomically."""
        ...

    def local_file(self, key: str) -> Path:
        """A local file holding `key`, to serve (ClipMissingError when there is none)."""
        ...

    def delete(self, key: str) -> None:
        """Deletes `key` (and its cached copy); nothing when it is not there."""
        ...

    def delete_many(self, keys: list[str]) -> None:
        """Deletes each of `keys` (and their cached copies)."""
        ...


@dataclass(frozen=True)
class LocalClipStore:
    root: Path

    def path(self, found: str) -> Path:
        return self.root.joinpath(*PurePosixPath(check_key(found)).parts)

    def put(self, key: str, source: Path) -> None:
        _replace_from(source, self.path(key))

    def local_file(self, key: str) -> Path:
        path = self.path(key)
        if not path.is_file():
            raise ClipMissingError(key)
        return path

    def delete(self, key: str) -> None:
        self.path(key).unlink(missing_ok=True)

    def delete_many(self, keys: list[str]) -> None:
        for found in keys:
            self.delete(found)


@dataclass
class ClipCache:
    """Local copies of a remote store's objects, `max_bytes` in all. Several processes share it
    (the API and the worker): every write is a rename, and eviction tolerates a file another one
    just removed. The order is the files' modification times, which a read refreshes."""

    root: Path
    max_bytes: int = DEFAULT_CACHE_BYTES
    clock: Callable[[], float] = time.time

    def path(self, found: str) -> Path:
        return self.root.joinpath(*PurePosixPath(check_key(found)).parts)

    def get(self, key: str) -> Path | None:
        """The cached copy of `key`, marked as just read; None when there is none."""
        path = self.path(key)
        now = self.clock()
        try:
            os.utime(path, (now, now))
        except FileNotFoundError:
            return None
        return path

    @contextmanager
    def filling(self, key: str) -> Iterator[Path]:
        """A partial file to write `key` into; it becomes the cached copy when the block ends
        without an error, and the cache is then trimmed."""
        target = self.path(key)
        target.parent.mkdir(parents=True, exist_ok=True)
        partial = target.with_name(f"{target.name}.{uuid.uuid4().hex}.part")
        try:
            yield partial
            partial.replace(target)
        finally:
            partial.unlink(missing_ok=True)
        now = self.clock()
        with suppress(FileNotFoundError):
            os.utime(target, (now, now))
        self.trim(keep=target)

    def add(self, key: str, source: Path) -> None:
        with self.filling(key) as partial:
            shutil.copyfile(source, partial)

    def discard(self, key: str) -> None:
        self.path(key).unlink(missing_ok=True)

    def trim(self, keep: Path | None = None) -> int:
        """Deletes the least recently read copies until the cache holds `max_bytes` at most;
        returns how many went. A copy read in the last `GRACE_SECONDS` stays (it may be being
        sent), so the cache can briefly hold more."""
        now = self.clock()
        files: list[tuple[float, int, Path]] = []
        total = 0
        if not self.root.is_dir():
            return 0
        for path in self.root.rglob("*"):
            try:
                stat = path.stat()
            except FileNotFoundError:
                continue
            if not path.is_file():
                continue
            if path.name.endswith(".part"):
                if now - stat.st_mtime > PARTIAL_MAX_AGE:
                    path.unlink(missing_ok=True)
                continue
            total += stat.st_size
            files.append((stat.st_mtime, stat.st_size, path))
        gone = 0
        for mtime, size, path in sorted(files, key=lambda f: f[0]):
            if total <= self.max_bytes:
                break
            if path == keep or now - mtime < GRACE_SECONDS:
                continue
            path.unlink(missing_ok=True)
            total -= size
            gone += 1
        return gone


class SftpFiles(Protocol):
    """The SFTP operations the store uses (paramiko's `SFTPClient` has them)."""

    def put(self, localpath: str, remotepath: str) -> object: ...

    def get(self, remotepath: str, localpath: str) -> None: ...

    def remove(self, path: str) -> None: ...

    def posix_rename(self, oldpath: str, newpath: str) -> None: ...

    def rename(self, oldpath: str, newpath: str) -> None: ...

    def mkdir(self, path: str, mode: int = ...) -> None: ...

    def stat(self, path: str) -> object: ...


class SftpSession(Protocol):
    """An open connection: its files, and how to close it."""

    @property
    def files(self) -> SftpFiles: ...

    def close(self) -> None: ...


@dataclass(frozen=True)
class SftpSettings:
    host: str
    user: str
    key_file: Path
    """The private key (a file mounted in the container, never in git)."""
    known_hosts: Path
    """The server's host key, as `ssh-keyscan -p {port} {host}` prints it (checked)."""
    port: int = 22
    directory: str = "."
    """Where the `clips/` directory is on the server."""
    timeout: float = 30.0


@dataclass(frozen=True)
class ParamikoSession:
    client: paramiko.SSHClient
    files: SftpFiles

    @classmethod
    def open(cls, settings: SftpSettings) -> ParamikoSession:
        client = paramiko.SSHClient()
        try:
            # Only the host key in the file: an unknown or changed key is refused.
            client.load_host_keys(str(settings.known_hosts))
            client.set_missing_host_key_policy(paramiko.RejectPolicy())
            client.connect(
                settings.host,
                port=settings.port,
                username=settings.user,
                pkey=paramiko.PKey.from_path(settings.key_file),
                look_for_keys=False,
                allow_agent=False,
                timeout=settings.timeout,
                banner_timeout=settings.timeout,
                auth_timeout=settings.timeout,
                channel_timeout=settings.timeout,
            )
            files = client.open_sftp()
            channel = files.get_channel()
            if channel is not None:
                channel.settimeout(settings.timeout)
        except BaseException:
            client.close()
            raise
        return cls(client=client, files=files)

    def close(self) -> None:
        self.client.close()


@dataclass
class SftpClipStore:
    settings: SftpSettings
    cache: ClipCache
    connect: Callable[[], SftpSession] | None = None
    """How to open a session (paramiko's, unless a test gives another)."""
    _locks: dict[str, threading.Lock] = field(default_factory=dict, init=False, repr=False)
    _guard: threading.Lock = field(default_factory=threading.Lock, init=False, repr=False)
    _fetches: threading.BoundedSemaphore = field(
        default_factory=lambda: threading.BoundedSemaphore(FETCHES), init=False, repr=False
    )

    def remote(self, found: str) -> str:
        return str(PurePosixPath(self.settings.directory or ".", check_key(found)))

    def put(self, key: str, source: Path) -> None:
        remote = self.remote(key)
        partial = f"{remote}.{uuid.uuid4().hex}.part"
        with self._session() as files:
            self._makedirs(files, str(PurePosixPath(remote).parent))
            try:
                files.put(str(source), partial)
                try:
                    files.posix_rename(partial, remote)
                except OSError:  # a server without the extension: the target never exists
                    files.rename(partial, remote)
            except BaseException:
                with suppress(OSError):
                    files.remove(partial)
                raise
        # Warm: a clip just sent is about to be watched.
        try:
            self.cache.add(key, source)
        except OSError:
            log.exception("clip %s not cached", key)

    def local_file(self, key: str) -> Path:
        cached = self.cache.get(key)
        if cached is not None:
            return cached
        with self._lock(key):
            cached = self.cache.get(key)  # fetched by another request meanwhile
            if cached is not None:
                return cached
            with self._fetches, self._session() as files, self.cache.filling(key) as partial:
                try:
                    files.get(self.remote(key), str(partial))
                except FileNotFoundError:
                    raise ClipMissingError(key) from None
                except OSError as error:
                    if error.errno == errno.ENOENT:
                        raise ClipMissingError(key) from None
                    raise
        found = self.cache.get(key)
        if found is None:  # evicted at once: the cache is smaller than one clip
            raise ClipStoreError(f"clip {key} does not fit in the cache")
        return found

    def delete(self, key: str) -> None:
        self.delete_many([key])

    def delete_many(self, keys: list[str]) -> None:
        """One session for them all; the cached copies go first, so that a server down does not
        keep them."""
        remotes = [self.remote(found) for found in keys]
        for found in keys:
            self.cache.discard(found)
        if not remotes:
            return
        with self._session() as files:
            for remote in remotes:
                try:
                    files.remove(remote)
                except FileNotFoundError:
                    pass
                except OSError as error:
                    if error.errno != errno.ENOENT:
                        raise

    @contextmanager
    def _lock(self, key: str) -> Iterator[None]:
        with self._guard:
            lock = self._locks.setdefault(key, threading.Lock())
        with lock:
            yield
        with self._guard:
            if not lock.locked():
                self._locks.pop(key, None)

    @contextmanager
    def _session(self) -> Iterator[SftpFiles]:
        """An SFTP session; any failure to reach or use the server is a `ClipStoreError`, but a
        missing file (`ClipMissingError`, raised inside)."""
        try:
            session = (
                self.connect() if self.connect is not None else ParamikoSession.open(self.settings)
            )
        except Exception as error:
            raise ClipStoreError(f"SFTP server unreachable: {error}") from error
        try:
            yield session.files
        except (ClipStoreError, FileNotFoundError):
            raise
        except OSError as error:
            if error.errno == errno.ENOENT:
                raise
            raise ClipStoreError(f"SFTP operation failed: {error}") from error
        except paramiko.SSHException as error:
            raise ClipStoreError(f"SFTP operation failed: {error}") from error
        finally:
            session.close()

    @staticmethod
    def _makedirs(files: SftpFiles, directory: str) -> None:
        parts = PurePosixPath(directory).parts
        for depth in range(1, len(parts) + 1):
            path = str(PurePosixPath(*parts[:depth]))
            if path in (".", "/"):
                continue
            try:
                files.stat(path)
            except OSError:
                with suppress(OSError):  # created by another process meanwhile
                    files.mkdir(path)


def from_env(env: Mapping[str, str] | None = None) -> ClipStore | None:
    """The clip store the environment sets (`UNTRADED_CLIPS_STORE`, `local` by default), or None
    when clips are off here: no directory for `local`, or an incomplete `sftp` (logged)."""
    env = os.environ if env is None else env
    kind = (env.get("UNTRADED_CLIPS_STORE") or "local").strip().lower()
    if kind == "local":
        root = env.get("UNTRADED_CLIPS_DIR") or env.get("UNTRADED_STORE_DIR")
        return LocalClipStore(Path(root)) if root else None
    if kind != "sftp":
        log.error("UNTRADED_CLIPS_STORE=%r is neither local nor sftp: clips are off", kind)
        return None
    names = {
        "host": "UNTRADED_CLIPS_SFTP_HOST",
        "user": "UNTRADED_CLIPS_SFTP_USER",
        "key": "UNTRADED_CLIPS_SFTP_KEY",
        "known_hosts": "UNTRADED_CLIPS_SFTP_KNOWN_HOSTS",
        "cache": "UNTRADED_CLIPS_CACHE_DIR",
    }
    values = {field: (env.get(name) or "").strip() for field, name in names.items()}
    missing = [names[field] for field, value in values.items() if not value]
    if missing:
        log.error("the SFTP clip store needs %s: clips are off", ", ".join(missing))
        return None
    files = [Path(values["key"]), Path(values["known_hosts"])]
    unreadable = [str(path) for path in files if not path.is_file()]
    if unreadable:
        log.error("the SFTP clip store cannot read %s: clips are off", ", ".join(unreadable))
        return None
    try:
        port = int(env.get("UNTRADED_CLIPS_SFTP_PORT") or "22")
        cache_bytes = int(float(env.get("UNTRADED_CLIPS_CACHE_GB") or "2") * 1e9)
    except ValueError:
        log.error("UNTRADED_CLIPS_SFTP_PORT or _CACHE_GB is not a number: clips are off")
        return None
    settings = SftpSettings(
        host=values["host"],
        user=values["user"],
        key_file=files[0],
        known_hosts=files[1],
        port=port,
        directory=(env.get("UNTRADED_CLIPS_SFTP_DIR") or ".").strip() or ".",
    )
    return SftpClipStore(settings, ClipCache(Path(values["cache"]), cache_bytes))
