# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Downloads the FACEIT demos players send the link of (`POST /faceit/links`).

The link is signed and lives 5 minutes, so the download starts as soon as it arrives, in a thread
of the API: the worker may be busy for minutes, and giving it the link would mean writing it in
the job queue. **The link is a secret**: it stays in memory, never in the database, a log or an
exception (`http.client` logs nothing, and what it raises is reduced to a code here).

The link comes from a player, so its host must be on an exact list (`allowed_host`), and it is not
trusted beyond that: HTTPS with a valid certificate, public addresses only (checked on the address
connected to), no redirect, no proxy, no credentials, a size limit, the first bytes, and a hard
deadline, whatever the server does (a timer closes the connection).

At most `DOWNLOADS` run at once, `PER_PLAYER` for one player; past that a link is refused (`busy`)
rather than queued, since it would expire. A download cut (a lost connection, the API stopped) is
not resumed: the upload fails and the player opens the link again. When the API is killed
before it can say so, the upload fails at its deadline (`settle_faceit_links`).

A download keeps its space on the disk before it writes, next to the files players send
(`transfers`): without room for it, or once the disk is short, it fails (`download_failed`).
"""

from __future__ import annotations

import contextlib
import datetime as dt
import email.utils
import http.client
import ipaddress
import logging
import re
import socket
import threading
import time
import urllib.parse
import uuid
from collections import Counter
from collections.abc import Callable, Collection, Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from untraded_api import transfers
from untraded_api.faceit import MATCH_ID

DOWNLOADS = 6
PER_PLAYER = 2
CHUNK = 1 << 18
IO_TIMEOUT_S = 30.0
"""A server that sends nothing for this long is given up."""
DEADLINE_S = 600.0
"""The longest a download lasts (250 MB: 0.4 MB/s)."""
SETTLED_WITHIN = dt.timedelta(seconds=DEADLINE_S + 180)
"""After this, an upload still being downloaded was abandoned: the rest is what happens around the
transfer (the connection, its date asked, the record)."""
MAX_URL = 4096
DEMO_PATH = re.compile(
    rf"/({MATCH_ID.pattern})-(\d{{1,2}})-\d{{1,2}}(\.dem\.(?:zst|gz))\Z", re.ASCII
)
HOST = re.compile(r"[a-z0-9.-]{1,253}")
STORAGE_HOSTS = frozenset(
    {
        "demos-europe-central-faceit-cdn.s3.eu-central-003.backblazeb2.com",
        "demos-us-east-faceit-cdn.s3.us-east-005.backblazeb2.com",
    }
)
"""Where FACEIT keeps its demos outside its own domain: whole names, bucket included. Another bucket
the extension sends links of is refused, named in the log, and added with
`UNTRADED_FACEIT_DEMO_HOSTS`."""
MAGIC = {".dem.zst": b"\x28\xb5\x2f\xfd", ".dem.gz": b"\x1f\x8b"}

log = logging.getLogger("untraded.api")


@dataclass(frozen=True, repr=False)  # no repr: the link must not be printed by accident
class Link:
    host: str
    target: str
    """The path and the signed query."""
    faceit_id: str
    map: int
    """Which demo of the match (a best-of-three has several)."""
    suffix: str


class FetchError(Exception):
    """Why a download failed, as a code: never the link."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def allowed_host(host: str, more: Collection[str] = ()) -> bool:
    """FACEIT's own domain, or one of its storage hosts, by its whole name. `more`: the
    instance's (`UNTRADED_FACEIT_DEMO_HOSTS`)."""
    return host.endswith(".faceit-cdn.net") or host in STORAGE_HOSTS or host in more


def read_link(url: str, more_hosts: Collection[str] = ()) -> Link | None:
    """The link to a FACEIT demo, or None when it is anything else."""
    if len(url) > MAX_URL or re.fullmatch(r"[!-~]+", url) is None or "\\" in url:
        return None
    try:
        parts = urllib.parse.urlsplit(url)
        port = parts.port
    except ValueError:
        return None
    host = (parts.hostname or "").lower()
    if parts.scheme != "https" or port not in (None, 443) or "@" in parts.netloc:
        return None
    found = DEMO_PATH.search(parts.path)
    if found is None or HOST.fullmatch(host) is None:
        return None
    if not allowed_host(host, more_hosts):
        # The host alone, never the link. A warning: the API shows nothing below.
        log.warning("FACEIT demo refused, its host is not on the list: %s", host)
        return None
    target = f"{parts.path}?{parts.query}" if parts.query else parts.path
    return Link(host, target, found.group(1), int(found.group(2)), found.group(3))


def public(address: str) -> bool:
    """Whether a download may connect to this IP: global unicast only."""
    ip = ipaddress.ip_address(address.split("%", 1)[0])
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return ip.is_global and not ip.is_multicast


def _public_connection(
    address: tuple[str, int], timeout: float | None = None, source_address: object = None
) -> socket.socket:
    """`socket.create_connection`, to a public address of the name only."""
    host, port = address
    for family, kind, proto, _, sockaddr in socket.getaddrinfo(host, port, type=socket.SOCK_STREAM):
        if not public(str(sockaddr[0])):
            continue
        sock = socket.socket(family, kind, proto)
        try:
            sock.settimeout(timeout)
            sock.connect(sockaddr)
        except OSError:
            sock.close()
            continue
        return sock
    raise FetchError("download_failed")


class _Connection(http.client.HTTPSConnection):
    """Verified TLS, as `http.client` does by default."""

    def __init__(self, host: str) -> None:
        super().__init__(host, 443, timeout=IO_TIMEOUT_S)
        # Set per instance by http.client (`socket.create_connection`): replaced the same way.
        self._create_connection = _public_connection


