# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The report that comes to the player (migration 0033): once their play session is over and
analysed, a summary and a link to it, by a notification of the installed app (Web Push) and by a
direct message of the instance's Discord bot, on the channels they turned on.

`notify_session` (payload `{"steam_id": "..."}`) is queued by the `session` job (`schedule`) for a
player with a channel on, when the session it wrote ended less than `RECENT` ago, to run
`CLOSE_AFTER` after the session's last match ended: a session is over once no match started
within `sessions.GAP` of its end, and the next match is only known once it was played, sent and
parsed. One such job waits per player: a new match pushes it back. When it runs, it reports the
player's latest session (and a session the player had before it, when its demo came late), if:
- it ended less than `RECENT` ago, or Valve has only just given the demo of a match the collector
  had been asking for since it was played (`REPORTABLE`): analysing old matches again
  (`untraded-worker reanalyze`), or importing a past month, sends nothing;
- nothing that may change its report is still on its way: a match that may join it, or a `session`
  job (`_busy`), or the level FACEIT's check gives a session that has no reference yet
  (`_awaits_level`, `MAX_LEVEL_WAITS` times at most). The job then comes back `RECHECK` later,
  `MAX_WAITS` times at most in all, however many times the session is computed again meanwhile;
- no message already went to that channel for it, or for a session holding one of its matches: a
  session recomputed or grown by a late match is not reported twice (`notification_sent`). The
  link already sent leads to the grown report: the session keeps its id (`sessions._save`).

The text is in the player's language, neutral: how many matches, how many priorities, and the
title of the first one (`LABELS`); no other player is named. A session without a reference was
compared with nothing: its message says that the report is ready, and nothing of priorities. The
link is the session's report: relative in a push (the app opens it on its own site), on
`UNTRADED_SITE_URL` in Discord (none when unset).

Answers: a push service that no longer knows a device (404, 410) makes it go; a Discord user the
bot cannot write to (no server in common, direct messages closed) is marked `discord_unreachable`
for the site to explain. A 429 waits as long as asked; another failure is tried again later,
`MAX_TRIES` times in all, then recorded as `failed`. Without the VAPID keys, or without
`UNTRADED_DISCORD_BOT_TOKEN`, that channel is off on this worker and nothing is recorded for it.

