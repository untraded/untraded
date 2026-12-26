# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""FACEIT matches checked against FACEIT's own statistics, and their players' FACEIT ELO (lot G2,
migration 0032, `docs/habits.md`).

A FACEIT demo reaches Untraded as an upload (a file, or the browser extension's link): it can have
been edited, so it counts in no level reference as such. FACEIT keeps its own statistics of every
match: when they agree with the demo, the demo was not edited where it matters, and the match
counts. For each FACEIT match parsed (`ready`) and not checked yet:
- its FACEIT id comes from the uploads that brought it (`upload_faceit`, with the demo's number in
  a best-of). The file name is not kept, so a match sent before the id was noted (December 2026)
  has none: `no_faceit_id`, checked again if another upload of the same demo brings one;
- FACEIT is asked only about a match one of whose senders agrees now to a consent text that says
  so (`untraded_store.consent`). Until then the match waits, not recorded: the turn after they
  agree checks it;
- FACEIT is asked who played it (`/matches/{id}`: FACEIT id → Steam ID) and its statistics
  (`/matches/{id}/stats`), then `compare` checks the map, the ten players, each team's final score
  and each player's kills and deaths. A kill or a death counts as the scoreboard may count it (a
  team kill or a suicide taken off, or not): an edit that changes who killed whom still shows;
- a match that agrees is `verified`, takes FACEIT's date if its own was another, and each of its
  players gets their FACEIT ELO now (`/players?game=cs2&game_player_id=`), close to the match's
  (imports are less than 28 days old): `match_player.faceit_elo`. An erased player (opted out of the
  references, and no user any more) gets none, and FACEIT is not asked about them; a user who opted
  out keeps theirs, which `levels` leaves out of the references while they stay out. The users'
  sessions left without a reference are then computed again (`queue_leveled`). One that does not
  agree gets the first `reason` found, and stays its players' match: it only counts for no
  reference.

The users who agreed to such a text and played a FACEIT match in the last 30 days also get
their current ELO (`faceit_elo`), which places them in a FACEIT band (`my_faceit_elo`): their own,
for their own comparison, even if they opted out of the references (as their Premier rating is).
Every answer about a player is kept a day
(`faceit_elo`, by Steam ID) and asked again after: a player of many matches costs one call a day.
Not the answer about a user who does not agree then to such a text (one kept before goes with
age): a match another player sent still takes their ELO, as it takes the one of a player without
an account, and nothing else does.

