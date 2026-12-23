# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A team's report in its Discord channel: what is published, when, and what Discord's answers
do, against PostgreSQL for the jobs. No test calls Discord: the transport is replaced. The
`premier-half` fixture has players 1 to 5 on side A and 6 to 10 on side B."""

from __future__ import annotations

import dataclasses
import datetime as dt
import json
import uuid
from pathlib import Path
from typing import Any

import polars as pl
import psycopg
import pytest
from test_team_access import _match, _team, _user

from untraded_store import discord
from untraded_store.discord import Reply, Webhook
from untraded_worker import team_discord
from untraded_worker.analysis import Analysis
from untraded_worker.erase import erase_player
from untraded_worker.jobs import handlers
from untraded_worker.load import refresh_access
from untraded_worker.queue import Job
from untraded_worker.store import LocalStore
from untraded_worker.team_discord import PostJob, RemoveJob, after_failure

KEY = bytes(range(32))
HOOK = Webhook("123456789012345678", "aB3_-" * 13 + "xyz")
SITE = "https://untraded.example"
OK = Reply(200, b'{"id": "42"}')


class Fake:
    """A transport that records the requests and answers from a list (the last one repeats)."""

    def __init__(self, *replies: Reply) -> None:
        self.replies = list(replies) or [OK]
        self.calls: list[tuple[str, str, bytes | None]] = []

    def __call__(self, method: str, path: str, body: bytes | None) -> Reply:
        self.calls.append((method, path, body))
        return self.replies.pop(0) if len(self.replies) > 1 else self.replies[0]

    def posted(self) -> list[dict[str, Any]]:
        return [json.loads(body) for method, _, body in self.calls if method == "POST" and body]


# ===========================================================================================
# Without a database
# ===========================================================================================


def test_a_failed_send_is_tried_again_later_then_given_up() -> None:
    down = discord.UnreachableError("HTTP 500")
    first = after_failure({"workspace_id": "w"}, down)
    assert first.delay == dt.timedelta(seconds=30)
    assert first.payload == {"workspace_id": "w", "try": 1, "waits": 0}
    fourth = after_failure({"workspace_id": "w", "try": 3}, down)
    assert fourth.delay == dt.timedelta(minutes=4)
    assert after_failure({"workspace_id": "w", "try": 4}, down).delay is None


def test_a_429_waits_as_long_as_discord_asks_without_counting_as_a_failure() -> None:
    limited = discord.RateLimitedError(12.0)
    retry = after_failure({"workspace_id": "w", "try": 2}, limited)
    assert retry.delay == dt.timedelta(seconds=12)
    assert retry.payload == {"workspace_id": "w", "try": 2, "waits": 1}
    assert after_failure({"workspace_id": "w"}, discord.RateLimitedError(1e9)).delay == (
        dt.timedelta(hours=1)
    )
    # Ten waits in a row count as a failure: Discord cannot hold a job for ever.
    worn = after_failure({"workspace_id": "w", "try": 4, "waits": 10}, limited)
    assert worn.delay is None


def test_the_sites_address_and_the_key_come_from_the_environment(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for variable in ("UNTRADED_SITE_URL", "UNTRADED_SECRET_KEY"):
        monkeypatch.delenv(variable, raising=False)
    assert team_discord.site_url() is None
    assert team_discord.key_from_env() is None
    monkeypatch.setenv("UNTRADED_SITE_URL", "https://untraded.example/ ")
    assert team_discord.site_url() == "https://untraded.example"
    monkeypatch.setenv("UNTRADED_SITE_URL", "javascript:alert(1)")
    assert team_discord.site_url() is None
    monkeypatch.setenv("UNTRADED_SECRET_KEY", "not a key")
    assert team_discord.key_from_env() is None
    monkeypatch.setenv("UNTRADED_SECRET_KEY", "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=")
    assert team_discord.key_from_env() == KEY


def test_a_worker_without_the_key_leaves_the_discord_jobs_to_one_that_has_it(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.delenv("UNTRADED_SECRET_KEY", raising=False)
    without = handlers(LocalStore(tmp_path), tmp_path)
    assert "discord_post" not in without
    assert "discord_remove" not in without
    assert "parse" in without
    monkeypatch.setenv("UNTRADED_SECRET_KEY", "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=")
    found = handlers(LocalStore(tmp_path), tmp_path)
    assert isinstance(found["discord_post"], PostJob)
    assert isinstance(found["discord_remove"], RemoveJob)
    assert (found["discord_post"].key, found["discord_remove"].key) == (KEY, KEY)


# ===========================================================================================
# With PostgreSQL
# ===========================================================================================


@pytest.fixture
def db(conn: psycopg.Connection[Any]) -> psycopg.Connection[Any]:
    conn.execute(
        "TRUNCATE match, player, app_user, workspace, metric_definition, metric_current, "
        "invitation, team_discord_removal CASCADE"
    )
    return conn


def link(
    db: psycopg.Connection[Any],
    team: uuid.UUID,
    *,
    mode: str = "match",
    locale: str = "en",
    key: bytes = KEY,
    by: uuid.UUID | None = None,
) -> None:
    """The team linked an hour ago, as `link_team_discord` leaves it."""
    db.execute(
        "INSERT INTO team_discord (workspace_id, webhook_sealed, webhook_id, mode, locale, "
        "linked_by, linked_at) VALUES (%s, %s, %s, %s, %s, %s, now() - interval '1 hour')",
        (team, discord.seal(key, HOOK, team), HOOK.id, mode, locale, by),
    )


def team_match(
    db: psycopg.Connection[Any], analysis: Analysis, *, played: str = "10 minutes"
) -> uuid.UUID:
    """A match of the fixture, played `played` ago and just analysed, seen by the teams it is
    for."""
    # Its own id: a demo is one match (`match.sha256`).
    tables = dict(analysis.tables)
    tables["match"] = tables["match"].with_columns(pl.lit(uuid.uuid4().hex * 2).alias("match_id"))
    match_id = _match(db, dataclasses.replace(analysis, tables=tables))
    db.execute(
        "UPDATE match SET played_at = now() - %s::interval, parsed_at = now(), map = 'de_mirage', "
        "score_a = 3, score_b = 2 WHERE id = %s",
        (played, match_id),
    )
    refresh_access(db, match_id)
    return match_id


def players(db: psycopg.Connection[Any], *steam_ids: int) -> None:
    """Registered players known as players, as once a match of theirs was analysed (a roster
    row needs it)."""
    for steam_id in steam_ids:
        _user(db, steam_id)
        db.execute(
            "INSERT INTO player (steam_id, last_name) VALUES (%s, 'p') ON CONFLICT DO NOTHING",
            (steam_id,),
        )


def setup(db: psycopg.Connection[Any], **settings: Any) -> uuid.UUID:
    players(db, 1, 2, 3)
    team = _team(db, 1, [1, 2, 3])
    link(db, team, **settings)
    return team


def run(
    db: psycopg.Connection[Any], job: PostJob | RemoveJob, kind: str, payload: dict[str, Any]
) -> None:
    with db.transaction():
        job(db, Job(id=0, kind=kind, payload=payload, attempts=1, max_attempts=3))


def post(db: psycopg.Connection[Any], team: uuid.UUID, fake: Fake, **payload: Any) -> None:
    run(db, PostJob(KEY, SITE, fake), "discord_post", {"workspace_id": str(team), **payload})


def jobs(db: psycopg.Connection[Any], kind: str) -> list[tuple[dict[str, Any], bool]]:
    """The queued jobs of `kind`: their payload, and whether they wait for later."""
    return db.execute(
        "SELECT payload, run_at > now() + interval '1 second' FROM job "
        "WHERE kind = %s AND status = 'queued' ORDER BY id",
        (kind,),
    ).fetchall()


def state(db: psycopg.Connection[Any], team: uuid.UUID) -> tuple[Any, ...]:
    row = db.execute(
        "SELECT last_error, last_posted_at IS NOT NULL FROM team_discord WHERE workspace_id = %s",
        (team,),
    ).fetchone()
    assert row is not None
    return tuple(row)


def messages(db: psycopg.Connection[Any]) -> list[tuple[str, list[uuid.UUID]]]:
    return db.execute(
        "SELECT message_id, match_ids FROM team_discord_message ORDER BY id"
    ).fetchall()


@pytest.mark.db
def test_a_team_match_is_reported_once_without_a_name(
    db: psycopg.Connection[Any], analysis: Analysis
) -> None:
    team = setup(db)
    match_id = team_match(db, analysis)
    assert team_discord.queue_posts(db, match_id) == 1
    assert jobs(db, "discord_post") == [({"workspace_id": str(team)}, False)]

    fake = Fake()
    post(db, team, fake)
    ((method, path, _),) = fake.calls
    assert (method, path) == ("POST", f"{HOOK.path}?wait=true")
    (payload,) = fake.posted()
    assert payload["allowed_mentions"] == {"parse": []}
    (embed,) = payload["embeds"]
    assert embed["title"] == "Win 3\u20132 \u00b7 Mirage"
    assert embed["url"] == f"{SITE}/teams/team/matches/{match_id}"
    assert embed["color"] == 0xD9B44A
    names = [
        row[0]
        for row in db.execute("SELECT name FROM match_player WHERE match_id = %s", (match_id,))
    ]
    assert len(names) == 10
    text = json.dumps(payload, ensure_ascii=False)
    assert not [name for name in names if name and name in text]
    assert messages(db) == [("42", [match_id])]
    assert state(db, team) == (None, True)

    # A second job, or the match analysed again, publishes nothing more.
    post(db, team, fake)
    assert team_discord.queue_posts(db, match_id) == 0
    assert len(fake.calls) == 1


@pytest.mark.db
def test_nothing_is_caught_up(db: psycopg.Connection[Any], analysis: Analysis) -> None:
    team = setup(db)
    before_link = team_match(db, analysis, played="2 hours")
    old = team_match(db, analysis, played="2 days")
    db.execute(
        "UPDATE team_discord SET linked_at = now() - interval '3 days' WHERE workspace_id = %s",
        (team,),
    )
    # Played after the link, but more than 24 hours ago: an import of old matches.
    assert team_discord.queue_posts(db, old) == 0
    db.execute(
        "UPDATE team_discord SET linked_at = now() - interval '1 hour' WHERE workspace_id = %s",
        (team,),
    )
    assert team_discord.queue_posts(db, before_link) == 0
    fake = Fake()
    post(db, team, fake)
    assert fake.calls == []
    assert messages(db) == []


@pytest.mark.db
def test_a_match_the_team_only_shares_or_does_not_see_is_not_reported(
    db: psycopg.Connection[Any], analysis: Analysis
) -> None:
    players(db, 1, 2, 6)
    team = _team(db, 1, [1, 2, 6])  # 2 on one side, 1 on the other: they only met
    link(db, team)
    db.execute(
        "INSERT INTO workspace_player (workspace_id, steam_id, share_solo) VALUES (%s, 2, true)",
        (team,),
    )
    match_id = team_match(db, analysis)
    assert team_discord.queue_posts(db, match_id) == 0
    fake = Fake()
    post(db, team, fake)
    assert fake.calls == []


@pytest.mark.db
def test_an_evening_is_one_message_once_the_team_stopped_playing(
    db: psycopg.Connection[Any], analysis: Analysis
) -> None:
    team = setup(db, mode="evening", locale="fr")
    first = team_match(db, analysis, played="50 minutes")
    assert team_discord.queue_posts(db, first) == 1
    assert jobs(db, "discord_post") == [({"workspace_id": str(team)}, True)]  # in 90 minutes
    second = team_match(db, analysis, played="5 minutes")

    fake = Fake()
    post(db, team, fake)
    assert fake.calls == []  # the second match was just analysed: its own job will publish
    assert len(jobs(db, "discord_post")) == 1  # a job of the team already waits: no other
    # Without one (the match was analysed while the webhook was marked gone), this job comes
    # back when the evening is over, once.
    db.execute("TRUNCATE job")
    post(db, team, fake)
    post(db, team, fake)
    assert jobs(db, "discord_post") == [({"workspace_id": str(team)}, True)]
    assert fake.calls == []

    db.execute("UPDATE match SET parsed_at = now() - interval '91 minutes'")
    post(db, team, fake)
    (payload,) = fake.posted()
    assert payload["embeds"][0]["title"].startswith("2 matchs ce soir")
    assert messages(db) == [("42", [first, second])]
    post(db, team, fake)
    assert len(fake.calls) == 1


@pytest.mark.db
def test_a_webhook_that_is_gone_stops_the_reports(
    db: psycopg.Connection[Any], analysis: Analysis
) -> None:
    team = setup(db)
    match_id = team_match(db, analysis)
    fake = Fake(Reply(404, b'{"code": 10015}'))
    post(db, team, fake)
    assert state(db, team) == ("webhook_gone", False)
    assert messages(db) == []
    assert jobs(db, "discord_post") == []
    # Nothing more is queued or sent until a member gives a new address.
    assert team_discord.queue_posts(db, match_id) == 0
    post(db, team, fake)
    assert len(fake.calls) == 1


@pytest.mark.db
def test_a_failed_send_queues_another_try_then_marks_the_link(
    db: psycopg.Connection[Any], analysis: Analysis
) -> None:
    team = setup(db)
    match_id = team_match(db, analysis)
    fake = Fake(Reply(503, b""))
    post(db, team, fake)
    assert state(db, team) == (None, False)
    assert jobs(db, "discord_post") == [({"workspace_id": str(team), "try": 1, "waits": 0}, True)]
    db.execute("TRUNCATE job")

    limited = Fake(Reply(429, b'{"retry_after": 30}'))
    post(db, team, limited, **{"try": 1})
    assert jobs(db, "discord_post") == [({"workspace_id": str(team), "try": 1, "waits": 1}, True)]
    db.execute("TRUNCATE job")

    post(db, team, fake, **{"try": 4})
    assert state(db, team) == ("discord_unreachable", False)
    assert jobs(db, "discord_post") == []
    # The next try that works publishes the match and clears the error.
    post(db, team, Fake())
    assert state(db, team) == (None, True)
    assert messages(db) == [("42", [match_id])]


@pytest.mark.db
def test_an_address_sealed_with_another_key_is_asked_again(
    db: psycopg.Connection[Any], analysis: Analysis
) -> None:
    team = setup(db, key=bytes(32))
    team_match(db, analysis)
    fake = Fake()
    post(db, team, fake)
    assert fake.calls == []
    assert state(db, team) == ("webhook_gone", False)


@pytest.mark.db
def test_an_address_that_cannot_be_opened_stops_only_its_own_team(
    db: psycopg.Connection[Any], analysis: Analysis
) -> None:
    team = setup(db, key=bytes(32))
    other = _team(db, 1, [1, 2, 3], slug="other")
    link(db, other)
    match_id = team_match(db, analysis)
    assert team_discord.queue_posts(db, match_id) == 2
    fake = Fake()
    post(db, team, fake)
    post(db, other, fake)
    assert len(fake.posted()) == 1
    assert state(db, team) == ("webhook_gone", False)
    assert state(db, other) == (None, True)


def unlink(db: psycopg.Connection[Any], team: uuid.UUID) -> None:
    """As `unlink_team_discord` does once the caller is checked."""
    db.execute("SELECT team_discord_detach(%s)", (team,))


@pytest.mark.db
def test_removing_the_link_deletes_its_messages_in_discord(
    db: psycopg.Connection[Any], analysis: Analysis
) -> None:
    team = setup(db)
    team_match(db, analysis)
    post(db, team, Fake())
    db.execute(
        "INSERT INTO team_discord_message (workspace_id, webhook_id, message_id) VALUES "
        "(%s, %s, '43'), (%s, '999999999999999999', '44')",
        (team, HOOK.id, team),
    )
    unlink(db, team)
    assert db.execute("SELECT count(*) FROM team_discord").fetchone() == (0,)
    assert messages(db) == []
    removal = db.execute("SELECT id, message_ids FROM team_discord_removal").fetchone()
    assert removal is not None
    # Another webhook's message cannot be deleted by this one: it is left out.
    assert removal[1] == ["42", "43"]
    assert jobs(db, "discord_remove") == [({"removal_id": removal[0]}, False)]

    fake = Fake(Reply(204, b""), Reply(404, b'{"code": 10008}'))
    run(db, RemoveJob(KEY, fake), "discord_remove", {"removal_id": removal[0]})
    assert [(method, path) for method, path, _ in fake.calls] == [
        ("DELETE", f"{HOOK.path}/messages/42"),
        ("DELETE", f"{HOOK.path}/messages/43"),
    ]
    assert db.execute("SELECT count(*) FROM team_discord_removal").fetchone() == (0,)
    # Run again (a job queued twice): nothing to do.
    run(db, RemoveJob(KEY, fake), "discord_remove", {"removal_id": removal[0]})
    assert len(fake.calls) == 2


@pytest.mark.db
def test_a_removal_goes_on_after_a_429_and_ends_when_the_webhook_is_gone(
    db: psycopg.Connection[Any],
) -> None:
    team = uuid.uuid4()  # the team itself may be gone
    row = db.execute(
        "INSERT INTO team_discord_removal (workspace_id, webhook_sealed, message_ids) "
        "VALUES (%s, %s, '{1,2,3}') RETURNING id",
        (team, discord.seal(KEY, HOOK, team)),
    ).fetchone()
    assert row is not None
    removal = {"removal_id": row[0]}
    db.execute("TRUNCATE job")
    fake = Fake(Reply(204, b""), Reply(429, b'{"retry_after": 5}'))
    run(db, RemoveJob(KEY, fake), "discord_remove", removal)
    assert db.execute("SELECT message_ids FROM team_discord_removal").fetchone() == (["2", "3"],)
    assert jobs(db, "discord_remove") == [({**removal, "waits": 1}, True)]

    gone = Fake(Reply(404, b'{"code": 10015}'))
    run(db, RemoveJob(KEY, gone), "discord_remove", removal)
    assert len(gone.calls) == 1
    assert db.execute("SELECT count(*) FROM team_discord_removal").fetchone() == (0,)


@pytest.mark.db
def test_a_removal_sealed_with_another_key_is_given_up(db: psycopg.Connection[Any]) -> None:
    team = uuid.uuid4()
    row = db.execute(
        "INSERT INTO team_discord_removal (workspace_id, webhook_sealed, message_ids) "
        "VALUES (%s, %s, '{1}') RETURNING id",
        (team, discord.seal(bytes(32), HOOK, team)),
    ).fetchone()
    assert row is not None
    fake = Fake()
    run(db, RemoveJob(KEY, fake), "discord_remove", {"removal_id": row[0]})
    assert fake.calls == []
    assert db.execute("SELECT count(*) FROM team_discord_removal").fetchone() == (0,)


@pytest.mark.db
def test_a_removal_survives_a_refusal_that_is_not_discords(db: psycopg.Connection[Any]) -> None:
    team = uuid.uuid4()
    row = db.execute(
        "INSERT INTO team_discord_removal (workspace_id, webhook_sealed, message_ids) "
        "VALUES (%s, %s, '{1,2,3}') RETURNING id",
        (team, discord.seal(KEY, HOOK, team)),
    ).fetchone()
    assert row is not None
    removal = {"removal_id": row[0]}
    db.execute("TRUNCATE job")
    # A blocked address answers 403 with a page: the webhook is not gone, the messages stay due.
    blocked = Fake(Reply(403, b"<html>Access denied</html>"))
    run(db, RemoveJob(KEY, blocked), "discord_remove", removal)
    assert db.execute("SELECT message_ids FROM team_discord_removal").fetchone() == (
        ["1", "2", "3"],
    )
    assert jobs(db, "discord_remove") == [({**removal, "try": 1, "waits": 0}, True)]
    # A message Discord refuses to delete for good is left; the others still go.
    fake = Fake(Reply(403, b'{"code": 50013}'), Reply(204, b""))
    run(db, RemoveJob(KEY, fake), "discord_remove", removal)
    assert len(fake.calls) == 3
    assert db.execute("SELECT count(*) FROM team_discord_removal").fetchone() == (0,)


@pytest.mark.db
def test_a_webhook_discord_refuses_for_good_stops_the_reports_without_a_retry(
    db: psycopg.Connection[Any], analysis: Analysis
) -> None:
    team = setup(db)
    match_id = team_match(db, analysis)
    forum = Reply(400, b'{"message": "thread_name or thread_id", "code": 220001}')
    fake = Fake(forum)
    post(db, team, fake)
    assert state(db, team) == ("webhook_unusable", False)
    assert jobs(db, "discord_post") == []
    assert messages(db) == []
    assert team_discord.queue_posts(db, match_id) == 0
    post(db, team, fake)
    assert len(fake.calls) == 1
    # A test message that passes clears the error (`team_discord_tested`): the match is due.
    db.execute("UPDATE team_discord SET last_error = NULL, last_error_at = NULL")
    post(db, team, Fake())
    assert messages(db) == [("42", [match_id])]


@pytest.mark.db
def test_a_blocked_address_does_not_mark_the_webhook_gone(
    db: psycopg.Connection[Any], analysis: Analysis
) -> None:
    team = setup(db)
    team_match(db, analysis)
    post(db, team, Fake(Reply(403, b"<html>Access denied</html>")))
    assert state(db, team) == (None, False)
    assert jobs(db, "discord_post") == [({"workspace_id": str(team), "try": 1, "waits": 0}, True)]


@pytest.mark.db
def test_deleting_the_team_removes_its_link_and_queues_its_messages(
    db: psycopg.Connection[Any], analysis: Analysis
) -> None:
    team = setup(db)
    team_match(db, analysis)
    post(db, team, Fake())
    db.execute("TRUNCATE job")
    db.execute("SELECT admin_delete_team(%s)", (team,))
    assert db.execute("SELECT count(*) FROM team_discord").fetchone() == (0,)
    assert db.execute("SELECT workspace_id, message_ids FROM team_discord_removal").fetchall() == [
        (team, ["42"])
    ]
    assert len(jobs(db, "discord_remove")) == 1


@pytest.mark.db
def test_erasing_who_linked_the_channel_leaves_the_link_without_them(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    players(db, 1, 2, 3)
    team = _team(db, 1, [1, 2, 3])
    linker = db.execute("SELECT id FROM app_user WHERE steam_id = 2").fetchone()
    assert linker is not None
    link(db, team, by=linker[0])
    erase_player(db, LocalStore(tmp_path), 2)
    assert db.execute("SELECT linked_by FROM team_discord").fetchall() == [(None,)]


@pytest.mark.db
def test_a_new_teams_coach_manages_the_link_and_needs_to_read_the_matches(
    db: psycopg.Connection[Any],
) -> None:
    _user(db, 1)
    team = _team(db, 1, [])
    coach = db.execute(
        "SELECT permissions FROM workspace_role WHERE workspace_id = %s AND name = 'coach'",
        (team,),
    ).fetchone()
    assert coach is not None
    assert "discord.manage" in coach[0]
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute(
            "INSERT INTO workspace_role (workspace_id, name, permissions) "
            "VALUES (%s, 'poster', '{discord.manage}')",
            (team,),
        )
