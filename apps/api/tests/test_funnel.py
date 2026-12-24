# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The admin's sign-up page and the totals under it, against PostgreSQL
(UNTRADED_TEST_DATABASE_URL; skipped otherwise)."""

from __future__ import annotations

import datetime as dt
import os
import uuid
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import httpx
import psycopg
import pytest
from fastapi.testclient import TestClient
from helpers import add_user
from psycopg import errors

from untraded_api import steam
from untraded_api.app import COOKIE, create_app
from untraded_api.deps import token_hash
from untraded_api.funnel import DAILY_LIMIT
from untraded_api.settings import FIRST_REAL_STEAM_ID, Settings

URL = os.environ.get("UNTRADED_TEST_DATABASE_URL", "").replace(
    "postgresql+psycopg://", "postgresql://", 1
)
pytestmark = [
    pytest.mark.db,
    pytest.mark.skipif(not URL, reason="UNTRADED_TEST_DATABASE_URL is not set"),
]
ADMIN, DEMO = 76561198000000001, FIRST_REAL_STEAM_ID - 5
FIRST = 76561198000000100
FIREFOX = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:145.0) Gecko/20100101 Firefox/145.0"
TODAY = dt.datetime.now(dt.UTC).date()


@pytest.fixture
def db() -> Iterator[psycopg.Connection[Any]]:
    with psycopg.connect(URL, autocommit=True) as conn:
        conn.execute(
            "TRUNCATE match, app_user, player, invitation, invitation_request, job, signup_count "
            "CASCADE"
        )
        yield conn


def app(**overrides: Any) -> TestClient:
    settings = Settings(
        database_url=URL,
        public_url="http://testserver",
        web_url="http://web",
        cookie_secure=False,
        admins=frozenset({ADMIN}),
        **{"signup_counts": True, "demo_steam_id": DEMO, **overrides},
    )
    client = httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(500)))
    return TestClient(
        create_app(settings, steam_client=client),
        follow_redirects=False,
        headers={"user-agent": FIREFOX},
    )


def as_admin(db: psycopg.Connection[Any], client: TestClient) -> None:
    """Signs the admin in; their account is a year old, outside every period."""
    client.cookies.clear()
    client.cookies.set(COOKIE, add_user(db, ADMIN))
    db.execute(
        "UPDATE app_user SET created_at = now() - interval '1 year' WHERE steam_id = %s", (ADMIN,)
    )


def totals(db: psycopg.Connection[Any]) -> dict[str, int]:
    return dict(db.execute("SELECT step, total FROM signup_count WHERE day = %s", (TODAY,)))


def steps(body: dict[str, Any]) -> dict[str, tuple[int | None, int | None, int | None]]:
    return {s["key"]: (s["count"], s["reached"], s["of"]) for s in body["steps"]}


def account(
    db: psycopg.Connection[Any],
    steam_id: int,
    *,
    days: float,
    seen: float | None = None,
) -> uuid.UUID:
    """An account made `days` days ago, with a sign-in session last used `seen` days after (none:
    signed out since)."""
    add_user(db, steam_id)
    row = db.execute(
        "UPDATE app_user SET created_at = now() - make_interval(secs => %s) WHERE steam_id = %s "
        "RETURNING id",
        (days * 86400, steam_id),
    ).fetchone()
    assert row is not None
    if seen is None:
        db.execute("DELETE FROM auth_session WHERE user_id = %s", (row[0],))
    else:
        db.execute(
            "UPDATE auth_session s SET created_at = u.created_at, "
            "last_seen_at = u.created_at + make_interval(secs => %s) "
            "FROM app_user u WHERE u.id = s.user_id AND u.id = %s",
            (seen * 86400, row[0]),
        )
    user: uuid.UUID = row[0]
    return user


def consent(db: psycopg.Connection[Any], user: uuid.UUID, analysis: bool = True) -> None:
    db.execute(
        "INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by) "
        "VALUES (%s, '2', %s, false, 'site')",
        (user, analysis),
    )


def source(db: psycopg.Connection[Any], user: uuid.UUID, kind: str) -> uuid.UUID:
    row = db.execute(
        "INSERT INTO ingest_source (user_id, kind) VALUES (%s, %s::ingest_kind) RETURNING id",
        (user, kind),
    ).fetchone()
    assert row is not None
    found: uuid.UUID = row[0]
    return found


def match(
    db: psycopg.Connection[Any], user: uuid.UUID, status: str = "ready", reason: str = "own"
) -> uuid.UUID:
    row = db.execute(
        "INSERT INTO match (mode, status) VALUES ('premier', %s::match_status) RETURNING id",
        (status,),
    ).fetchone()
    assert row is not None
    db.execute(
        "INSERT INTO workspace_match (workspace_id, match_id, reason) "
        "SELECT id, %s, %s::access_reason FROM workspace WHERE created_by = %s",
        (row[0], reason, user),
    )
    found: uuid.UUID = row[0]
    return found


def report(db: psycopg.Connection[Any], steam_id: int) -> None:
    db.execute(
        "INSERT INTO player (steam_id, last_name) VALUES (%s, '') ON CONFLICT DO NOTHING",
        (steam_id,),
    )
    db.execute(
        "INSERT INTO play_session (steam_id, started_at, ended_at, matches, rounds, "
        "reference_from, reference_to, reference_matches, reference_rounds, enough, params) "
        "VALUES (%s, now(), now(), 1, 20, current_date, current_date, 0, 0, false, '{}')",
        (steam_id,),
    )


def test_the_way_to_an_account_is_counted_as_totals(
    db: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    add_user(db, DEMO)
    db.execute("DELETE FROM auth_session")

    def sign_in(client: TestClient, steam_id: int) -> None:
        client.cookies.clear()
        state = client.get("/auth/steam").cookies["untraded_signin"]
        monkeypatch.setattr(steam, "verify", lambda *_: steam_id)
        client.get("/auth/steam/callback", params={"state": state})

    with app(signup_open=True, max_users=1) as client:
        for _ in range(3):
            assert client.post("/signup/landing").status_code == 204
        assert client.get("/auth/demo").status_code == 303
        client.get("/auth/demo")  # already in the demo: not a second opening
        sign_in(client, FIRST)  # a new account
        sign_in(client, FIRST)  # the same, back
        sign_in(client, FIRST + 1)  # the beta is full: no account
        assert totals(db) == {"landing": 3, "demo": 1, "steam": 3, "back_new": 2, "back_known": 1}
        client.post("/auth/invitation-request")

        as_admin(db, client)
        body = client.get("/admin/funnel?days=7").json()
    assert steps(body) == {
        "landing": (3, None, None),
        "demo": (1, 1, 3),
        "steam": (3, 3, 3),
        "back": (3, 3, 3),
        "account": (1, None, None),  # the first day is only counted in part
        "consent": (0, 0, 1),
        "source": (0, 0, 0),
        "match": (0, 0, 0),
        "report": (0, 0, 0),
    }
    assert (body["known"], body["requests"], body["full_days"]) == (1, 1, 0)
    assert (body["counting"], body["counted_since"]) == (True, TODAY.isoformat())


def test_a_total_holds_nothing_of_the_visit(db: psycopg.Connection[Any]) -> None:
    columns = db.execute(
        "SELECT column_name::text, data_type::text FROM information_schema.columns "
        "WHERE table_name = 'signup_count' ORDER BY ordinal_position"
    ).fetchall()
    assert columns == [("day", "date"), ("step", "text"), ("total", "integer")]
    keys = db.execute(
        "SELECT count(*) FROM pg_constraint WHERE conrelid = 'signup_count'::regclass "
        "AND contype = 'f'"
    ).fetchone()
    assert keys == (0,)


def test_the_api_role_adds_one_at_a_time_and_nothing_else(db: psycopg.Connection[Any]) -> None:
    denied = (
        "SELECT * FROM signup_count",
        "INSERT INTO signup_count VALUES (current_date, 'landing', 5000)",
        "UPDATE signup_count SET total = 1",
        "DELETE FROM signup_count",
        "TRUNCATE signup_count",
    )
    with db.transaction():
        db.execute("SET LOCAL ROLE untraded_api")
        db.execute("SELECT count_signup_step('landing')")
        for sql in denied:
            with pytest.raises(errors.InsufficientPrivilege), db.transaction():
                db.execute(sql)
        for step in ("landings", "back_new' --", ""):
            with pytest.raises(errors.CheckViolation), db.transaction():
                db.execute("SELECT count_signup_step(%s)", (step,))
    assert totals(db) == {"landing": 1}
    public = db.execute(
        "SELECT has_function_privilege('public', 'count_signup_step(text, bytea)', 'EXECUTE')"
    ).fetchone()
    assert public == (False,)


def test_a_total_stops_at_the_limit_and_the_page_says_so(db: psycopg.Connection[Any]) -> None:
    db.execute(
        "INSERT INTO signup_count VALUES (%s, 'landing', %s), (%s, 'steam', 4)",
        (TODAY, DAILY_LIMIT - 1, TODAY),
    )
    for _ in range(3):
        db.execute("SELECT count_signup_step('landing')")
    assert totals(db) == {"landing": DAILY_LIMIT, "steam": 4}
    with pytest.raises(errors.CheckViolation):
        db.execute("UPDATE signup_count SET total = total + 1 WHERE step = 'landing'")
    with app() as client:
        as_admin(db, client)
        assert client.get("/admin/funnel").json()["full_days"] == 1


def test_visits_at_the_same_time_are_all_counted(db: psycopg.Connection[Any]) -> None:
    def visit(_: int) -> None:
        with psycopg.connect(URL, autocommit=True) as conn:
            for _ in range(20):
                conn.execute("SELECT count_signup_step('landing')")

    with ThreadPoolExecutor(8) as pool:
        list(pool.map(visit, range(8)))
    assert totals(db) == {"landing": 160}


def test_a_flood_stops_at_the_rate_and_is_answered_the_same(db: psycopg.Connection[Any]) -> None:
    with app() as client:
        codes = {client.post("/signup/landing").status_code for _ in range(90)}
    assert codes == {204}
    assert 60 <= totals(db)["landing"] < 90


def test_a_locked_total_gives_up_without_a_word(
    db: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("untraded_api.signup_steps.DATABASE_SECONDS", 0.3)
    db.execute("SELECT count_signup_step('landing')")
    with app() as client, psycopg.connect(URL) as other:
        other.execute("SELECT 1 FROM signup_count FOR UPDATE")
        assert client.post("/signup/landing").status_code == 204
        other.rollback()
    assert totals(db) == {"landing": 1}


def test_each_step_counts_those_who_took_the_ones_before(db: psycopg.Connection[Any]) -> None:
    made = [account(db, FIRST + n, days=2, seen=0) for n in range(9)]
    # 0 stops at the account. 1 agreed then withdrew: no further than the account today.
    for user in made[1:]:
        consent(db, user)
    consent(db, made[1], analysis=False)
    source(db, made[2], "valve_bot")
    db.execute(
        "INSERT INTO extension_token (user_id, token_hash) VALUES (%s, %s)",
        (made[3], token_hash("utx_3")),
    )
    # A demo sent, refused for what it is: they did send one.
    upload = source(db, made[4], "upload")
    refused = match(db, made[4], "failed")
    db.execute(
        "INSERT INTO match_source (match_id, kind, external_id, source_id, rejected) "
        "VALUES (%s, 'upload', 'x', %s, 'corrupt')",
        (refused, upload),
    )
    source(db, made[5], "upload")  # the upload page refused every file: nothing sent
    source(db, made[6], "valve_bot")
    match(db, made[6])
    match(db, made[7])  # someone else's import counts for them
    report(db, FIRST + 7)
    match(db, made[8], reason="shared")  # not theirs
    report(db, FIRST)  # no consent: not further than the account
    # Not in the page: made before the period, erased, invented.
    account(db, FIRST + 20, days=40)
    account(db, FIRST + 21, days=2)
    db.execute("UPDATE app_user SET deleted_at = now() WHERE steam_id = %s", (FIRST + 21,))
    account(db, DEMO, days=2)
    with app() as client:
        as_admin(db, client)
        found = steps(client.get("/admin/funnel?days=7").json())
        wider = steps(client.get("/admin/funnel?days=90").json())
    assert found["account"] == (9, None, None)  # nothing counted yet: no share of the visits
    assert found["consent"] == (7, 7, 9)
    assert found["source"] == (5, 5, 7)
    assert found["match"] == (2, 2, 5)
    assert found["report"] == (1, 1, 2)
    assert wider["account"][0] == 10


def test_accounts_of_a_day_without_counting_are_not_compared_with_visits(
    db: psycopg.Connection[Any],
) -> None:
    db.execute(
        "INSERT INTO signup_count VALUES (%(d)s, 'back_new', 4), (%(d)s, 'back_known', 3), "
        "(%(old)s, 'landing', 50), (%(old)s, 'back_new', 9)",
        {"d": TODAY, "old": TODAY - dt.timedelta(days=3)},
    )
    account(db, FIRST, days=0, seen=0)
    account(db, FIRST + 1, days=10)  # before the counting
    account(db, FIRST + 3, days=3)  # its first day, counted in part
    account(db, FIRST + 2, days=1)  # while it was turned off
    with app() as client:
        as_admin(db, client)
        body = client.get("/admin/funnel?days=30").json()
        assert steps(body)["account"] == (4, 1, 4)
        assert body["counted_since"] == (TODAY - dt.timedelta(days=3)).isoformat()


def test_who_came_back_is_told_of_accounts_old_enough_only(db: psycopg.Connection[Any]) -> None:
    account(db, FIRST, days=3, seen=2)  # too young, though back already
    account(db, FIRST + 1, days=10, seen=0.5)  # the same day: not a return
    account(db, FIRST + 2, days=10, seen=3)
    account(db, FIRST + 3, days=20, seen=12)  # back, their first time unknown
    account(db, FIRST + 4, days=20)  # signed out since: nothing to tell
    late = account(db, FIRST + 5, days=20, seen=15)  # a second sign-in on day 4
    db.execute(
        "INSERT INTO auth_session (token_hash, user_id, created_at, last_seen_at, expires_at) "
        "SELECT %s, id, created_at + interval '4 days', now(), now() + interval '1 day' "
        "FROM app_user WHERE id = %s",
        (token_hash("second"), late),
    )
    account(db, FIRST + 6, days=50, seen=49)  # older than a session: left out
    account(db, DEMO, days=10, seen=3)
    with app() as client:
        as_admin(db, client)
        week = client.get("/admin/funnel?days=7").json()["returned"]
        month = client.get("/admin/funnel?days=30").json()["returned"]
        quarter = client.get("/admin/funnel?days=90").json()["returned"]
    assert week == {
        "since": (TODAY - dt.timedelta(days=14)).isoformat(),
        "until": (TODAY - dt.timedelta(days=8)).isoformat(),
        "accounts": 2,
        "seen_again": 1,
        "first_week": 1,
    }
    assert month["since"] == (TODAY - dt.timedelta(days=29)).isoformat()
    assert (month["accounts"], month["seen_again"], month["first_week"]) == (5, 3, 2)
    assert quarter == month
    with app(session_ttl=dt.timedelta(days=7)) as client:
        client.cookies.set(COOKIE, f"token-{ADMIN}")
        assert client.get("/admin/funnel").json()["returned"] is None


def test_an_erased_account_leaves_every_number_at_once(db: psycopg.Connection[Any]) -> None:
    user = account(db, FIRST, days=10, seen=3)
    consent(db, user)
    source(db, user, "valve_bot")
    match(db, user)
    report(db, FIRST)
    db.execute("SELECT count_signup_step('landing')")
    with app() as client:
        as_admin(db, client)
        before = client.get("/admin/funnel").json()
        assert [s["count"] for s in before["steps"]][4:] == [1, 1, 1, 1, 1]
        assert before["returned"]["seen_again"] == 1
        db.execute("SELECT request_erasure(%s)", (FIRST,))
        after = client.get("/admin/funnel").json()
    assert [s["count"] for s in after["steps"]] == [1, 0, 0, 0, 0, 0, 0, 0, 0]
    assert after["returned"]["accounts"] == 0


def test_turned_off_nothing_is_written_and_the_page_still_answers(
    db: psycopg.Connection[Any],
) -> None:
    account(db, FIRST, days=2)
    with app(signup_counts=False) as client:
        client.post("/signup/landing")
        client.get("/auth/steam")
        assert db.execute("SELECT count(*) FROM signup_count").fetchone() == (0,)
        as_admin(db, client)
        body = client.get("/admin/funnel").json()
        # Counted long ago: no zeros for a period when nothing was.
        long_ago = TODAY - dt.timedelta(days=40)
        db.execute("INSERT INTO signup_count VALUES (%s, 'landing', 9)", (long_ago,))
        month = client.get("/admin/funnel?days=30").json()
        quarter = client.get("/admin/funnel?days=90").json()
    assert steps(month)["landing"] == (None, None, None)
    assert month["counted_since"] == long_ago.isoformat()
    assert steps(quarter)["landing"] == (9, None, None)
    assert body["counting"] is False
    assert body["counted_since"] is None
    assert steps(body)["landing"] == (None, None, None)
    assert steps(body)["account"] == (1, None, None)


def test_only_an_admin_reads_it_and_only_three_periods(db: psycopg.Connection[Any]) -> None:
    with app() as client:
        assert client.get("/admin/funnel").status_code == 401
        client.cookies.set(COOKIE, add_user(db, FIRST))
        assert client.get("/admin/funnel").status_code == 403
        as_admin(db, client)
        assert client.get("/admin/funnel?days=365").status_code == 422
        answer = client.get("/admin/funnel?days=90")
        assert answer.status_code == 200
        text = answer.text
    assert str(FIRST) not in text
    assert "7656119" not in text
