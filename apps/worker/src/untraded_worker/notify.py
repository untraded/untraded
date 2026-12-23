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
player's latest session, if:
- it ended less than `RECENT` ago: analysing old matches again (`untraded-worker reanalyze`), or
  importing a past month, sends nothing;
- nothing of the player is still on its way (a match of their sources being downloaded or
  parsed, a `session` job waiting): the job comes back `RECHECK` later, `MAX_WAITS` times at most;
- no message already went to that channel for a session holding one of its matches: a session
  recomputed or grown by a late match (a new id) is not reported twice (`notification_sent`).

The text is in the player's language, neutral: how many matches, how many priorities, and the
title of the first one (`LABELS`); no other player is named. The link is the session's report:
relative in a push (the app opens it on its own site), on `UNTRADED_SITE_URL` in Discord (none
when unset).

Answers: a push service that no longer knows a device (404, 410) makes it go; a Discord user the
bot cannot write to (no server in common, direct messages closed) is marked `discord_unreachable`
for the site to explain. A 429 waits as long as asked; another failure is tried again later,
`MAX_TRIES` times in all, then recorded as `failed`. Without the VAPID keys, or without
`UNTRADED_DISCORD_BOT_TOKEN`, that channel is off on this worker and nothing is recorded for it.
"""

from __future__ import annotations

import datetime as dt
import logging
import os
import uuid
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any

import psycopg
from psycopg.types.json import Jsonb

from untraded.advice import PRIORITIES
from untraded_store import discord, discord_user, webpush
from untraded_worker import queue
from untraded_worker.discord_message import COLOR
from untraded_worker.queue import Job

log = logging.getLogger("untraded.worker")

CLOSE_AFTER = dt.timedelta(hours=2, minutes=30)
"""After the end of a session's last match, when it is reported: the hour a next match may start
in (`sessions.GAP`), about one more for that match to be played (overtime included), and half an
hour for it to be found, downloaded and parsed. A match later still makes a grown session that is
not reported again: the report is one per evening, and came with what was known."""
RECENT = dt.timedelta(hours=24)
"""A session that ended longer ago is never reported."""
RECHECK = dt.timedelta(minutes=10)
MAX_WAITS = 12
"""Times the job waits for a match of the player still on its way, then reports what it has."""
MAX_TRIES = 5
MAX_RATE_WAITS = 10
MAX_DEVICES = 10
"""Devices kept per player (`save_push_subscription`): the oldest go."""
KEEP = dt.timedelta(days=30)
"""How long a record of what was sent is kept: far longer than `RECENT`."""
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
        "none": "{session} : rien ne ressort.",
        "one": "{session} : 1 priorité, {label}.",
        "one_unnamed": "{session} : 1 priorité.",
        "many": "{session} : {count} priorités, dont {label}.",
        "many_unnamed": "{session} : {count} priorités.",
        "open": "Ouvrir le rapport",
    },
    "en": {
        "title": "Session analysed",
        "one_match": "Session of 1 match analysed",
        "matches": "Session of {matches} matches analysed",
        "none": "{session}: nothing stands out.",
        "one": "{session}: 1 priority, {label}.",
        "one_unnamed": "{session}: 1 priority.",
        "many": "{session}: {count} priorities, including {label}.",
        "many_unnamed": "{session}: {count} priorities.",
        "open": "Open the report",
    },
}


@dataclass(frozen=True)
class Summary:
    title: str
    body: str
    path: str
    """The report's path on the site: `/sessions/<id>`."""
    open: str


def summary(locale: str, session_id: uuid.UUID, matches: int, priorities: Sequence[str]) -> Summary:
    """The message of a session of `matches` matches whose priorities are the rules
    `priorities`, in order."""
    texts = TEXTS.get(locale, TEXTS["en"])
    session = texts["one_match"] if matches == 1 else texts["matches"].format(matches=matches)
    label = LABELS.get(locale, LABELS["en"]).get(priorities[0]) if priorities else None
    key = "none" if not priorities else "one" if len(priorities) == 1 else "many"
    if priorities and label is None:
        key += "_unnamed"
    body = texts[key].format(session=session, count=len(priorities), label=label)
    return Summary(texts["title"], body, f"/sessions/{session_id}", texts["open"])