`notify_test` (payload `{"test_id": "<uuid>"}`, migration 0039) is the message a player sends
themselves from their settings, to see that a channel works. It is tried once and says how it went
in `notification_test.outcome`, which the site shows: an instance without the keys answers
`unavailable` there, where a report would stay silent. Past the test's `expires_at`, nothing is
sent: the player is no longer looking. A test is no report: `notification_sent` does not hold it.
"""

from __future__ import annotations

import datetime as dt
import logging
import os
import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from typing import Any

import psycopg
from psycopg.types.json import Jsonb

from untraded.advice import PRIORITIES
from untraded_store import discord, discord_user, webpush
from untraded_store.consent import tells_of_faceit_sql
from untraded_worker import faceit_data, queue
from untraded_worker.discord_message import COLOR
from untraded_worker.queue import Job

log = logging.getLogger("untraded.worker")

CLOSE_AFTER = dt.timedelta(hours=2, minutes=30)
"""After the end of a session's last match, when it is reported: the hour a next match may start
in (`sessions.GAP`), about one more for that match to be played (overtime included), and half an
hour for it to be found, downloaded and parsed. That half hour is short of the collector's round
(an hour by default), so a last match may come after the report: it joins it, under the link
already sent. Better than an hour more for everyone, every evening."""
RECENT = dt.timedelta(hours=24)
"""A session that ended longer ago is not reported, but for a demo Valve gave late."""
LATE = RECENT + dt.timedelta(hours=48)
"""Nor is one that ended longer ago than this, ever: a match found within `RECENT` of its end, its
demo asked for during 48 hours (`next_demo_ask`, migration 0034)."""
JUST_GIVEN = dt.timedelta(hours=24)
"""How lately a late demo was downloaded, for its session to be reported: its message waits for the
end, and the report, of the session the player is in."""
RECHECK = dt.timedelta(minutes=10)
MAX_WAITS = 12
"""Times the job waits for what may still change the report, then sends what it has."""
MAX_LEVEL_WAITS = 3
"""Of those, how many wait for FACEIT's check alone: it takes a minute or two once the worker is
idle, but FACEIT may be down."""
MAX_TRIES = 5
MAX_RATE_WAITS = 10
MAX_DEVICES = 10
"""Devices kept per player (`save_push_subscription`): the oldest go."""
KEEP = dt.timedelta(days=30)
"""How long a record of what was sent is kept: far longer than `RECENT`."""
TEST_KEEP = dt.timedelta(days=1)
"""How long a test is kept: past the hour its limit counts."""
TEST_TTL_S = 5 * 60
"""How long a push service keeps a test for a device out of reach: the next day, it would say
nothing any more."""
LOCK = 0x4E54_4659
"""Advisory lock class of the notifications (two-key form, the second key is the player's)."""
CHANNELS = ("push", "discord")

LABELS: dict[str, dict[str, str]] = {
    "fr": {
        "trade.untraded_deaths": "Morts non tradées",
        "trade.isolated_deaths": "Morts isolées",
        "trade.missed_trades": "Trades manqués",
        "trade.slow_trades": "Trades trop lents",
        "duel.opening_deaths": "Duels d'ouverture",
        "duel.openings_lost": "Rounds perdus après ton ouverture",
        "clutch.clutches_lost": "Clutchs",
        "combat.duels_without_damage": "Duels perdus sans dégâts",
        "combat.rounds_without_impact": "Rounds sans impact",
        "util.wasted_utility": "Peeks sans ta flash",
        "util.team_flashes": "Flashs sur tes coéquipiers",
        "util.self_flashes": "Auto-flashs",
        "util.empty_flashes": "Flashs dans le vide",
        "util.he_team_hits": "HE sur tes coéquipiers",
        "util.unused_grenades": "Grenades jamais lancées",
        "pos.recurring_death_spot": "Spot de mort récurrent",
    },
    "en": {
        "trade.untraded_deaths": "Untraded deaths",
        "trade.isolated_deaths": "Isolated deaths",
        "trade.missed_trades": "Missed trades",
        "trade.slow_trades": "Slow trades",
        "duel.opening_deaths": "Opening duels",
        "duel.openings_lost": "Rounds lost after your opening",
        "clutch.clutches_lost": "Clutches",
        "combat.duels_without_damage": "Duels lost without damage",
        "combat.rounds_without_impact": "Rounds without impact",
        "util.wasted_utility": "Peeks without your flash",
        "util.team_flashes": "Team flashes",
        "util.self_flashes": "Self-flashes",
        "util.empty_flashes": "Flashes on nobody",
        "util.he_team_hits": "HE on teammates",
        "util.unused_grenades": "Grenades never thrown",
        "pos.recurring_death_spot": "Recurring death spot",
    },
}
"""The title of each rule's finding, as the site shows it (`advice.rules.<rule>.label` in
`apps/web/messages`; a test keeps them equal). A rule missing here is not named."""

TEXTS: dict[str, dict[str, str]] = {
    "fr": {
        "title": "Session analysée",
        "one_match": "Session d'un match analysée",
        "matches": "Session de {matches} matchs analysée",
        "not_compared": "{session} : ton rapport est prêt.",
        "none": "{session} : rien ne ressort.",
        "one": "{session} : 1 priorité, {label}.",
        "one_unnamed": "{session} : 1 priorité.",
        "many": "{session} : {count} priorités, dont {label}.",
        "many_unnamed": "{session} : {count} priorités.",
        "open": "Ouvrir le rapport",
        "test_title": "Message d'essai",
        "test": "Ça marche : le résumé de tes sessions arrivera ici.",
        "test_open": "Ouvrir les réglages",
    },
    "en": {
        "title": "Session analysed",
        "one_match": "Session of 1 match analysed",
        "matches": "Session of {matches} matches analysed",
        "not_compared": "{session}: your report is ready.",
        "none": "{session}: nothing stands out.",
        "one": "{session}: 1 priority, {label}.",
        "one_unnamed": "{session}: 1 priority.",
        "many": "{session}: {count} priorities, including {label}.",
        "many_unnamed": "{session}: {count} priorities.",
        "open": "Open the report",
        "test_title": "Test message",
        "test": "It works: the summary of your sessions will arrive here.",
        "test_open": "Open the settings",
    },
}


@dataclass(frozen=True)
class Summary:
    title: str
    body: str
    path: str
    """The page it leads to, on the site: `/sessions/<id>` for a report."""
    open: str


def summary(
    locale: str,
    session_id: uuid.UUID,
    matches: int,
    priorities: Sequence[str],
    *,
    compared: bool = True,
) -> Summary:
    """The message of a session of `matches` matches whose priorities are the rules
    `priorities`, in order; `compared`: whether it has a reference."""
    texts = TEXTS.get(locale, TEXTS["en"])
    session = texts["one_match"] if matches == 1 else texts["matches"].format(matches=matches)
    label = LABELS.get(locale, LABELS["en"]).get(priorities[0]) if priorities else None
    key = "none" if not priorities else "one" if len(priorities) == 1 else "many"
    if priorities and label is None:
        key += "_unnamed"
    if not compared:
        key = "not_compared"
    body = texts[key].format(session=session, count=len(priorities), label=label)
    return Summary(texts["title"], body, f"/sessions/{session_id}", texts["open"])


def summary_of_test(locale: str) -> Summary:
    """The message a player sends themselves from their settings, where it leads back."""
    texts = TEXTS.get(locale, TEXTS["en"])
    return Summary(texts["test_title"], texts["test"], "/settings", texts["test_open"])


def push_message(found: Summary, kind: str, about: uuid.UUID) -> dict[str, Any]:
    """What the app's service worker receives: it shows `title` and `body`, and opens `url` (a
    path of its own site) when the notification is clicked. `kind`: a `session`'s
    report or a `test`, whose id is `about`; a later message about the same one replaces it."""
    return {
        "kind": kind,
        "title": found.title,
        "body": found.body,
        "url": found.path,
        "tag": f"{kind}-{about}",
    }


def discord_message(found: Summary, site: str | None) -> dict[str, Any]:
    """The direct message: one embed, with the link to the report when the site's address is
    known."""
    embed: dict[str, Any] = {
        "title": found.title,
        "description": found.body,
        "color": COLOR,
    }
    if site:
        embed["url"] = f"{site}{found.path}"
        embed["description"] += f"\n\n[{found.open}]({site}{found.path})"
    return {"embeds": [embed]}


def _queue(
    conn: psycopg.Connection[Any],
    steam_id: int,
    payload: dict[str, Any],
    *,
    at: dt.datetime | None = None,
    delay: dt.timedelta = dt.timedelta(0),
    keep_counts: bool = False,
) -> None:
    """The one `notify_session` job waiting for the player: at `at` (else `delay` from now), or
    later if one was already waiting until later. `keep_counts`: with what that one had already
    waited and tried, unless `at` is still to come (nothing was waited for yet)."""
    conn.execute(
        """
        WITH gone AS (
            DELETE FROM job
            WHERE kind = 'notify_session' AND status = 'queued'
              AND payload->>'steam_id' = %(steam)s
            RETURNING run_at, payload)
        INSERT INTO job (kind, payload, max_attempts, run_at)
        SELECT 'notify_session',
               CASE WHEN %(keep)s AND %(at)s::timestamptz <= now()
                    THEN coalesce((SELECT payload FROM gone ORDER BY run_at DESC LIMIT 1), '{}')
                    ELSE '{}' END || %(payload)s, 3,
               greatest(coalesce(%(at)s::timestamptz, now() + %(delay)s::interval),
                        (SELECT max(run_at) FROM gone))
        """,
        {
            "steam": str(steam_id),
            "payload": Jsonb({**payload, "steam_id": str(steam_id)}),
            "at": at,
            "delay": delay,
            "keep": keep_counts,
        },
    )


NOT_WITHDRAWN = (
    "NOT EXISTS (SELECT 1 FROM consent_current cc WHERE cc.user_id = u.id AND NOT cc.analysis)"
)
"""A SQL condition: the user `u` did not withdraw their consent. Their own matches are computed
again without those that leave their sessions: nobody writes to them about it."""


LATE_DEMO = """
EXISTS (
    SELECT 1 FROM play_session_match sm
    JOIN match m ON m.id = sm.match_id
    JOIN match_source ms ON ms.match_id = m.id AND ms.kind = 'valve_bot'
    JOIN app_user me ON me.steam_id = s.steam_id
    JOIN ingest_source src ON src.user_id = me.id AND src.kind = 'valve_bot'
        AND src.created_at < coalesce(m.ended_at, m.played_at)
    JOIN job j ON j.kind = 'download' AND j.payload->>'match_id' = m.id::text
    WHERE sm.session_id = s.id
      AND ms.received_at < coalesce(m.ended_at, m.played_at) + %(recent)s
      AND j.status = 'done' AND j.finished_at > now() - %(just_given)s
      AND j.finished_at > coalesce(m.ended_at, m.played_at) + %(close)s)
"""
"""A SQL condition: Valve has just given the demo of a match of the session `s`, too late for its
report to leave on time, though the collector had found the match soon after it was played. Not a
new player's past matches (played before the collector followed them, even if it followed someone
they played with), nor the demo of a match analysed again (it is not new). By the date of the
collector's source, not the match's: somebody may have sent the demo later, and the two merged."""
REPORTABLE = f"""
(s.ended_at > now() - %(recent)s OR (s.ended_at > now() - %(late)s AND {LATE_DEMO}))
"""
"""A SQL condition: the session `s` is recent enough to be reported."""
REPORTABLE_VALUES = {
    "recent": RECENT,
    "late": LATE,
    "just_given": JUST_GIVEN,
    "close": CLOSE_AFTER,
}


def schedule(conn: psycopg.Connection[Any], steam_id: int, session_id: uuid.UUID) -> bool:
    """Called by the `session` job once it wrote the session `session_id`: queues (or pushes back)
    the player's `notify_session` job when they turned a channel on and the session is recent.
    Returns whether it did."""
    ended = conn.execute(
        f"""
        SELECT s.ended_at FROM play_session s
        JOIN app_user u ON u.steam_id = s.steam_id AND u.deleted_at IS NULL
        JOIN notification_setting n ON n.user_id = u.id AND (n.push OR n.discord)
        WHERE s.id = %(session)s AND s.steam_id = %(steam)s
          AND {NOT_WITHDRAWN} AND {REPORTABLE}
        """,
        {"session": session_id, "steam": steam_id, **REPORTABLE_VALUES},
    ).fetchone()
    if ended is None:
        return False
    _queue(conn, steam_id, {}, at=ended[0] + CLOSE_AFTER, keep_counts=True)
    return True


def _now(conn: psycopg.Connection[Any]) -> dt.datetime:
    row = conn.execute("SELECT now()").fetchone()
    assert row is not None
    found: dt.datetime = row[0]
    return found


def forget(conn: psycopg.Connection[Any]) -> int:
    """Deletes the records of what was sent older than `KEEP`, and the tests older than
    `TEST_KEEP` (a periodic task of the worker); returns how many reports."""
    conn.execute("DELETE FROM notification_test WHERE asked_at < now() - %s", (TEST_KEEP,))
    return conn.execute(
        "DELETE FROM notification_sent WHERE sent_at < now() - %s", (KEEP,)
    ).rowcount


@dataclass(frozen=True)
class Retry:
    delay: dt.timedelta
    payload: dict[str, Any]


def _after(payload: dict[str, Any], rate_limited: float | None) -> Retry | None:
    """The retry after a failure for now (a 429 when `rate_limited` is its wait), or None once
    the tries are used up."""
    tries, waits = int(payload.get("try", 0)), int(payload.get("waits", 0))
    if rate_limited is not None and waits < MAX_RATE_WAITS:
        return Retry(dt.timedelta(seconds=rate_limited), {**payload, "waits": waits + 1})
    tries += 1
    if tries >= MAX_TRIES:
        return None
    return Retry(queue.backoff(tries), {**payload, "try": tries})


Record = Callable[[psycopg.Connection[Any]], str | Retry]
"""What remains to do of a message sent: write what its answer said, and give the outcome, or when
to try again. Apart, so that every channel is called first: a row written is held until the job
ends, and a slow service must not hold the player's settings or their devices meanwhile."""


def _failed(payload: dict[str, Any]) -> Record:
    """The record of a call that broke, with nothing to write."""
    return lambda conn: _after(payload, None) or "failed"


@dataclass(frozen=True)
class Player:
    user_id: uuid.UUID
    push: bool
    discord: bool
    locale: str
    discord_user_id: str | None


@dataclass(frozen=True)
class Session:
    id: uuid.UUID
    started_at: dt.datetime
    ended_at: dt.datetime
    compared: bool
    """Whether it has a reference."""
    matches: int
    match_ids: list[uuid.UUID]


MAY_JOIN = """
(m.played_at IS NULL OR (m.played_at <= %(until)s
    AND coalesce(m.ended_at, m.played_at + interval '1 hour') >= %(from)s))
"""
"""A SQL condition: the match `m` may join the session, from `sessions.GAP` before it to as long
after, or its date is not known. Without its end, it is given an hour."""


@dataclass(frozen=True)
class NotifyJob:
    """`notify_session`: reports the player's latest session on their channels."""

    vapid: webpush.Vapid | None = None
    bot_token: str | None = field(default=None, repr=False)
    site_url: str | None = None
    checks_faceit: bool = False
    """Whether this worker reads the players' FACEIT ELO (`faceit_check`)."""
    push_transport: webpush.Transport = webpush.https
    discord_transport: discord_user.Transport = discord_user.https

    @classmethod
    def from_env(cls, site_url: str | None) -> NotifyJob:
        """The channels this worker can send on: Web Push with the VAPID keys, Discord with
        `UNTRADED_DISCORD_BOT_TOKEN`."""
        try:
            vapid = webpush.Vapid.from_env()
        except ValueError as error:
            log.warning("%s: the app notifications are off", error)
            vapid = None
        token = os.environ.get("UNTRADED_DISCORD_BOT_TOKEN", "").strip() or None
        if vapid is None:
            log.info("no VAPID keys: the app notifications are off")
        if token is None:
            log.info("no UNTRADED_DISCORD_BOT_TOKEN: the Discord direct messages are off")
        return cls(
            vapid=vapid,
            bot_token=token,
            site_url=site_url,
            checks_faceit=faceit_data.from_env() is not None,
        )

    def __call__(self, conn: psycopg.Connection[Any], job: Job) -> None:
        steam_id = int(job.payload["steam_id"])
        locked = conn.execute(
            "SELECT pg_try_advisory_xact_lock(%s, hashtext(%s))", (LOCK, str(steam_id))
        ).fetchone()
        if locked is None or not locked[0]:
            # Another job of the player runs; it may have read an older session: look again.
            _queue(conn, steam_id, job.payload, delay=RECHECK)
            return
        player = self._player(conn, steam_id)
        if player is None:
            return
        channels = self._channels(player)
        if not channels:
            return
        waiting = [
            (session, due)
            for session in self._sessions(conn, steam_id)
            if (due := [c for c in channels if c not in self._done(conn, steam_id, session)])
        ]
        if not waiting:
            return
        session, due = waiting[0]
        now = _now(conn)
        if now < session.ended_at + CLOSE_AFTER:
            _queue(conn, steam_id, job.payload, at=session.ended_at + CLOSE_AFTER)
            return
        waited = {k: int(job.payload.get(k, 0)) for k in ("pending", "level")}
        left = (MAX_WAITS - waited["pending"]) * RECHECK
        if left > dt.timedelta(0):
            busy = self._busy(conn, steam_id, session, left)
            level = (
                not busy and waited["level"] < MAX_LEVEL_WAITS and self._awaits_level(conn, session)
            )
            if busy or level:
                counts = {"pending": waited["pending"] + 1, "level": waited["level"] + level}
                _queue(conn, steam_id, {**job.payload, **counts}, delay=RECHECK)
                return
        found = summary(
            player.locale,
            session.id,
            session.matches,
            self._priorities(conn, session),
            compared=session.compared,
        )
        retries: list[Retry] = []
        answers: list[tuple[str, Record]] = []
        for channel in due:
            # Read again: the calls before this one take a while, and the player may have turned
            # the channel off or unlinked their account, which the site then confirmed.
            now_player = self._player(conn, steam_id)
            if now_player is None or channel not in self._channels(now_player):
                continue
            player = now_player
            try:
                with conn.transaction():
                    record = (
                        self.push(
                            conn, player, push_message(found, "session", session.id), job.payload
                        )
                        if channel == "push"
                        else self.direct_message(player, found, job.payload)
                    )
            except Exception:
                # Never one channel's trouble in the way of the other: this one is tried again.
                log.exception("the %s report failed", channel)
                record = _failed(job.payload)
            answers.append((channel, record))
        for channel, record in answers:  # once every call is over (`Record`)
            try:
                with conn.transaction():
                    sent = record(conn)
            except Exception:
                # The message may have gone: not sent again for what could not be written of it.
                log.exception("the answer to the %s report was not kept", channel)
                sent = "failed"
            if isinstance(sent, Retry):
                retries.append(sent)
                continue
            conn.execute(
                "INSERT INTO notification_sent (session_id, steam_id, channel, match_ids, outcome) "
                "VALUES (%s, %s, %s, %s, %s) ON CONFLICT (session_id, channel) DO NOTHING",
                (session.id, steam_id, channel, session.match_ids, sent),
            )
            log.info("session report of a player: %s %s", channel, sent)
        if retries:
            later = max(retries, key=lambda r: r.delay)
            payload = {
                k: max(int(r.payload.get(k, 0)) for r in retries) for k in ("try", "waits")
            } | waited
            _queue(conn, steam_id, payload, delay=later.delay)
        elif len(waiting) > 1:  # a session with a late demo, behind the evening's
            _queue(conn, steam_id, {}, delay=RECHECK)

    def _channels(self, player: Player) -> list[str]:
        # The app first: if the worker dies before the job ends, what was sent is sent again. On a
        # device, the second takes the place of the first; Discord would show two messages.
        found = []
        if player.push and self.vapid is not None:
            found.append("push")
        if player.discord and player.discord_user_id and self.bot_token is not None:
            found.append("discord")
        return found

    @staticmethod
    def _player(conn: psycopg.Connection[Any], steam_id: int) -> Player | None:
        row = conn.execute(
            f"""
            SELECT u.id, s.push, s.discord, s.locale, s.discord_user_id
            FROM app_user u JOIN notification_setting s ON s.user_id = u.id
            WHERE u.steam_id = %s AND u.deleted_at IS NULL AND {NOT_WITHDRAWN}
            FOR KEY SHARE OF u
            """,
            (steam_id,),
        ).fetchone()
        return Player(*row) if row else None

    @staticmethod
    def _sessions(conn: psycopg.Connection[Any], steam_id: int) -> list[Session]:
        """The sessions to report, the last one first: the player's latest, and those a late demo
        has just completed, which the player may have played others since."""
        rows = conn.execute(
            f"""
            SELECT s.id, s.started_at, s.ended_at, s.reference_kind <> 'none',
                   s.matches,
                   array(SELECT sm.match_id FROM play_session_match sm WHERE sm.session_id = s.id)
            FROM play_session s
            WHERE s.steam_id = %(steam)s AND s.ended_at > now() - %(late)s
              AND {REPORTABLE} AND ({LATE_DEMO} OR s.id = (
                SELECT l.id FROM play_session l WHERE l.steam_id = %(steam)s
                ORDER BY l.ended_at DESC, l.id LIMIT 1))
            ORDER BY s.ended_at DESC, s.id
            """,
            {"steam": steam_id, **REPORTABLE_VALUES},
        ).fetchall()
        return [Session(*row) for row in rows]

    @staticmethod
    def _done(conn: psycopg.Connection[Any], steam_id: int, session: Session) -> set[str]:
        """The channels that already had this session's report. By its id too: a session can keep
        it and lose the matches it was reported with."""
        rows = conn.execute(
            "SELECT channel FROM notification_sent WHERE steam_id = %s "
            "AND (match_ids && %s OR session_id = %s)",
            (steam_id, session.match_ids, session.id),
        ).fetchall()
        return {row[0] for row in rows}

    @staticmethod
    def _busy(
        conn: psycopg.Connection[Any], steam_id: int, session: Session, left: dt.timedelta
    ) -> bool:
        """Whether something that may change this session's report can still arrive in the time
        `left` to wait: a `session` job waiting or running, or a match one of the player's sources
        brought lately, not analysed yet. Only for a match that may join the session (or
        whose date is not known), and not one Valve will be asked for again only later than that
        (`demo_request.next_ask_at`; null while its link is being tried). Not the older reports a
        shared match changes (`sessions.BACKFILL`): they may take hours."""
        # Here, not at the top: `sessions` imports this module.
        from untraded_worker.sessions import GAP

        row = conn.execute(
            f"""
            SELECT EXISTS (
                SELECT 1 FROM job j
                LEFT JOIN match m ON m.id = (j.payload->>'match_id')::uuid
                WHERE j.kind = 'session' AND j.status IN ('queued', 'running')
                  AND j.priority >= 0 AND j.payload->>'steam_id' = %(text)s AND {MAY_JOIN})
            OR EXISTS (
                SELECT 1 FROM match m
                JOIN match_source ms ON ms.match_id = m.id AND ms.rejected IS NULL
                JOIN ingest_source src ON src.id = ms.source_id
                JOIN app_user u ON u.id = src.user_id
                LEFT JOIN demo_request r ON r.match_id = m.id
                WHERE u.steam_id = %(steam)s AND m.status IN ('pending', 'downloading', 'parsing')
                  AND m.created_at > now() - %(late)s AND {MAY_JOIN}
                  AND (r.next_ask_at IS NULL OR r.next_ask_at <= now() + %(left)s))
            """,
            {
                "text": str(steam_id),
                "steam": steam_id,
                "late": LATE,
                "left": left,
                "from": session.started_at - GAP,
                "until": session.ended_at + GAP,
            },
        ).fetchone()
        return bool(row and row[0])

    def _awaits_level(self, conn: psycopg.Connection[Any], session: Session) -> bool:
        """Whether the session may soon get the reference it lacks, and its priorities with it:
        FACEIT matches only, one of them not checked yet, a FACEIT band is published, and the
        player agreed to a text that says FACEIT is asked (else the match waits for that). The check
        gives the player's ELO, and the session is computed again
        (`faceit_check.queue_leveled`)."""
        if session.compared or not self.checks_faceit:
            return False
        row = conn.execute(
            f"""
            SELECT bool_and(m.mode = 'faceit') AND bool_or(c.match_id IS NULL)
                   AND EXISTS (SELECT 1 FROM level_reference l WHERE l.mode = 'faceit')
                   AND EXISTS (
                       SELECT 1 FROM play_session s
                       JOIN app_user u ON u.steam_id = s.steam_id AND u.deleted_at IS NULL
                       JOIN consent_current cc ON cc.user_id = u.id AND cc.analysis
                           AND {tells_of_faceit_sql("cc.text_version")}
                       WHERE s.id = sm.session_id)
            FROM play_session_match sm
            JOIN match m ON m.id = sm.match_id
            LEFT JOIN faceit_match_check c ON c.match_id = m.id
            WHERE sm.session_id = %s
            GROUP BY sm.session_id
            """,
            (session.id,),
        ).fetchone()
        return bool(row and row[0])

    @staticmethod
    def _priorities(conn: psycopg.Connection[Any], session: Session) -> list[str]:
        return [
            str(row[0])
            for row in conn.execute(
                "SELECT rule_id FROM advice WHERE session_id = %s AND priority <= %s "
                "ORDER BY priority",
                (session.id, PRIORITIES),
            ).fetchall()
        ]

    def push(
        self,
        conn: psycopg.Connection[Any],
        player: Player,
        message: dict[str, Any],
        payload: dict[str, Any],
        ttl: int = webpush.TTL,
    ) -> Record:
        """Sends the message to the player's devices: what to write of it, and the outcome."""
        assert self.vapid is not None
        devices = conn.execute(
            "SELECT id, endpoint, p256dh, auth FROM push_subscription WHERE user_id = %s "
            "ORDER BY created_at DESC, id LIMIT %s",
            (player.user_id, MAX_DEVICES),
        ).fetchall()
        transient, rate_limited = 0, None
        delivered: list[uuid.UUID] = []
        gone: list[tuple[uuid.UUID, str, str]] = []
        for device, endpoint, p256dh, auth in devices:
            subscription = webpush.Subscription(endpoint, p256dh, auth)
            try:
                webpush.send(self.vapid, subscription, message, self.push_transport, ttl=ttl)
            except (webpush.SubscriptionGoneError, webpush.InvalidSubscriptionError) as error:
                log.info("a push device is gone (%s): deleted", error)
                gone.append((device, p256dh, auth))
                continue
            except webpush.PushRefusedError as error:
                log.warning("a push service refuses the message (%s)", error)
                continue
            except webpush.PushRateLimitedError as error:
                transient += 1
                rate_limited = max(rate_limited or 0.0, error.retry_after)
                continue
            except webpush.PushError as error:
                log.warning("a push was not delivered (%s)", error)
                transient += 1
                continue
            except Exception:
                # One device's trouble (a library's error on its keys) is not the others'.
                log.exception("a push failed")
                transient += 1
                continue
            delivered.append(device)

        def record(conn: psycopg.Connection[Any]) -> str | Retry:
            return _keep_push(conn, player, payload, delivered, gone, transient, rate_limited)

        return record

    def direct_message(self, player: Player, found: Summary, payload: dict[str, Any]) -> Record:
        """Sends the message by the Discord bot: what to write of it, and the outcome."""
        assert self.bot_token is not None
        assert player.discord_user_id is not None
        reached: str | Retry = "sent"
        try:
            discord_user.send_dm(
                self.bot_token,
                player.discord_user_id,
                discord_message(found, self.site_url),
                self.discord_transport,
            )
        except discord_user.CannotMessageError as error:
            log.info("the bot cannot write to a player on Discord (%s)", error)
            reached = "unreachable"
        except discord_user.RefusedError as error:
            log.warning("Discord refuses the bot's direct message (%s)", error)
            reached = "failed"
        except discord.RateLimitedError as error:
            reached = _after(payload, error.retry_after) or "failed"
        except discord.DiscordError as error:
            log.warning("a Discord direct message was not sent (%s)", error)
            reached = _after(payload, None) or "failed"

        def record(conn: psycopg.Connection[Any]) -> str | Retry:
            if reached in ("sent", "unreachable"):
                conn.execute(
                    "UPDATE notification_setting SET discord_unreachable = %(shut)s "
                    "WHERE user_id = %(user)s AND discord_user_id = %(account)s "
                    "AND discord_unreachable IS DISTINCT FROM %(shut)s",
                    {
                        "shut": reached == "unreachable",
                        "user": player.user_id,
                        "account": player.discord_user_id,  # not one linked meanwhile
                    },
                )
            return reached

        return record


def _keep_push(
    conn: psycopg.Connection[Any],
    player: Player,
    payload: dict[str, Any],
    delivered: list[uuid.UUID],
    gone: list[tuple[uuid.UUID, str, str]],
    transient: int,
    rate_limited: float | None,
) -> str | Retry:
    """What the push services answered: the devices that are gone, the others' last message."""
    for keys in gone:  # not one the browser renewed meanwhile, under the same id
        conn.execute(
            "DELETE FROM push_subscription WHERE id = %s AND p256dh = %s AND auth = %s", keys
        )
    conn.execute("UPDATE push_subscription SET last_ok_at = now() WHERE id = ANY(%s)", (delivered,))
    if delivered:
        return "sent"
    if transient:
        retry = _after(payload, rate_limited)
        return retry if retry is not None else "failed"
    left = conn.execute(
        "SELECT count(*) FROM push_subscription WHERE user_id = %s", (player.user_id,)
    ).fetchone()
    return "no_device" if not left or not left[0] else "failed"


@dataclass(frozen=True)
class NotifyTestJob:
    """`notify_test`: the message a player sends themselves, on one channel."""

    sender: NotifyJob

    def __call__(self, conn: psycopg.Connection[Any], job: Job) -> None:
        test_id = uuid.UUID(str(job.payload["test_id"]))
        # A withdrawn consent does not matter here: it is about their matches, and they ask.
        row = conn.execute(
            """
            SELECT t.channel, t.expires_at <= now(),
                   u.id, s.push, s.discord, s.locale, s.discord_user_id
            FROM notification_test t
            JOIN app_user u ON u.id = t.user_id AND u.deleted_at IS NULL
            JOIN notification_setting s ON s.user_id = u.id
            WHERE t.id = %s AND t.outcome IS NULL
            FOR UPDATE OF t FOR KEY SHARE OF u
            """,
            (test_id,),
        ).fetchone()
        if row is None:
            return  # erased meanwhile
        channel, expired, player = str(row[0]), bool(row[1]), Player(*row[2:])
        outcome = "expired" if expired else self._send(conn, player, channel, test_id)
        conn.execute("UPDATE notification_test SET outcome = %s WHERE id = %s", (outcome, test_id))
        log.info("test message of a player: %s %s", channel, outcome)

    def _send(
        self, conn: psycopg.Connection[Any], player: Player, channel: str, test_id: uuid.UUID
    ) -> str:
        if (self.sender.vapid if channel == "push" else self.sender.bot_token) is None:
            return "unavailable"
        if not (player.push if channel == "push" else player.discord):
            return "failed"  # turned off since they asked
        found = summary_of_test(player.locale)
        try:
            with conn.transaction():
                record = (
                    self.sender.push(
                        conn, player, push_message(found, "test", test_id), {}, TEST_TTL_S
                    )
                    if channel == "push"
                    else self.sender.direct_message(player, found, {})
                )
                sent = record(conn)
        except Exception:
            log.exception("a test message failed")
            return "failed"
        # Never tried again: the player reads the answer now, and can ask again.
        return "failed" if isinstance(sent, Retry) else sent