FACEIT limits each key: the calls go one at a time, at most one a second (`faceit_data.PACE_S`).
The worker checks when it is idle, `BUDGET_S` at a time; after a 429 it waits what FACEIT asks,
after any other failure `HOLD_S`, then picks up where it stopped. `untraded-worker faceit-check`
checks every match at once (the catch-up after the upgrade). Without `FACEIT_API_KEY`, nothing is
checked: the FACEIT matches count for their players only.
"""

from __future__ import annotations

import datetime as dt
import logging
import time
import uuid
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, field
from typing import Any, Literal

import psycopg

from untraded_store.consent import tells_of_faceit_sql
from untraded_worker import faceit_data, queue
from untraded_worker.faceit_data import MapStats, MatchInfo

log = logging.getLogger("untraded.worker")

EVERY = dt.timedelta(minutes=1)
BUDGET_S = 20.0
"""Seconds of calls per idle turn of the worker, at most: the jobs wait meanwhile."""
HOLD_S = 300.0
"""Seconds without a call after FACEIT failed for another reason than its limit."""
KEEP_ELO = dt.timedelta(days=1)
"""An ELO read is used for so long before FACEIT is asked again."""
FORGET_ELO = dt.timedelta(days=8)
"""The cache keeps an ELO no longer (a user's own is used for 7 days, `my_faceit_elo`)."""
USER_WINDOW = dt.timedelta(days=30)
RETRY_NOT_FOUND = dt.timedelta(days=1)
"""A match FACEIT did not know is asked about again after this, while it arrived less than
`RETRY_NOT_FOUND_UNTIL` ago (by when it arrived, not the date the demo or its sender gives): its
statistics may come late."""
RETRY_NOT_FOUND_UNTIL = dt.timedelta(days=60)
ELO_LOCK = 0x756E7472_00000032
"""Advisory lock key: held by an erasure, and by each write of FACEIT ELOs, which then reads the
players' opt-out afresh. Taken first, before any row: it never closes a cycle of locks."""
CATCH_UP_WAIT_S = 30.0
MAX_FAILURES = 3
"""Turns in a row a match may fail (FACEIT erring about it, or answering what cannot be read)
before it is recorded `not_found` (asked again the next day): one match never holds the others
back for long."""
BATCH = 50
FIRST_REAL_STEAM_ID = 76561197960265728
"""The first SteamID64 of an individual account: the demo account's are below it."""

Reason = Literal[
    "no_faceit_id",
    "conflicting_ids",
    "not_found",
    "no_map_stats",
    "map",
    "score",
    "players",
    "kills",
    "deaths",
]


@dataclass(frozen=True)
class Player:
    """A player of the demo: their team and the counts the scoreboard may show."""

    team: str
    kills: frozenset[int]
    deaths: frozenset[int]


def counted(
    enemy_kills: int, team_kills: int, self_deaths: int, deaths: int, bot_deaths: int = 0
) -> tuple[frozenset[int], frozenset[int]]:
    """The kills and deaths a scoreboard may show for a player: a team kill or a death of their own
    (a suicide, a fall) may be taken off their kills, and a death of their own off their deaths.
    So may the deaths of the bots they took over (`kill.victim_bot`, which holds their Steam ID):
    the game's scoreboard gives those to nobody."""
    kills = frozenset(
        k
        for k in (
            enemy_kills,
            enemy_kills - team_kills,
            enemy_kills - self_deaths,
            enemy_kills - team_kills - self_deaths,
        )
    )
    return kills, frozenset({deaths, deaths - self_deaths, deaths - bot_deaths})


@dataclass(frozen=True)
class Parsed:
    """What the demo says, as the database holds it."""

    map: str | None
    score: Mapping[str, int | None]
    """By team letter (`A`, `B`)."""
    players: Mapping[int, Player]
    """By Steam ID."""


MAX_KILL_GAP = 2
MAX_DEATH_GAP = 3
"""A player's kills, and deaths, may be this far from FACEIT's (after the scoreboard's ways of
counting): measured in production on 16/12, 18 of 22 refused matches had one player one death
apart (a disconnection, a death between rounds); the others were 2 to 11 apart for a player."""
MAX_KILL_GAPS = 10
MAX_DEATH_GAPS = 10
"""The gaps of a match's players, summed, at most: an edited demo moves many counts, a parse
moves one or two. One match of the measure, 11 deaths apart for a player, stays refused."""
RECHECKABLE = ("kills", "deaths", "map", "score", "players", "no_map_stats")


def compare(parsed: Parsed, info: MatchInfo, stats: MapStats) -> Reason | None:
    """None when FACEIT's statistics of the map agree with the demo, else the first thing that
    does not. The map, the players, their sides and the final score must agree exactly; kills and
    deaths within `MAX_KILL_GAP` and `MAX_DEATH_GAP` a player, `MAX_KILL_GAPS` and
    `MAX_DEATH_GAPS` a match."""
    if stats.map is None or parsed.map is None or stats.map != parsed.map.lower():
        return "map"
    lines = [(team, line) for team in stats.teams for line in team.players]
    steam_of = {line.player_id: info.roster.get(line.player_id) for _, line in lines}
    if (
        len(stats.teams) != 2
        or any(s is None for s in steam_of.values())
        or len(set(steam_of.values())) != len(lines)
        or set(steam_of.values()) != set(parsed.players)
    ):
        return "players"
    letters = []
    for team in stats.teams:
        sides = {parsed.players[steam_of[line.player_id] or 0].team for line in team.players}
        if len(sides) != 1:
            return "players"
        letters.append(sides.pop())
    if len(set(letters)) != 2:
        return "players"
    for team, letter in zip(stats.teams, letters, strict=True):
        if team.final_score is None or parsed.score.get(letter) != team.final_score:
            return "score"
    counted_by: tuple[tuple[Reason, int, int], ...] = (
        ("kills", MAX_KILL_GAP, MAX_KILL_GAPS),
        ("deaths", MAX_DEATH_GAP, MAX_DEATH_GAPS),
    )
    for what, gap, total in counted_by:
        gaps = []
        for _, line in lines:
            player = parsed.players[steam_of[line.player_id] or 0]
            told = line.kills if what == "kills" else line.deaths
            if told is None:
                return what
            counts = player.kills if what == "kills" else player.deaths
            gaps.append(min(abs(told - c) for c in counts))
        if max(gaps, default=0) > gap or sum(gaps) > total:
            return what
    return None


def recheck(conn: psycopg.Connection[Any], reasons: Iterable[str]) -> int:
    """Puts the matches refused for `reasons` back among those to check (after a change of the
    rules); returns how many. Their next check records them afresh."""
    wanted = sorted(set(reasons))
    if not wanted:
        raise ValueError("no reason given")
    unknown = set(wanted) - set(RECHECKABLE)
    if unknown:
        raise ValueError(f"not a reason that can be checked again: {sorted(unknown)}")
    return conn.execute(
        "DELETE FROM faceit_match_check WHERE NOT verified AND reason = ANY(%s)", (wanted,)
    ).rowcount


def queue_leveled(conn: psycopg.Connection[Any], match_id: uuid.UUID) -> int:
    """Queues again the sessions without a reference that hold the match, now that its players'
    FACEIT ELO is known, when their band is published; returns how many. Called once per match,
    as it is verified. A session with a reference stays as it is, and so do those of a user who
    withdrew their consent to the analysis."""
    players = conn.execute(
        """
        SELECT s.steam_id FROM play_session s
        JOIN play_session_match sm ON sm.session_id = s.id
        JOIN app_user u ON u.steam_id = s.steam_id AND u.deleted_at IS NULL
        JOIN consent_current cc ON cc.user_id = u.id AND cc.analysis
        JOIN match_player mp ON mp.match_id = sm.match_id AND mp.steam_id = s.steam_id
        WHERE sm.match_id = %s AND s.reference_kind = 'none' AND EXISTS (
            SELECT 1 FROM level_reference l
            WHERE l.mode = 'faceit' AND mp.faceit_elo >= l.band_low AND mp.faceit_elo < l.band_high
        )
        """,
        (match_id,),
    ).fetchall()
    for (steam_id,) in players:
        queue.enqueue(
            conn,
            "session",
            # Its own reference is the one that changes, not that of the sessions after it.
            {"steam_id": str(steam_id), "match_id": str(match_id), "follow": False},
        )
    return len(players)


PENDING = f"""
SELECT m.id, m.map, m.score_a, m.score_b,
       (SELECT coalesce(array_agg(DISTINCT f.faceit_id || '/' || f.map), '{{}}')
        FROM match_source ms
        JOIN upload_faceit f ON f.kind = ms.kind AND f.external_id = ms.external_id
        WHERE ms.match_id = m.id AND ms.rejected IS NULL)
FROM match m
LEFT JOIN faceit_match_check c ON c.match_id = m.id
WHERE m.mode = 'faceit' AND m.status = 'ready'
  AND (
      c.match_id IS NULL
      OR (c.reason = 'no_faceit_id' AND EXISTS (
          SELECT 1 FROM match_source ms
          JOIN upload_faceit f ON f.kind = ms.kind AND f.external_id = ms.external_id
          WHERE ms.match_id = m.id AND ms.rejected IS NULL))
      OR (c.reason = 'not_found' AND c.checked_at < now() - %(retry)s
          AND m.created_at > now() - %(until)s)
  )
  AND (
      NOT EXISTS (
          SELECT 1 FROM match_source ms
          JOIN upload_faceit f ON f.kind = ms.kind AND f.external_id = ms.external_id
          WHERE ms.match_id = m.id AND ms.rejected IS NULL)
      OR EXISTS (
          SELECT 1 FROM match_source ms
          JOIN upload_faceit f ON f.kind = ms.kind AND f.external_id = ms.external_id
          JOIN app_user u ON u.id = f.user_id AND u.deleted_at IS NULL
          JOIN consent_current cc ON cc.user_id = u.id AND cc.analysis
          WHERE ms.match_id = m.id AND ms.rejected IS NULL
            AND {tells_of_faceit_sql("cc.text_version")})
  )
ORDER BY m.created_at DESC, m.id
LIMIT %(batch)s
"""
"""The matches to check, the latest first. One whose FACEIT id only senders whose text does not say
that FACEIT is asked gave is not among them; one without an id is, and FACEIT is not asked."""

ERASED = (
    "(p.benchmark_opt_out AND NOT EXISTS (SELECT 1 FROM app_user u "
    "WHERE u.steam_id = p.steam_id AND u.deleted_at IS NULL))"
)
"""An erased player, for `player p`: opted out of the references, and no user any more. FACEIT
is not asked about them, nor their ELO kept. A user who only opted out is not one."""

UNTOLD = f"""EXISTS (
    SELECT 1 FROM app_user u
    LEFT JOIN consent_current cc ON cc.user_id = u.id
    WHERE u.steam_id = p.steam_id AND u.deleted_at IS NULL
      AND NOT coalesce(cc.analysis AND {tells_of_faceit_sql("cc.text_version")}, false))"""
"""A user who does not agree now to a text that says FACEIT is asked, for `player p`: their ELO is
read for a match only, and not added to the cache."""

PLAYERS = f"""
SELECT mp.steam_id, mp.team, {ERASED},
       count(*) FILTER (WHERE k.attacker = mp.steam_id AND NOT k.is_suicide
                        AND NOT k.is_team_kill),
       count(*) FILTER (WHERE k.attacker = mp.steam_id AND k.is_team_kill),
       count(*) FILTER (WHERE k.victim = mp.steam_id AND (k.attacker IS NULL OR k.is_suicide)),
       count(*) FILTER (WHERE k.victim = mp.steam_id),
       count(*) FILTER (WHERE k.victim = mp.steam_id AND k.victim_bot)
FROM match_player mp
JOIN player p ON p.steam_id = mp.steam_id
LEFT JOIN kill k ON k.match_id = mp.match_id
    AND (k.attacker = mp.steam_id OR k.victim = mp.steam_id)
WHERE mp.match_id = %s AND mp.rounds_on_team > 0
GROUP BY mp.steam_id, mp.team, p.steam_id
"""
"""The players of the demo, with what the scoreboard may show; one who played no round (a coach,
a spectator on a team) is not one of FACEIT's ten."""

USERS = f"""
SELECT u.steam_id
FROM app_user u
JOIN consent_current cc ON cc.user_id = u.id AND cc.analysis
  AND {tells_of_faceit_sql("cc.text_version")}
WHERE u.deleted_at IS NULL AND u.steam_id >= %(first)s
  AND EXISTS (
      SELECT 1 FROM match_player mp JOIN match m ON m.id = mp.match_id
      WHERE mp.steam_id = u.steam_id AND m.mode = 'faceit' AND m.status = 'ready'
        AND m.played_at >= now() - %(window)s)
  AND NOT EXISTS (
      SELECT 1 FROM faceit_elo e WHERE e.steam_id = u.steam_id AND e.read_at >= now() - %(keep)s)
ORDER BY u.steam_id
"""


class OutOfTimeError(Exception):
    """The turn's budget is spent: what is done is kept, the rest waits for the next turn."""


@dataclass
class Checker:
    """One pass over what is pending, through `client`, until `deadline` (a `clock` time)."""

    conn: psycopg.Connection[Any]
    client: faceit_data.Client
    deadline: float | None = None
    clock: Callable[[], float] = time.monotonic
    now: Callable[[], dt.datetime] = lambda: dt.datetime.now(dt.UTC)
    done: dict[str, int] = field(default_factory=dict)
    failures: dict[Any, int] = field(default_factory=dict)
    """Turns each match failed in a row (kept by `Check` from one turn to the next)."""

    def _in_time(self) -> None:
        if self.deadline is not None and self.clock() >= self.deadline:
            raise OutOfTimeError

    def run(self) -> dict[str, int]:
        """Checks the pending matches, then refreshes the users' ELO; returns what it did.
        Raises `faceit_data.UnavailableError` (and `RateLimitedError`) when FACEIT stops it."""
        try:
            while True:
                pending = self.conn.execute(
                    PENDING,
                    {"retry": RETRY_NOT_FOUND, "until": RETRY_NOT_FOUND_UNTIL, "batch": BATCH},
                ).fetchall()
                if not pending:
                    break
                for row in pending:
                    self._in_time()
                    try:
                        reason = self.check(row[0], row[1], {"A": row[2], "B": row[3]}, row[4])
                    except faceit_data.RateLimitedError:
                        raise
                    except faceit_data.UnavailableError:
                        failed = self.failures.get(row[0], 0) + 1
                        if failed < MAX_FAILURES:
                            self.failures[row[0]] = failed
                            raise
                        self.failures.pop(row[0], None)
                        self._record(row[0], _faceit_id(row[4]), "not_found")
                        self.done["set_aside"] = self.done.get("set_aside", 0) + 1
                        continue
                    self.failures.pop(row[0], None)
                    key = "verified" if reason is None else reason
                    self.done[key] = self.done.get(key, 0) + 1
                if len(pending) < BATCH:
                    break
            failed_users = 0
            for (steam,) in self.conn.execute(
                USERS, {"first": FIRST_REAL_STEAM_ID, "window": USER_WINDOW, "keep": KEEP_ELO}
            ).fetchall():
                self._in_time()
                try:
                    self.elo(steam)
                except faceit_data.RateLimitedError:
                    raise
                except faceit_data.UnavailableError:
                    # One user FACEIT errs about does not hold the others back (tomorrow again);
                    # several in a row are FACEIT's trouble: the turn stops there.
                    self.done["users_failed"] = self.done.get("users_failed", 0) + 1
                    failed_users += 1
                    if failed_users >= MAX_FAILURES:
                        raise
                    continue
                failed_users = 0
                self.done["users"] = self.done.get("users", 0) + 1
        except OutOfTimeError:
            pass
        self.conn.execute("DELETE FROM faceit_elo WHERE read_at < now() - %s", (FORGET_ELO,))
        return self.done

    def check(
        self, match_id: Any, map_name: str | None, score: Mapping[str, int | None], ids: list[str]
    ) -> Reason | None:
        """Checks one match and records the result."""
        if not ids:
            return self._record(match_id, None, "no_faceit_id")
        if len(ids) > 1:
            return self._record(match_id, ids[0].split("/")[0], "conflicting_ids")
        faceit_id, number = ids[0].split("/")
        info = self.client.match(faceit_id)
        self._in_time()
        stats = None if info is None else self.client.stats(faceit_id)
        if info is None or stats is None:
            return self._record(match_id, faceit_id, "not_found")
        this = next((s for s in stats if s.number == int(number)), None)
        if this is None:
            return self._record(match_id, faceit_id, "no_map_stats")
        rows = self.conn.execute(PLAYERS, (match_id,)).fetchall()
        parsed = Parsed(
            map_name,
            score,
            {r[0]: Player(r[1], *counted(r[3], r[4], r[5], r[6], r[7])) for r in rows},
        )
        reason = compare(parsed, info, this)
        if reason is not None:
            return self._record(match_id, faceit_id, reason)
        elos = {r[0]: self.elo(r[0]) for r in rows if not r[2]}
        with self.conn.transaction():
            # An erasure meanwhile wins: this waits for it, then reads the opt-out it committed.
            self.conn.execute("SELECT pg_advisory_xact_lock(%s)", (ELO_LOCK,))
            # Then the match, before its players' rows, as an analysis takes them.
            self.conn.execute("SELECT 1 FROM match WHERE id = %s FOR UPDATE", (match_id,))
            erased = {
                r[0]
                for r in self.conn.execute(
                    f"SELECT p.steam_id FROM player p WHERE p.steam_id = ANY(%s) AND {ERASED}",
                    (sorted(elos),),
                )
            }
            for steam, (elo, read_at) in elos.items():
                if elo is not None and steam not in erased:
                    self.conn.execute(
                        "UPDATE match_player SET faceit_elo = %s, faceit_elo_at = %s "
                        "WHERE match_id = %s AND steam_id = %s",
                        (elo, read_at, match_id, steam),
                    )
            # The date is the sender's word when FACEIT did not answer the API, or was not asked:
            # the match is about to count for others, at FACEIT's. Before it is recorded: those who
            # gain it then come through `lobby`, as for any other match.
            if info.started is not None and self._misdated(match_id, int(number), info.started):
                from untraded_worker import sessions  # it imports `load`, which imports this module

                sessions.move_match(self.conn, match_id, info.started)
            self._record(match_id, faceit_id, None)
            # Their report came first, without a reference: it can now have their level's.
            queue_leveled(self.conn, match_id)
        return None

    def _misdated(self, match_id: Any, number: int, started: dt.datetime) -> bool:
        """Whether the match takes FACEIT's start. FACEIT gives the first map's: a later one of a
        best-of keeps its own date, unless it is before the match or more than a day after."""
        row = self.conn.execute("SELECT played_at FROM match WHERE id = %s", (match_id,)).fetchone()
        if row is None or row[0] is None or number == 1:
            return row is not None
        return not started <= row[0] <= started + dt.timedelta(days=1)

    def elo(self, steam: int) -> tuple[int | None, dt.datetime]:
        """The player's ELO now and when it was read: from the cache when it is recent, else from
        FACEIT (and kept). None, unasked, for an id no Steam account has."""
        if faceit_data.STEAM_ID.fullmatch(str(steam)) is None:
            return None, self.now()
        kept = self.conn.execute(
            "SELECT elo, read_at FROM faceit_elo WHERE steam_id = %s AND read_at >= now() - %s",
            (steam, KEEP_ELO),
        ).fetchone()
        if kept is not None:
            return kept[0], kept[1]
        self._in_time()
        elo = self.client.elo(steam)
        read_at = self.now()
        # Kept unless the player was erased meanwhile (opted out, and no user any more), read
        # once an erasure under way is done, or is a user whose agreement does not say it.
        with self.conn.transaction():
            self.conn.execute("SELECT pg_advisory_xact_lock(%s)", (ELO_LOCK,))
            left_out = self.conn.execute(
                f"SELECT {ERASED} OR {UNTOLD} FROM player p WHERE p.steam_id = %s",
                (steam,),
            ).fetchone()
            if left_out is not None and not left_out[0]:
                self.conn.execute(
                    """
                    INSERT INTO faceit_elo (steam_id, elo, read_at) VALUES (%s, %s, %s)
                    ON CONFLICT (steam_id) DO UPDATE
                    SET elo = excluded.elo, read_at = excluded.read_at
                    """,
                    (steam, elo, read_at),
                )
        return elo, read_at

    def _record(self, match_id: Any, faceit_id: str | None, reason: Reason | None) -> Reason | None:
        self.conn.execute(
            """
            INSERT INTO faceit_match_check (match_id, faceit_id, verified, reason)
            VALUES (%s, %s, %s, %s)
            ON CONFLICT (match_id) DO UPDATE
            SET faceit_id = excluded.faceit_id, verified = excluded.verified,
                reason = excluded.reason,
                -- Verified twice (a catch-up beside the worker): the first time stands, it says
                -- which of two copies counts (`credit.CONFIRMED`).
                checked_at = CASE WHEN faceit_match_check.verified AND excluded.verified
                                  THEN faceit_match_check.checked_at ELSE now() END
            -- Nor does a failure, FACEIT's or a list read before, undo it: others have the match.
            WHERE excluded.verified OR NOT faceit_match_check.verified
            """,
            (match_id, faceit_id, reason is None, reason),
        )
        if reason is not None:
            log.info("FACEIT match %s not verified: %s", match_id, reason)
        return reason


@dataclass
class Check:
    """The worker's idle task: a turn of at most `budget` seconds, none while FACEIT asked to
    wait."""

    client: faceit_data.Client
    budget: float = BUDGET_S
    clock: Callable[[], float] = time.monotonic
    held_until: float = 0.0
    failures: dict[Any, int] = field(default_factory=dict)

    def __call__(self, conn: psycopg.Connection[Any]) -> None:
        if self.clock() < self.held_until:
            return
        checker = Checker(
            conn,
            self.client,
            deadline=self.clock() + self.budget,
            clock=self.clock,
            failures=self.failures,
        )
        try:
            done = checker.run()
        except faceit_data.RateLimitedError as error:
            self.held_until = self.clock() + error.retry_after
            log.warning("FACEIT asks to wait %.0f s: the checks resume then", error.retry_after)
            return
        except faceit_data.UnavailableError as error:
            self.held_until = self.clock() + HOLD_S
            log.warning("FACEIT unavailable (%s): the checks resume in %.0f s", error, HOLD_S)
            return
        # A turn without a failure: the next failure of a match is its first in a row again.
        self.failures.clear()
        if done:
            log.info("FACEIT checks: %s", _summary(done.items()))


def catch_up(
    conn: psycopg.Connection[Any],
    client: faceit_data.Client,
    sleep: Callable[[float], None] = time.sleep,
) -> dict[str, int]:
    """Checks every pending match and refreshes every user's ELO, waiting when FACEIT asks to
    (`untraded-worker faceit-check`). Stops at another failure."""
    total: dict[str, int] = {}
    failures: dict[Any, int] = {}
    failed_turns = 0
    while True:
        checker = Checker(conn, client, failures=failures)
        try:
            done = checker.run()
        except faceit_data.RateLimitedError as error:
            log.warning("FACEIT asks to wait %.0f s", error.retry_after)
            sleep(error.retry_after)
            for key, count in checker.done.items():
                total[key] = total.get(key, 0) + count
            continue
        except faceit_data.UnavailableError as error:
            # One match FACEIT errs about is recorded after `MAX_FAILURES` turns; FACEIT down
            # stops the catch-up.
            progress = {k for k in checker.done if k not in ("set_aside", "users_failed")}
            failed_turns = 0 if progress else failed_turns + 1
            if failed_turns > MAX_FAILURES:
                raise
            log.warning("FACEIT unavailable (%s): trying again in %.0f s", error, CATCH_UP_WAIT_S)
            sleep(CATCH_UP_WAIT_S)
            for key, count in checker.done.items():
                total[key] = total.get(key, 0) + count
            continue
        for key, count in done.items():
            total[key] = total.get(key, 0) + count
        return total


def _faceit_id(ids: list[str]) -> str | None:
    """The FACEIT id of a match's uploads (`<id>/<demo number>`), when they agree on one."""
    found = {i.split("/")[0] for i in ids}
    return found.pop() if len(found) == 1 else None


def _summary(done: Iterable[tuple[str, int]]) -> str:
    return ", ".join(f"{count} {key}" for key, count in sorted(done))
