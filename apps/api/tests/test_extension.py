# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The browser extension's routes, against PostgreSQL (UNTRADED_TEST_DATABASE_URL; skipped
otherwise). FACEIT and the download are replaced by fakes."""

from __future__ import annotations

import dataclasses
import datetime as dt
import hashlib
import logging
import os
import threading
import time
import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import httpx
import psycopg
import pytest
from fastapi.testclient import TestClient
from helpers import add_user

from untraded_api import extension, faceit
from untraded_api.app import COOKIE, create_app
from untraded_api.deps import token_hash
from untraded_api.faceit_fetch import FetchError, Link
from untraded_api.settings import Settings

URL = os.environ.get("UNTRADED_TEST_DATABASE_URL", "").replace(
    "postgresql+psycopg://", "postgresql://", 1
)
pytestmark = [
    pytest.mark.db,
    pytest.mark.skipif(not URL, reason="UNTRADED_TEST_DATABASE_URL is not set"),
]
PLAYER, OTHER, DEMO_STEAM = 76561198000000003, 76561198000000004, 76561190000100001
CONSENT = {"text_version": "3", "analysis": True, "research_corpus": False}
ZSTD = b"\x28\xb5\x2f\xfd" + bytes(1000)
SECRET = "X-Amz-Signature=topsecret"


# The extension's test has this pair too: `apps/extension/test/mark.test.ts`.
TOKEN, MARK = "utx_0123456789012345678901234567890123456789abc", "acace68be9a7c9c1"


def mark_of(token: str) -> str:
    text = "untraded-link:" + hashlib.sha256(token.encode()).hexdigest()
    return hashlib.sha256(text.encode()).hexdigest()[:16]


def faceit_id(n: int) -> str:
    return f"1-0a1b2c3d-4e5f-4a6b-8c7d-{n:012x}"


def link(n: int, number: int = 1) -> dict[str, str]:
    name = f"{faceit_id(n)}-{number}-1.dem.zst"
    return {"url": f"https://demos.faceit-cdn.net/cs2/{name}?{SECRET}"}


class Fetch:
    """Replaces the download: writes a demo, or fails as told, once let through."""

    def __init__(self) -> None:
        self.gate = threading.Event()
        self.gate.set()
        self.error: Exception | None = None
        self.modified: dt.datetime | None = None
        self.links: list[Link] = []

    def __call__(self, link: Link, target: Path, **_: Any) -> dt.datetime | None:
        self.links.append(link)
        target.write_bytes(ZSTD)
        assert self.gate.wait(20)
        if self.error is not None:
            raise self.error
        return self.modified


@pytest.fixture
def fetch(monkeypatch: pytest.MonkeyPatch) -> Iterator[Fetch]:
    fake = Fetch()
    monkeypatch.setattr(extension, "fetch", fake)
    faceit.forget()
    yield fake
    fake.gate.set()


@pytest.fixture
def db() -> Iterator[psycopg.Connection[Any]]:
    with psycopg.connect(URL, autocommit=True) as conn:
        conn.execute("TRUNCATE match, app_user, player, job CASCADE")
        yield conn


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    return Settings(
        database_url=URL,
        public_url="http://testserver",
        web_url="http://web",
        cookie_secure=False,
        uploads_dir=str(tmp_path / "uploads"),
        upload_min_free_bytes=0,
        faceit_links=True,
    )


class Player:
    """A signed-in player's browser (`web`, with the cookie) and their extension (`ext`)."""

    def __init__(self, app: Any, session: str) -> None:
        self.web = TestClient(app, cookies={COOKIE: session})
        self.ext = TestClient(app)

    def link(self) -> str:
        assert self.web.post("/me/consent", json=CONSENT).status_code == 204
        given = self.web.post("/extension/token")
        assert given.status_code == 201
        assert given.headers["cache-control"] == "no-store"
        token = str(given.json()["token"])
        self.ext.headers["authorization"] = f"Bearer {token}"
        return token

    def settled(self, upload: str) -> dict[str, Any]:
        for _ in range(500):
            state: dict[str, Any] = self.ext.get(f"/faceit/links/{upload}").json()
            if state["state"] != "fetching":
                return state
            time.sleep(0.01)
        raise AssertionError("still fetching")


