# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A team's report in its Discord channel (migration 0030, ADR 0012): the jobs that publish it
and that delete what was published.

`discord_post` (payload `{"workspace_id": "<uuid>"}`) is queued when a team match has just been
analysed (`queue_posts`, from the parse job only), for each team that sees it as its own (3
players of its roster on one side, or a demo sent for the team) and is linked to a webhook. It
publishes what is due for the team at that moment (`DUE`), under the lock of the link's row:
- mode `match`: one message per match, at once;
- mode `evening`: the job is queued `QUIET` (90 minutes) after the analysis, and publishes
  nothing if another match of the team was analysed since: that match's own job will publish
  them all, in one message.

Nothing is caught up. A match is published once, only if it was played after the link was made
and less than 24 hours ago: analysing old matches again (`untraded-worker reanalyze`), or
importing a past month, publishes nothing, and neither job queues one.

Discord's answers: a webhook it no longer knows (its error codes 10015 and 50027) is written on
the link (`webhook_gone`), and so is a request it refuses for good with another of its codes
(`webhook_unusable`: a forum channel's webhook, for one); nothing more is sent until a member
gives a new address or a test message passes. A 429 waits as
long as Discord asks; any other failure is tried again later, `MAX_TRIES` times in all, then
written as `discord_unreachable` (the next match tries again). Each of these queues a new job
and ends this one: what was already published stays recorded.

A message is recorded once Discord has accepted it. If the database is lost between the two,
the job runs again and the message is published twice: the one case where a match can be.

`discord_remove` (payload `{"removal_id": <id>}`) deletes in Discord the messages of a link that
was removed, or of a deleted team (`team_discord_removal`), a few at a time, then forgets the
sealed address. A webhook that is gone ends it: there is nothing left to delete with.

The webhook's address is opened with UNTRADED_SECRET_KEY only to make a call, and is never
logged. A worker without the key does not run these two kinds at all (`jobs.handlers`): their
jobs wait in the queue for a worker that has it, and nothing is lost meanwhile.
"""

from __future__ import annotations

import datetime as dt
import logging
import os
import uuid
from dataclasses import dataclass
from typing import Any

import psycopg
from psycopg.types.json import Jsonb

from untraded_store import discord
from untraded_store.secrets_box import secret_key
from untraded_worker import queue
from untraded_worker.discord_message import MatchReport, Tally, build
from untraded_worker.queue import Job

log = logging.getLogger("untraded.worker")

QUIET = dt.timedelta(minutes=90)
"""In `evening` mode, how long after a team's last match its message is published."""
RECENT = dt.timedelta(hours=24)
"""A match played longer ago is never published."""
MAX_TRIES = 5
"""Failed sends before the link is marked `discord_unreachable`."""
MAX_WAITS = 10
"""Waits asked by Discord (429) before one counts as a failed send."""
MAX_WAIT = dt.timedelta(hours=1)
STOPPED = ("webhook_gone", "webhook_unusable")
"""The errors of a link that stop its publications, until a member gives a new address or a
test message passes."""
BATCH = 1
"""Messages published by one job: the link's row is held for one call to Discord, and the rest
waits for the job queued next."""
DELETE_BATCH = 5
"""Messages deleted by one `discord_remove` job; it queues itself again for the rest."""
PAUSE = dt.timedelta(seconds=3)
"""Between two jobs of the same link: Discord limits each webhook to a few calls at a time."""

DUE = """
wm.reason::text IN ('team', 'roster') AND wm.our_team IS NOT NULL
AND coalesce(d.last_error, '') NOT IN ('webhook_gone', 'webhook_unusable')
AND m.status = 'ready' AND m.played_at IS NOT NULL
AND m.played_at > d.linked_at AND m.played_at > now() - %(recent)s
AND NOT EXISTS (SELECT 1 FROM team_discord_message p
                WHERE p.workspace_id = d.workspace_id AND p.match_ids @> ARRAY[m.id])"""
"""A SQL condition: the match `m`, which the linked team `d` sees (`wm`), is due in its channel.
It is the team's own match with a known side, analysed, played after the link was made and less
than `recent` ago, and in no message yet."""


def site_url() -> str | None:
    """`UNTRADED_SITE_URL`, where the site is reached, for the link to a match; None when unset
    (the message then has no link) or when it is no http(s) address."""
    value = os.environ.get("UNTRADED_SITE_URL", "").strip().rstrip("/")
    if not value:
        return None
    if not value.startswith(("https://", "http://")) or any(c.isspace() for c in value):
        log.warning("UNTRADED_SITE_URL is not an http(s) address: Discord reports have no link")
        return None
    return value


def key_from_env() -> bytes | None:
    """`UNTRADED_SECRET_KEY`, decoded; None when unset or not a key (no Discord report on this
    instance: the worker's other jobs do not need it)."""
    value = os.environ.get("UNTRADED_SECRET_KEY", "").strip()
    if not value:
        return None
    try:
        return secret_key(value)
    except ValueError as error:
        log.warning("%s: the teams' Discord reports are off", error)
        return None


def queue_posts(conn: psycopg.Connection[Any], match_id: uuid.UUID) -> int:
    """Queues the publication of the match for each linked team it is due for; returns how
    many. Called when a match has just been analysed, after `load.refresh_access`."""
    return conn.execute(
        f"""
        INSERT INTO job (kind, payload, max_attempts, run_at)
        SELECT 'discord_post', jsonb_build_object('workspace_id', d.workspace_id::text), 3,
               now() + CASE d.mode WHEN 'evening' THEN %(quiet)s ELSE interval '0' END
        FROM workspace_match wm
        JOIN team_discord d ON d.workspace_id = wm.workspace_id
        JOIN match m ON m.id = wm.match_id
        WHERE wm.match_id = %(match)s AND {DUE}
        """,
        {"match": match_id, "quiet": QUIET, "recent": RECENT},
    ).rowcount


def _again(
    conn: psycopg.Connection[Any], kind: str, payload: dict[str, Any], delay: dt.timedelta
) -> None:
    conn.execute(
        "INSERT INTO job (kind, payload, max_attempts, run_at) VALUES (%s, %s, 3, now() + %s)",
        (kind, Jsonb(payload), delay),
    )


@dataclass(frozen=True)
class Retry:
    """What to do after a send that failed: wait and try again, or give up."""

    delay: dt.timedelta | None
    """None: the tries are used up."""
    payload: dict[str, Any]


def after_failure(payload: dict[str, Any], error: discord.DiscordError) -> Retry:
    """The job to queue after `error` (a 429 or no usable answer), from this job's `payload`:
    Discord's own delay for a 429, a growing one otherwise; no delay once `MAX_TRIES` sends
    failed."""
    tries, waits = int(payload.get("try", 0)), int(payload.get("waits", 0))
    if isinstance(error, discord.RateLimitedError) and waits < MAX_WAITS:
        delay = min(dt.timedelta(seconds=error.retry_after), MAX_WAIT)
        return Retry(delay, {**payload, "waits": waits + 1})
    tries += 1
    if tries >= MAX_TRIES:
        return Retry(None, payload)
    return Retry(queue.backoff(tries), {**payload, "try": tries, "waits": 0})


def match_report(
    conn: psycopg.Connection[Any], match_id: uuid.UUID, our: str, row: tuple[Any, ...]
) -> MatchReport:
    """The numbers of one match from the side `our` (`A` or `B`); `row` is its map and score."""
    map_id, score_a, score_b = row
    ours, theirs = (score_a, score_b) if our == "A" else (score_b, score_a)
    sides = conn.execute(
        """
        SELECT count(*) FILTER (WHERE r.ct_team = %(our)s),
               count(*) FILTER (WHERE r.ct_team = %(our)s AND r.winner_team = %(our)s),
               count(*) FILTER (WHERE r.ct_team <> %(our)s),
               count(*) FILTER (WHERE r.ct_team <> %(our)s AND r.winner_team = %(our)s)
        FROM round r WHERE r.match_id = %(match)s AND r.winner_team IS NOT NULL
        """,
        {"match": match_id, "our": our},
    ).fetchone()
    assert sides is not None
    values = conn.execute(
        """
        SELECT v.metric_id, v.sub_key, v.cases, v.hits
        FROM team_metric_value v
        JOIN metric_current cur ON cur.metric_id = v.metric_id AND cur.version = v.version
        WHERE v.match_id = %(match)s AND v.team = %(our)s AND v.params_hash = 'default'
          AND v.metric_id IN ('team.post_plant', 'team.retake', 'team.trades')
        """,
        {"match": match_id, "our": our},
    ).fetchall()
    tallies = {"team.post_plant": Tally(), "team.retake": Tally(), "team.trades": Tally()}
    to_review = 0
    for metric, sub_key, cases, hits in values:
        if metric == "team.trades":
            if sub_key == "":  # a player's deaths; the other rows say who traded them
                tallies[metric] += Tally(hits, cases)
            continue
        tallies[metric] += Tally(hits, cases)
        us, sep, them = str(sub_key).partition("v")
        if sep and us.isdigit() and them.isdigit():
            favoured = int(us) >= int(them) if metric == "team.post_plant" else int(us) > int(them)
            if favoured:
                to_review += cases - hits
    return MatchReport(
        match_id=match_id,
        map=map_id,
        ours=int(ours or 0),
        theirs=int(theirs or 0),
        ct=Tally(sides[1], sides[0]),
        t=Tally(sides[3], sides[2]),
        post_plants=tallies["team.post_plant"],
        retakes=tallies["team.retake"],
        trades=tallies["team.trades"],
        to_review=to_review,
    )


@dataclass(frozen=True)
class PostJob:
    """`discord_post`: publishes what is due in a team's channel."""

    key: bytes
    site_url: str | None = None
    transport: discord.Transport = discord.https

    def __call__(self, conn: psycopg.Connection[Any], job: Job) -> None:
        team = uuid.UUID(str(job.payload["workspace_id"]))
        # The link's row is held while Discord is called: a second job of the team, a change of
        # the link or its removal wait for the answer (a few seconds at most), and none of them
        # sees a match half published. The team's own row is not locked here, so a deletion of
        # the team, which takes it first, never waits on this job in a circle.
        link = conn.execute(
            "SELECT d.webhook_sealed, d.webhook_id, d.mode, d.locale, d.last_error, w.name, "
            "w.slug::text FROM team_discord d JOIN workspace w ON w.id = d.workspace_id "
            "WHERE d.workspace_id = %s FOR UPDATE OF d",
            (team,),
        ).fetchone()
        if link is None or link[4] in STOPPED:
            return
        sealed, hook, mode, locale, _, name, slug = link
        due = conn.execute(
            f"""
            SELECT m.id, wm.our_team::text, m.map, m.score_a, m.score_b,
                   m.parsed_at + %(quiet)s - now()
            FROM workspace_match wm
            JOIN team_discord d ON d.workspace_id = wm.workspace_id
            JOIN match m ON m.id = wm.match_id
            WHERE wm.workspace_id = %(team)s AND {DUE}
            ORDER BY m.played_at, m.id
            """,
            {"team": team, "quiet": QUIET, "recent": RECENT},
        ).fetchall()
        if not due:
            return
        waits = [row[5] for row in due if row[5] is not None and row[5] > dt.timedelta(0)]
        if mode == "evening" and waits:
            # The evening is not over. The last match's own job publishes it; when there is
            # none (it was analysed while the webhook was marked gone), this one comes back.
            conn.execute(
                "INSERT INTO job (kind, payload, max_attempts, run_at) "
                "SELECT 'discord_post', %(payload)s, 3, now() + %(wait)s WHERE NOT EXISTS ("
                "SELECT 1 FROM job WHERE kind = 'discord_post' AND status = 'queued' "
                "AND payload->>'workspace_id' = %(team)s AND run_at > now())",
                {
                    "payload": Jsonb({"workspace_id": str(team)}),
                    "wait": max(waits),
                    "team": str(team),
                },
            )
            return
        try:
            webhook = discord.open_sealed(self.key, sealed, team)
        except discord.SealedError:
            # Sealed with another key: only a new address repairs it.
            log.warning("team %s: its Discord webhook cannot be opened with this key", team)
            self._failed(conn, team, "webhook_gone")
            return
        reports = [match_report(conn, row[0], row[1], row[2:5]) for row in due]
        batches = [reports] if mode == "evening" else [[r] for r in reports]
        for batch in batches[:BATCH]:
            payload = build(str(name), str(slug), str(locale), batch, self.site_url)
            try:
                message = discord.post(webhook, payload, self.transport)
            except discord.WebhookGoneError:
                log.warning("team %s: Discord no longer knows its webhook", team)
                self._failed(conn, team, "webhook_gone")
                return
            except discord.WebhookUnusableError as error:
                # Refused for good: the same message would be refused again.
                log.warning("team %s: Discord refuses its report (%s)", team, error)
                self._failed(conn, team, "webhook_unusable")
                return
            except discord.DiscordError as error:
                retry = after_failure(job.payload, error)
                log.warning("team %s: its Discord report was not published (%s)", team, error)
                if retry.delay is None:
                    self._failed(conn, team, "discord_unreachable")
                else:
                    _again(conn, "discord_post", retry.payload, retry.delay)
                return
            conn.execute(
                "INSERT INTO team_discord_message (workspace_id, webhook_id, message_id, "
                "match_ids) VALUES (%s, %s, %s, %s)",
                (team, hook, message, [r.match_id for r in batch]),
            )
            conn.execute(
                "UPDATE team_discord SET last_posted_at = now(), last_error = NULL, "
                "last_error_at = NULL WHERE workspace_id = %s",
                (team,),
            )
            log.info("team %s: %d match(es) reported in its Discord channel", team, len(batch))
        if len(batches) > BATCH:
            _again(conn, "discord_post", {"workspace_id": str(team)}, PAUSE)

    @staticmethod
    def _failed(conn: psycopg.Connection[Any], team: uuid.UUID, code: str) -> None:
        conn.execute(
            "UPDATE team_discord SET last_error = %s, last_error_at = now() "
            "WHERE workspace_id = %s",
            (code, team),
        )


@dataclass(frozen=True)
class RemoveJob:
    """`discord_remove`: deletes in Discord the messages of a link that was removed."""

    key: bytes
    transport: discord.Transport = discord.https

    def __call__(self, conn: psycopg.Connection[Any], job: Job) -> None:
        removal = int(job.payload["removal_id"])
        row = conn.execute(
            "SELECT workspace_id, webhook_sealed, message_ids FROM team_discord_removal "
            "WHERE id = %s FOR UPDATE",
            (removal,),
        ).fetchone()
        if row is None:
            return
        team, sealed, messages = row[0], row[1], list(row[2])
        retry: Retry | None = None
        try:
            webhook = discord.open_sealed(self.key, sealed, team)
        except discord.SealedError:
            # Sealed with another key: the messages stay in the channel.
            log.warning("team %s: its Discord messages cannot be deleted with this key", team)
            conn.execute("DELETE FROM team_discord_removal WHERE id = %s", (removal,))
            return
        left = list(messages)
        for message in messages[:DELETE_BATCH]:
            try:
                discord.delete(webhook, str(message), self.transport)
            except discord.WebhookGoneError:
                left = []  # nothing can delete them any more
                break
            except discord.WebhookUnusableError as error:
                # Discord refuses to delete this one for good: the others may still go.
                log.warning("team %s: a Discord message cannot be deleted (%s)", team, error)
            except discord.DiscordError as error:
                log.warning("team %s: a Discord message was not deleted (%s)", team, error)
                # A job that deleted something starts the count again: only a removal that no
                # longer advances is given up.
                advanced = len(left) < len(messages)
                retry = after_failure({"removal_id": removal} if advanced else job.payload, error)
                if retry.delay is None:
                    left = []
                break
            left.remove(message)
        if not left:
            conn.execute("DELETE FROM team_discord_removal WHERE id = %s", (removal,))
            log.info("team %s: the removal of its Discord messages is over", team)
            return
        conn.execute(
            "UPDATE team_discord_removal SET message_ids = %s WHERE id = %s", (left, removal)
        )
        if retry is not None and retry.delay is not None:
            _again(conn, "discord_remove", retry.payload, retry.delay)
        else:
            _again(conn, "discord_remove", {"removal_id": removal}, PAUSE)


def removal_failed(conn: psycopg.Connection[Any], job: Job, error: str) -> None:
    """A `discord_remove` job that died: the sealed address is not kept for nothing."""
    conn.execute(
        "DELETE FROM team_discord_removal WHERE id = %s", (int(job.payload["removal_id"]),)
    )
