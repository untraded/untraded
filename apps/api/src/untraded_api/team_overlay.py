# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A team's filtered rounds on one map, laid over each other: where everyone was, second by
second, the grenades, the kills and the plant.

The rounds are those of the team's list (`team_rounds`), its first `LIMIT` on the map: the same
filters, rights and totals. What each round looked like comes from its stored replay
(docs/replay-format.md), cut down to a summary in radar pixels, which the API keeps in memory.

**A summary identifies nobody**: no name, no SteamID, no weapon, no player's index. The players of
a replay are in SteamID order, so everything in a summary is sorted again by what it shows; and
only numbers and the constants of this module are written to it, never a text of the replay. It
says nothing of a team either: which side is ours comes from the list, for each request. The
rights are checked in the database on every request, before the summaries are looked at.

The database connection is given back before any file is read. Decoding a replay is Python work
that competes with the rest of the process: one request at a time does it, a few wait for their
turn, the others get a 503 `busy`. The route is a plain function, so all of it runs in a worker
thread, not on the event loop. A replay that is missing, damaged, too large, of another version or
of a map without a radar is counted in `unavailable`.
"""

# No `from __future__ import annotations`: FastAPI reads the dependencies from the annotations.

import datetime as dt
import gzip
import json
import logging
import math
import os
import re
import threading
import time
import uuid
import zlib
from bisect import bisect_right
from collections import OrderedDict
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from pydantic import BaseModel, ConfigDict, Field

from untraded_api.deps import DatabaseDep, SettingsDep, UserDep
from untraded_api.team_matches import readable_team
from untraded_api.team_rounds import FiltersDep, team_rounds
from untraded_api.team_stats import DEFAULT_DAYS, MAP, MAX_DAYS, MatchType
from untraded_api.teams import Slug

router = APIRouter(tags=["teams"])
log = logging.getLogger(__name__)

LIMIT = 100
"""The rounds laid over each other at most: the first of the list, so the most recent matches."""
REPLAY_VERSION = 2
"""The replay format read here: `untraded.replay.REPLAY_VERSION` (a test keeps them in step), as
the API does not import the analysis package."""
MAX_REPLAY_BYTES = 8_000_000
"""A replay's JSON, decompressed: about 0.6 MB for a round, and 0.3 MB per minute of pause."""
MAX_SECONDS = 600
"""The longest round read: a real one is under three minutes."""
MAX_PLAYERS = 64
"""In a round: ten, and those who come and go. Each may weigh `MAX_SECONDS` positions."""
MAX_SUMMARY_BYTES = 200_000
"""A round's summary: about 5 kB."""
KEEP = 2000
"""Summaries kept in memory, about 11 MB."""
KEEP_BYTES = 32_000_000
"""What they may weigh at most."""
WAIT = 10.0
"""Seconds a request waits for its turn to decode replays."""
BUDGET = 10.0
"""Seconds a request may decode for. What it read by then is kept: asked again, it goes on."""
WAITING = 4
"""Requests waiting at once: each holds one of the threads every route shares."""
GRENADE_POINTS = 6

Side = Literal["CT", "T"]
SIDES = ("CT", "T")
GRENADES = {
    "smoke": "smoke",
    "flash": "flash",
    "he": "he",
    "molotov": "fire",
    "incendiary": "fire",
}
"""The grenades drawn, by their type in a replay (decoys are not)."""
UNUSED = re.compile(rb',"(?:yaw|hp|armor|flash|scoped|defusing|weapon)":\[[^\]"]*\]')
"""The players' states the overlay does not show: over half of a replay, cut before the JSON is
decoded, which is nearly all of the work. A text cannot look like one: its quotes are escaped.
They hold no text: a search stops at the next quote, so its cost follows the size of the replay."""


class Shape(BaseModel):
    """The models below document the answer: it is written from the summaries' JSON as kept, and
    the tests hold it to them."""

    model_config = ConfigDict(extra="forbid")


Point = tuple[int, int] | tuple[int, int, Literal[1]]
"""In pixels of the 1024-pixel radar; a third number, 1, on the lower level."""
Levels = list[Literal[0, 1]]
"""Per position, 1 on the lower level; absent on a map with one level."""