@pytest.fixture
def start(db: psycopg.Connection[Any], fetch: Fetch) -> Iterator[Any]:
    opened: list[TestClient] = []

    def opens(settings: Settings, steam_id: int = PLAYER, client: Any = None) -> Player:
        session = add_user(db, steam_id)
        app = create_app(settings, steam_client=client)
        opened.append(TestClient(app).__enter__())
        return Player(app, session)

    yield opens
    fetch.gate.set()
    for client in opened:
        client.__exit__(None, None, None)


def refusal(response: httpx.Response) -> tuple[int, Any]:
    return response.status_code, response.json()["detail"]


def files(settings: Settings) -> list[str]:
    return sorted(p.name for p in Path(settings.uploads_dir or "").iterdir())


def test_the_token(db: psycopg.Connection[Any], settings: Settings, start: Any) -> None:
    me = start(dataclasses.replace(settings, extension_firefox_url="https://f"))
    assert me.web.get("/extension").json() == {
        "enabled": True,
        "linked_at": None,
        "last_used_at": None,
        "link_mark": None,
        "install": {"firefox": "https://f", "chrome": None},
    }
    assert refusal(me.web.post("/extension/token")) == (409, {"reason": "consent"})
    first = me.link()
    assert first.startswith("utx_")
    assert db.execute("SELECT token_hash FROM extension_token").fetchall() == [(token_hash(first),)]
    state = me.web.get("/extension").json()
    assert state["linked_at"] is not None
    assert state["last_used_at"] is None
    assert me.ext.get("/faceit/matches").status_code == 200
    assert me.web.get("/extension").json()["last_used_at"] is not None
    second = me.link()  # replaces it
    old = {"authorization": f"Bearer {first}"}
    assert me.web.get("/faceit/matches", headers=old).status_code == 401  # whatever the cookie
    assert second != first
    assert me.ext.get("/faceit/matches").status_code == 200
    assert me.web.delete("/extension/token").status_code == 204
    assert me.ext.get("/faceit/matches").status_code == 401
    assert me.web.get("/extension").json()["linked_at"] is None


def agreed_to(db: psycopg.Connection[Any], version: str) -> None:
    """The only player's agreement, to that version of the text."""
    db.execute(
        "INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by) "
        "SELECT id, %s, true, false, 'test' FROM app_user",
        (version,),
    )


def test_a_consent_that_says_nothing_of_faceit(
    db: psycopg.Connection[Any], settings: Settings, start: Any, fetch: Fetch
) -> None:
    """Linked under an earlier text: `consent`, which every version of the extension knows, until
    they agree to one that says FACEIT is asked. Their files are still taken."""
    calls: list[str] = []
    me = start(dataclasses.replace(settings, faceit_api_key="key"), client=history([1], calls))
    me.link()
    agreed_to(db, "2")
    assert me.web.get("/extension").json()["linked_at"] is not None
    assert me.ext.get("/faceit/matches").json() == {
        "faceit": "off",
        "refusal": "consent",
        "items": [],
    }
    assert refusal(me.ext.post("/faceit/links", json=link(1))) == (409, {"reason": "consent"})
    assert refusal(me.web.post("/extension/token")) == (409, {"reason": "consent"})
    assert db.execute("SELECT count(*) FROM match").fetchone() == (0,)
    assert (calls, fetch.links) == ([], [])
    assert me.web.get("/uploads").json()["refusal"] is None
    # The site asks them again; the token they had then works, without linking again.
    assert me.web.post("/me/consent", json=CONSENT).status_code == 204
    assert me.ext.get("/faceit/matches").json()["faceit"] == "ok"
    assert me.ext.post("/faceit/links", json=link(1)).status_code == 202


@pytest.mark.parametrize(("version", "on"), [("2", False), ("3", True), ("club-1", True)])
def test_the_text_of_the_instance(
    settings: Settings, start: Any, caplog: pytest.LogCaptureFixture, version: str, on: bool
) -> None:
    """Where the present text says nothing of FACEIT, importing is off: agreeing again would not
    help. A text of the instance's own is taken as saying it."""
    me = start(dataclasses.replace(settings, consent_version=version, faceit_api_key="key"))
    given = me.web.post("/me/consent", json={**CONSENT, "text_version": version})
    assert given.status_code == 204
    assert me.web.get("/extension").json()["enabled"] is on
    assert me.web.get("/uploads").json()["faceit_checked"] is on
    assert me.web.post("/extension/token").status_code == (201 if on else 503)
    assert ("UNTRADED_CONSENT_VERSION=2" in caplog.text) is not on