def connection(host: str) -> http.client.HTTPConnection:
    return _Connection(host)


class Stop:
    """Cuts the transfers under way: each at its deadline, all of them when the API stops."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._sockets: set[socket.socket] = set()
        self.stopped = False

    @contextlib.contextmanager
    def watch(self, sock: socket.socket, deadline_s: float) -> Iterator[None]:
        timer = threading.Timer(deadline_s, self._cut, [sock])
        timer.daemon = True
        with self._lock:
            if self.stopped:
                raise FetchError("download_failed")
            self._sockets.add(sock)
        timer.start()
        try:
            yield
        finally:
            timer.cancel()
            with self._lock:
                self._sockets.discard(sock)

    @staticmethod
    def _cut(sock: socket.socket) -> None:
        # `shutdown` wakes the thread that reads, which `close` does not. The plain socket's: the
        # TLS one's drops the TLS layer under the reader first.
        with contextlib.suppress(OSError):
            socket.socket.shutdown(sock, socket.SHUT_RDWR)

    def all(self) -> None:
        with self._lock:
            self.stopped = True
            sockets = list(self._sockets)
        for sock in sockets:
            self._cut(sock)


def fetch(
    link: Link,
    target: Path,
    *,
    max_bytes: int,
    stop: Stop,
    deadline_s: float = DEADLINE_S,
    min_free: int = 0,
) -> dt.datetime | None:
    """Downloads the demo to `target`, leaving `min_free` bytes free on its disk; returns its
    `Last-Modified`, if any. Raises FetchError
    (`expired`, `download_failed`, `too_large`, `not_a_demo`), and nothing else: an exception
    of `http.client` can hold the link."""
    try:
        conn = connection(link.host)
        try:
            return _transfer(conn, link, target, max_bytes, stop, deadline_s, min_free)
        finally:
            conn.close()
    except FetchError:
        raise
    except Exception:
        raise FetchError("download_failed") from None


def _transfer(
    conn: http.client.HTTPConnection,
    link: Link,
    target: Path,
    max_bytes: int,
    stop: Stop,
    deadline_s: float,
    min_free: int,
) -> dt.datetime | None:
    conn.connect()
    sock: Any = conn.sock
    ends = time.monotonic() + deadline_s
    # The timer below cuts a server that keeps sending just enough; a silent one, this does (on
    # Windows, the timer does not wake a read).
    sock.settimeout(min(IO_TIMEOUT_S, deadline_s))
    with stop.watch(sock, deadline_s):
        conn.request("GET", link.target, headers={"Accept-Encoding": "identity"})
        response = conn.getresponse()
        if response.status in (401, 403):
            raise FetchError("expired")  # a signature past its time, as the storage answers it
        length = response.length
        # A redirect is not followed. Without a length, a cut transfer would pass for a whole one.
        if response.status != 200 or length is None:
            raise FetchError("download_failed")
        if length > max_bytes:
            raise FetchError("too_large")
        magic = MAGIC[link.suffix]
        head = b""
        size = 0
        with (
            transfers.promise(target.parent, length, min_free) as promised,
            target.open("wb") as file,
        ):
            # `read1`: one read of the socket. `read` would wait for the whole chunk.
            while chunk := response.read1(CHUNK):
                if len(head) < len(magic):
                    head += chunk[: len(magic) - len(head)]
                    if not magic.startswith(head):
                        raise FetchError("not_a_demo")
                size += len(chunk)
                file.write(chunk)
                promised.wrote(len(chunk))
                left = ends - time.monotonic()
                if left <= 0 or stop.stopped:
                    raise FetchError("download_failed")
                if not response.isclosed():  # else the socket may be too: the body is over
                    sock.settimeout(min(IO_TIMEOUT_S, left))
        if size != length:
            raise FetchError("download_failed")
        if head != magic:
            raise FetchError("not_a_demo")
        return _http_date(response.headers.get("Last-Modified"))


def _http_date(value: str | None) -> dt.datetime | None:
    try:
        when = email.utils.parsedate_to_datetime(value) if value else None
        return when.astimezone(dt.UTC) if when is not None else None
    except (ValueError, OverflowError, OSError):
        return None


class Downloads:
    """The downloads under way, in threads. `take` bounds them."""

    def __init__(self) -> None:
        self._pool = ThreadPoolExecutor(DOWNLOADS, thread_name_prefix="faceit")
        self._lock = threading.Lock()
        self._running: Counter[uuid.UUID] = Counter()
        self.stop = Stop()

    def free(self, player: uuid.UUID) -> bool:
        """Whether the player may start a download now."""
        with self._lock:
            return self._free(player)

    def _free(self, player: uuid.UUID) -> bool:
        return (
            not self.stop.stopped
            and self._running.total() < DOWNLOADS
            and self._running[player] < PER_PLAYER
        )

    def take(self, player: uuid.UUID) -> bool:
        """Takes a place for the player, or False: the end of `start`'s task, or `release`, gives
        it back."""
        with self._lock:
            if not self._free(player):
                return False
            self._running[player] += 1
            return True

    def release(self, player: uuid.UUID) -> None:
        with self._lock:
            self._running[player] -= 1
            if self._running[player] <= 0:
                del self._running[player]

    def start(self, player: uuid.UUID, upload: uuid.UUID, run: Callable[[], None]) -> None:
        """Runs `run` now, in the place taken."""

        def task() -> None:
            try:
                run()
            except Exception as error:
                # The type only: the message or the trace of an unforeseen error could hold the
                # link.
                log.error("FACEIT download %s failed: %s", upload, type(error).__name__)
            finally:
                self.release(player)

        self._pool.submit(task)

    def close(self) -> None:
        """Cuts the downloads and waits for them to record it."""
        self.stop.all()
        self._pool.shutdown(wait=True)
