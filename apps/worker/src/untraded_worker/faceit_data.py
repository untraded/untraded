# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The three calls the worker makes to FACEIT's Data API (`FACEIT_API_KEY`), to check a FACEIT
match against FACEIT's own statistics and read its players' ELO (`untraded_worker.faceit_check`):
a match (who played it: FACEIT id → Steam ID), its statistics (per map: the map, each team's final
score, each player's kills and deaths), and a player's ELO by Steam ID.

The API has its own client (`untraded_api.faceit`, with httpx): it asks for dates and lists while a
player waits, and gives up rather than wait. This one runs in the worker, which has no HTTP
library and may wait: it uses `http.client` (as `untraded_store.discord`), one call at a time,
at most one every `PACE_S`, and tells a refusal for now (`RateLimitedError` after a 429, with how
long to wait; `UnavailableError` otherwise) from an answer. Only `HOST` is ever called, over HTTPS,
and only paths built here from ids checked against their form: nothing FACEIT answers chooses a
host or a path. The key goes in a header and nowhere else: never in an error or a log.

The answers are read defensively (FACEIT writes numbers as strings in its statistics): a field
missing or of another form makes the part it belongs to unknown, never a guess.
"""

from __future__ import annotations

import datetime as dt
import http.client
import json
import logging
import os
import re
import ssl
import threading
import time
import urllib.parse
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, TypeVar

T = TypeVar("T")

HOST = "open.faceit.com"
"""The only host ever called."""
VARIABLE = "FACEIT_API_KEY"
TIMEOUT_S = 5.0
DEADLINE_S = 15.0
"""For a whole call, the name's resolution and a slow answer included."""
MAX_ANSWER = 1 << 20
"""Bytes read of an answer, at most (a match's statistics are a few tens of kB)."""
PACE_S = 1.0
"""Seconds between two calls, at least: FACEIT limits each key, and the worker is never in a
hurry."""
RETRY_DEFAULT_S = 60.0
RETRY_MAX_S = 3600.0
NOT_KNOWN = frozenset({404, 410})
"""FACEIT does not know the match or the player: an answer."""
MATCH_NOT_KNOWN = frozenset({400, 403, 404, 410})
"""For a match, FACEIT will not say either (a hub's private match...): taken as not known, so that
one such match never holds the others back. For a player, a 400 or a 403 may be the key's: a
failure, so that no known ELO is replaced with none."""
USER_AGENT = "Untraded (https://github.com/untraded/untraded, 1)"

MATCH_ID = re.compile(r"1-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.ASCII)
PLAYER_ID = re.compile(r"[0-9A-Za-z-]{1,64}", re.ASCII)
STEAM_ID = re.compile(r"[0-9]{17}", re.ASCII)
MAX_ELO = 10_000
CS2_RELEASE = dt.datetime(2023, 9, 27, tzinfo=dt.UTC)


class UnavailableError(Exception):
    """FACEIT did not answer usefully, for now (a timeout, a 5xx, a refusal of the key...).
    Never carries the key."""


class RateLimitedError(UnavailableError):
    """FACEIT asked to wait (429): `retry_after` seconds."""

    def __init__(self, retry_after: float) -> None:
        super().__init__(f"rate limited for {retry_after:.0f} s")
        self.retry_after = retry_after


@dataclass(frozen=True)
class Reply:
    status: int
    body: bytes
    retry_after: str | None = None


Transport = Callable[[str, str], Reply]
"""Sends one GET (path and query on `HOST`, the key) and returns the answer; tests replace it, so
that no test ever calls FACEIT."""


def _request(path: str, api_key: str) -> Reply:
    connection = http.client.HTTPSConnection(
        HOST, 443, timeout=TIMEOUT_S, context=ssl.create_default_context()
    )
    deadline = time.monotonic() + DEADLINE_S
    try:
        connection.request(
            "GET",
            path,
            headers={
                "Authorization": f"Bearer {api_key}",
                "Accept": "application/json",
                "User-Agent": USER_AGENT,
            },
        )
        answer = connection.getresponse()
        received = b""
        while len(received) < MAX_ANSWER:
            if time.monotonic() > deadline:
                raise TimeoutError("deadline")
            chunk = answer.read1(MAX_ANSWER - len(received))
            if not chunk:
                break
            received += chunk
        return Reply(answer.status, received, answer.getheader("Retry-After"))
    finally:
        connection.close()


def https(path: str, api_key: str) -> Reply:
    """One GET to `HOST`, certificate checked, no redirect followed, over within `DEADLINE_S`."""
    outcome: list[Reply | BaseException] = []

    def run() -> None:
        try:
            outcome.append(_request(path, api_key))
        except BaseException as error:  # handed to the caller below
            outcome.append(error)

    thread = threading.Thread(target=run, name="faceit-call", daemon=True)
    thread.start()
    thread.join(DEADLINE_S + TIMEOUT_S)
    if not outcome:
        raise TimeoutError("deadline")
    if isinstance(outcome[0], BaseException):
        raise outcome[0]
    return outcome[0]


@dataclass(frozen=True)
class PlayerLine:
    player_id: str
    kills: int | None
    deaths: int | None


@dataclass(frozen=True)
class TeamLine:
    final_score: int | None
    players: tuple[PlayerLine, ...]


@dataclass(frozen=True)
class MapStats:
    """FACEIT's statistics of one map of a match (`match_round`: 1, or 2 and 3 in a best-of)."""

    number: int
    map: str | None
    teams: tuple[TeamLine, ...]


@dataclass(frozen=True)
class MatchInfo:
    roster: dict[str, int]
    """FACEIT player id → Steam ID, for every player of the match whose Steam ID FACEIT gives."""
    started: dt.datetime | None = None
    """When it started (`started_at`, else `configured_at`), if FACEIT says so plausibly."""


class Client:
    """FACEIT's Data API, one paced call at a time. `transport` and `sleep` are for the tests."""

    def __init__(
        self,
        api_key: str,
        transport: Transport | None = None,
        sleep: Callable[[float], None] = time.sleep,
        clock: Callable[[], float] = time.monotonic,
        pace: float = PACE_S,
    ) -> None:
        if not api_key:
            raise ValueError("no API key")
        self._key = api_key
        self._transport: Transport = transport or https
        self._sleep = sleep
        self._clock = clock
        self._pace = pace
        self._last: float | None = None
        self.calls = 0

    def __repr__(self) -> str:  # never the key
        return f"Client(calls={self.calls})"

    def _get(self, path: str, not_known: frozenset[int] = NOT_KNOWN) -> Any | None:
        """The JSON of a 200, None for a 404; raises otherwise."""
        if self._last is not None:
            wait = self._last + self._pace - self._clock()
            if wait > 0:
                self._sleep(wait)
        self._last = self._clock()
        self.calls += 1
        try:
            reply = self._transport(path, self._key)
        except Exception as error:  # a header error would hold the key: the type alone
            raise UnavailableError(type(error).__name__) from None
        if reply.status == 429:
            raise RateLimitedError(_retry_after(reply.retry_after))
        if reply.status in not_known:
            return None
        if reply.status != 200:
            raise UnavailableError(f"status {reply.status}")
        try:
            return json.loads(reply.body)
        except (ValueError, RecursionError):
            raise UnavailableError("not JSON") from None

    def match(self, faceit_id: str) -> MatchInfo | None:
        """Who played the match; None when FACEIT does not know it."""
        if MATCH_ID.fullmatch(faceit_id) is None:
            raise ValueError("not a FACEIT match id")
        body = self._get(f"/data/v4/matches/{faceit_id}", MATCH_NOT_KNOWN)
        return None if body is None else _parsed(parse_match, body)

    def stats(self, faceit_id: str) -> list[MapStats] | None:
        """The match's statistics, per map; None when FACEIT has none."""
        if MATCH_ID.fullmatch(faceit_id) is None:
            raise ValueError("not a FACEIT match id")
        body = self._get(f"/data/v4/matches/{faceit_id}/stats", MATCH_NOT_KNOWN)
        return None if body is None else _parsed(parse_stats, body)

    def elo(self, steam_id: int) -> int | None:
        """The player's CS2 ELO now; None without a FACEIT CS2 account (or an ELO FACEIT gives)."""
        if STEAM_ID.fullmatch(str(steam_id)) is None:
            raise ValueError("not a Steam ID")
        query = urllib.parse.urlencode({"game": "cs2", "game_player_id": str(steam_id)})
        body = self._get(f"/data/v4/players?{query}")
        return None if body is None else _parsed(parse_elo, body)


def _parsed(parse: Callable[[Any], T], body: Any) -> T:
    """What `parse` reads of an answer; an answer of a shape it does not expect is a failure for
    now, never an error that would stop the checks on the same match again and again."""
    try:
        return parse(body)
    except Exception:
        raise UnavailableError("unexpected answer") from None


def _retry_after(value: str | None) -> float:
    try:
        seconds = float(value) if value is not None else RETRY_DEFAULT_S
    except ValueError:
        seconds = RETRY_DEFAULT_S
    if seconds != seconds:  # NaN
        seconds = RETRY_DEFAULT_S
    return min(max(seconds, 1.0), RETRY_MAX_S)


def _int(value: Any) -> int | None:
    """An integer FACEIT wrote as a number or a string of digits."""
    if type(value) is int:
        return value
    if isinstance(value, str) and re.fullmatch(r"-?[0-9]{1,9}", value.strip()):
        return int(value.strip())
    return None


def parse_match(body: Any) -> MatchInfo:
    roster: dict[str, int] = {}
    teams = body.get("teams") if isinstance(body, dict) else None
    if isinstance(teams, dict):
        for faction in teams.values():
            players = faction.get("roster") if isinstance(faction, dict) else None
            for player in players if isinstance(players, list) else ():
                if not isinstance(player, dict):
                    continue
                player_id, steam = player.get("player_id"), player.get("game_player_id")
                if (
                    isinstance(player_id, str)
                    and PLAYER_ID.fullmatch(player_id)
                    and isinstance(steam, str)
                    and STEAM_ID.fullmatch(steam)
                ):
                    roster[player_id] = int(steam)
    return MatchInfo(roster, _started(body))


def _started(body: Any) -> dt.datetime | None:
    """The start of a match, as the API reads it (`untraded_api.faceit`): Unix seconds, between
    CS2's release and tomorrow."""
    for key in ("started_at", "configured_at"):
        seconds = body.get(key) if isinstance(body, dict) else None
        if type(seconds) is int and 0 < seconds < 1 << 40:
            when = dt.datetime.fromtimestamp(seconds, dt.UTC)
            if CS2_RELEASE <= when <= dt.datetime.now(dt.UTC) + dt.timedelta(days=1):
                return when
    return None


def parse_stats(body: Any) -> list[MapStats]:
    found: list[MapStats] = []
    rounds = body.get("rounds") if isinstance(body, dict) else None
    for number, item in enumerate(rounds if isinstance(rounds, list) else (), start=1):
        if not isinstance(item, dict):
            continue
        stated = _int(item.get("match_round"))
        summary = item.get("round_stats")
        map_name = summary.get("Map") if isinstance(summary, dict) else None
        teams: list[TeamLine] = []
        teams_found = item.get("teams")
        for team in teams_found if isinstance(teams_found, list) else ():
            if not isinstance(team, dict):
                continue
            team_stats = team.get("team_stats")
            score = _int(team_stats.get("Final Score")) if isinstance(team_stats, dict) else None
            players: list[PlayerLine] = []
            listed = team.get("players")
            for player in listed if isinstance(listed, list) else ():
                if not isinstance(player, dict):
                    continue
                player_id = player.get("player_id")
                if not isinstance(player_id, str) or PLAYER_ID.fullmatch(player_id) is None:
                    continue
                line = player.get("player_stats")
                line = line if isinstance(line, dict) else {}
                players.append(
                    PlayerLine(player_id, _int(line.get("Kills")), _int(line.get("Deaths")))
                )
            teams.append(TeamLine(score, tuple(players)))
        found.append(
            MapStats(
                stated if stated is not None and stated > 0 else number,
                map_name.lower() if isinstance(map_name, str) else None,
                tuple(teams),
            )
        )
    return found


def parse_elo(body: Any) -> int | None:
    games = body.get("games") if isinstance(body, dict) else None
    cs2 = games.get("cs2") if isinstance(games, dict) else None
    elo = _int(cs2.get("faceit_elo")) if isinstance(cs2, dict) else None
    return elo if elo is not None and 1 <= elo <= MAX_ELO else None


KEY = re.compile(r"[\x21-\x7e]{1,200}", re.ASCII)
"""A key as FACEIT gives it: printable ASCII, no space (a line break would break the header)."""


def from_env() -> Client | None:
    """The client of this instance's key, or None without one (or with a key no header can
    carry: refused, never logged)."""
    key = os.environ.get(VARIABLE, "").strip()
    if key and KEY.fullmatch(key) is None:
        logging.getLogger("untraded.worker").error("%s is not a valid key: ignored", VARIABLE)
        return None
    return Client(key) if key else None