def test_the_mark_of_the_link(db: psycopg.Connection[Any], settings: Settings, start: Any) -> None:
    """What the page hands to the extension, which computes its own from its token."""
    me, other = start(settings), start(settings, OTHER)

    def marks() -> tuple[Any, Any]:
        return tuple(p.web.get("/extension").json()["link_mark"] for p in (me, other))

    token = me.link()
    assert marks() == (mark_of(token), None)  # each player their own, and none without a link
    theirs = other.link()
    assert marks() == (mark_of(token), mark_of(theirs))
    again = me.link()
    assert marks() == (mark_of(again), mark_of(theirs))
    assert len({mark_of(token), mark_of(again), mark_of(theirs)}) == 3
    # The extension's token does not read it: the session alone does.
    assert me.ext.get("/extension").status_code == 401
    # Nothing of the hash goes out.
    held = [bytes(row[0]).hex() for row in db.execute("SELECT token_hash FROM extension_token")]
    answer = me.web.get("/extension").text
    assert not any(part in answer for hash in held for part in (hash, hash[:16], hash[-16:]))
    db.execute("DELETE FROM extension_token WHERE token_hash = %s", (token_hash(theirs),))
    db.execute("UPDATE extension_token SET token_hash = %s", (token_hash(TOKEN),))
    assert marks() == (MARK, None)
    assert me.web.delete("/extension/token").status_code == 204
    assert marks() == (None, None)


def test_the_token_opens_its_routes_only(settings: Settings, start: Any) -> None:
    me = start(settings)
    token = me.link()
    open_to_it = {"/faceit/matches", "/faceit/links", "/faceit/links/{upload_id}"}
    # Routes that answer without signing in, whoever asks.
    public = {
        "/health", "/signup", "/auth/steam", "/auth/demo", "/auth/steam/callback", "/auth/logout",
        "/auth/invitation-request", "/signup/landing",
    }  # fmt: skip
    checked = 0
    for path, operations in me.ext.app.openapi()["paths"].items():
        if path in open_to_it | public or path.startswith("/team-invitations"):
            continue
        for method in operations:
            url = path.replace("{", "").replace("}", "")
            answer = me.ext.request(method, url, follow_redirects=False)
            # Refused before it is even read (a wrong parameter or body, 422, comes after).
            assert answer.status_code == 401, (method, path, answer.status_code)
            checked += 1
    assert checked > 40
    # Nor does it as a session's cookie.
    me.ext.cookies.set(COOKIE, token)
    del me.ext.headers["authorization"]
    assert me.ext.get("/me").status_code == 401


def test_a_link_takes_the_token_never_the_cookie(settings: Settings, start: Any) -> None:
    me = start(settings)
    me.link()
    assert me.web.post("/faceit/links", json=link(1)).status_code == 401
    for wrong in ("utx_short", "utx_" + "x" * 43, "utx_" + "é" * 43):
        headers = {"authorization": f"Bearer {wrong}".encode()}
        assert me.web.post("/faceit/links", json=link(1), headers=headers).status_code == 401


