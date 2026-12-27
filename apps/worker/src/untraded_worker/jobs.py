# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The job handlers, by kind. `session` (play sessions and their report) is in `sessions`.

`download` (payload `{"match_id": "<uuid>", "url": "<demo URL>"}`): fetches the match's demo
(Valve serves `.dem.bz2`), checks it is a CS2 demo, stores it as received under
`demos/{sha256}{suffix}` (sha256 of the decompressed demo, ADR 0009), and queues its `parse`.
A demo the server does not have (404, 410) goes back to the collector, which asks Valve for its
link again (`demo_request`, migration 0034: the match is `pending` meanwhile); without such a
request, or once its 48 hours are over, the match is `unavailable`.

`parse` (payload `{"match_id": "<uuid>"}`): the match's raw demo is in the store (`demo_key`).
The worker parses it, derives the round model, computes the metrics, writes the Parquet tables
under `matches/{id}/`, loads the SQL tables, refreshes who sees the match, and marks it `ready`.
A demo already known by its sha256 (the same match brought by two players, ADR 0009) is not
stored twice: the new match row is merged into the existing one. A demo of a mode we do not
analyse (a Competitive or Wingman match in Valve's share-code chain) makes the match
`unavailable` and its demo is deleted. So does a demo a player sent without playing a round, when
nothing else brought it (`not_a_player`), and a demo sent for a team where fewer than 3 players
of its roster on the date of the match played on the same side (`not_enough_roster`), or where
fewer than 3 of those who did agreed to the team (`roster_not_agreed`).

Both wait while the disk is short of space (`disk`): the job goes back to the queue.

`ingest_upload` (a demo a player or a team sent) is in `uploads`; `refresh_team_access` (who
sees a player's matches, after a team change) in `team_access`; `drop_team_matches` (the matches
a deleted team sent) in `erase`; `discord_post` and `discord_remove` (a team's report in its
Discord channel, queued here once a team match is analysed) in `team_discord`; `notify_session`
(a player's report sent to them once their session is over) in `notify`.
"""

from __future__ import annotations

import datetime as dt
import logging
import re
import urllib.parse
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import polars as pl
import psycopg

from untraded.demofile import CorruptDemoError, NotADemoError, demo_suffix, digest
from untraded.parsing import CanonicalMatch, UnsupportedModeError
from untraded_store.clips import ClipStore
from untraded_worker import (
    clips,
    erase,
    load,
    notify,
    queue,
    replays,
    sessions,
    team_access,
    team_discord,
    uploads,
)
from untraded_worker.credit import CONSENTS, agreed_to_team
from untraded_worker.disk import DiskGuard, parse_min_free
from untraded_worker.download import BlockedAddressError, DemoGone, fetch
from untraded_worker.isolated import (
    Analysed,
    IsolatedAnalysis,
    IsolatedParse,
    ParseError,
    ParseTimeoutError,
)
from untraded_worker.queue import Job
from untraded_worker.runner import DeadHandler, GivenUp, Handler
from untraded_worker.store import LocalStore, match_prefix

Parse = Callable[..., CanonicalMatch]
Analyze = Callable[[CanonicalMatch], Analysed]
SENT_ATTEMPTS = 3
"""Attempts at a demo only players or teams sent, a restart of the worker included: what fails on
it fails again, and the others' matches wait meanwhile. Valve's have those of any job."""
TIMEOUT_ATTEMPTS = 2
"""Attempts at any other demo whose parse goes past its deadline, a restart included: the machine
may have been busy the first time."""
HASHED = re.compile(r"demos/([0-9a-f]{64})\.")
"""The key of a demo in the store: the worker hashed it (ADR 0009)."""

log = logging.getLogger("untraded.worker")


VOUCHED = """
SELECT 1 FROM match_source vouched_ms
LEFT JOIN ingest_source vouched_s ON vouched_s.id = vouched_ms.source_id
WHERE vouched_ms.match_id = {match} AND vouched_ms.rejected IS NULL
  AND (vouched_ms.kind <> 'upload' OR vouched_s.user_id IS NOT NULL)"""
"""A live source of the match `match` other than a team's: the collector (or another kind), or a
player's own upload. An upload whose source is gone (a deleted team's, an erased player's) is
none."""


def _roster_short(counts: str) -> str:
    """The uploads of the match sent for a team (its workspace's source) with fewer than 3 players
    of the team's roster on the date of the match on the same side, among those `counts` keeps (a
    SQL condition on `rm.steam_id` and `s.workspace_id`). `steam_ids` and `sides` are the demo's
    players, in the same order."""
    return f"""
SELECT ms.external_id
FROM match_source ms
JOIN ingest_source s ON s.id = ms.source_id AND s.workspace_id IS NOT NULL
JOIN match m ON m.id = ms.match_id
WHERE ms.match_id = %(match)s AND ms.kind = 'upload' AND ms.rejected IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM roster r
    JOIN roster_member rm ON rm.roster_id = r.id
    JOIN unnest(%(steam_ids)s::bigint[], %(sides)s::text[]) AS p(steam_id, side)
      ON p.steam_id = rm.steam_id
    WHERE r.workspace_id = s.workspace_id AND r.active
      AND rm.valid_from <= coalesce(m.played_at::date, current_date)
      AND (rm.valid_to IS NULL OR rm.valid_to >= coalesce(m.played_at::date, current_date))
      AND {counts}
    GROUP BY p.side
    HAVING count(DISTINCT rm.steam_id) >= 3
  )
"""


ROSTER_SHORT = _roster_short(agreed_to_team("s.workspace_id", "rm.steam_id"))
"""The uploads that fail the roster rule: fewer than 3 registered, consenting players who agreed to
the team (`credit.agreed_to_team`)."""
ROSTER_ABSENT = _roster_short(CONSENTS.format(steam_id="rm.steam_id"))
"""Those that fail it whatever the players agreed to: too few of the roster played."""


def _only_sent(conn: psycopg.Connection[Any], match_id: uuid.UUID) -> bool:
    """Whether uploads alone brought the match."""
    return (
        conn.execute(
            "SELECT 1 FROM match_source WHERE match_id = %s AND kind <> 'upload' LIMIT 1",
            (match_id,),
        ).fetchone()
        is None
    )


class JobError(ValueError):
    """The job cannot succeed as it is (e.g. no demo): retrying will not help much."""


@dataclass(frozen=True)
class ParseJob:
    store: LocalStore
    parse: Parse = field(default_factory=IsolatedParse)
    """`untraded.parsing.parse_demo` in a child process, with a deadline; tests replace it."""
    analyze: Analyze = field(default_factory=lambda: IsolatedAnalysis())
    """The analysis and the round replays, in a child process as well."""
    space: DiskGuard | None = None
    """Checked before the parse: the store's disk. None: no guard."""

    def __call__(self, conn: psycopg.Connection[Any], job: Job) -> None:
        if self.space is not None:
            self.space.check()
        match_id = uuid.UUID(str(job.payload["match_id"]))
        sent = _only_sent(conn, match_id)  # now: a failed statement ends the transaction
        # Each attempt at a demo the parser gets stuck on holds the only worker as long again. Once
        # the parser is fixed, `untraded-worker retry-failed` brings the match back.
        try:
            self._parse(conn, match_id)
        except ParseTimeoutError as error:
            if sent or job.attempts >= TIMEOUT_ATTEMPTS:
                raise GivenUp(str(error)) from error
            raise
        except (OSError, psycopg.OperationalError):
            raise  # the machine or the database, not the demo
        except Exception as error:
            if sent and job.attempts >= SENT_ATTEMPTS:
                raise GivenUp(f"{type(error).__name__}: {error}") from error
            raise

    def _parse(self, conn: psycopg.Connection[Any], match_id: uuid.UUID) -> None:
        row = conn.execute(
            "SELECT mode::text, played_at, demo_key FROM match WHERE id = %s FOR UPDATE",
            (match_id,),
        ).fetchone()
        if row is None:
            return  # deleted meanwhile: nothing to do
        mode, played_at, demo_key = row
        if demo_key is None:
            raise JobError(f"match {match_id} has no demo in the store")
        source = conn.execute(
            "SELECT kind::text FROM match_source WHERE match_id = %s ORDER BY received_at LIMIT 1",
            (match_id,),
        ).fetchone()
        try:
            canonical = self.parse(
                self.store.path(demo_key),
                source=source[0] if source else "upload",
                mode=mode,
                played_at=played_at.date() if isinstance(played_at, dt.datetime) else None,
            )
        except UnsupportedModeError as error:
            conn.execute(
                "UPDATE match_source SET rejected = 'unsupported_mode' "
                "WHERE match_id = %s AND kind = 'upload' AND rejected IS NULL",
                (match_id,),
            )
            self._out_of_scope(conn, match_id, demo_key, str(error))
            return
        hashed = HASHED.match(demo_key)
        if hashed is not None and canonical.match_id != hashed[1]:
            raise ParseError("the parser gave another match than this demo's")
        refused = self._refuse_senders(conn, match_id, canonical)
        if refused is not None:
            self._out_of_scope(conn, match_id, demo_key, refused)
            return

        known = conn.execute(
            "SELECT id FROM match WHERE sha256 = %s AND id <> %s FOR UPDATE",
            (canonical.match_id, match_id),
        ).fetchone()
        if known is not None:
            self._merge(conn, match_id, known[0], demo_key)
            return

        analysed = self.analyze(canonical)
        analysis = analysed.analysis
        prefix = match_prefix(match_id)
        self.store.write_tables(prefix, analysis.tables)
        if analysed.replays is not None:
            try:
                replays.keep(self.store, prefix, analysed.replays)
            except Exception:  # derived too: the match stands without them
                self.store.delete_prefix(f"{prefix}/replay")  # half of them would hide the rest
                log.exception("the round replays are not kept; `untraded-worker replays` retries")
        load.load_match(conn, match_id, analysis)
        conn.execute(
            "UPDATE match SET status = 'ready', parquet_prefix = %s, parsed_at = now(), "
            "error = NULL WHERE id = %s",
            (prefix, match_id),
        )
        load.refresh_access(conn, match_id)
        sessions.withdraw_sessions(conn, match_id)
        sessions.queue_sessions(conn, match_id)
        team_discord.queue_posts(conn, match_id)

    def _refuse_senders(
        self, conn: psycopg.Connection[Any], match_id: uuid.UUID, canonical: CanonicalMatch
    ) -> str | None:
        """Rejects the uploads the match does not admit: a player's when they played no round of it
        (`not_a_player`: a name listed without a round, a coach's say, played none), a team's when
        fewer than 3 players of its roster on the date of the match played on the same side
        (`not_enough_roster`), or when 3 did and fewer than 3 of them agreed to the team
        (`roster_not_agreed`: the demo can be sent again once they have). Returns the reason when
        nothing else brought the match (it is not analysed), None otherwise."""
        players = canonical.player.select("steamid", "team")
        steam_ids = [int(s) for s in players["steamid"].to_list()]
        sides = [str(t) for t in players["team"].to_list()]
        sent = conn.execute(
            "SELECT ms.external_id, u.steam_id FROM match_source ms "
            "JOIN ingest_source s ON s.id = ms.source_id JOIN app_user u ON u.id = s.user_id "
            "WHERE ms.match_id = %s AND ms.kind = 'upload' AND ms.rejected IS NULL",
            (match_id,),
        ).fetchall()
        played = canonical.player.filter(pl.col("rounds_on_team") > 0)
        present = {int(s) for s in played["steamid"].to_list()}
        outsiders = [external for external, steam_id in sent if steam_id not in present]
        demo = {"match": match_id, "steam_ids": steam_ids, "sides": sides}
        absent = [row[0] for row in conn.execute(ROSTER_ABSENT, demo).fetchall()]
        waiting = [
            row[0] for row in conn.execute(ROSTER_SHORT, demo).fetchall() if row[0] not in absent
        ]
        reason = None
        for rejected, ids in (
            ("not_a_player", outsiders),
            ("not_enough_roster", absent),
            ("roster_not_agreed", waiting),
        ):
            if ids:
                conn.execute(
                    "UPDATE match_source SET rejected = %s "
                    "WHERE kind = 'upload' AND external_id = ANY(%s)",
                    (rejected, ids),
                )
                reason = reason or rejected
        if reason is None:
            return None
        others = conn.execute(
            "SELECT 1 FROM match_source WHERE match_id = %s AND rejected IS NULL", (match_id,)
        ).fetchone()
        return None if others is not None else reason

    def _out_of_scope(
        self, conn: psycopg.Connection[Any], match_id: uuid.UUID, demo_key: str, reason: str
    ) -> None:
        """A mode we do not analyse (e.g. a Competitive match in Valve's share-code chain): the
        match stays, so the collector does not bring it again, but its demo goes."""
        conn.execute(
            "UPDATE match SET status = 'unavailable', error = %s, demo_deleted_at = now() "
            "WHERE id = %s",
            (reason, match_id),
        )
        conn.execute("DELETE FROM workspace_match WHERE match_id = %s", (match_id,))
        self.store.delete_prefix(match_prefix(match_id))  # what an earlier try may have left
        self._drop_demo(conn, demo_key)

    def _drop_demo(self, conn: psycopg.Connection[Any], demo_key: str) -> None:
        """Deletes a raw demo, unless a match still has it: another copy of it, sent meanwhile,
        may be waiting for its parse. Last: a file deletion is not transactional, and nothing
        after it can fail but the commit."""
        needed = conn.execute(
            "SELECT 1 FROM match WHERE demo_key = %s AND demo_deleted_at IS NULL", (demo_key,)
        ).fetchone()
        if needed is None:
            self.store.delete(demo_key)

    def _merge(
        self,
        conn: psycopg.Connection[Any],
        duplicate: uuid.UUID,
        known: uuid.UUID,
        duplicate_demo: str,
    ) -> None:
        """The demo is a match we already have: its sources move to it, the duplicate goes.

        A team chooses the date and mode of what it sends, and they bind only the team: when the
        match came from teams alone and a player's own source (or the collector) brings it too,
        the match takes that source's date and mode. Its players' sessions and the other teams'
        roster rule then rest on them, not on a team's choice.

        Valve dates the matches the collector finds: its date replaces any sender's, a player's
        too, and the sessions the match leaves are computed again (`sessions.move_match`)."""
        dated = conn.execute(
            "SELECT m.played_at FROM match m WHERE m.id = %s AND m.played_at IS NOT NULL "
            "AND EXISTS (SELECT 1 FROM match_source ms WHERE ms.match_id = m.id "
            "AND ms.kind = 'valve_bot' AND ms.rejected IS NULL)",
            (duplicate,),
        ).fetchone()
        conn.execute(
            f"""
            UPDATE match k
            SET played_at = coalesce(d.played_at, k.played_at), mode = d.mode,
                ended_at = coalesce(d.played_at, k.played_at) + (k.ended_at - k.played_at)
            FROM match d
            WHERE k.id = %(known)s AND d.id = %(duplicate)s
              AND EXISTS (
                SELECT 1 FROM match_source ms JOIN ingest_source s ON s.id = ms.source_id
                WHERE ms.match_id = k.id AND ms.rejected IS NULL AND s.workspace_id IS NOT NULL)
              AND NOT EXISTS ({VOUCHED.format(match="k.id")})
              -- FACEIT confirmed it (its date is FACEIT's) for players who keep it, though the
              -- account of the one who sent it is gone.
              AND NOT EXISTS (
                SELECT 1 FROM faceit_match_check c WHERE c.match_id = k.id AND c.verified)
              AND EXISTS ({VOUCHED.format(match="d.id")})
            """,
            {"known": known, "duplicate": duplicate},
        )
        conn.execute(
            "UPDATE match_source SET match_id = %s WHERE match_id = %s", (known, duplicate)
        )
        # Its download too: `notify.LATE_DEMO` knows by it, and by the source above, that Valve gave
        # the demo late, and the session's report leaves.
        conn.execute(
            "UPDATE job SET payload = jsonb_set(payload, '{match_id}', to_jsonb(%s::text)) "
            "WHERE kind = 'download' AND status = 'done' AND payload->>'match_id' = %s",
            (str(known), str(duplicate)),
        )
        conn.execute("DELETE FROM match WHERE id = %s", (duplicate,))
        moved = dated is not None and sessions.move_match(conn, known, dated[0])
        if not moved:
            load.refresh_access(conn, known)
        # A match can stop counting for a player here (a consent withdrawn just before): once it
        # is out of their list, nothing else would look at their sessions.
        sessions.withdraw_sessions(conn, known)
        if not moved:
            sessions.queue_sessions(conn, known)
        team_discord.queue_posts(conn, known)
        # What an earlier try of this parse, before the other match was here, may have left.
        self.store.delete_prefix(match_prefix(duplicate))
        self._drop_demo(conn, duplicate_demo)


@dataclass(frozen=True)
class DownloadJob:
    store: LocalStore
    fetch: Callable[[str, Path], object] = field(default=fetch)
    """`download.fetch`; tests replace it."""
    space: DiskGuard | None = None
    """Checked before the download: the store's disk. None: no guard."""

    def __call__(self, conn: psycopg.Connection[Any], job: Job) -> None:
        # No row lock while it lasts: a download can take 20 minutes on Valve's throttled servers.
        match_id = uuid.UUID(str(job.payload["match_id"]))
        url = str(job.payload["url"])
        row = conn.execute("SELECT demo_key FROM match WHERE id = %s", (match_id,)).fetchone()
        if row is None or row[0] is not None:
            return  # deleted meanwhile, or already downloaded
        if self.space is not None:
            self.space.check()
        name = Path(urllib.parse.urlsplit(url).path).name
        try:
            suffix = demo_suffix(Path(name))
        except NotADemoError as error:
            raise JobError(f"{url}: {error}") from error
        incoming = self.store.path(f"incoming/{match_id}{suffix}")
        try:
            self.fetch(url, incoming)
        except BlockedAddressError as blocked:
            raise JobError(f"{url}: {blocked}") from blocked
        except DemoGone as gone:
            if ask_again(conn, match_id):
                log.info("match %s: %s, Valve will be asked again", match_id, gone)
                return
            conn.execute(
                "UPDATE match SET status = 'unavailable', error = %s WHERE id = %s",
                (f"demo gone from the server ({gone})", match_id),
            )
            return
        try:
            found = digest(incoming)
        except (NotADemoError, CorruptDemoError):
            incoming.unlink()  # download it again next time
            raise
        # From here an erasure waits, then finds the demo by its key. One that went first deleted
        # the match without knowing of this file.
        kept = conn.execute("SELECT 1 FROM match WHERE id = %s FOR UPDATE", (match_id,)).fetchone()
        if kept is None:
            incoming.unlink()
            return
        key = f"demos/{found.sha256}{suffix}"
        if self.store.exists(key):
            incoming.unlink()  # the same demo, brought by another match: merged at parse
        else:
            self.store.move_in(key, incoming)
        conn.execute(
            "UPDATE match SET demo_key = %s, status = 'parsing', error = NULL WHERE id = %s",
            (key, match_id),
        )
        drop_request(conn, match_id)
        queue.enqueue(conn, "parse", {"match_id": str(match_id)})


def ask_again(conn: psycopg.Connection[Any], match_id: uuid.UUID) -> bool:
    """Hands a match whose link is dead back to the collector: `pending` until Valve is asked again
    (`next_demo_ask`). False when nothing is left to ask with, or the time is over."""
    # The match first, then its request, everywhere here: the order an erasure takes them in.
    conn.execute("SELECT 1 FROM match WHERE id = %s FOR UPDATE", (match_id,))
    ask = (
        "UPDATE demo_request SET next_ask_at = next_demo_ask(asks, found_at) "
        "WHERE match_id = %s RETURNING next_ask_at"
    )
    asked = conn.execute(ask, (match_id,)).fetchone()
    if asked is None:
        # Its player left while the link was tried: another one may wait for it (`match_follower`).
        conn.execute("SELECT hand_over_match(%s)", (match_id,))
        asked = conn.execute(ask, (match_id,)).fetchone()
    if asked is None or asked[0] is None:
        drop_request(conn, match_id)
        return False
    conn.execute(
        "UPDATE match SET status = 'pending', error = NULL WHERE id = %s",
        (match_id,),
    )
    return True


def drop_request(conn: psycopg.Connection[Any], match_id: uuid.UUID) -> None:
    """The match is settled: its share code is not kept any longer."""
    conn.execute("DELETE FROM demo_request WHERE match_id = %s", (match_id,))


def match_failed(conn: psycopg.Connection[Any], job: Job, error: str) -> None:
    match_id = uuid.UUID(str(job.payload["match_id"]))
    conn.execute(
        "UPDATE match SET status = 'failed', error = %s WHERE id = %s",
        (error[:4000], match_id),
    )
    drop_request(conn, match_id)


def handlers(
    store: LocalStore,
    uploads_dir: Path,
    clip_store: ClipStore | None = None,
    *,
    min_free: int = 0,
) -> dict[str, Handler]:
    """Every job kind the worker runs. Without a clip store (`UNTRADED_CLIPS_*`), the clips' jobs
    fail: a clip is rejected rather than left waiting with its upload. Downloads wait while the
    store's disk has less than `min_free` bytes free (0: never), parses and the
    copies of uploads below `disk.parse_min_free`. Without UNTRADED_SECRET_KEY, the Discord jobs
    are not run here: they wait in the queue for a worker that has the key."""
    secret = team_discord.key_from_env()
    if secret is None:
        log.warning("no UNTRADED_SECRET_KEY: the teams' Discord reports are not run here")
    notifier = notify.NotifyJob.from_env(team_discord.site_url())
    found: dict[str, Handler] = {
        "download": DownloadJob(store, space=DiskGuard(min_free, (store.root,))),
        "ingest_upload": uploads.IngestUploadJob(
            store,
            uploads_dir,
            uploads.max_demo_bytes(),
            space=DiskGuard(parse_min_free(min_free), (store.root,)),
        ),
        "parse": ParseJob(
            store,
            space=DiskGuard(parse_min_free(min_free), (store.root,)),
        ),
        "session": sessions.SessionJob(store),
        "erase_player": erase.ErasePlayerJob(store),
        "drop_team_matches": erase.DropTeamMatchesJob(store),
        "refresh_team_access": team_access.refresh_team_access,
        "notify_session": notifier,
        "notify_test": notify.NotifyTestJob(notifier),
    }
    if secret is not None:
        found["discord_post"] = team_discord.PostJob(secret, team_discord.site_url())
        found["discord_remove"] = team_discord.RemoveJob(secret)
    if clip_store is not None:
        found["ingest_clip"] = clips.IngestClipJob(clip_store, uploads_dir, clips.max_seconds())
        found["delete_clip_files"] = clips.DeleteClipFilesJob(clip_store)
    else:
        found["ingest_clip"] = found["delete_clip_files"] = clips.NoClipStore()
    return found


ON_DEAD: dict[str, DeadHandler] = {"download": match_failed, "parse": match_failed}


def dead_handlers(uploads_dir: Path) -> dict[str, DeadHandler]:
    return {
        **ON_DEAD,
        "ingest_upload": uploads.UploadFailed(uploads_dir),
        "ingest_clip": clips.ClipFailed(uploads_dir),
        "discord_remove": team_discord.removal_failed,
    }