def push_message(found: Summary, session_id: uuid.UUID) -> dict[str, Any]:
    """What the app's service worker receives: it shows `title` and `body`, and opens `url` (a
    path of its own site) when the notification is clicked."""
    return {
        "kind": "session",
        "title": found.title,
        "body": found.body,
        "url": found.path,
        "tag": f"session-{session_id}",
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
) -> None:
    """The one `notify_session` job waiting for the player: at `at` (else `delay` from now), or
    later if one was already waiting until later."""
    conn.execute(
        """
        WITH gone AS (
            DELETE FROM job
            WHERE kind = 'notify_session' AND status = 'queued'
              AND payload->>'steam_id' = %(steam)s
            RETURNING run_at)
        INSERT INTO job (kind, payload, max_attempts, run_at)
        SELECT 'notify_session', %(payload)s, 3,
               greatest(coalesce(%(at)s::timestamptz, now() + %(delay)s::interval),
                        (SELECT max(run_at) FROM gone))
        """,
        {
            "steam": str(steam_id),
            "payload": Jsonb({**payload, "steam_id": str(steam_id)}),
            "at": at,
            "delay": delay,
        },
    )


NOT_WITHDRAWN = (
    "NOT EXISTS (SELECT 1 FROM consent_current cc WHERE cc.user_id = u.id AND NOT cc.analysis)"
)
"""A SQL condition: the user `u` did not withdraw their consent. Their own matches are computed
again without those that leave their sessions: nobody writes to them about it."""


def schedule(conn: psycopg.Connection[Any], steam_id: int, ended_at: dt.datetime) -> bool:
    """Called by the `session` job once it wrote a session that ended at `ended_at`: queues (or
    pushes back) the player's `notify_session` job when they turned a channel on and the session
    is recent. Returns whether it did."""
    on = conn.execute(
        f"""
        SELECT 1 FROM notification_setting s JOIN app_user u ON u.id = s.user_id
        WHERE u.steam_id = %s AND u.deleted_at IS NULL AND (s.push OR s.discord)
          AND {NOT_WITHDRAWN} AND %s > now() - %s
        """,
        (steam_id, ended_at, RECENT),
    ).fetchone()
    if on is None:
        return False
    _queue(conn, steam_id, {}, at=ended_at + CLOSE_AFTER)
    return True


def _now(conn: psycopg.Connection[Any]) -> dt.datetime:
    row = conn.execute("SELECT now()").fetchone()
    assert row is not None
    found: dt.datetime = row[0]
    return found


def forget(conn: psycopg.Connection[Any]) -> int:
    """Deletes the records of what was sent older than `KEEP` (a periodic task of the worker);
    returns how many."""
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
    ended_at: dt.datetime
    matches: int
    match_ids: list[uuid.UUID]