def test_a_link_becomes_an_upload(
    db: psycopg.Connection[Any],
    settings: Settings,
    start: Any,
    fetch: Fetch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)
    me = start(settings)
    me.link()
    fetch.gate.clear()
    fetch.modified = dt.datetime(2026, 12, 1, 20, tzinfo=dt.UTC)
    sent = me.ext.post("/faceit/links", json=link(1))
    assert sent.status_code == 202
    upload = sent.json()["upload_id"]
    fetching = {"state": "fetching", "reason": None, "match_id": None}
    assert me.ext.get(f"/faceit/links/{upload}").json() == fetching
    assert me.web.get(f"/faceit/links/{upload}").json() == fetching  # the session too
    assert me.web.get("/uploads").json()["items"][0]["state"] == "processing"
    assert db.execute("SELECT count(*) FROM job").fetchone() == (0,)
    assert refusal(me.ext.post("/faceit/links", json=link(1))) == (409, {"reason": "already"})

    fetch.gate.set()
    assert me.settled(upload)["state"] == "processing"
    assert files(settings) == [f"{upload}.dem.zst"]
    assert db.execute("SELECT kind, payload FROM job").fetchall() == [
        ("ingest_upload", {"match_id": upload, "file": f"{upload}.dem.zst"})
    ]
    match = db.execute(
        "SELECT mode::text, status::text, played_at FROM match WHERE id = %s", (upload,)
    ).fetchone()
    # Without FACEIT's date: the file's.
    assert match == ("faceit", "pending", fetch.modified)
    db.execute("UPDATE match SET status = 'ready'")
    assert me.ext.get(f"/faceit/links/{upload}").json() == {
        "state": "ready",
        "reason": None,
        "match_id": upload,
    }
    # Still there: refused; another map of the same match is another demo.
    assert refusal(me.ext.post("/faceit/links", json=link(1))) == (409, {"reason": "already"})
    assert me.ext.post("/faceit/links", json=link(1, 2)).status_code == 202
    # The link is nowhere: not in the logs, not in any table's text.
    assert "topsecret" not in caplog.text
    for table in ("match", "match_source", "upload_faceit", "job"):
        rows = db.execute(f"SELECT t::text FROM {table} t").fetchall()
        assert not any("amz" in r[0].lower() or "faceit-cdn" in r[0] for r in rows)


def test_the_date_is_faceits(
    db: psycopg.Connection[Any], settings: Settings, start: Any, fetch: Fetch
) -> None:
    started = dt.datetime(2026, 11, 20, 12, 10, tzinfo=dt.UTC)
    client = httpx.Client(
        transport=httpx.MockTransport(
            lambda _: httpx.Response(200, json={"started_at": int(started.timestamp())})
        )
    )
    me = start(dataclasses.replace(settings, faceit_api_key="key"), client=client)
    me.link()
    fetch.modified = dt.datetime(2026, 12, 1, 20, tzinfo=dt.UTC)
    me.settled(me.ext.post("/faceit/links", json=link(1)).json()["upload_id"])
    assert db.execute("SELECT played_at FROM match").fetchone() == (started,)


def test_a_consent_withdrawn_during_the_download_stops_the_question_to_faceit(
    settings: Settings, start: Any, fetch: Fetch
) -> None:
    calls: list[str] = []
    me = start(dataclasses.replace(settings, faceit_api_key="key"), client=history([1], calls))
    me.link()
    fetch.gate.clear()
    upload = me.ext.post("/faceit/links", json=link(1)).json()["upload_id"]
    withdrawn = {**CONSENT, "analysis": False}
    assert me.web.post("/me/consent", json=withdrawn).status_code == 204
    fetch.gate.set()
    me.settled(upload)
    assert calls == []


@pytest.mark.parametrize(
    ("error", "state", "reason", "again"),
    [
        (FetchError("expired"), "failed", "expired", True),
        (FetchError("download_failed"), "failed", "download_failed", True),
        (FetchError("not_a_demo"), "refused", "not_a_demo", True),
        (FetchError("too_large"), "refused", "too_large", False),
        (RuntimeError(SECRET), "failed", "download_failed", True),
    ],
)
def test_a_download_that_fails(
    db: psycopg.Connection[Any],
    settings: Settings,
    start: Any,
    fetch: Fetch,
    caplog: pytest.LogCaptureFixture,
    error: Exception,
    state: str,
    reason: str,
    again: bool,
) -> None:
    me = start(settings)
    me.link()
    fetch.error = error
    upload = me.ext.post("/faceit/links", json=link(1)).json()["upload_id"]
    assert me.settled(upload) == {"state": state, "reason": reason, "match_id": None}
    listed = me.web.get("/uploads").json()["items"][0]
    assert (listed["state"], listed["reason"]) == (state, reason)
    assert files(settings) == []
    assert db.execute("SELECT count(*) FROM job").fetchone() == (0,)
    assert "topsecret" not in caplog.text
    fetch.error = None
    sent = me.ext.post("/faceit/links", json=link(1))
    assert sent.status_code == (202 if again else 409)


