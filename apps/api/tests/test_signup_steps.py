# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""What counting the steps before an account leaves out, and what stops it (no database)."""

from __future__ import annotations

import itertools
import threading
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import contextmanager
from typing import Any, cast

import psycopg
import pytest
from fastapi.testclient import TestClient

from untraded_api import deps, signup_steps
from untraded_api.app import create_app
from untraded_api.db import Database
from untraded_api.settings import Settings
from untraded_api.signup_steps import Rate, is_robot

FIREFOX = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:145.0) Gecko/20100101 Firefox/145.0"


def test_a_robot_that_says_so_is_left_out() -> None:
    for name in (
        None,
        "",
        "curl/8.9.1",
        "python-requests/2.32",
        "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
        "Mozilla/5.0 (compatible; bingbot/2.0)",
        "Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)",
        "Mozilla/5.0+(compatible; UptimeRobot/2.0)",
        "Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/140.0.0.0 Safari/537.36",
    ):
        assert is_robot(name), name
    for name in (
        FIREFOX,
        "Mozilla/5.0 (Linux; Android 14; CUBOT KINGKONG 9) Chrome/140.0.0.0 Mobile Safari/537.36",
        "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) Version/19.0 Mobile Safari/604.1",
    ):
        assert not is_robot(name), name


def test_a_flood_of_one_step_is_held_and_leaves_the_others() -> None:
    now = [100.0]
    rate = Rate(burst=3, per_second=0.5, clock=lambda: now[0])
    assert [rate.take("landing") for _ in range(5)] == [True, True, True, False, False]
    assert rate.take("steam")
    now[0] += 2
    assert [rate.take("landing") for _ in range(2)] == [True, False]
    now[0] += 3600
    assert [rate.take("landing") for _ in range(4)] == [True, True, True, False]


class Recorder:
    """Stands for the database: what is written, or what fails."""

    def __init__(self, error: Exception | None = None) -> None:
        self.calls: list[tuple[str, Any]] = []
        self.error = error

    @contextmanager
    def transaction(self, user: object, *, timeout: float | None = None) -> Iterator[Recorder]:
        assert timeout == signup_steps.DATABASE_SECONDS
        if self.error:
            raise self.error
        yield self

    def execute(self, sql: str, params: Any = None) -> None:
        self.calls.append((sql, params))


def client(monkeypatch: pytest.MonkeyPatch, *, counts: bool) -> TestClient:
    monkeypatch.setattr(Database, "open", lambda self: None)
    settings = Settings(
        database_url="postgresql://unused@localhost/unused",
        public_url="https://app.example/api",
        web_url="https://app.example",
        signup_counts=counts,
    )
    app = create_app(settings)
    return TestClient(app, follow_redirects=False, headers={"user-agent": FIREFOX})


def test_only_a_browser_counts_and_only_when_it_is_on(monkeypatch: pytest.MonkeyPatch) -> None:
    written: list[tuple[str, str | None]] = []
    monkeypatch.setattr(
        signup_steps, "write", lambda _db, step, token: written.append((step, token))
    )
    with client(monkeypatch, counts=True) as web:
        assert web.get("/signup").json()["counted"] is True
        assert web.post("/signup/landing").status_code == 204
        assert web.post("/signup/landing", headers={"user-agent": "curl/8"}).status_code == 204
        assert web.get("/auth/steam").status_code == 303
        # A return this browser did not start is no return.
        web.get("/auth/steam/callback", params={"openid.mode": "cancel"})
        assert written == [("landing", None), ("steam", None)]
        # Nothing is left with the visitor.
        assert "set-cookie" not in web.post("/signup/landing").headers
    written.clear()
    with client(monkeypatch, counts=False) as web:
        assert web.get("/signup").json()["counted"] is False
        assert web.post("/signup/landing").status_code == 204
        assert web.get("/auth/steam").status_code == 303
    assert written == []


def test_a_database_that_fails_never_shows(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    broken = Recorder(psycopg.OperationalError("connection to 10.0.0.1 failed"))
    signup_steps.write(cast(Database, broken), "landing", None)
    assert [r.getMessage() for r in caplog.records] == [
        "a visit was not counted (landing): OperationalError"
    ]
    # The place of a write that failed is given back; with none left, the visit is dropped.
    fine = Recorder()
    signup_steps.write(cast(Database, fine), "landing", None)
    assert len(fine.calls) == 2
    with signup_steps.WRITING, signup_steps.WRITING:
        signup_steps.write(cast(Database, fine), "landing", None)
    assert len(fine.calls) == 2
    # Through the routes, on a pool that is not open.
    with client(monkeypatch, counts=True) as web:
        assert web.post("/signup/landing").status_code == 204
        assert web.get("/auth/steam").status_code == 303


def test_a_burst_on_a_slow_database_takes_two_places_and_no_more() -> None:
    inside: list[int] = []
    entered, release = threading.Semaphore(0), threading.Event()

    class Slow(Recorder):
        @contextmanager
        def transaction(self, user: object, *, timeout: float | None = None) -> Iterator[Recorder]:
            inside.append(1)
            entered.release()
            release.wait(10)
            yield self

    slow = cast(Database, Slow())
    with ThreadPoolExecutor(10) as pool:
        writes = [pool.submit(signup_steps.write, slow, "landing", None) for _ in range(10)]
        try:
            # Eight give up at once, while the two others still wait for the database.
            given_up = list(itertools.islice(as_completed(writes, timeout=10), 8))
            assert entered.acquire(timeout=10)
            assert entered.acquire(timeout=10)
            assert (len(given_up), len(inside)) == (8, 2)
        finally:
            release.set()
    signup_steps.write(slow, "landing", None)
    assert len(inside) == 3


def test_counting_is_on_unless_turned_off(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("UNTRADED_SIGNUP_COUNTS", raising=False)
    assert Settings.from_env().signup_counts is True
    monkeypatch.setenv("UNTRADED_SIGNUP_COUNTS", "off")
    assert Settings.from_env().signup_counts is False
    monkeypatch.setenv("UNTRADED_SIGNUP_COUNTS", "no")
    with pytest.raises(ValueError, match="UNTRADED_SIGNUP_COUNTS"):
        Settings.from_env()


def test_the_admin_page_reads_its_period_from_the_address() -> None:
    class Empty:
        """An instance with nothing in it."""

        def execute(self, *_: Any) -> Empty:
            return self

        def fetchone(self) -> None:
            return None

        def fetchall(self) -> list[Any]:
            return []

    app = create_app(
        Settings(database_url="", public_url="http://testserver", web_url="http://web")
    )
    app.dependency_overrides[deps.admin] = Empty
    client = TestClient(app)
    for days in (7, 30, 90):
        answer = client.get(f"/admin/funnel?days={days}")
        assert (answer.status_code, answer.json()["days"]) == (200, days)
    assert client.get("/admin/funnel").json()["days"] == 30
    for wrong in ("365", "x", ""):
        assert client.get(f"/admin/funnel?days={wrong}").status_code == 422