class Track(Shape):
    """A player alive without a break; whose it is, the answer does not say."""

    from_: int = Field(alias="from")
    """The second of the first position, from the end of freeze time."""
    p: list[int]
    """x0, y0, x1, y1…: a position per second."""
    low: Levels | None = None


class Tracks(Shape):
    CT: list[Track]
    T: list[Track]


class Plant(Shape):
    t: float
    at: Point | None


class Grenade(Shape):
    t: float
    """When it is thrown."""
    side: Side
    type: Literal["smoke", "flash", "he", "fire"]
    p: list[int]
    """Six points at most, from the throw to where it goes off."""
    low: Levels | None = None


class Kill(Shape):
    t: float
    killer: Side | None
    """Null for the map, the bomb or a suicide."""
    victim: Side | None
    """Null for a bot nobody controls."""
    from_: Point | None = Field(alias="from")
    """The killer."""
    at: Point | None
    """The victim."""


class OverlayRound(Shape):
    match_id: uuid.UUID
    round: int
    played_at: dt.datetime
    side: Side
    """Ours."""
    won: bool
    score_us: int
    """The score as the round starts."""
    score_them: int
    freeze_end_tick: int
    """A moment `t` of the round is the tick `freeze_end_tick + t * tickrate` of its replay."""
    tickrate: float
    seconds: float
    """From the end of freeze time to the round's end; nothing later is in the summary."""
    plant: Plant | None
    tracks: Tracks
    grenades: list[Grenade]
    kills: list[Kill]


class TeamRoundOverlay(Shape):
    map: str
    scale: float | None
    """World units per pixel; null without a round to draw."""
    levels: bool
    """The map has a lower level."""
    limit: int
    total: int
    """As the list, over every round the filters keep: `won`, `matches` and `pending` too."""
    won: int
    matches: int
    pending: int
    unavailable: int
    """Among the first `limit` rounds, those without a replay to read."""
    rounds: list[OverlayRound]
    """The others, in the list's order."""


def _json(value: Any) -> bytes:
    return json.dumps(value, separators=(",", ":"), allow_nan=False).encode()


@dataclass(frozen=True)
class _Radar:
    pos_x: float
    pos_y: float
    scale: float
    lower_below: float | None

    def pixel(self, x: float, y: float) -> tuple[int, int]:
        return round((x - self.pos_x) / self.scale), round((self.pos_y - y) / self.scale)

    def low(self, z: float | None) -> int:
        return int(self.lower_below is not None and z is not None and z < self.lower_below)

    def point(self, x: float | None, y: float | None, z: float | None) -> list[int] | None:
        if x is None or y is None:
            return None
        return [*self.pixel(x, y), *([1] if self.low(z) else [])]

    def line(self, points: Sequence[tuple[float, float, float | None]]) -> dict[str, list[int]]:
        line = {"p": [v for x, y, _ in points for v in self.pixel(x, y)]}
        if self.lower_below is not None:
            line["low"] = [self.low(z) for _, _, z in points]
        return line