def test_what_is_refused(
    db: psycopg.Connection[Any], settings: Settings, start: Any, fetch: Fetch
) -> None:
    me = start(dataclasses.replace(settings, uploads_per_day=2))
    me.link()
    bad = {"url": "https://evil.com/x.dem.zst"}
    assert refusal(me.ext.post("/faceit/links", json=bad)) == (422, {"reason": "bad_link"})
    # An upload counts for the limits from its first second.
    for n in (1, 2):
        me.settled(me.ext.post("/faceit/links", json=link(n)).json()["upload_id"])
    assert refusal(me.ext.post("/faceit/links", json=link(3))) == (429, {"reason": "quota"})
    assert me.ext.get("/faceit/matches").json()["refusal"] == "quota"
    withdrawn = {**CONSENT, "analysis": False}
    assert me.web.post("/me/consent", json=withdrawn).status_code == 204
    assert refusal(me.ext.post("/faceit/links", json=link(3))) == (409, {"reason": "consent"})
    assert me.ext.get("/faceit/matches").json()["refusal"] == "consent"


def test_the_demo_hosts_of_the_instance(settings: Settings, start: Any, fetch: Fetch) -> None:
    """A host off the list is refused before anything is written; the instance may add it."""
    host = "demos-oceania-faceit-cdn.s3.example-001.backblazeb2.com"
    sent = {"url": link(1)["url"].replace("demos.faceit-cdn.net", host)}
    me = start(settings)
    me.link()
    assert refusal(me.ext.post("/faceit/links", json=sent)) == (422, {"reason": "bad_link"})
    assert me.web.get("/uploads").json()["items"] == []
    me.ext.app.state.settings = dataclasses.replace(settings, faceit_demo_hosts=frozenset({host}))
    assert me.ext.post("/faceit/links", json=sent).status_code == 202
    assert [found.host for found in fetch.links] == [host]


def test_a_failed_download_takes_no_upload_of_the_day(
    settings: Settings, start: Any, fetch: Fetch
) -> None:
    me = start(dataclasses.replace(settings, uploads_per_day=2))
    me.link()

    def left() -> int:
        return int(me.web.get("/uploads").json()["left"])

    for n, reason in enumerate(["expired", "download_failed"] * 2 + ["expired"], start=1):
        fetch.error = FetchError(reason)
        me.settled(me.ext.post("/faceit/links", json=link(n)).json()["upload_id"])
        assert left() == 2
    fetch.error = None
    me.settled(me.ext.post("/faceit/links", json=link(6)).json()["upload_id"])
    assert left() == 1
    # A cap of their own bounds the failures: three times the day's uploads.
    fetch.error = FetchError("expired")
    me.settled(me.ext.post("/faceit/links", json=link(7)).json()["upload_id"])
    assert left() == 0
    assert refusal(me.ext.post("/faceit/links", json=link(8))) == (429, {"reason": "quota"})


def test_an_admin_has_no_limits(settings: Settings, start: Any, fetch: Fetch) -> None:
    tight = dataclasses.replace(settings, uploads_per_day=2, uploads_in_flight=1)
    me = start(dataclasses.replace(tight, admins=frozenset({PLAYER})))
    me.link()
    for n in (1, 2, 3):  # past the daily limit, none analysed yet
        assert me.ext.get("/faceit/matches").json()["refusal"] is None
        sent = me.ext.post("/faceit/links", json=link(n))
        assert sent.status_code == 202
        me.settled(sent.json()["upload_id"])


def test_a_full_disk(settings: Settings, start: Any) -> None:
    me = start(dataclasses.replace(settings, upload_min_free_bytes=1 << 62))
    me.link()
    assert refusal(me.ext.post("/faceit/links", json=link(1))) == (507, {"reason": "disk_full"})
    assert me.ext.get("/faceit/matches").json()["refusal"] == "disk_full"


def test_busy(settings: Settings, start: Any, fetch: Fetch) -> None:
    me = start(dataclasses.replace(settings, uploads_in_flight=0))
    me.link()
    fetch.gate.clear()
    sent = [me.ext.post("/faceit/links", json=link(n)) for n in (1, 2, 3)]
    assert [r.status_code for r in sent] == [202, 202, 429]  # two downloads for one player
    assert sent[2].json()["detail"] == {"reason": "busy"}
    assert me.ext.get("/faceit/matches").json()["refusal"] == "busy"
    fetch.gate.set()
    for r in sent[:2]:
        me.settled(r.json()["upload_id"])
    for _ in range(100):
        if me.ext.get("/faceit/matches").json()["refusal"] is None:
            break
        time.sleep(0.01)
    assert me.ext.post("/faceit/links", json=link(3)).status_code == 202