@dataclass(frozen=True)
class NotifyJob:
    """`notify_session`: reports the player's latest session on their channels."""

    vapid: webpush.Vapid | None = None
    bot_token: str | None = field(default=None, repr=False)
    site_url: str | None = None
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
        return cls(vapid=vapid, bot_token=token, site_url=site_url)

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
        session = self._latest(conn, steam_id)
        if session is None:
            return
        now = _now(conn)
        if session.ended_at < now - RECENT:
            return
        if now < session.ended_at + CLOSE_AFTER:
            _queue(conn, steam_id, job.payload, at=session.ended_at + CLOSE_AFTER)
            return
        waits = int(job.payload.get("pending", 0))
        if waits < MAX_WAITS and self._busy(conn, steam_id):
            _queue(conn, steam_id, {**job.payload, "pending": waits + 1}, delay=RECHECK)
            return
        done = {
            row[0]
            for row in conn.execute(
                "SELECT channel FROM notification_sent WHERE steam_id = %s AND match_ids && %s",
                (steam_id, session.match_ids),
            ).fetchall()
        }
        due = [c for c in channels if c not in done]
        if not due:
            return
        found = summary(player.locale, session.id, session.matches, self._priorities(conn, session))
        retries: list[Retry] = []
        for channel in due:
            try:
                with conn.transaction():
                    sent = (
                        self._push(conn, player, session, found, job.payload)
                        if channel == "push"
                        else self._discord(conn, player, found, job.payload)
                    )
            except Exception:
                # Never one channel's trouble in the way of the other: this one is tried again.
                log.exception("the %s report failed", channel)
                retry = _after(job.payload, None)
                sent = retry if retry is not None else "failed"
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
            } | {"pending": waits}
            _queue(conn, steam_id, payload, delay=later.delay)

    def _channels(self, player: Player) -> list[str]:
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
    def _latest(conn: psycopg.Connection[Any], steam_id: int) -> Session | None:
        row = conn.execute(
            """
            SELECT s.id, s.ended_at, s.matches,
                   array(SELECT sm.match_id FROM play_session_match sm WHERE sm.session_id = s.id)
            FROM play_session s WHERE s.steam_id = %s
            ORDER BY s.ended_at DESC, s.id LIMIT 1
            """,
            (steam_id,),
        ).fetchone()
        return Session(row[0], row[1], int(row[2]), list(row[3])) if row else None

    @staticmethod
    def _busy(conn: psycopg.Connection[Any], steam_id: int) -> bool:
        """Whether something of the player is still on its way: a `session` job waiting or
        running, or a match one of their sources brought in the last day, not analysed yet. Not the
        older reports a shared match changes (`sessions.BACKFILL`): they may take hours."""
        row = conn.execute(
            """
            SELECT EXISTS (
                SELECT 1 FROM job WHERE kind = 'session' AND status IN ('queued', 'running')
                  AND priority >= 0 AND payload->>'steam_id' = %(text)s)
            OR EXISTS (
                SELECT 1 FROM match m
                JOIN match_source ms ON ms.match_id = m.id AND ms.rejected IS NULL
                JOIN ingest_source src ON src.id = ms.source_id
                JOIN app_user u ON u.id = src.user_id
                WHERE u.steam_id = %(steam)s AND m.status IN ('pending', 'downloading', 'parsing')
                  AND m.created_at > now() - %(recent)s)
            """,
            {"text": str(steam_id), "steam": steam_id, "recent": RECENT},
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

    def _push(
        self,
        conn: psycopg.Connection[Any],
        player: Player,
        session: Session,
        found: Summary,
        payload: dict[str, Any],
    ) -> str | Retry:
        assert self.vapid is not None
        devices = conn.execute(
            "SELECT id, endpoint, p256dh, auth FROM push_subscription WHERE user_id = %s "
            "ORDER BY created_at DESC, id LIMIT %s",
            (player.user_id, MAX_DEVICES),
        ).fetchall()
        message = push_message(found, session.id)
        delivered, transient, rate_limited = 0, 0, None
        for device, endpoint, p256dh, auth in devices:
            subscription = webpush.Subscription(endpoint, p256dh, auth)
            try:
                webpush.send(self.vapid, subscription, message, self.push_transport)
            except (webpush.SubscriptionGoneError, webpush.InvalidSubscriptionError) as error:
                log.info("a push device is gone (%s): deleted", error)
                conn.execute("DELETE FROM push_subscription WHERE id = %s", (device,))
                continue
            except webpush.PushRefusedError as error:
                log.warning("a push service refuses the report (%s)", error)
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
            delivered += 1
            conn.execute("UPDATE push_subscription SET last_ok_at = now() WHERE id = %s", (device,))
        if delivered:
            return "sent"
        if transient:
            retry = _after(payload, rate_limited)
            return retry if retry is not None else "failed"
        left = conn.execute(
            "SELECT count(*) FROM push_subscription WHERE user_id = %s", (player.user_id,)
        ).fetchone()
        return "no_device" if not left or not left[0] else "failed"

    def _discord(
        self, conn: psycopg.Connection[Any], player: Player, found: Summary, payload: dict[str, Any]
    ) -> str | Retry:
        assert self.bot_token is not None
        assert player.discord_user_id is not None
        try:
            discord_user.send_dm(
                self.bot_token,
                player.discord_user_id,
                discord_message(found, self.site_url),
                self.discord_transport,
            )
        except discord_user.CannotMessageError as error:
            log.info("the bot cannot write to a player on Discord (%s)", error)
            conn.execute(
                "UPDATE notification_setting SET discord_unreachable = true WHERE user_id = %s",
                (player.user_id,),
            )
            return "unreachable"
        except discord_user.RefusedError as error:
            log.warning("Discord refuses the bot's direct message (%s)", error)
            return "failed"
        except discord.RateLimitedError as error:
            retry = _after(payload, error.retry_after)
            return retry if retry is not None else "failed"
        except discord.DiscordError as error:
            log.warning("a Discord direct message was not sent (%s)", error)
            retry = _after(payload, None)
            return retry if retry is not None else "failed"
        conn.execute(
            "UPDATE notification_setting SET discord_unreachable = false "
            "WHERE user_id = %s AND discord_unreachable",
            (player.user_id,),
        )
        return "sent"