def summarize(replay: Mapping[str, Any]) -> dict[str, Any] | None:
    """A round's replay as the overlay draws it: the fields of `OverlayRound` that come from the
    replay, with the map's `scale` and `levels`. None for another version of the format or a map
    without a radar; anything else unexpected raises."""
    if replay["version"] != REPLAY_VERSION or replay["radar"] is None:
        return None
    radar = _Radar(**{key: replay["radar"][key] for key in _Radar.__dataclass_fields__})
    if not 0 < radar.scale < math.inf:
        raise ValueError("not a scale")
    start, end = int(replay["freeze_end_tick"]), int(replay["end_tick"])
    rate = float(replay["tickrate"])
    seconds = (end - start) / rate
    if not (rate > 0 and 0 <= seconds <= MAX_SECONDS):
        raise ValueError("not a round's length")
    if len(replay["players"]) > MAX_PLAYERS:
        raise ValueError("too many players")

    def at(tick: float) -> float:
        return round((tick - start) / rate, 1)

    sides = {player["steamid"]: player["side"] for player in replay["players"]}
    planted_at = replay["bomb"]["planted_at"] or (None, None, None)
    return {
        "scale": float(radar.scale),
        "levels": radar.lower_below is not None,
        "freeze_end_tick": start,
        "tickrate": rate,
        "seconds": round(seconds, 1),
        "plant": next(
            (
                {"t": at(e["tick"]), "at": radar.point(*planted_at)}
                for e in replay["bomb"]["events"]
                if e["type"] == "planted" and start <= e["tick"] < end
            ),
            None,
        ),
        "tracks": _tracks(replay, radar, start, rate, int(seconds)),
        "grenades": _sorted(
            {
                "t": at(g["throw_tick"]),
                "side": g["side"],
                "type": GRENADES[g["type"]],
                **radar.line(_flight(g)),
            }
            for g in replay["grenades"]
            if g["type"] in GRENADES
            and g["side"] in SIDES
            and _goes_off(g)
            and start <= g["throw_tick"] <= g["detonate_tick"] <= end
        ),
        "kills": _sorted(
            {"t": at(k["tick"]), **_kill(k, sides, radar)}
            for k in replay["kills"]
            if start <= k["tick"] <= end
        ),
    }


def _sorted(events: Iterator[dict[str, Any]]) -> list[dict[str, Any]]:
    """In time, then by what they show: not in the replay's order, which may follow the players."""
    return sorted(events, key=lambda event: (event["t"], _json(event)))


def _tracks(
    replay: Mapping[str, Any], radar: _Radar, start: int, rate: float, seconds: int
) -> dict[str, list[dict[str, Any]]]:
    """Each side's tracks. A player with a hole in their samples has two."""
    ticks = replay["ticks"]
    samples: list[int | None] = []
    for second in range(seconds + 1):
        tick = start + second * rate
        index = bisect_right(ticks, tick) - 1
        samples.append(index if index >= 0 and tick - ticks[index] <= rate else None)
    tracks: dict[str, list[dict[str, Any]]] = {side: [] for side in SIDES}
    for player in replay["players"]:
        if player["side"] not in SIDES:
            continue
        begins = 0
        points: list[tuple[float, float, float | None]] = []
        for second, i in enumerate([*samples, None]):
            if (
                i is not None
                and player["alive"][i]
                and None not in (player["x"][i], player["y"][i])
            ):
                begins = begins if points else second
                points.append((player["x"][i], player["y"][i], player["z"][i]))
            elif points:
                tracks[player["side"]].append({"from": begins, **radar.line(points)})
                points = []
    for found in tracks.values():
        found.sort(key=lambda track: (track["p"], track["from"], track.get("low", [])))
    return tracks


def _goes_off(grenade: Mapping[str, Any]) -> bool:
    """A molotov put out in the air "detonates" at the last tick of its flight in a replay, and has
    no end (`untraded.parsing.grenades`); a fire starts after it, or has an end."""
    if grenade["detonate"] is None or grenade["detonate_tick"] is None:
        return False
    ticks = grenade["path"]["ticks"]
    return not (
        GRENADES[grenade["type"]] == "fire"
        and grenade["end_tick"] is None
        and ticks
        and grenade["detonate_tick"] <= ticks[-1]
    )