def test_the_switch_stops_an_existing_token(
    db: psycopg.Connection[Any], settings: Settings, start: Any
) -> None:
    me = start(settings)
    me.link()
    me.ext.app.state.settings = dataclasses.replace(settings, faceit_links=False)
    assert refusal(me.ext.post("/faceit/links", json=link(1))) == (503, {"reason": "off"})
    assert refusal(me.web.post("/extension/token")) == (503, {"reason": "off"})
    assert me.web.get("/extension").json()["enabled"] is False
    assert me.ext.get("/faceit/matches").json() == {"faceit": "off", "refusal": "off", "items": []}
    assert db.execute("SELECT count(*) FROM match").fetchone() == (0,)
    assert me.web.delete("/extension/token").status_code == 204


def test_the_demo_account_has_no_token(
    db: psycopg.Connection[Any], settings: Settings, start: Any
) -> None:
    me = start(dataclasses.replace(settings, demo_steam_id=DEMO_STEAM), DEMO_STEAM)
    assert refusal(me.web.post("/extension/token")) == (403, "demo")
    # Nor does one written otherwise work.
    token = "utx_" + "a" * 43
    db.execute(
        "INSERT INTO extension_token (user_id, token_hash) SELECT id, %s FROM app_user",
        (token_hash(token),),
    )
    me.ext.headers["authorization"] = f"Bearer {token}"
    assert me.ext.post("/faceit/links", json=link(1)).status_code == 401
    assert me.web.get("/faceit/matches").json()["faceit"] == "off"


def test_a_player_sees_their_own_links(settings: Settings, start: Any) -> None:
    me = start(settings)
    me.link()
    upload = me.ext.post("/faceit/links", json=link(1)).json()["upload_id"]
    other = start(settings, OTHER)
    other.link()
    for unknown in (upload, str(uuid.uuid4()), "x"):
        missing = other.ext.get(f"/faceit/links/{unknown}")
        assert refusal(missing) == (404, {"reason": "not_found"})
    assert other.ext.post("/faceit/links", json=link(1)).status_code == 202  # their own copy


def test_an_abandoned_download_fails(
    db: psycopg.Connection[Any], settings: Settings, start: Any, fetch: Fetch
) -> None:
    me = start(settings)
    me.link()
    fetch.gate.clear()
    upload = me.ext.post("/faceit/links", json=link(1)).json()["upload_id"]
    db.execute("UPDATE upload_faceit SET fetch_until = now() - interval '1 second'")
    assert me.ext.get(f"/faceit/links/{upload}").json()["reason"] == "download_failed"
    assert me.ext.post("/faceit/links", json=link(1)).status_code == 202
    fetch.gate.set()  # too late: what it downloaded goes
    for _ in range(500):
        if len(files(settings)) == 1 and db.execute("SELECT count(*) FROM job").fetchone() == (1,):
            break
        time.sleep(0.01)
    assert f"{upload}.dem.zst" not in files(settings)
    state = db.execute("SELECT status::text FROM match WHERE id = %s", (upload,)).fetchone()
    assert state == ("unavailable",)


@pytest.mark.parametrize("change", ["consent", "erase"])
def test_a_player_who_leaves_during_the_download(
    db: psycopg.Connection[Any], settings: Settings, start: Any, fetch: Fetch, change: str
) -> None:
    me = start(settings)
    me.link()
    fetch.gate.clear()
    me.ext.post("/faceit/links", json=link(1))
    if change == "consent":
        me.web.post("/me/consent", json={**CONSENT, "analysis": False})
    else:
        assert me.web.post("/me/erase", json={"confirm": True}).status_code == 202
        assert me.ext.get("/faceit/matches").status_code == 401  # at once
        db.execute("DELETE FROM workspace")  # what the worker does
        db.execute("DELETE FROM app_user")
        assert db.execute("SELECT count(*) FROM extension_token").fetchone() == (0,)
        assert db.execute("SELECT count(*) FROM upload_faceit").fetchone() == (0,)
    fetch.gate.set()
    me.ext.app.state.faceit_downloads.close()  # waits for it
    assert files(settings) == []
    assert db.execute("SELECT count(*) FROM job WHERE kind = 'ingest_upload'").fetchone() == (0,)


