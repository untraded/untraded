# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Which links are FACEIT demos, and their download, from a server on this machine."""

from __future__ import annotations

import datetime as dt
import http.client
import http.server
import socket
import sys
import threading
import time
import traceback
import uuid
from collections.abc import Iterator
from pathlib import Path

import pytest

from untraded_api import faceit_fetch
from untraded_api.faceit_fetch import Downloads, FetchError, Stop, fetch, read_link

FACEIT_ID = "1-0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d"
HOST = "demos-europe-central-faceit-cdn.s3.eu-central-003.backblazeb2.com"
SECRET = "X-Amz-Signature=topsecret"
GOOD = f"https://{HOST}/cs2/{FACEIT_ID}-1-1.dem.zst?{SECRET}"
DEMO = b"\x28\xb5\x2f\xfd" + bytes(200_000)


def test_a_faceit_demo_link_is_read() -> None:
    link = read_link(GOOD)
    assert link is not None
    assert (link.host, link.faceit_id, link.map, link.suffix) == (HOST, FACEIT_ID, 1, ".dem.zst")
    assert link.target == f"/cs2/{FACEIT_ID}-1-1.dem.zst?{SECRET}"
    assert SECRET not in repr(link)
    second = read_link(f"https://demos.faceit-cdn.net/{FACEIT_ID}-2-1.dem.gz")
    assert second is not None
    assert (second.map, second.suffix) == (2, ".dem.gz")


@pytest.mark.parametrize(
    "url",
    [
        GOOD.replace("https", "http"),
        GOOD.replace("https", "ftp"),
        GOOD.replace(HOST, "evil.com"),
        GOOD.replace(HOST, "faceit.evil.com"),
        GOOD.replace(HOST, "evilfaceit-cdn.net"),
        GOOD.replace(HOST, "faceit-cdn.net"),
        GOOD.replace(HOST, "bucket.s3.backblazeb2.com"),
        # Only the whole names on the list.
        GOOD.replace(HOST, "another-faceit-cdn.s3.eu-central-003.backblazeb2.com"),
        GOOD.replace(HOST, f"x.{HOST}"),
        GOOD.replace(HOST, f"x{HOST}"),
        GOOD.replace(HOST, f"{HOST}."),
        GOOD.replace(HOST, HOST.replace("eu-central-003", "us-west-004")),
        GOOD.replace(HOST, "s3.eu-central-003.backblazeb2.com"),
        GOOD.replace(HOST, "faceitbackblazeb2.com"),
        GOOD.replace(HOST, "demos.faceit-cdn.net.evil.com"),
        GOOD.replace(HOST, f"{HOST}:8443"),
        GOOD.replace(HOST, f"user:pass@{HOST}"),
        GOOD.replace(HOST, f"evil.com\\@{HOST}"),
        GOOD.replace(HOST, f"evil.com#@{HOST}"),
        GOOD.replace(HOST, "127.0.0.1"),
        GOOD.replace(HOST, "[::1]"),
        GOOD.replace(".dem.zst", ".zip"),
        GOOD.replace(".dem.zst", ".dem"),
        GOOD.replace(FACEIT_ID, "match"),
        GOOD + "\r\nX: y",
        GOOD + " ",
        GOOD + "é",
        GOOD + "x" * 5000,
        f"https://{HOST}/other?file=/{FACEIT_ID}-1-1.dem.zst",
        "https://[",
        "",
    ],
)
def test_anything_else_is_not(url: str) -> None:
    assert read_link(url) is None


@pytest.mark.parametrize(
    "host",
    [
        HOST,
        HOST.upper(),
        "demos-us-east-faceit-cdn.s3.us-east-005.backblazeb2.com",
        "demos-europe-central.backblaze.faceit-cdn.net",
    ],
)
def test_the_hosts_of_faceit(host: str, caplog: pytest.LogCaptureFixture) -> None:
    link = read_link(GOOD.replace(HOST, host))
    assert link is not None
    assert link.host == host.lower()
    assert caplog.text == ""


def test_an_unknown_host_is_named_and_can_be_added(caplog: pytest.LogCaptureFixture) -> None:
    new = "demos-oceania-faceit-cdn.s3.example-001.backblazeb2.com"
    assert read_link(GOOD.replace(HOST, new)) is None
    assert [record.levelname for record in caplog.records] == ["WARNING"]
    assert new in caplog.text
    assert "topsecret" not in caplog.text
    assert FACEIT_ID not in caplog.text
    caplog.clear()
    link = read_link(GOOD.replace(HOST, new), {new})
    assert link is not None
    assert link.host == new
    assert read_link(GOOD.replace(HOST, f"x.{new}"), {new}) is None
    caplog.clear()
    assert read_link("https://evil.com/anything?token=topsecret") is None  # no demo: not worth it
    assert caplog.text == ""


class Server(http.server.BaseHTTPRequestHandler):
    status = 200
    body = DEMO
    headers_sent: dict[str, str] = {}  # noqa: RUF012 (set per test)
    stall_after: int | None = None
    seen: list[str] = []  # noqa: RUF012
    gate = threading.Event()

    def do_GET(self) -> None:
        self.seen.append(self.path)
        self.send_response(self.status)
        for name, value in self.headers_sent.items():
            self.send_header(name, value)
        self.end_headers()
        if self.stall_after is None:
            self.wfile.write(self.body)
            return
        self.wfile.write(self.body[: self.stall_after])
        self.wfile.flush()
        self.gate.wait(20)

    def log_message(self, format: str, *args: object) -> None:
        pass