def _flight(grenade: Mapping[str, Any]) -> list[tuple[float, float, float | None]]:
    """The throw, a few points of the path evenly spread, and where it goes off."""
    path = grenade["path"]
    end = bisect_right(path["ticks"], grenade["detonate_tick"] - 1)
    kept = GRENADE_POINTS - 1
    chosen = range(end) if end <= kept else [k * end // kept for k in range(kept)]
    x, y, z = grenade["detonate"]
    return [*((path["x"][i], path["y"][i], path["z"][i]) for i in chosen), (x, y, z)]


def _kill(kill: Mapping[str, Any], sides: Mapping[str, Any], radar: _Radar) -> dict[str, Any]:
    def side(who: str | None) -> str | None:
        found = sides.get(who) if who is not None else None
        return found if found in SIDES else None

    killer = side(kill["attacker"]) if kill["attacker"] != kill["victim"] else None
    return {
        "killer": killer,
        "victim": side(kill["victim"]),
        "from": radar.point(kill["attacker_x"], kill["attacker_y"], kill["attacker_z"])
        if killer
        else None,
        "at": radar.point(kill["victim_x"], kill["victim_y"], kill["victim_z"]),
    }


@dataclass(frozen=True)
class Summary:
    """A round's summary as kept: its JSON, ready to be put in an answer."""

    scale: float
    levels: bool
    plant: bytes
    fields: bytes
    """The other fields, without the braces."""


def read_summary(text: bytes) -> Summary | None:
    """The summary of a replay's JSON (`summarize`)."""
    found = summarize(json.loads(UNUSED.sub(b"", text)))
    if found is None:
        return None
    scale, levels, plant = found.pop("scale"), found.pop("levels"), _json(found.pop("plant"))
    fields = _json(found)[1:-1]
    if len(fields) > MAX_SUMMARY_BYTES:
        raise ValueError("summary too large")
    return Summary(scale, levels, plant, fields)


class BusyError(Exception):
    """Too many requests are decoding replays, or waiting to."""


Stamp = tuple[int, int]
"""A file's date and size: a match analysed again rewrites its replays."""


def _stamp(found: os.stat_result) -> Stamp:
    return found.st_mtime_ns, found.st_size


class Summaries:
    """The summaries of replay files, the most recently used kept in memory."""

    def __init__(self) -> None:
        self._kept: OrderedDict[Path, tuple[Stamp, Summary | None]] = OrderedDict()
        self._bytes = 0
        self._lock = threading.Lock()
        self._turn = threading.BoundedSemaphore(1)
        self._waiting = threading.BoundedSemaphore(WAITING)

    def read(self, paths: Sequence[Path]) -> list[Summary | None]:
        """Each file's summary, None when it has none. `BusyError` when files have to be decoded
        and the turn does not come, or takes too long."""
        found = {path: self._recall(path) for path in paths}
        if None in found.values():
            with self._one_at_a_time():
                until, decoded = time.monotonic() + BUDGET, 0
                for path, kept in found.items():
                    # Perhaps decoded by the request before, while this one waited.
                    if kept is None and (kept := self._recall(path)) is None:
                        if decoded and time.monotonic() > until:
                            raise BusyError
                        kept = (self._load(path),)
                        decoded += 1
                    found[path] = kept
        return [kept[0] if (kept := found[path]) else None for path in paths]

    @contextmanager
    def _one_at_a_time(self) -> Iterator[None]:
        if not self._waiting.acquire(blocking=False):
            raise BusyError
        try:
            mine = self._turn.acquire(timeout=WAIT)
        finally:
            self._waiting.release()
        if not mine:
            raise BusyError
        try:
            yield
        finally:
            self._turn.release()

    def _recall(self, path: Path) -> tuple[Summary | None] | None:
        """What is known of the file as it is now: None when it has to be read."""
        try:
            stamp = _stamp(path.stat())
        except OSError:
            self._forget(path)
            return (None,)
        with self._lock:
            kept = self._kept.get(path)
            if kept is None or kept[0] != stamp:
                return None
            self._kept.move_to_end(path)
            return (kept[1],)

    def _load(self, path: Path) -> Summary | None:
        try:
            with path.open("rb") as file:
                stamp = _stamp(os.fstat(file.fileno()))
                summary = self._decode(file, path)
        except (OSError, MemoryError) as error:  # may read next time: not kept
            log.warning("replay %s not read (%s)", _name(path), type(error).__name__)
            return None
        self._keep(path, stamp, summary)
        return summary

    def _decode(self, file: Any, path: Path) -> Summary | None:
        try:
            with gzip.GzipFile(fileobj=file) as unpacked:
                text = unpacked.read(MAX_REPLAY_BYTES + 1)
            if len(text) > MAX_REPLAY_BYTES:
                raise ValueError("replay too large")
            return read_summary(text)
        except MemoryError:
            raise
        except (gzip.BadGzipFile, zlib.error, EOFError) as error:
            reason = type(error).__name__
        except OSError:
            raise
        except Exception as error:  # whatever a damaged replay holds, the other rounds are drawn
            reason = type(error).__name__
        # The error's type alone: its text may quote the replay.
        log.warning("replay %s is damaged (%s)", _name(path), reason)
        return None

    def _keep(self, path: Path, stamp: Stamp, summary: Summary | None) -> None:
        with self._lock:
            self._drop(path)
            self._kept[path] = (stamp, summary)
            self._bytes += _weight(summary)
            while len(self._kept) > KEEP or self._bytes > KEEP_BYTES:
                self._drop(next(iter(self._kept)))

    def _forget(self, path: Path) -> None:
        with self._lock:
            self._drop(path)

    def _drop(self, path: Path) -> None:
        kept = self._kept.pop(path, None)
        if kept is not None:
            self._bytes -= _weight(kept[1])


def _weight(summary: Summary | None) -> int:
    return 0 if summary is None else len(summary.plant) + len(summary.fields)


def _name(path: Path) -> str:
    """`{match}/replay/{round}.json.gz`, for the logs."""
    return "/".join(path.parts[-3:])


def summaries(request: Request) -> Summaries:
    found: Summaries = request.app.state.round_summaries
    return found


@router.get(
    "/teams/{slug}/rounds/overlay",
    response_class=Response,
    responses={200: {"model": TeamRoundOverlay}},
)
def get_team_round_overlay(
    slug: Slug,
    db: DatabaseDep,
    user: UserDep,
    settings: SettingsDep,
    kept: Annotated[Summaries, Depends(summaries)],
    filters: FiltersDep,
    map_: Annotated[str, Query(alias="map", pattern=MAP)],
    days: Annotated[int, Query(ge=1, le=MAX_DAYS)] = DEFAULT_DAYS,
    type_: Annotated[MatchType, Query(alias="type")] = "all",
) -> Response:
    """The rounds of `GET /teams/{slug}/rounds` on one map, its first 100, each as the radar
    draws it (`TeamRoundOverlay`). 503 `busy` when too many requests are decoding replays."""
    with db.transaction(user) as conn:
        team = readable_team(conn, slug)
        listed = team_rounds(
            conn, team, map_=map_, days=days, type_=type_, filters=filters, limit=LIMIT
        )
        prefixes = dict(
            conn.execute(
                "SELECT id, parquet_prefix FROM match "
                "WHERE id = ANY(%s) AND parquet_prefix IS NOT NULL",
                (list({item.match_id for item in listed.items}),),
            ).fetchall()
        )
    # The connection is back in the pool: from here on, files only.
    files = {
        (item.match_id, item.round): Path(
            settings.store_dir,
            *prefixes[item.match_id].split("/"),
            "replay",
            f"{item.round}.json.gz",
        )
        for item in listed.items
        if settings.store_dir is not None and item.match_id in prefixes
    }
    try:
        read = dict(zip(files, kept.read(list(files.values())), strict=True))
    except BusyError:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, "busy") from None
    drawn = [
        (item, summary)
        for item in listed.items
        if (summary := read.get((item.match_id, item.round))) is not None
    ]
    head = _json(
        {
            "map": map_,
            "scale": drawn[0][1].scale if drawn else None,
            "levels": any(summary.levels for _, summary in drawn),
            "limit": LIMIT,
            "total": listed.total,
            "won": listed.won,
            "matches": listed.matches,
            "pending": listed.pending,
            "unavailable": len(listed.items) - len(drawn),
        }
    )
    rounds = [
        b'%s,"plant":%s,%s}'
        % (
            item.model_dump_json(include=OURS).encode()[:-1],
            # The list decides whether a plant counts.
            b"null" if item.plant == "none" else summary.plant,
            summary.fields,
        )
        for item, summary in drawn
    ]
    return Response(
        content=b'%s,"rounds":[%s]}' % (head[:-1], b",".join(rounds)),
        media_type="application/json",
        # Someone who leaves the team keeps nothing of it; asking again is cheap.
        headers={"Cache-Control": "private, no-store"},
    )


OURS = {"match_id", "round", "played_at", "side", "won", "score_us", "score_them"}
"""What a round takes from the list."""
