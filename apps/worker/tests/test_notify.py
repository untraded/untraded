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
from untraded_worker.notify import CLOSE_AFTER, NotifyJob, NotifyTestJob, summary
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


def test_a_session_compared_with_nothing_does_not_say_that_nothing_stands_out() -> None:
    for priorities in ([], ["pos.recurring_death_spot"]):
        fr = summary("fr", SESSION, 3, priorities, compared=False)
        assert fr.body == "Session de 3 matchs analysée : ton rapport est prêt."
        en = summary("en", SESSION, 1, priorities, compared=False)
        assert en.body == "Session of 1 match analysed: your report is ready."


def test_the_message_of_a_test_leads_back_to_the_settings() -> None:
    found = notify.summary_of_test("fr")
    assert notify.push_message(found, "test", SESSION) == {
        "kind": "test",
        "title": "Message d'essai",
        "body": "Ça marche : le résumé de tes sessions arrivera ici.",
        "url": "/settings",
        "tag": f"test-{SESSION}",
    }
    assert notify.discord_message(found, SITE)["embeds"][0]["url"] == f"{SITE}/settings"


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
    push = notify.push_message(found, "session", SESSION)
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
        self.ttls: list[int] = []

    def __call__(self, host: str, path: str, headers: Mapping[str, str], body: bytes) -> PushReply:
        self.calls.append((host, path))
        self.ttls.append(int(headers["TTL"]))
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
    db: Any,
    ended_ago: dt.timedelta,
    matches: int = 2,
    rules: tuple[str, ...] = (),
    *,
    mode: str = "premier",
    reference: str = "self",
) -> tuple[uuid.UUID, list[uuid.UUID]]:
    """A session of `matches` matches that ended `ended_ago`, with `rules` as its priorities."""
    end = db.execute("SELECT now() - %s", (ended_ago,)).fetchone()[0]
    ids = [
        db.execute(
            "INSERT INTO match (mode, status, played_at, ended_at) "
            "VALUES (%s, 'ready', %s, %s) RETURNING id",
            (mode, end - dt.timedelta(hours=1), end),
        ).fetchone()[0]
        for _ in range(matches)
    ]
    session = db.execute(
        "INSERT INTO play_session (steam_id, started_at, ended_at, matches, rounds, "
        "reference_from, reference_to, reference_matches, reference_rounds, enough, params, "
        "reference_kind) "
        "VALUES (%s, %s, %s, %s, 24, current_date - 30, current_date - 1, 0, 0, false, '{}', %s) "
        "RETURNING id",
        (ME, end - dt.timedelta(hours=matches), end, matches, reference),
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
@pytest.mark.parametrize("again", ["grown", "another id", "other matches"])
def test_a_recomputed_or_grown_session_is_not_reported_again(db: Any, again: str) -> None:
    user = add_player(db)
    add_device(db, user)
    session, matches = add_session(db, CLOSE_AFTER + dt.timedelta(minutes=1))
    run(db, job_of())
    # A late match joins the session.
    late = db.execute(
        "INSERT INTO match (mode, status, played_at, ended_at) "
        "SELECT 'premier', 'ready', played_at, ended_at FROM match LIMIT 1 RETURNING id"
    ).fetchone()[0]
    db.execute("INSERT INTO play_session_match VALUES (%s, %s)", (session, late))
    if again == "another id":  # two sessions joined: the other one's id was kept
        db.execute(
            "UPDATE notification_sent SET session_id = %s, match_ids = %s", (SESSION, matches[:1])
        )
    elif again == "other matches":  # those it was reported with left it since
        db.execute(
            "DELETE FROM play_session_match WHERE session_id = %s AND match_id = ANY(%s)",
            (session, matches),
        )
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


# The evenings below are told by the clock: `since("22:20", "00:50")` is how long before 00:50 it
# was 22:20, and `later` lets the time pass.


def since(then: str, now: str) -> dt.timedelta:
    def minutes(clock: str) -> int:
        hours, left = clock.split(":")
        return int(hours) * 60 + int(left)

    return dt.timedelta(minutes=(minutes(now) - minutes(then)) % (24 * 60))


def later(db: Any, elapsed: dt.timedelta) -> None:
    """Lets the time pass: everything recorded is that much older."""
    for table, columns in (
        ("match", ("played_at", "ended_at", "created_at")),
        ("play_session", ("started_at", "ended_at")),
        ("demo_request", ("found_at", "next_ask_at")),
        ("job", ("run_at",)),
    ):
        moved = ", ".join(f"{c} = {c} - %(elapsed)s" for c in columns)
        db.execute(f"UPDATE {table} SET {moved}", {"elapsed": elapsed})


def add_waiting(
    db: Any,
    user: Any,
    started_ago: dt.timedelta | None,
    ended_ago: dt.timedelta | None,
    found_ago: dt.timedelta,
    next_ask: dt.timedelta | None,
) -> Any:
    """A match of the player's whose demo Valve does not give yet, asked for again in `next_ask`
    (None: its link is being tried)."""
    match = db.execute(
        "INSERT INTO match (mode, status, played_at, ended_at, created_at) "
        "VALUES ('premier', %s, now() - %s::interval, now() - %s::interval, now() - %s) "
        "RETURNING id",
        ("downloading" if next_ask is None else "pending", started_ago, ended_ago, found_ago),
    ).fetchone()[0]
    source = db.execute(
        "INSERT INTO ingest_source (user_id, kind) VALUES (%s, 'valve_bot') RETURNING id", (user,)
    ).fetchone()[0]
    db.execute(
        "INSERT INTO match_source (match_id, kind, external_id, source_id) "
        "VALUES (%s, 'valve_bot', %s, %s)",
        (match, str(match), source),
    )
    db.execute(
        "INSERT INTO demo_request (match_id, source_id, sealed_code, found_at, next_ask_at) "
        "VALUES (%s, %s, 'sealed', now() - %s, now() + %s::interval)",
        (match, source, found_ago, next_ask),
    )
    return match


@pytest.mark.db
def test_a_match_of_the_afternoon_does_not_hold_the_evenings_report(db: Any) -> None:
    # X, played from 14:00 to 14:40 and found at 15:00, has no demo yet: Valve is asked again at
    # 05:00. The evening's session ended at 22:20: its report is due at 00:50, and leaves then.
    user = add_player(db, discord=False)
    add_device(db, user)
    now = "00:50"
    add_session(db, since("22:20", now))
    add_waiting(
        db, user, since("14:00", now), since("14:40", now), since("15:00", now), since(now, "05:00")
    )
    push = FakePush()
    run(db, job_of(push))
    assert len(push.calls) == 1
    assert queued(db) == []


@pytest.mark.db
def test_a_match_of_the_afternoon_does_not_hold_it_even_when_due(db: Any) -> None:
    user = add_player(db, discord=False)
    add_device(db, user)
    now = "00:50"
    add_session(db, since("22:20", now))
    add_waiting(
        db, user, since("14:00", now), since("14:40", now), since("15:00", now), since(now, "01:00")
    )
    push = FakePush()
    run(db, job_of(push))
    assert len(push.calls) == 1


@pytest.mark.db
def test_a_match_of_the_session_is_waited_for_while_it_can_still_arrive(db: Any) -> None:
    # X, played from 20:00 to 20:40, belongs to the session (21:20 to 22:20). Asked for again at
    # 02:00, within the wait (until 02:50): the report waits. No demo at 02:00, and Valve is asked
    # again at 05:00: the report leaves at 02:00, not at 02:50.
    user = add_player(db, discord=False)
    add_device(db, user)
    now = "00:50"
    add_session(db, since("22:20", now), 1)
    match = add_waiting(
        db, user, since("20:00", now), since("20:40", now), since("21:00", now), since(now, "02:00")
    )
    push = FakePush()
    payload: dict[str, Any] = {}
    for turn in range(1, 8):  # 00:50, 01:00... 01:50
        run(db, job_of(push), payload)
        [(payload, wait)] = queued(db)
        assert payload["pending"] == turn
        assert wait <= notify.RECHECK
        db.execute("TRUNCATE job")
        later(db, notify.RECHECK)
    assert push.calls == []
    db.execute(
        "UPDATE demo_request SET next_ask_at = now() + interval '3 hours' WHERE match_id = %s",
        (match,),
    )
    run(db, job_of(push), payload)
    assert len(push.calls) == 1
    assert queued(db) == []


@pytest.mark.db
def test_a_match_asked_for_after_the_wait_does_not_hold_the_report(db: Any) -> None:
    user = add_player(db, discord=False)
    add_device(db, user)
    now = "00:50"
    add_session(db, since("22:20", now), 1)
    add_waiting(
        db, user, since("20:00", now), since("20:40", now), since("21:00", now), since(now, "02:55")
    )
    push = FakePush()
    run(db, job_of(push))
    assert len(push.calls) == 1


@pytest.mark.db
@pytest.mark.parametrize("next_ask", [None, dt.timedelta(minutes=30)])
def test_a_match_with_no_known_date_or_a_link_being_tried_is_waited_for(
    db: Any, next_ask: dt.timedelta | None
) -> None:
    # Valve did not say when it was played: it may be of this session.
    user = add_player(db, discord=False)
    add_device(db, user)
    now = "00:50"
    add_session(db, since("22:20", now))
    add_waiting(db, user, None, None, since("22:50", now), next_ask)
    push = FakePush()
    run(db, job_of(push))
    assert push.calls == []
    [(payload, _)] = queued(db)
    assert payload["pending"] == 1


@pytest.mark.db
def test_the_report_of_another_session_does_not_make_it_wait(db: Any) -> None:
    user = add_player(db, discord=False)
    add_device(db, user)
    _, [older, _] = add_session(db, dt.timedelta(days=3))
    _, [mine, _] = add_session(db, CLOSE_AFTER + dt.timedelta(minutes=1))
    db.execute(
        "INSERT INTO job (kind, payload) VALUES ('session', %s)",
        (json.dumps({"steam_id": str(ME), "match_id": str(older)}),),
    )
    push = FakePush()
    run(db, job_of(push))
    assert len(push.calls) == 1
    # The session's own does.
    db.execute("TRUNCATE notification_sent")
    db.execute(
        "INSERT INTO job (kind, payload) VALUES ('session', %s)",
        (json.dumps({"steam_id": str(ME), "match_id": str(mine)}),),
    )
    run(db, job_of(push))
    assert len(push.calls) == 1


def given_late(db: Any, match: uuid.UUID, found_ago: dt.timedelta) -> None:
    """The collector found the match `found_ago`; Valve gave its demo five minutes ago."""
    db.execute("UPDATE match SET created_at = now() - %s WHERE id = %s", (found_ago, match))
    db.execute(
        "WITH src AS (INSERT INTO ingest_source (user_id, kind, created_at) "
        "SELECT id, 'valve_bot', now() - interval '60 days' FROM app_user WHERE steam_id = %s "
        "RETURNING id) INSERT INTO match_source "
        "(kind, external_id, match_id, source_id, received_at) "
        "SELECT 'valve_bot', %s, %s, id, now() - %s FROM src",
        (ME, f"late-{match}", match, found_ago),
    )
    db.execute(
        "INSERT INTO job (kind, payload, status, finished_at) VALUES ('download', "
        "jsonb_build_object('match_id', %s::text), 'done', now() - interval '5 minutes')",
        (match,),
    )


def clear_reports(db: Any) -> None:
    db.execute("DELETE FROM job WHERE kind = 'notify_session'")


@pytest.mark.db
def test_a_late_report_waits_for_the_other_late_demo_of_the_session(db: Any) -> None:
    # Two matches of an afternoon, whose demos Valve gives in the same round the next day.
    user = add_player(db, discord=False)
    add_device(db, user)
    ended = dt.timedelta(hours=29)
    _, [match] = add_session(db, ended, 1)
    given_late(db, match, ended)
    other = add_waiting(db, user, ended + dt.timedelta(hours=1), ended, ended, None)
    push = FakePush()
    run(db, job_of(push))
    assert push.calls == []
    assert queued(db)[0][0]["pending"] == 1
    db.execute("UPDATE match SET status = 'failed' WHERE id = %s", (other,))
    run(db, job_of(push))
    assert len(push.calls) == 1


@pytest.mark.db
def test_a_late_demo_is_reported_though_the_player_played_since(db: Any) -> None:
    # A match of Monday afternoon without a demo, a session on Monday evening, reported; the
    # demo comes on Tuesday evening.
    user = add_player(db, discord=False)
    add_device(db, user)
    evening, _ = add_session(db, dt.timedelta(hours=21))
    push = FakePush()
    run(db, job_of(push))
    ended = dt.timedelta(hours=28)
    afternoon, [match] = add_session(db, ended, 1)
    run(db, job_of(push))  # nothing says yet that it is late: only the latest one counts
    assert len(push.calls) == 1
    given_late(db, match, ended)
    run(db, job_of(push))
    run(db, job_of(push))
    reported = db.execute("SELECT session_id FROM notification_sent ORDER BY sent_at").fetchall()
    assert [row[0] for row in reported] == [evening, afternoon]
    assert len(push.calls) == 2


@pytest.mark.db
def test_a_late_demo_somebody_sent_before_valve_is_reported(db: Any) -> None:
    # The collector found the match on time; a teammate sent its file 26 hours after it, and
    # Valve's demo, merged into theirs, came later still.
    user = add_player(db, discord=False)
    add_device(db, user)
    ended = dt.timedelta(hours=30)
    _, [match] = add_session(db, ended, 1)
    given_late(db, match, ended)
    db.execute("UPDATE match SET created_at = now() - interval '4 hours' WHERE id = %s", (match,))
    push = FakePush()
    run(db, job_of(push))
    assert len(push.calls) == 1


@pytest.mark.db
def test_an_account_unlinked_during_the_calls_is_not_written_to(db: Any, conninfo: str) -> None:
    user = add_player(db)
    add_device(db, user)
    add_session(db, CLOSE_AFTER + dt.timedelta(minutes=1))
    push, chat = FakePush(), FakeDiscord()

    def unlinked(host: str, path: str, headers: Mapping[str, str], body: bytes) -> PushReply:
        with psycopg.connect(conninfo, autocommit=True) as other:
            other.execute(
                "UPDATE notification_setting SET discord = false, "
                "discord_user_id = NULL, discord_linked_at = NULL"
            )
        return push(host, path, headers, body)

    run(db, NotifyJob(VAPID, "bot", push_transport=unlinked, discord_transport=chat))
    assert chat.messages() == []
    assert sent(db) == [("push", "sent")]
    assert queued(db) == []


@pytest.mark.db
def test_a_late_demo_of_before_the_player_was_followed_is_not_reported(db: Any) -> None:
    # A friend, followed for months, brought the match; the player gave their codes since.
    user = add_player(db, discord=False)
    add_device(db, user)
    ended = dt.timedelta(hours=28)
    session, [match] = add_session(db, ended, 1)
    given_late(db, match, ended)
    friend = db.execute(
        "INSERT INTO app_user (steam_id, display_name) VALUES (%s, 'friend') RETURNING id",
        (ME + 1,),
    ).fetchone()[0]
    db.execute("UPDATE ingest_source SET user_id = %s", (friend,))
    mine = db.execute(
        "INSERT INTO ingest_source (user_id, kind) VALUES (%s, 'valve_bot') RETURNING id", (user,)
    ).fetchone()[0]
    push = FakePush()
    assert not notify.schedule(db, ME, session)
    run(db, job_of(push))
    assert push.calls == []
    # Followed before the match too: theirs, though the friend's source brought it.
    db.execute(
        "UPDATE ingest_source SET created_at = now() - interval '60 days' WHERE id = %s", (mine,)
    )
    assert notify.schedule(db, ME, session)
    run(db, job_of(push))
    assert len(push.calls) == 1


@pytest.mark.db
def test_a_late_session_comes_after_the_evenings(db: Any) -> None:
    # Both are due at once: the evening's first, the other one on the next turn.
    user = add_player(db, discord=False)
    add_device(db, user)
    evening, _ = add_session(db, dt.timedelta(hours=3))
    ended = dt.timedelta(hours=28)
    afternoon, [match] = add_session(db, ended, 1)
    given_late(db, match, ended)
    push = FakePush()
    order = []
    for _ in range(2):
        clear_reports(db)
        run(db, job_of(push))
        order = [
            row[0]
            for row in db.execute("SELECT session_id FROM notification_sent ORDER BY sent_at")
        ]
        assert len(queued(db)) == (1 if len(order) == 1 else 0)
    assert order == [evening, afternoon]


@pytest.mark.db
def test_a_late_session_outlives_a_long_evening_of_play(db: Any) -> None:
    # The demo comes while the player is in another session, whose end pushes the report back.
    user = add_player(db, discord=False)
    add_device(db, user)
    ended = dt.timedelta(hours=35)
    afternoon, [match] = add_session(db, ended, 1)
    given_late(db, match, ended)
    db.execute("UPDATE job SET finished_at = now() - interval '9 hours'")
    evening, _ = add_session(db, dt.timedelta(hours=1))
    push = FakePush()
    run(db, job_of(push))
    assert push.calls == []  # the evening is not over
    clear_reports(db)
    db.execute(
        "UPDATE play_session SET started_at = started_at - interval '2 hours', "
        "ended_at = ended_at - interval '2 hours' WHERE id = %s",
        (evening,),
    )
    run(db, job_of(push))
    run(db, job_of(push))
    reported = db.execute("SELECT session_id FROM notification_sent ORDER BY sent_at").fetchall()
    assert [row[0] for row in reported] == [evening, afternoon]


@pytest.mark.db
def test_a_device_renewed_during_the_calls_is_kept(db: Any, conninfo: str) -> None:
    user = add_player(db, discord=False)
    device = add_device(db, user)
    test = ask_test(db, user, "push")

    def renewed(host: str, path: str, headers: Mapping[str, str], body: bytes) -> PushReply:
        with psycopg.connect(conninfo, autocommit=True) as other:
            other.execute("UPDATE push_subscription SET auth = %s", (b64url(bytes(range(16))),))
        return PushReply(410)

    assert run_test(db, NotifyJob(VAPID, push_transport=renewed), test) == "failed"
    assert db.execute("SELECT id FROM push_subscription").fetchall() == [(device,)]


def publish_faceit_band(db: Any) -> None:
    db.execute(
        "INSERT INTO metric_definition (metric_id, version, name, unit, kind, params, doc) "
        "VALUES ('base.kills', '1.0.0', 'Kills', 'count', 'value', '{}', '')"
    )
    db.execute(
        """
        INSERT INTO level_reference (mode, band_low, band_high, used_low, used_high, metric_id,
            version, basis, value, player_matches, players, rounds)
        VALUES ('faceit', 2000, 2250, 2000, 2250, 'base.kills', '1.0.0', 'per_round', 0.5,
            400, 40, 9000)
        """
    )


def agree(db: Any, user: Any, version: str = "3") -> None:
    db.execute(
        "INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by) "
        "VALUES (%s, %s, true, false, 'test')",
        (user, version),
    )


def check_faceit(db: Any, match: uuid.UUID) -> None:
    db.execute(
        "INSERT INTO faceit_match_check (match_id, verified, reason) "
        "VALUES (%s, false, 'no_faceit_id')",
        (match,),
    )


def faceit_job(push: FakePush, checks: bool = True) -> NotifyJob:
    return NotifyJob(vapid=VAPID, checks_faceit=checks, push_transport=push)


@pytest.mark.db
def test_a_faceit_session_waits_for_the_level_it_is_compared_with(db: Any) -> None:
    # Imported a few hours after it was played: the report is due at once, and FACEIT's check, a
    # minute later, gives it its reference and its priorities.
    user = add_player(db, discord=False)
    add_device(db, user)
    agree(db, user)
    publish_faceit_band(db)
    session, matches = add_session(db, dt.timedelta(hours=5), mode="faceit", reference="none")
    check_faceit(db, matches[0])  # the other one is not checked yet
    push = FakePush()
    run(db, faceit_job(push))
    assert push.calls == []
    [(payload, wait)] = queued(db)
    assert (payload["pending"], payload["level"]) == (1, 1)
    assert wait <= notify.RECHECK
    # Checked, and computed again against the level: it leaves.
    check_faceit(db, matches[1])
    db.execute("UPDATE play_session SET reference_kind = 'level' WHERE id = %s", (session,))
    run(db, faceit_job(push), payload)
    assert len(push.calls) == 1


@pytest.mark.db
def test_the_wait_for_faceit_is_short(db: Any) -> None:
    user = add_player(db, discord=False)
    add_device(db, user)
    agree(db, user)
    publish_faceit_band(db)
    add_session(db, dt.timedelta(hours=5), mode="faceit", reference="none")
    push = FakePush()
    payload: dict[str, Any] = {}
    for _ in range(notify.MAX_LEVEL_WAITS):  # FACEIT is down
        run(db, faceit_job(push), payload)
        [(payload, _)] = queued(db)
        db.execute("TRUNCATE job")
    assert dt.timedelta(minutes=30) == notify.MAX_LEVEL_WAITS * notify.RECHECK
    run(db, faceit_job(push), payload)
    assert len(push.calls) == 1
    # Nor past the wait there is for everything.
    db.execute("TRUNCATE notification_sent")
    run(db, faceit_job(push), {"pending": notify.MAX_WAITS})
    assert len(push.calls) == 2


@pytest.mark.db
@pytest.mark.parametrize(
    "why",
    [
        "no-key",
        "compared",
        "premier",
        "mixed",
        "all-checked",
        "no-band-published",
        "text-without-faceit",
    ],
)
def test_nothing_to_wait_for_from_faceit(db: Any, why: str) -> None:
    user = add_player(db, discord=False)
    add_device(db, user)
    agree(db, user, "2" if why == "text-without-faceit" else "3")
    if why != "no-band-published":
        publish_faceit_band(db)
    _, matches = add_session(
        db,
        dt.timedelta(hours=5),
        mode="premier" if why == "premier" else "faceit",
        reference="self" if why == "compared" else "none",
    )
    if why == "mixed":
        db.execute("UPDATE match SET mode = 'esea' WHERE id = %s", (matches[0],))
    if why == "all-checked":
        for match in matches:
            check_faceit(db, match)
    push = FakePush()
    run(db, faceit_job(push, checks=why != "no-key"))
    assert len(push.calls) == 1


@pytest.mark.db
def test_a_session_without_a_reference_says_the_report_is_ready(db: Any) -> None:
    add_player(db, push=False)
    add_session(db, CLOSE_AFTER + dt.timedelta(minutes=1), 3, reference="none")
    chat = FakeDiscord()
    run(db, job_of(chat=chat))
    [message] = chat.messages()
    assert message["embeds"][0]["description"].startswith(
        "Session de 3 matchs analysée : ton rapport est prêt."
    )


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
    first, _ = add_session(db, dt.timedelta(minutes=10))
    last, _ = add_session(db, dt.timedelta(minutes=5))
    assert notify.schedule(db, ME, first)
    assert notify.schedule(db, ME, last)  # a later match pushes it back
    [(payload, wait)] = queued(db)
    assert payload == {"steam_id": str(ME)}
    assert wait > CLOSE_AFTER - dt.timedelta(minutes=6)
    # Off, or an old session: nothing.
    db.execute("TRUNCATE job")
    old, _ = add_session(db, notify.RECENT + dt.timedelta(minutes=1))
    assert not notify.schedule(db, ME, old)
    db.execute("UPDATE notification_setting SET push = false")
    assert not notify.schedule(db, ME, last)
    assert queued(db) == []


@pytest.mark.db
def test_nobody_writes_to_a_player_who_withdrew_their_consent(db: Any) -> None:
    user = add_player(db)
    add_device(db, user)
    session, _ = add_session(db, CLOSE_AFTER + dt.timedelta(minutes=1))
    db.execute(
        "INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by) "
        "VALUES (%s, '2', false, false, 'test')",
        (user,),
    )
    assert not notify.schedule(db, ME, session)
    push, chat = FakePush(), FakeDiscord()
    run(db, job_of(push, chat))  # queued before they did
    assert (push.calls, chat.calls) == ([], [])


@pytest.mark.db
def test_erasing_the_player_takes_everything(db: Any, tmp_path: Path) -> None:
    user = add_player(db)
    add_device(db, user)
    session, _ = add_session(db, CLOSE_AFTER + dt.timedelta(minutes=1))
    run(db, job_of())
    assert notify.schedule(db, ME, session)
    test = ask_test(db, user, "push")
    erase_player(db, LocalStore(tmp_path), ME)
    push = FakePush()
    run_test(db, job_of(push), test)  # still queued: it finds nobody
    assert push.calls == []
    for table in (
        "notification_setting",
        "push_subscription",
        "notification_sent",
        "notification_test",
    ):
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


# ------------------------------------------------------------------------------------------
# The test message a player sends themselves.


def ask_test(db: Any, user: Any, channel: str, seconds: int = 120) -> uuid.UUID:
    """As the site asks for it, signed in as `user`."""
    with db.transaction():
        db.execute("SELECT set_config('app.user_id', %s, true)", (str(user),))
        found = db.execute(
            "SELECT ask_notification_test(%s, 100, %s)", (channel, seconds)
        ).fetchone()[0]
    return uuid.UUID(str(found))


def run_test(db: Any, sender: NotifyJob, test: uuid.UUID) -> str | None:
    with db.transaction():
        NotifyTestJob(sender)(db, Job(1, "notify_test", {"test_id": str(test)}, 1, 1))
    row = db.execute("SELECT outcome FROM notification_test WHERE id = %s", (test,)).fetchone()
    return row[0] if row else None


@pytest.mark.db
def test_a_test_goes_on_the_channel_asked_for_and_is_no_report(db: Any) -> None:
    user = add_player(db)
    add_device(db, user)
    add_session(db, CLOSE_AFTER + dt.timedelta(minutes=1))
    push, chat = FakePush(), FakeDiscord()
    assert run_test(db, job_of(push, chat), ask_test(db, user, "push")) == "sent"
    assert (len(push.calls), chat.calls) == (1, [])
    assert push.ttls == [notify.TEST_TTL_S]
    test = ask_test(db, user, "discord")
    assert run_test(db, job_of(push, chat), test) == "sent"
    [message] = chat.messages()
    assert message["embeds"][0]["title"] == "Message d'essai"
    assert run_test(db, job_of(push, chat), test) == "sent"  # answered already: not sent again
    assert (len(push.calls), len(chat.messages())) == (1, 1)
    assert sent(db) == []
    run(db, job_of())  # the session's report still comes
    assert sent(db) == [("discord", "sent"), ("push", "sent")]


@pytest.mark.db
def test_a_slow_push_service_holds_no_device(db: Any, conninfo: str) -> None:
    # The player removes their devices from another connection while the second one's service is
    # being called: it does not wait for the end of the calls.
    user = add_player(db, discord=False)
    for name in ("a", "b"):
        add_device(db, user, f"https://fcm.googleapis.com/fcm/send/{name}")
    test = ask_test(db, user, "push")
    push = FakePush()
    removed: list[int] = []

    def slow(host: str, path: str, headers: Mapping[str, str], body: bytes) -> PushReply:
        if push.calls:
            with psycopg.connect(conninfo, autocommit=True) as other:
                other.execute("SET lock_timeout = '1s'")
                removed.append(other.execute("DELETE FROM push_subscription").rowcount)
        return push(host, path, headers, body)

    assert run_test(db, NotifyJob(VAPID, push_transport=slow), test) == "sent"
    assert removed == [2]


@pytest.mark.db
def test_a_slow_discord_holds_no_device(db: Any, conninfo: str) -> None:
    user = add_player(db)
    add_device(db, user)
    add_session(db, dt.timedelta(hours=3))
    chat = FakeDiscord()
    removed: list[int] = []

    def slow(*args: Any, **kwargs: Any) -> Any:
        if not removed:
            with psycopg.connect(conninfo, autocommit=True) as other:
                other.execute("SET lock_timeout = '1s'")
                removed.append(other.execute("UPDATE push_subscription SET label = 'x'").rowcount)
        return chat(*args, **kwargs)

    run(db, NotifyJob(VAPID, "bot-token", push_transport=FakePush(), discord_transport=slow))
    assert removed == [1]
    assert sent(db) == [("discord", "sent"), ("push", "sent")]


@pytest.mark.db
def test_the_app_comes_before_discord_and_no_call_holds_the_settings(
    db: Any, conninfo: str
) -> None:
    # In that order: a worker that dies before the end sends both again, and only the app replaces
    # a message by the next one about the same session.
    user = add_player(db)
    add_device(db, user)
    add_session(db, CLOSE_AFTER + dt.timedelta(minutes=1))
    push, chat = FakePush(PushReply(410)), FakeDiscord(DiscordReply(403, b'{"code": 50007}'))
    calls: list[str] = []

    def change_settings(channel: str) -> None:
        calls.append(channel)
        with psycopg.connect(conninfo, autocommit=True) as other:
            other.execute("SET lock_timeout = '1s'")
            other.execute("UPDATE notification_setting SET locale = 'en'")
            other.execute("UPDATE push_subscription SET label = 'x'")

    def slow_push(host: str, path: str, headers: Mapping[str, str], body: bytes) -> PushReply:
        change_settings("push")
        return push(host, path, headers, body)

    def slow_discord(*args: Any, **kwargs: Any) -> Any:
        change_settings("discord")
        return chat(*args, **kwargs)

    run(db, NotifyJob(VAPID, "bot", push_transport=slow_push, discord_transport=slow_discord))
    assert calls == ["push", "discord"]
    assert sent(db) == [("discord", "unreachable"), ("push", "no_device")]
    assert db.execute("SELECT discord_unreachable FROM notification_setting").fetchone()[0]


@pytest.mark.db
def test_a_test_says_why_nothing_came(db: Any) -> None:
    user = add_player(db)
    device = add_device(db, user)
    gone = job_of(FakePush(PushReply(410)))
    assert run_test(db, gone, ask_test(db, user, "push")) == "no_device"
    assert db.execute("SELECT 1 FROM push_subscription WHERE id = %s", (device,)).fetchone() is None
    add_device(db, user)
    down = job_of(FakePush(PushReply(503)), FakeDiscord(DiscordReply(429, b'{"retry_after": 5}')))
    assert run_test(db, down, ask_test(db, user, "push")) == "failed"
    assert run_test(db, down, ask_test(db, user, "discord")) == "failed"
    assert db.execute("SELECT count(*) FROM job WHERE run_at > now()").fetchone()[0] == 0
    closed = job_of(
        chat=FakeDiscord(
            DiscordReply(200, b'{"id": "111111111111111111"}'),
            DiscordReply(403, b'{"code": 50007, "message": "Cannot send messages to this user"}'),
        )
    )
    assert run_test(db, closed, ask_test(db, user, "discord")) == "unreachable"
    assert db.execute("SELECT discord_unreachable FROM notification_setting").fetchone()[0]
    for channel in ("push", "discord"):  # a worker without the keys
        assert run_test(db, NotifyJob(), ask_test(db, user, channel)) == "unavailable"


@pytest.mark.db
def test_a_test_the_worker_comes_to_late_is_not_sent(db: Any) -> None:
    user = add_player(db)
    add_device(db, user)
    late = ask_test(db, user, "push")
    db.execute(
        "UPDATE notification_test SET asked_at = asked_at - interval '1 hour', "
        "expires_at = expires_at - interval '1 hour'"
    )
    push = FakePush()
    assert run_test(db, job_of(push), late) == "expired"
    off = ask_test(db, user, "push")
    db.execute("UPDATE notification_setting SET push = false")
    assert run_test(db, job_of(push), off) == "failed"
    assert push.calls == []


@pytest.mark.db
def test_a_failing_transport_ends_the_test(db: Any) -> None:
    user = add_player(db)
    add_device(db, user)

    def broken(method: str, path: str, headers: Mapping[str, str], body: bytes | None) -> Any:
        raise RuntimeError("unexpected")

    sender = NotifyJob(VAPID, "bot", SITE, discord_transport=broken)
    assert run_test(db, sender, ask_test(db, user, "discord")) == "failed"


@pytest.mark.db
def test_old_tests_are_forgotten(db: Any) -> None:
    user = add_player(db)
    kept, old = (run_test(db, NotifyJob(), ask_test(db, user, "push")) for _ in range(2))
    assert (kept, old) == ("unavailable", "unavailable")
    db.execute(
        "UPDATE notification_test SET asked_at = asked_at - interval '25 hours' "
        "WHERE id = (SELECT id FROM notification_test LIMIT 1)"
    )
    notify.forget(db)
    assert db.execute("SELECT count(*) FROM notification_test").fetchone()[0] == 1
