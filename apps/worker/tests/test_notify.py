# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The report that comes to the player: its text, when it is sent, once per session and channel,
and what the push services' and Discord's answers do, against PostgreSQL for the job. No test
calls a push service or Discord: the transports are replaced."""

from __future__ import annotations

import datetime as dt
import json
import uuid
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import psycopg
import pytest
from cryptography.hazmat.primitives.asymmetric import ec

from untraded.advice import RULES
from untraded_store import webpush
from untraded_store.discord import Reply as DiscordReply
from untraded_store.webpush import Reply as PushReply
from untraded_store.webpush import Vapid, b64url
from untraded_worker import notify, sessions
from untraded_worker.erase import erase_player
from untraded_worker.notify import CLOSE_AFTER, NotifyJob, summary
from untraded_worker.queue import Job
from untraded_worker.store import LocalStore

ME = 76561198000000001
DISCORD_ID = "987654321098765432"
SITE = "https://untraded.example"
VAPID = Vapid.generate("mailto:admin@example.org")
WEB = Path(__file__).parents[2] / "web/messages"
SESSION = uuid.UUID("00000000-0000-0000-0000-000000000001")


# ===========================================================================================
# Without a database
# ===========================================================================================


def test_the_summary_names_the_first_priority_in_the_players_language() -> None:
    priorities = ["trade.untraded_deaths", "util.team_flashes"]
    fr = summary("fr", SESSION, 3, priorities)
    assert fr.title == "Session analysée"
    assert fr.body == "Session de 3 matchs analysée : 2 priorités, dont Morts non tradées."
    assert fr.path == f"/sessions/{SESSION}"
    en = summary("en", SESSION, 3, priorities)
    assert en.body == "Session of 3 matches analysed: 2 priorities, including Untraded deaths."


def test_the_summary_of_one_match_one_priority_or_none() -> None:
    assert summary("fr", SESSION, 1, ["clutch.clutches_lost"]).body == (
        "Session d'un match analysée : 1 priorité, Clutchs."
    )
    assert summary("en", SESSION, 1, []).body == "Session of 1 match analysed: nothing stands out."
    # A rule the worker does not know yet is not named; an unknown language is English.
    assert summary("fr", SESSION, 2, ["new.rule", "x"]).body == (
        "Session de 2 matchs analysée : 2 priorités."
    )
    assert summary("de", SESSION, 2, []).title == "Session analysed"


def test_every_rule_has_the_title_the_site_shows() -> None:
    for locale in ("fr", "en"):
        site = json.loads((WEB / f"{locale}.json").read_text(encoding="utf-8"))["advice"]["rules"]
        labels = {
            f"{family}.{rule}": texts["label"]
            for family, rules in site.items()
            for rule, texts in rules.items()
        }
        assert notify.LABELS[locale] == labels
        assert set(RULES) <= set(notify.LABELS[locale])


def test_the_messages_carry_the_summary_and_the_link() -> None:
    found = summary("en", SESSION, 2, ["trade.untraded_deaths"])
    push = notify.push_message(found, SESSION)
    assert push["url"] == f"/sessions/{SESSION}"  # relative: the app opens it on its own site
    assert push["title"] == "Session analysed"
    embed = notify.discord_message(found, SITE)["embeds"][0]
    assert embed["url"] == f"{SITE}/sessions/{SESSION}"
    assert f"({SITE}/sessions/{SESSION})" in embed["description"]
    assert "url" not in notify.discord_message(found, None)["embeds"][0]


# ===========================================================================================
# Against PostgreSQL
# ===========================================================================================


class FakePush:
    def __init__(self, *replies: PushReply) -> None:
        self.replies = list(replies) or [PushReply(201)]
        self.calls: list[tuple[str, str]] = []

    def __call__(self, host: str, path: str, headers: Mapping[str, str], body: bytes) -> PushReply:
        self.calls.append((host, path))
        return self.replies.pop(0) if len(self.replies) > 1 else self.replies[0]


class FakeDiscord:
    def __init__(self, *replies: DiscordReply) -> None:
        self.replies = list(replies) or [
            DiscordReply(200, b'{"id": "111111111111111111"}'),
            DiscordReply(200, b'{"id": "2"}'),
        ]
        self.calls: list[tuple[str, str, bytes | None]] = []

    def __call__(
        self, method: str, path: str, headers: Mapping[str, str], body: bytes | None
    ) -> DiscordReply:
        self.calls.append((method, path, body))
        return self.replies.pop(0) if len(self.replies) > 1 else self.replies[0]

    def messages(self) -> list[dict[str, Any]]:
        return [json.loads(b or b"") for _, p, b in self.calls if p.endswith("/messages")]


def job_of(push: FakePush | None = None, chat: FakeDiscord | None = None) -> NotifyJob:
    return NotifyJob(
        vapid=VAPID,
        bot_token="bot-token",
        site_url=SITE,
        push_transport=push or FakePush(),
        discord_transport=chat or FakeDiscord(),
    )


@pytest.fixture
def db(conn: Any) -> Any:
    conn.execute(
        "TRUNCATE match, player, app_user, workspace, metric_definition, notification_sent CASCADE"
    )
    return conn


def add_player(db: Any, *, push: bool = True, discord: bool = True, locale: str = "fr") -> Any:
    user = db.execute(
        "INSERT INTO app_user (steam_id, display_name) VALUES (%s, 'me') RETURNING id", (ME,)
    ).fetchone()[0]
    db.execute("INSERT INTO player (steam_id, last_name) VALUES (%s, 'me')", (ME,))
    db.execute(
        "INSERT INTO notification_setting (user_id, push, discord, locale, discord_user_id, "
        "discord_linked_at) VALUES (%s, %s, %s, %s, %s, now())",
        (user, push, discord, locale, DISCORD_ID),
    )
    return user


def add_device(db: Any, user: Any, endpoint: str = "https://fcm.googleapis.com/fcm/send/a") -> Any:
    key = ec.generate_private_key(ec.SECP256R1())
    return db.execute(
        "INSERT INTO push_subscription (user_id, endpoint, p256dh, auth, label) "
        "VALUES (%s, %s, %s, %s, 'Firefox · Windows') RETURNING id",
        (user, endpoint, b64url(webpush._point(key.public_key())), b64url(bytes(16))),
    ).fetchone()[0]


def add_session(
    db: Any, ended_ago: dt.timedelta, matches: int = 2, rules: tuple[str, ...] = ()
) -> tuple[uuid.UUID, list[uuid.UUID]]:
    """A session of `matches` matches that ended `ended_ago`, with `rules` as its priorities."""
    end = db.execute("SELECT now() - %s", (ended_ago,)).fetchone()[0]
    ids = [
        db.execute(
            "INSERT INTO match (mode, status, played_at, ended_at) "
            "VALUES ('premier', 'ready', %s, %s) RETURNING id",
            (end - dt.timedelta(hours=1), end),
        ).fetchone()[0]
        for _ in range(matches)
    ]
    session = db.execute(
        "INSERT INTO play_session (steam_id, started_at, ended_at, matches, rounds, "
        "reference_from, reference_to, reference_matches, reference_rounds, enough, params) "
        "VALUES (%s, %s, %s, %s, 24, current_date - 30, current_date - 1, 0, 0, false, '{}') "
        "RETURNING id",
        (ME, end - dt.timedelta(hours=matches), end, matches),
    ).fetchone()[0]
    for match in ids:
        db.execute("INSERT INTO play_session_match VALUES (%s, %s)", (session, match))
    if rules:
        workspace = db.execute(
            "INSERT INTO workspace (kind, name, slug, created_by) "
            "SELECT 'personal', 'w', 'me', id FROM app_user WHERE steam_id = %s RETURNING id",
            (ME,),
        ).fetchone()[0]
        for priority, rule in enumerate(rules, start=1):
            db.execute(
                "INSERT INTO advice (steam_id, workspace_id, session_from, session_to, rule_id, "
                "rule_version, priority, message_key, evidence, session_id) "
                "VALUES (%s, %s, now(), now(), %s, '1', %s, 'k', '[]', %s)",
                (ME, workspace, rule, priority, session),
            )
    return uuid.UUID(str(session)), [uuid.UUID(str(m)) for m in ids]


def run(db: Any, job: NotifyJob, payload: dict[str, Any] | None = None) -> None:
    with db.transaction():
        job(db, Job(1, "notify_session", {"steam_id": str(ME), **(payload or {})}, 1, 3))


def sent(db: Any) -> list[tuple[str, str]]:
    rows: list[tuple[str, str]] = db.execute(
        "SELECT channel, outcome FROM notification_sent ORDER BY channel"
    ).fetchall()
    return rows


def queued(db: Any) -> list[tuple[Any, ...]]:
    rows: list[tuple[Any, ...]] = db.execute(
        "SELECT payload, run_at - now() FROM job WHERE kind = 'notify_session' "
        "AND status = 'queued' ORDER BY id"
    ).fetchall()
    return rows


@pytest.mark.db
def test_a_finished_session_is_reported_once_on_each_channel(db: Any) -> None:
    user = add_player(db)
    add_device(db, user)
    add_session(db, CLOSE_AFTER + dt.timedelta(minutes=1), 3, ("trade.untraded_deaths", "x.y"))
    push, chat = FakePush(), FakeDiscord()
    run(db, job_of(push, chat))
    assert sent(db) == [("discord", "sent"), ("push", "sent")]
    assert push.calls == [("fcm.googleapis.com", "/fcm/send/a")]
    [message] = chat.messages()
    assert message["embeds"][0]["description"].startswith(
        "Session de 3 matchs analysée : 2 priorités, dont Morts non tradées."
    )
    assert db.execute("SELECT last_ok_at IS NOT NULL FROM push_subscription").fetchone()[0]
    # Once only.
    run(db, job_of(push, chat))
    assert len(push.calls) == 1
    assert len(chat.messages()) == 1


@pytest.mark.db
def test_a_recomputed_or_grown_session_is_not_reported_again(db: Any) -> None:
    user = add_player(db)
    add_device(db, user)
    session, matches = add_session(db, CLOSE_AFTER + dt.timedelta(minutes=1))
    run(db, job_of())
    # A late match joins the session: it is written again, with a new id.
    db.execute("DELETE FROM play_session WHERE id = %s", (session,))
    again, _more = add_session(db, CLOSE_AFTER + dt.timedelta(minutes=1), 1)
    db.execute("INSERT INTO play_session_match VALUES (%s, %s)", (again, matches[0]))
    push, chat = FakePush(), FakeDiscord()
    run(db, job_of(push, chat))
    assert push.calls == []
    assert chat.calls == []


@pytest.mark.db
def test_a_session_not_over_yet_waits(db: Any) -> None:
    user = add_player(db)
    add_device(db, user)
    add_session(db, dt.timedelta(minutes=30))
    push = FakePush()
    run(db, job_of(push))
    assert push.calls == []
    [(_, wait)] = queued(db)
    assert CLOSE_AFTER - dt.timedelta(minutes=31) < wait <= CLOSE_AFTER - dt.timedelta(minutes=29)


@pytest.mark.db
def test_a_match_still_on_its_way_makes_it_wait(db: Any) -> None:
    user = add_player(db)
    add_device(db, user)
    add_session(db, CLOSE_AFTER + dt.timedelta(minutes=1))
    db.execute(
        "INSERT INTO job (kind, payload) VALUES ('session', %s)",
        (json.dumps({"steam_id": str(ME)}),),
    )
    push = FakePush()
    run(db, job_of(push))
    assert push.calls == []
    [(payload, wait)] = queued(db)
    assert payload["pending"] == 1
    assert wait <= notify.RECHECK
    # Not forever.
    run(db, job_of(push), {"pending": notify.MAX_WAITS})
    assert push.calls != []


@pytest.mark.db
def test_older_reports_a_shared_match_changes_do_not_make_it_wait(db: Any) -> None:
    user = add_player(db)
    add_device(db, user)
    add_session(db, CLOSE_AFTER + dt.timedelta(minutes=1))
    db.execute(
        "INSERT INTO job (kind, payload, priority) VALUES ('session', %s, %s)",
        (json.dumps({"steam_id": str(ME)}), sessions.BACKFILL),
    )
    push = FakePush()
    run(db, job_of(push))
    assert push.calls != []


@pytest.mark.db
def test_an_old_session_is_never_reported(db: Any) -> None:
    user = add_player(db)
    add_device(db, user)
    add_session(db, notify.RECENT + dt.timedelta(minutes=1))
    push = FakePush()
    run(db, job_of(push))
    assert push.calls == []
    assert queued(db) == []
    assert sent(db) == []


@pytest.mark.db
def test_a_channel_off_or_missing_here_sends_nothing(db: Any) -> None:
    user = add_player(db, push=False, discord=True)
    add_device(db, user)
    add_session(db, CLOSE_AFTER + dt.timedelta(minutes=1))
    push = FakePush()
    run(db, NotifyJob(vapid=VAPID, bot_token=None, push_transport=push))
    assert push.calls == []
    assert sent(db) == []


@pytest.mark.db
def test_a_device_gone_is_deleted(db: Any) -> None:
    user = add_player(db, discord=False)
    add_device(db, user)
    add_device(db, user, "https://updates.push.services.mozilla.com/wpush/v2/b")
    add_session(db, CLOSE_AFTER + dt.timedelta(minutes=1))
    run(db, job_of(FakePush(PushReply(410), PushReply(201))))
    assert db.execute("SELECT count(*) FROM push_subscription").fetchone()[0] == 1
    assert sent(db) == [("push", "sent")]


@pytest.mark.db
def test_every_device_gone(db: Any) -> None:
    user = add_player(db, discord=False)
    add_device(db, user)
    add_session(db, CLOSE_AFTER + dt.timedelta(minutes=1))
    run(db, job_of(FakePush(PushReply(404))))
    assert sent(db) == [("push", "no_device")]


@pytest.mark.db
def test_a_player_the_bot_cannot_write_to_is_marked(db: Any) -> None:
    add_player(db, push=False)
    add_session(db, CLOSE_AFTER + dt.timedelta(minutes=1))
    chat = FakeDiscord(
        DiscordReply(200, b'{"id": "111111111111111111"}'),
        DiscordReply(403, b'{"code": 50007, "message": "Cannot send messages to this user"}'),
    )
    run(db, job_of(chat=chat))
    assert sent(db) == [("discord", "unreachable")]
    assert db.execute("SELECT discord_unreachable FROM notification_setting").fetchone()[0]


@pytest.mark.db
def test_a_failure_for_now_is_tried_again_without_sending_twice(db: Any) -> None:
    user = add_player(db)
    add_device(db, user)
    add_session(db, CLOSE_AFTER + dt.timedelta(minutes=1))
    push = FakePush()
    chat = FakeDiscord(DiscordReply(429, b'{"retry_after": 30}'))
    run(db, job_of(push, chat))
    assert sent(db) == [("push", "sent")]
    [(payload, wait)] = queued(db)
    assert payload["waits"] == 1
    assert wait <= dt.timedelta(seconds=30)
    run(db, job_of(push), payload)
    assert sent(db) == [("discord", "sent"), ("push", "sent")]
    assert len(push.calls) == 1


@pytest.mark.db
def test_the_tries_run_out(db: Any) -> None:
    add_player(db, push=False)
    add_session(db, CLOSE_AFTER + dt.timedelta(minutes=1))
    chat = FakeDiscord(DiscordReply(502, b""))
    run(db, job_of(chat=chat), {"try": notify.MAX_TRIES - 1})
    assert sent(db) == [("discord", "failed")]


@pytest.mark.db
def test_the_session_job_schedules_the_report_when_a_channel_is_on(db: Any) -> None:
    add_player(db, push=True, discord=False)
    end = db.execute("SELECT now() - interval '10 minutes'").fetchone()[0]
    assert notify.schedule(db, ME, end)
    assert notify.schedule(db, ME, end + dt.timedelta(minutes=5))  # a later match pushes it back
    [(payload, wait)] = queued(db)
    assert payload == {"steam_id": str(ME)}
    assert wait > CLOSE_AFTER - dt.timedelta(minutes=6)
    # Off, or an old session: nothing.
    db.execute("TRUNCATE job")
    assert not notify.schedule(db, ME, end - notify.RECENT)
    db.execute("UPDATE notification_setting SET push = false")
    assert not notify.schedule(db, ME, end)
    assert queued(db) == []


@pytest.mark.db
def test_nobody_writes_to_a_player_who_withdrew_their_consent(db: Any) -> None:
    user = add_player(db)
    add_device(db, user)
    add_session(db, CLOSE_AFTER + dt.timedelta(minutes=1))
    db.execute(
        "INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by) "
        "VALUES (%s, '2', false, false, 'test')",
        (user,),
    )
    assert not notify.schedule(db, ME, db.execute("SELECT now()").fetchone()[0])
    push, chat = FakePush(), FakeDiscord()
    run(db, job_of(push, chat))  # queued before they did
    assert (push.calls, chat.calls) == ([], [])


@pytest.mark.db
def test_erasing_the_player_takes_everything(db: Any, tmp_path: Path) -> None:
    user = add_player(db)
    add_device(db, user)
    add_session(db, CLOSE_AFTER + dt.timedelta(minutes=1))
    run(db, job_of())
    notify.schedule(db, ME, db.execute("SELECT now()").fetchone()[0])
    erase_player(db, LocalStore(tmp_path), ME)
    for table in ("notification_setting", "push_subscription", "notification_sent"):
        assert db.execute(f"SELECT count(*) FROM {table}").fetchone()[0] == 0
    assert queued(db) == []


@pytest.mark.db
def test_an_erased_account_gets_nothing(db: Any) -> None:
    user = add_player(db)
    add_device(db, user)
    add_session(db, CLOSE_AFTER + dt.timedelta(minutes=1))
    db.execute("UPDATE app_user SET deleted_at = now()")
    push, chat = FakePush(), FakeDiscord()
    run(db, job_of(push, chat))
    assert push.calls == []
    assert chat.calls == []


@pytest.mark.db
def test_a_job_finding_another_one_at_work_looks_again(db: Any, conninfo: str) -> None:
    user = add_player(db)
    add_device(db, user)
    add_session(db, CLOSE_AFTER + dt.timedelta(minutes=1))
    push = FakePush()
    with psycopg.connect(conninfo) as other:
        other.execute("SELECT pg_advisory_xact_lock(%s, hashtext(%s))", (notify.LOCK, str(ME)))
        run(db, job_of(push))
        other.rollback()
    assert push.calls == []
    [(_, wait)] = queued(db)
    assert wait <= notify.RECHECK


@pytest.mark.db
def test_one_channels_trouble_does_not_stop_the_other(db: Any) -> None:
    user = add_player(db)
    add_device(db, user)
    add_session(db, CLOSE_AFTER + dt.timedelta(minutes=1))

    def broken(host: str, path: str, headers: Mapping[str, str], body: bytes) -> PushReply:
        raise RuntimeError("unexpected")

    chat = FakeDiscord()
    run(db, NotifyJob(VAPID, "bot", SITE, push_transport=broken, discord_transport=chat))
    assert sent(db) == [("discord", "sent")]
    [(payload, _)] = queued(db)
    assert payload["try"] == 1
