# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""FACEIT's Data API: when a match was played, how many demos it has, and a player's recent matches.

A FACEIT demo downloaded from a match room is named after the match (`1-<uuid>-1-1.dem.zst`),
and the demo itself carries no date: the API asks FACEIT for the match's start, so the player
does not have to type it (the file's date is the download's, not the match's). Best effort:
without `FACEIT_API_KEY`, or when FACEIT does not answer, the date the player gave stays.

The calls are bounded: each answer (and each failure) is kept an hour, at most `CONCURRENT`
calls run at once (a request that finds none free gets no date rather than waiting), and a call
gives up after a few seconds. A player cannot make the server hammer FACEIT with its key: their
list of matches (`history`, two calls, four for those who play most) is kept a few minutes too.

A best-of-three is one FACEIT match with a demo per map, and the player's history does not say so:
only the match itself does (`demo_url`, the address of each of its demos, whose file name holds its
number). `demos` asks, for the matches a player already imported a map of; where FACEIT does not
say, nothing is assumed.
"""

from __future__ import annotations

import datetime as dt
import re
import threading
import time
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, Literal

import httpx

MATCHES = "https://open.faceit.com/data/v4/matches/{}"
MATCH_ID = re.compile(r"1-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
TIMEOUT = httpx.Timeout(3.0, connect=2.0)
CONCURRENT = 4
KEEP = 3600.0
"""Seconds an answer is kept."""
CS2_RELEASE = dt.datetime(2023, 9, 27, tzinfo=dt.UTC)
"""No CS2 match started before it."""


@dataclass(frozen=True)
class Details:
    """What `/matches/{id}` says that is used here."""

    started: dt.datetime | None = None
    demos: frozenset[int] = frozenset()
    """The numbers of the match's demos (`demo`): one per map. Empty when FACEIT gives none."""


_cache: dict[str, tuple[float, Details]] = {}
_slots = threading.BoundedSemaphore(CONCURRENT)
_cache_lock = threading.Lock()


def match_id(file_name: str) -> str | None:
    """The FACEIT match id a demo's file name holds, if any, in lower case."""
    found = MATCH_ID.search(file_name.lower())
    return found.group(0) if found else None


def plausible(when: dt.datetime | None, now: dt.datetime | None = None) -> dt.datetime | None:
    """`when` if a CS2 match can have started then (not before CS2, not tomorrow), else None."""
    limit = (now or dt.datetime.now(dt.UTC)) + dt.timedelta(days=1)
    return when if when is not None and CS2_RELEASE <= when <= limit else None


def _ask(client: httpx.Client, api_key: str, faceit_id: str) -> Details:
    try:
        response = client.get(
            MATCHES.format(faceit_id),
            headers={"Authorization": f"Bearer {api_key}"},
            timeout=TIMEOUT,
        )
        if response.status_code != 200:
            return Details()
        body = response.json()
    except (httpx.HTTPError, ValueError):
        return Details()
    return Details(_start(body), _demos(body, faceit_id))


def _demos(body: Any, faceit_id: str) -> frozenset[int]:
    """The numbers of the demos `demo_url` lists. None at all if one of them cannot be read: a
    part of the list would pass for the whole."""
    urls = body.get("demo_url") if isinstance(body, dict) else None
    found: set[int] = set()
    for url in urls if isinstance(urls, list) else ():
        named = DEMO_FILE.search(url.lower()) if isinstance(url, str) else None
        if named is None or named.group(1) != faceit_id:
            return frozenset()
        found.add(int(named.group(2)))
    return frozenset(found)


def _start(body: Any) -> dt.datetime | None:
    for key in ("started_at", "configured_at"):
        value = body.get(key) if isinstance(body, dict) else None
        if type(value) is int and value > 0:
            try:
                return plausible(dt.datetime.fromtimestamp(value, dt.UTC))
            except (OverflowError, OSError, ValueError):
                return None
    return None


def started_at(client: httpx.Client, api_key: str, faceit_id: str) -> dt.datetime | None:
    """The match's start (`started_at`, else `configured_at`), or None when FACEIT cannot say,
    is busy, or answered something no CS2 match could have."""
    return _details(client, api_key, faceit_id).started


def demos(
    client: httpx.Client,
    api_key: str,
    faceit_ids: Sequence[str],
    *,
    since: float | None = None,
) -> dict[str, frozenset[int]]:
    """The numbers of each match's demos, one per map; a match FACEIT says nothing of is left out.
    At most `MAX_ASKED` calls, and none once `PATIENCE` is over, counted from `since` (a
    `time.monotonic()`, now by default): the player is waiting for a list, and the next one asks
    for the rest."""
    found: dict[str, frozenset[int]] = {}
    started, asked = time.monotonic() if since is None else since, 0
    for faceit_id in faceit_ids:
        if _kept(faceit_id) is None:
            if asked >= MAX_ASKED or time.monotonic() - started > PATIENCE:
                continue
            asked += 1
        numbers = _details(client, api_key, faceit_id).demos
        if numbers:
            found[faceit_id] = numbers
    return found


def _kept(faceit_id: str) -> Details | None:
    now = time.monotonic()
    with _cache_lock:
        kept = _cache.get(faceit_id)
    return kept[1] if kept is not None and now - kept[0] < KEEP else None


def _details(client: httpx.Client, api_key: str, faceit_id: str) -> Details:
    if MATCH_ID.fullmatch(faceit_id) is None:
        return Details()
    now = time.monotonic()
    kept = _kept(faceit_id)
    if kept is not None:
        return kept
    if not _slots.acquire(blocking=False):
        return Details()  # too many calls already: no answer rather than a queue of threads
    try:
        found = _ask(client, api_key, faceit_id)
    finally:
        _slots.release()
    with _cache_lock:
        if len(_cache) > 10_000:  # an old answer is cheap to ask again
            _cache.clear()
        _cache[faceit_id] = (now, found)
    return found


PLAYERS = "https://open.faceit.com/data/v4/players"
ROOM = "https://www.faceit.com/en/cs2/room/{}"
DEMO_NUMBER = re.compile(r"-(\d{1,2})-\d{1,2}\.dem", re.ASCII)
DEMO_FILE = re.compile(rf"/({MATCH_ID.pattern})-(\d{{1,2}})-\d{{1,2}}\.dem(?:\.\w+)?$", re.ASCII)
"""The end of a demo's address in `demo_url`."""
PAGE = 100
"""Matches FACEIT gives in one answer, at most."""
PAGES = 3
PATIENCE = 6.0
"""Seconds after which no further page is asked for: those who wait for the list give up at 10."""
MAX_ASKED = 5
"""Matches asked about for one list, at most (`demos`); the answers are kept."""
KEEP_HISTORY = 300.0
KEEP_FAILURE = 60.0


def demo(file_name: str) -> tuple[str, int] | None:
    """The FACEIT match of a demo's file name, and which of its demos it is (1 unless the name
    says otherwise): `1-<uuid>-2-1.dem.zst` is the second map of a best-of-three."""
    found = MATCH_ID.search(file_name.lower())
    if found is None:
        return None
    number = DEMO_NUMBER.match(file_name.lower(), found.end())
    return found.group(0), int(number.group(1)) if number else 1


@dataclass(frozen=True)
class Played:
    faceit_id: str
    ended: dt.datetime
    one_map: bool = False
    """The score adds up to 1: one map won, so one demo, whatever FACEIT counts there."""


@dataclass(frozen=True)
class History:
    state: Literal["ok", "not_found", "unavailable"]
    matches: tuple[Played, ...] = ()
    """Newest first."""


_histories: dict[int, tuple[float, History]] = {}
"""By Steam id: until when it is kept, and the answer."""


def history(client: httpx.Client, api_key: str, steam_id: int) -> History:
    """The CS2 matches the player's FACEIT account finished in the last month (FACEIT's default),
    all of them up to `PAGES` pages: `not_found` when no FACEIT account has this Steam id, and
    `unavailable` when any page is missing, never a part of the list."""
    now = time.monotonic()
    with _cache_lock:
        kept = _histories.get(steam_id)
    if kept is not None and now < kept[0]:
        return kept[1]
    if not _slots.acquire(blocking=False):
        return History("unavailable")
    try:
        found = _ask_history(client, api_key, steam_id)
    finally:
        _slots.release()
    keep = KEEP_FAILURE if found.state == "unavailable" else KEEP_HISTORY
    with _cache_lock:
        # A player's list does not outlive its time, theirs least of all once they are erased.
        for expired in [s for s, (until, _) in _histories.items() if until <= now]:
            del _histories[expired]
        _histories[steam_id] = (now + keep, found)
    return found


def _ask_history(client: httpx.Client, api_key: str, steam_id: int) -> History:
    def get(url: str, params: dict[str, str]) -> httpx.Response:
        headers = {"Authorization": f"Bearer {api_key}"}
        return client.get(url, params=params, headers=headers, timeout=TIMEOUT)

    started = time.monotonic()
    matches: dict[str, Played] = {}
    try:
        account = get(PLAYERS, {"game": "cs2", "game_player_id": str(steam_id)})
        if account.status_code == 404:
            return History("not_found")
        player = account.json()["player_id"] if account.status_code == 200 else None
        if not isinstance(player, str) or re.fullmatch(r"[0-9A-Za-z-]{1,64}", player) is None:
            return History("unavailable")
        for page in range(PAGES):
            if page > 0 and time.monotonic() - started > PATIENCE:
                return History("unavailable")
            params = {"game": "cs2", "limit": str(PAGE)}
            if page > 0:
                params["offset"] = str(page * PAGE)
            answer = get(f"{PLAYERS}/{player}/history", params)
            items = answer.json()["items"] if answer.status_code == 200 else None
            if not isinstance(items, list):
                return History("unavailable")
            # A match finished meanwhile moves the others down: one may come twice.
            matches.update({m.faceit_id: m for item in items if (m := _played(item)) is not None})
            if len(items) < PAGE:
                break
    except (httpx.HTTPError, ValueError, KeyError, TypeError):
        return History("unavailable")
    return History("ok", tuple(sorted(matches.values(), key=lambda m: m.ended, reverse=True)))


def _played(item: Any) -> Played | None:
    """A match of the history, if it was played to its end and has the form of a match room."""
    if not isinstance(item, dict):
        return None
    faceit_id, ended, state = (item.get(k) for k in ("match_id", "finished_at", "status"))
    if not isinstance(faceit_id, str) or MATCH_ID.fullmatch(faceit_id) is None:
        return None
    if isinstance(state, str) and state.lower() in ("cancelled", "canceled", "aborted"):
        return None
    if type(ended) is not int or ended <= 0:
        return None
    if ended > 100_000_000_000:  # milliseconds: FACEIT's documentation does not say
        ended //= 1000
    try:
        when = plausible(dt.datetime.fromtimestamp(ended, dt.UTC))
    except (OverflowError, OSError, ValueError):
        return None
    if when is None:
        return None
    results = item.get("results")
    score = results.get("score") if isinstance(results, dict) else None
    won = list(score.values()) if isinstance(score, dict) else []
    return Played(faceit_id, when, all(type(n) is int and n >= 0 for n in won) and sum(won) == 1)


def forget() -> None:
    """Empties the kept answers (tests)."""
    with _cache_lock:
        _cache.clear()
        _histories.clear()