def history(
    ids: list[int], calls: list[str] | None = None, maps: dict[int, Any] | None = None
) -> httpx.Client:
    """A player who played the matches `ids`, one a day; `maps` holds what FACEIT says of the ones
    asked about."""
    now = int(time.time())
    asked = {f"/data/v4/matches/{faceit_id(n)}": body for n, body in (maps or {}).items()}

    def handle(request: httpx.Request) -> httpx.Response:
        if calls is not None:
            calls.append(request.url.path)
        if request.url.path == "/data/v4/players":
            assert request.url.params["game_player_id"] == str(PLAYER)
            return httpx.Response(200, json={"player_id": "abc-1"})
        if request.url.path.startswith("/data/v4/matches/"):
            body = asked.get(request.url.path)
            return httpx.Response(200 if body is not None else 503, json=body)
        items = [
            {
                "match_id": faceit_id(n),
                "finished_at": now - n * 86400,
                "status": "finished",
                "results": {"score": {"faction1": 1 if n < 10 else 2, "faction2": 0}},
            }
            for n in ids
        ]
        return httpx.Response(200, json={"items": items})

    return httpx.Client(transport=httpx.MockTransport(handle))


def test_the_matches_to_import(
    db: psycopg.Connection[Any], settings: Settings, start: Any, fetch: Fetch
) -> None:
    calls: list[str] = []
    keyed = dataclasses.replace(settings, faceit_api_key="key")
    me = start(keyed, client=history([3, 1, 2, 30], calls))
    off = {"faceit": "off", "refusal": "consent", "items": []}
    assert me.web.get("/faceit/matches").json() == off
    assert me.web.post("/me/consent", json=CONSENT).status_code == 204
    # Agreed to a text that says nothing of FACEIT: it comes back to them, and FACEIT is not asked.
    agreed_to(db, "2")
    assert me.web.get("/faceit/matches").json() == off
    agreed_to(db, "3")
    # Not linked: FACEIT is not told about the player.
    assert me.web.get("/faceit/matches").json() == {**off, "refusal": None}
    assert calls == []
    me.link()
    listed = me.ext.get("/faceit/matches").json()
    assert (listed["faceit"], listed["refusal"]) == ("ok", None)
    # Newest first, 28 days at most.
    assert [i["faceit_id"] for i in listed["items"]] == [faceit_id(n) for n in (1, 2, 3)]
    first = listed["items"][0]
    assert first["url"] == f"https://www.faceit.com/en/cs2/room/{faceit_id(1)}"
    assert first["map"] is None
    me.ext.get("/faceit/matches")
    assert len(calls) == 2  # kept

    def ids() -> list[str]:
        return [i["faceit_id"] for i in me.web.get("/faceit/matches").json()["items"]]

    # One sent by the extension leaves the list at once; one sent as a file, too.
    fetch.gate.clear()
    upload = me.ext.post("/faceit/links", json=link(1)).json()["upload_id"]
    assert ids() == [faceit_id(2), faceit_id(3)]
    params = {"mode": "faceit", "played_at": "2026-10-24T20:00:00Z"}
    name = f"{faceit_id(2)}-1-1.dem.zst"
    sent = me.web.post("/uploads", params={**params, "name": name}, content=ZSTD)
    assert sent.status_code == 202
    assert ids() == [faceit_id(3)]
    # A download that failed comes back.
    fetch.error = FetchError("expired")
    fetch.gate.set()
    me.settled(upload)
    assert ids() == [faceit_id(1), faceit_id(3)]


def demos(n: int, *numbers: int) -> dict[str, Any]:
    """FACEIT's answer about a match with these demos."""
    host = "https://demos.faceit-cdn.net/cs2/"
    return {"demo_url": [f"{host}{faceit_id(n)}-{k}-1.dem.zst" for k in numbers]}