@pytest.fixture
def server(monkeypatch: pytest.MonkeyPatch) -> Iterator[type[Server]]:
    class Mine(Server):
        headers_sent = {"Content-Length": str(len(DEMO))}  # noqa: RUF012
        seen: list[str] = []  # noqa: RUF012
        gate = threading.Event()

    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Mine)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    monkeypatch.setattr(
        faceit_fetch,
        "connection",
        lambda _: http.client.HTTPConnection("127.0.0.1", httpd.server_port, timeout=10),
    )
    yield Mine
    Mine.gate.set()
    httpd.shutdown()
    httpd.server_close()


def get(target: Path, *, max_bytes: int = 1_000_000, deadline_s: float = 10) -> dt.datetime | None:
    link = read_link(GOOD)
    assert link is not None
    return fetch(link, target, max_bytes=max_bytes, stop=Stop(), deadline_s=deadline_s)


def refused(target: Path, **kwargs: float) -> str:
    with pytest.raises(FetchError) as caught:
        get(target, **kwargs)  # type: ignore[arg-type]
    # Nothing of the link, in the error or in what it would print.
    assert "topsecret" not in "".join(traceback.format_exception(caught.value))
    return caught.value.reason


def test_the_demo_is_downloaded(server: type[Server], tmp_path: Path) -> None:
    server.headers_sent["Last-Modified"] = "Mon, 07 Dec 2026 10:00:00 GMT"
    assert get(tmp_path / "d") == dt.datetime(2026, 12, 7, 10, tzinfo=dt.UTC)
    assert (tmp_path / "d").read_bytes() == DEMO
    assert server.seen == [f"/cs2/{FACEIT_ID}-1-1.dem.zst?{SECRET}"]


def test_why_it_fails(server: type[Server], tmp_path: Path) -> None:
    target = tmp_path / "d"
    assert refused(target, max_bytes=1000) == "too_large"
    server.status = 403
    assert refused(target) == "expired"
    server.status = 404
    assert refused(target) == "download_failed"
    server.status = 302  # not followed
    server.headers_sent["Location"] = "/elsewhere"
    assert refused(target) == "download_failed"
    assert len(server.seen) == 4
    server.status = 200
    server.headers_sent.clear()  # no length: a cut transfer would pass for a whole one
    assert refused(target) == "download_failed"
    server.headers_sent["Content-Length"] = str(len(DEMO) + 1)  # cut before the end
    assert refused(target) == "download_failed"
    server.body = b"<html>" + bytes(100)
    server.headers_sent["Content-Length"] = str(len(server.body))
    assert refused(target) == "not_a_demo"
    server.body = DEMO[:2]
    server.headers_sent["Content-Length"] = "2"
    assert refused(target) == "not_a_demo"


def test_a_server_that_stalls_is_cut_at_the_deadline(server: type[Server], tmp_path: Path) -> None:
    server.stall_after = 1000
    started = time.monotonic()
    assert refused(tmp_path / "d", deadline_s=0.5) == "download_failed"
    assert time.monotonic() - started < 5


@pytest.mark.skipif(sys.platform == "win32", reason="a shutdown wakes no read on Windows")
def test_stopping_cuts_the_downloads(server: type[Server], tmp_path: Path) -> None:
    server.stall_after = 1000
    link = read_link(GOOD)
    assert link is not None
    pool, player, reasons = Downloads(), uuid.uuid4(), []

    def run() -> None:
        try:
            fetch(link, tmp_path / "d", max_bytes=1_000_000, stop=pool.stop)
        except FetchError as error:
            reasons.append(error.reason)

    assert pool.take(player)
    pool.start(player, uuid.uuid4(), run)
    while not server.seen:
        time.sleep(0.01)
    started = time.monotonic()
    pool.close()
    assert time.monotonic() - started < 5
    assert reasons == ["download_failed"]
    assert not pool.take(player)


@pytest.mark.parametrize("address", ["127.0.0.1", "10.0.0.1", "169.254.169.254", "::1", "fd00::1"])
def test_private_addresses_are_never_reached(
    address: str, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    family = socket.AF_INET6 if ":" in address else socket.AF_INET
    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda *_, **__: [(family, socket.SOCK_STREAM, 6, "", (address, 443))],
    )

    def never(*_: object) -> None:
        raise AssertionError("connected")

    monkeypatch.setattr(socket.socket, "connect", never)
    assert refused(tmp_path / "d") == "download_failed"


def test_the_places() -> None:
    pool = Downloads()
    one, two, three, four = (uuid.uuid4() for _ in range(4))
    assert [pool.take(one) for _ in range(3)] == [True, True, False]
    assert not pool.free(one)
    assert pool.free(two)
    assert all(pool.take(p) for p in (two, two, three, three))
    assert not pool.take(four)  # all taken
    pool.release(one)
    assert pool.take(four)
    pool.close()