def test_a_best_of_three_stays_until_its_last_map(
    db: psycopg.Connection[Any], settings: Settings, start: Any, fetch: Fetch
) -> None:
    calls: list[str] = []
    # 11 has three maps; FACEIT says nothing of 12, and lists 13 with a name of its own.
    odd = {"demo_url": [*demos(13, 1)["demo_url"], "https://demos.faceit-cdn.net/x.dem"]}
    client = history([1, 11, 12, 13], calls, {1: demos(1, 1, 2), 11: demos(11, 1, 2, 3), 13: odd})
    # Nothing analyses them here: without this limit, the fourth would wait.
    limits = dataclasses.replace(settings, faceit_api_key="key", uploads_in_flight=0)
    me = start(limits, client=client)
    me.link()

    def left() -> dict[str, Any]:
        items = me.ext.get("/faceit/matches").json()["items"]
        return {i["faceit_id"]: i["maps_left"] for i in items}

    assert left() == {faceit_id(n): None for n in (1, 11, 12, 13)}
    faceit.forget()
    for n in (1, 11, 12, 13):
        me.settled(me.ext.post("/faceit/links", json=link(n)).json()["upload_id"])
    faceit.forget()
    calls.clear()
    # One map won: one demo, FACEIT is not asked. Unknown: out of the list, as before.
    assert left() == {faceit_id(11): [2, 3]}
    assert sorted(c for c in calls if "/matches/" in c) == [
        f"/data/v4/matches/{faceit_id(n)}" for n in (11, 12, 13)
    ]
    me.settled(me.ext.post("/faceit/links", json=link(11, 3)).json()["upload_id"])
    assert left() == {faceit_id(11): [2]}
    me.settled(me.ext.post("/faceit/links", json=link(11, 2)).json()["upload_id"])
    assert left() == {}


def test_a_match_another_player_sent_leaves_the_list_once_confirmed(
    db: psycopg.Connection[Any], settings: Settings, start: Any, fetch: Fetch
) -> None:
    keyed = dataclasses.replace(settings, faceit_api_key="key")
    me = start(keyed, client=history([1, 2, 11], maps={11: demos(11, 1, 2)}))
    me.link()
    other = start(settings, OTHER)  # no key: FACEIT is not asked
    other.link()
    # Both played 1, 2 and 11; the other player sent them.
    db.execute("INSERT INTO player (steam_id, last_name) VALUES (%s, 'me')", (PLAYER,))
    uploads = {}
    for n in (1, 2, 11):
        uploads[n] = other.ext.post("/faceit/links", json=link(n)).json()["upload_id"]
        other.settled(uploads[n])

    def ids() -> list[str]:
        return [i["faceit_id"] for i in me.ext.get("/faceit/matches").json()["items"]]

    faceit.forget()
    assert ids() == [faceit_id(n) for n in (1, 2, 11)]
    # What the worker writes once FACEIT confirmed 1 and 11 (`lobby`).
    for n in (1, 11):
        db.execute(
            "INSERT INTO faceit_match_check (match_id, faceit_id, verified) VALUES (%s, %s, true)",
            (uploads[n], faceit_id(n)),
        )
        db.execute(
            "INSERT INTO workspace_match (workspace_id, match_id, reason) SELECT w.id, %s, 'own' "
            "FROM workspace w JOIN app_user u ON u.id = w.created_by "
            "WHERE w.kind = 'personal' AND u.steam_id = %s",
            (uploads[n], PLAYER),
        )
    listed = me.ext.get("/faceit/matches").json()["items"]
    assert [(i["faceit_id"], i["maps_left"]) for i in listed] == [
        (faceit_id(2), None),
        (faceit_id(11), [2]),
    ]
    assert refusal(me.ext.post("/faceit/links", json=link(1))) == (409, {"reason": "already"})
    # Nothing in the answers names the other player, nor lists the match among one's uploads.
    assert me.web.get("/uploads").json()["items"] == []
    assert str(OTHER) not in me.ext.get("/faceit/matches").text


def test_all_of_them(settings: Settings, start: Any) -> None:
    keyed = dataclasses.replace(settings, faceit_api_key="key")
    me = start(keyed, client=history(list(range(1, 27))))
    me.link()
    listed = [i["faceit_id"] for i in me.ext.get("/faceit/matches").json()["items"]]
    assert listed == [faceit_id(n) for n in range(1, 27)]
