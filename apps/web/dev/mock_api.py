# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A mock of the Untraded API, to work on the web app without a database or demos.

    uv run python apps/web/dev/mock_api.py           # http://127.0.0.1:8077
    UNTRADED_API_INTERNAL_URL=http://127.0.0.1:8077 pnpm --filter @untraded/web dev

Everything is invented (players, scores, metrics) and seeded, so screens look the same from one
run to the next. It answers like `apps/api` (same JSON shapes, see `apps/web/src/lib/api.ts`):
- signing in: `/api/auth/steam` sets the session cookie and goes back to the web (no Steam);
- sessions cover the three references (own days, level, none), priorities with evidence,
  👍/👎 (kept in memory), and the follow-up of the previous priorities; `SCENARIOS` adds sessions
  of 1, 3, 4, 6 and 8 matches and references without the 10th and 90th percentiles (too few matches of the
  player's own, too few players at their level);
- matches cover every status (ready, analysing, unavailable...), four modes and seven maps;
- onboarding (consent, then the two codes) and the admin, with players in every state;
- round replays for the 2D viewer, from the fixtures of `packages/untraded-py`, each on its own map
  (see `load_rounds`): a match on a map without rounds has no replay, as an old match in the API;
  with `MOCK_SAMPLE=faceit-bots`, the latest match is on Dust2, to see another map's colors;
  with `MOCK_ROUNDS=<folder>`, the rounds of your own maps: one folder per map, written by
  `untraded.fixtures.write` (anonymized rounds, both sides winning at least one).

The signed-in player starts followed and admin. `/api/mock/state/<state>` switches them, to see
each screen: `joined`, `consented`, `followed`, `error` (Valve refuses their code),
`unreadable` (their code no longer opens with the site's key), `withdrawn`, `outdated` (a newer
consent text), `nokey` (the server cannot keep codes), `player` (not admin), `newcomer` (`joined`,
not admin).
Codes that answer like Steam would: the auth code `XXXX-XXXXX-XXXX` is refused (Steam's 403,
a 422 on `auth_code`), the share code `CSGO-00000-00000-00000-00000-00000` too (Steam's 412),
and `STEA-MDOWN-0503` stands for Steam not answering (503). As in the API, codes are found in
what is pasted, and two codes pasted the other way round are put back in place.
`/api/mock/health/<state>` switches the admin's health page: `good` (the default), `late` (old
dump and copy, disk filling up), `low` (disk short: downloads wait) or `failing` (no dump, the copy
failed, disk nearly full: analyses wait too).
`/api/mock/funnel/<state>` switches the admin's sign-up page (see `FUNNEL_STATES`): `few` (the
default), `many`, `empty` (nothing yet), `full` (a day reached the limit), `off` (visits never
counted), `stopped` (counted, then turned off) or `short` (sign-ins too short to tell who came back).
`/api/mock/signup/<mode>` switches how newcomers get in (`GET /signup`, the landing's texts):
`invite` (the default), `open` or `full` (open, cap reached: `/api/auth/steam` then comes back
with `?signin=full` and no session, to show the request for a place).
`/api/mock/faceit/<state>` switches the FACEIT import: its extension, its matches, its refusals
(see `FACEIT_STATES`).
`/api/mock/library/<state>` switches what the signed-in player has so far (see `LIBRARIES`), for
the first steps and the home page. A demo or a FACEIT link sent in any of them but `all` joins the
player's matches once analysed (20 s), with the first report.
A brand-new FACEIT player on a public site as they come, from `/` signed out to a first report:
`/api/mock/signup/open`, `/api/mock/state/newcomer` (as `joined`, and not an admin),
`/api/mock/teams/none`, `/api/mock/faceit/firefox` (the install link for Firefox alone),
`/api/mock/uploads/none`, `/api/mock/uploads/left/20`, then `/api/mock/library/none`. All but the
first want the header `cookie: untraded_session=mock`; the player's own browser starts without that
cookie, on `/`. Any file named `.dem.zst` that starts with the bytes 28 B5 2F FD is taken (the site
reads them before it sends).
`/api/mock/team-mode/<mode>` switches team mode (`UNTRADED_TEAMS`): `on` (the default here, so
that every team screen shows) or `off` (as a new instance: no team created or joined, existing
teams readable).
`/api/mock/teams/<state>` switches the player's teams (see `TEAM_STATES`), their agreement
included: `toagree`, `toagreeplayer`, `newtext`, `unknowntext`, `pending`, `pendingcount`.
`/api/mock/discord/<state>` switches a team's Discord channel (see `DISCORD_STATES`).
`/api/mock/overlay/<state>` switches a team's rounds on the radar (see `OVERLAY_STATES`).
`/api/mock/habits/<state>` switches the habits page (see `HABIT_STATES`).
`/api/mock/notifications/<state>` switches the player's notifications (see `NOTIFY_STATES`).
`/api/mock/matches/<state>` switches the player's match list: `mixed` (the default), `single` (one
mode played: no mode filter), `one` (one match) or `empty`.
Erasure: `POST /me/erase` signs the player out (signing in again starts afresh), and erasing a
player from the admin removes them from the list (409 for the admin themself).

Metric names, units and directions come from the `untraded` registry when it is installed
(`uv run`), so the mock stays in step with the real metrics.
"""

from __future__ import annotations

import base64
import datetime as dt
import functools
import hashlib
import json
import math
import os
import random
import re
import time
import urllib.parse
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

PORT = int(os.environ.get("MOCK_PORT", "8077"))
WEB = os.environ.get("MOCK_WEB_URL", "http://localhost:3000").rstrip("/")
COOKIE = "untraded_session"
ME = "76561190000000001"
NAMES = ["you", "Kestrel", "Brindle", "Oxide", "Tamsin", "Vireo", "Quill", "Marlow", "Juno", "Pike"]
MAPS = ["de_mirage", "de_ancient", "de_inferno", "de_nuke", "de_dust2", "de_anubis", "de_train"]
# The latest match an hour ago, so the lists show today, yesterday, this week… as the site sees them.
NOW = dt.datetime.now(dt.UTC).replace(minute=0, second=0, microsecond=0)
rand = random.Random(7)
# The fixture of the sample rounds (`MOCK_SAMPLE`): its map and, for each round of the latest match,
# the player shown as "you" and the fixture round they are shown in (`Shown`). Written by hand for
# Cache, so that the latest session tells a story its rounds show: nine deaths nobody trades (rounds
# 3, 5… 19, seven of them lost), three on site B as CT, three flashes on a teammate. Without a list,
# `plan` draws one.
SAMPLES: dict[str, dict[str, Any]] = {
    "premier-half": {
        "map": "de_cache",
        "rounds": [
            ("6", 13), ("10", 15), ("1", 12), ("5", 11), ("2", 11), ("10", 13), ("4", 12), ("6", 15),
            ("4", 11), ("10", 14), ("2", 12), ("6", 13), ("3", 15), ("2", 15), ("10", 12), ("5", 14),
            ("1", 13), ("2", 13), ("10", 11), ("7", 11), ("4", 14), ("5", 15), ("1", 14), ("2", 13),
        ],
    },
    # On Dust2 nobody changes side: "you" is a player of each team in turn, and `replay` names the
    # teams after them. Four on one side: the fixture has a bot, without a state of its own
    # (`stand_in`).
    "faceit-bots": {"map": "de_dust2"},
}  # fmt: skip
SAMPLE_NAME = os.environ.get("MOCK_SAMPLE", "premier-half")
SAMPLE = SAMPLES[SAMPLE_NAME]
SIGNUP: dict[str, Any] = {"mode": "invite", "full": False}
"""`GET /signup`, switched by `/api/mock/signup/<mode>`."""


def iso(moment: dt.datetime) -> str:
    return moment.isoformat().replace("+00:00", "Z")


def mock_id(prefix: int, n: int) -> str:
    return str(uuid.UUID(int=(prefix << 64) + n))


def metrics() -> list[dict[str, str]]:
    try:
        from untraded.metrics import REGISTRY

        return [
            {
                "id": m.id,
                "version": m.version,
                "name": m.name,
                "unit": m.unit,
                "better": m.better,
                "cases": list(m.cases),
                "signed": m.signed,
            }
            for m in REGISTRY.values()
            if m.kind == "value"
        ]
    except ImportError:  # outside the uv workspace: a few metrics are enough
        return [
            {"id": "rating.untraded", "version": "2.1.0", "name": "Untraded Rating", "unit": "ratio", "better": "higher", "cases": ["rounds"], "signed": False},
            {"id": "rating.untraded_level", "version": "1.0.0", "name": "Untraded Rating level", "unit": "ratio", "better": "higher", "cases": ["rounds"], "signed": False},
            {"id": "rating.hltv1", "version": "1.0.0", "name": "HLTV Rating 1.0", "unit": "ratio", "better": "higher", "cases": ["rounds"], "signed": False},
            {"id": "base.adr", "version": "1.0.0", "name": "ADR", "unit": "damage_per_round", "better": "higher", "cases": ["rounds"], "signed": False},
            {"id": "base.kast", "version": "1.1.0", "name": "KAST", "unit": "pct", "better": "higher", "cases": ["rounds"], "signed": False},
            {"id": "trade.untraded_deaths", "version": "1.1.0", "name": "Untraded deaths (5 s)", "unit": "count", "better": "lower", "cases": [], "signed": False},
            {"id": "base.kills", "version": "1.0.0", "name": "Kills", "unit": "count", "better": "higher", "cases": [], "signed": False},
        ]  # fmt: skip


METRICS = metrics()
TOTALS = {"count", "hp"}


def averages(kills: int, deaths: int, adr: float, kast: float, rounds: int) -> dict[str, float]:
    """The averages of a player's line. The ratings follow the rest, 1.00 for an average player: the
    better of two lines never has the lower one."""
    gap = 0.6 * (kills / rounds - 0.7) - 0.45 * (deaths / rounds - 0.68)
    rating = 1 + 0.8 * (gap + 0.004 * (adr - 77) + 0.005 * (kast - 71))
    return {
        "adr": round(adr, 1),
        "kast": round(kast, 1),
        "hltv1": round(1 + (rating - 1) * 0.9, 2),
        "untraded": round(rating, 2),
        "level": round(1 + (rating - 1) * 0.4, 2),
    }


def line(
    rand: random.Random = rand, rounds: int = 22, score: tuple[int, int] | None = None
) -> dict[str, float]:
    share = rounds / 22
    kills, deaths = round(rand.randint(9, 24) * share), round(rand.randint(10, 20) * share)
    kills, deaths = score or (kills, deaths)
    adr = 24 + 72 * kills / rounds + rand.uniform(-8, 8)
    kast = min(94.0, 71 + 30 * (kills - deaths) / rounds + rand.uniform(-5, 5))
    untraded = round(deaths * rand.uniform(0.2, 0.5))
    return {"kills": kills, "deaths": deaths, "untraded_deaths": untraded} | averages(
        kills, deaths, adr, kast, rounds
    )


def split(rand: random.Random, total: int, among: int, most: int) -> list[int]:
    """A total spread unevenly over players, none above `most`."""
    shares = [0] * among
    weights = [rand.uniform(0.7, 1.3) for _ in shares]
    for _ in range(min(total, among * most)):
        open_ = [i for i in range(among) if shares[i] < most]
        shares[min(open_, key=lambda i: shares[i] / weights[i])] += 1
    return shares


def other_scores(
    rand: random.Random, mine: dict[str, Any], rounds: int, won: int
) -> list[tuple[int, int]]:
    """The kills and deaths of the nine others, the player's team first: what a team kills is what
    the other one loses, and the team that wins a round loses fewer players in it."""
    lost = rounds - won
    kills = max(round(4.2 * won + 2.7 * lost), mine["kills"])
    deaths = max(round(4.3 * lost + 2.7 * won), mine["deaths"])
    deaths = min(deaths, mine["deaths"] + 4 * rounds)
    mates = zip(
        split(rand, kills - mine["kills"], 4, 2 * rounds),
        split(rand, deaths - mine["deaths"], 4, rounds),
        strict=True,
    )
    foes = zip(split(rand, deaths, 5, 2 * rounds), split(rand, kills, 5, rounds), strict=True)
    return [*mates, *foes]


# Round replays (2D viewer): the rounds of the fixtures, built by `untraded.replay` when it is
# installed (`uv run`), else none (404). Each round of a ready match is one of its map's (`plan`),
# its players renamed as the mock's. A map without rounds borrows the figures of the sample's (kills,
# deaths), but has no replay: a round is never shown on another map than its own.
REPLAYS: dict[int, dict[str, Any]] = {}
"""By key: the round's number for the sample (`SAMPLES`), plus a hundred by fixture for the others."""
TABLES: dict[int, dict[str, Any]] = {}
"""The tables a replay is built from, by the same key."""
POOLS: dict[str, list[int]] = {}
"""The keys of the rounds played on each map."""


PUBLIC_ROUNDS = ("premier-half", "faceit-bots")


def load_rounds() -> None:
    try:
        from pathlib import Path

        from untraded import fixtures
        from untraded.replay import build_replays
    except ImportError:
        return
    root = Path(__file__).resolve().parents[3] / "packages" / "untraded-py" / "tests" / "fixtures"
    folders = [root / name for name in dict.fromkeys([SAMPLE_NAME, *PUBLIC_ROUNDS])]
    if own := os.environ.get("MOCK_ROUNDS"):
        folders += [f for f in sorted(Path(own).iterdir()) if (f / "match.parquet").exists()]
    for i, folder in enumerate(folders):
        tables = fixtures.read(folder)
        replays = build_replays(tables)
        if len({found["winner_side"] for found in replays.values()}) < 2:
            continue  # a match needs rounds won by each side
        for number, found in sorted(replays.items()):
            REPLAYS[100 * i + number], TABLES[100 * i + number] = found, tables
        # The last one wins: your own rounds rather than the fixture's.
        map_ = tables["match"]["map"][0]
        POOLS[map_] = [100 * i + number for number in sorted(replays)]


load_rounds()


def pool_of(match: dict[str, Any]) -> list[int]:
    """The rounds a match is made of: its map's, or the sample's for their figures alone."""
    return POOLS.get(match["map"]) or POOLS[SAMPLE["map"]]


def map_of(n: int) -> str:
    """The map of the nth match. Most have rounds to replay; about one in seven has none, as a match
    analysed before replays were kept. The latest ready one is the sample's, which its plan fits."""
    if n == 1:
        return SAMPLE["map"]
    map_ = MAPS[n % len(MAPS)]
    if map_ in POOLS or n % 5 == 3 or not POOLS:
        return map_
    return list(POOLS)[(n + n // len(MAPS)) % len(POOLS)]


MODES = ("premier", "faceit", "esea", "scrim", "pro")


def mode_of(n: int) -> str:
    """The mode of the nth match: mostly FACEIT, then Premier, and a few ESEA matches and scrims
    (each on some maps only, so that a mode and a map may have no match together)."""
    if n % 15 == 5:
        return "esea"
    if n % 15 == 9:
        return "scrim"
    return "premier" if n % 5 in (2, 4) else "faceit"


def build_matches() -> list[dict[str, Any]]:
    lines = random.Random("lines")
    statuses = ["parsing"] + ["ready"] * 11 + ["unavailable", "failed"] + ["ready"] * 46
    found = []
    for n, status in enumerate(statuses):
        # Moved when they are grouped in sessions (`play_together`).
        start = NOW - dt.timedelta(hours=1 + n * 9 + max(0, n - 7) * 60)
        ready = status == "ready"
        a, b = (13, rand.randint(4, 11)) if n % 3 else (rand.randint(5, 12), 13)
        team = "A" if n % 2 else "B"
        mine, theirs = (a, b) if team == "A" else (b, a)
        found.append(
            {
                "id": mock_id(1, n),
                "played_at": iso(start),
                "ended_at": iso(start + dt.timedelta(minutes=38)),
                "mode": mode_of(n),
                "status": status,
                "map": map_of(n),
                "score_a": a if ready else None,
                "score_b": b if ready else None,
                "rounds_played": a + b if ready else None,
                "my_team": team,
                "my_result": ("win" if mine > theirs else "loss") if ready else None,
                "my_line": line(lines, a + b) if ready else None,
            }
        )
    return found


MATCHES = build_matches()
# Edge cases of the top of the match page ("against your last 30"): a match without its rating, and
# one without its KAST. The oldest matches have fewer than 10 ready matches before them, and the
# very oldest has none.
MATCHES[3]["my_line"]["untraded"] = None
MATCHES[3]["my_line"]["level"] = None
MATCHES[4]["my_line"]["kast"] = None
# The latest session's first priority is nine deaths without a trade, all in its latest match. The
# lines of the matches are then made to say what their rounds show (`settle`).
MATCHES[1]["my_line"]["untraded_deaths"] = 9
MATCHES[2]["my_line"]["untraded_deaths"] = 0
# A match they won easily: 0 of them over a long defeat would not be believed.
MATCHES[2].update(rounds_played=17, my_result="win")
MATCHES[2].update({f"score_{'ab'[MATCHES[2]['my_team'] == 'B']}": 13})
MATCHES[2].update({f"score_{'ab'[MATCHES[2]['my_team'] == 'A']}": 4})


MATCH_LIST = {"state": "mixed"}
"""The player's match list, switched by `/api/mock/matches/<state>`."""
MATCH_LISTS: dict[str, Any] = {
    "mixed": lambda: library_matches(),
    "single": lambda: [m for m in MATCHES if m["mode"] == "premier"],
    "one": lambda: MATCHES[1:2],
    "empty": list,
}


def match_page(items: list[dict[str, Any]], query: str) -> tuple[int, dict[str, Any]]:
    """A page of a list of matches, the player's or a team's, filtered as `match_filters.py` in
    `apps/api` does: an unknown mode or a malformed map or page is refused."""
    args = urllib.parse.parse_qs(query, keep_blank_values=True)
    mode, map_ = args.get("mode", [None])[-1], args.get("map", [None])[-1]
    try:
        limit = int(args.get("limit", ["20"])[-1])
        offset = int(args.get("offset", ["0"])[-1])
    except ValueError:
        return 422, {"detail": "limit and offset are integers"}
    if not 1 <= limit <= 100 or offset < 0:
        return 422, {"detail": "limit is 1 to 100, offset 0 or more"}
    if mode is not None and mode not in MODES:
        return 422, {"detail": f"mode is one of {', '.join(MODES)}"}
    if map_ is not None and not re.fullmatch(r"[a-z0-9_]{1,40}", map_):
        return 422, {"detail": "invalid map"}
    in_mode = [m for m in items if mode in (None, m["mode"])]
    found = [m for m in in_mode if map_ in (None, m["map"])]
    return 200, {
        "items": found[offset : offset + limit],
        "limit": limit,
        "offset": offset,
        "total": len(found),
        "modes": [m for m in MODES if any(i["mode"] == m for i in items)],
        "maps": sorted({m["map"] for m in in_mode if m["map"]}),
    }


def match_detail(match: dict[str, Any]) -> dict[str, Any]:
    # Drawn from the match's id: the same rounds and players at every request.
    rand = random.Random(match["id"])
    ready = match["status"] == "ready"
    rounds, a, b = [], 0, 0
    won = won_rounds(match) if ready else []
    for r in range(1, (match["rounds_played"] or 0) + 1):
        mine, theirs = ("A", "B") if match["my_team"] == "A" else ("B", "A")
        winner = mine if won[r - 1] else theirs
        # "You" start as CT, in either team: the replays, the proofs and the teams' rounds do too.
        ct = match["my_team"] if r <= 12 else "B" if match["my_team"] == "A" else "A"
        # How it ended, as its replay shows it.
        end = fixture_end(match, r)
        a, b = a + (winner == "A"), b + (winner == "B")
        rounds.append(
            {
                "round": r,
                "winner_side": "CT" if winner == ct else "T",
                "winner_team": winner,
                "reason": end["reason"] if end else rand.choice(["elimination", "bomb_exploded", "bomb_defused", "time_ran_out"]),
                "ct_team": ct,
                "score_a": a,
                "score_b": b,
                "is_overtime": False,
                "bomb_site": end["site"] if end else rand.choice(["A", "B", None]),
                "bomb_planted": end["site"] is not None if end else rand.random() < 0.4,
            }
        )  # fmt: skip
    played = match["rounds_played"] or 0
    scores = other_scores(rand, match["my_line"], played, sum(won)) if ready and played else []
    players = [
        {
            "steam_id": ME if i == 0 else str(76561190000000100 + i),
            "name": NAMES[i],
            "team": match["my_team"] if i < 5 else ("B" if match["my_team"] == "A" else "A"),
            "rank": rand.randint(15000, 21000),
            "rounds_on_team": match["rounds_played"],
            "line": match["my_line"]
            if i == 0
            else line(rand, played or 22, scores[i - 1] if scores else None),
        }
        for i in range(10)
    ]
    errors = {
        "unavailable": "not a Premier match: rank type 12 (Competitive)",
        "failed": "demo is truncated",
    }
    return match | {
        "team_a_name": None,
        "team_b_name": None,
        "tickrate": 64.0,
        # The parser's notes, as it writes them (the first match has two, as seen in production).
        "unavailable": [
            "kill: 1 disconnections dropped (not deaths)",
            "kill: 4 kills of bots (no death counted)",
        ]
        if match["id"].endswith("000000000001")
        else [],
        "error": errors.get(match["status"]),
        "rounds": rounds if ready else [],
        "players": players if ready else [],
    }


# Metrics that show the edge cases of the graduated ruler, whatever the random draw gives:
# no landmarks (the gap bar stays), below the 10th percentile, above the 90th, and no reference.
RULER_EDGES = {
    "base.hs_pct": "no_spread",
    "util.blind_per_flash": "below",
    "util.enemies_flashed": "above",
    "util.unused_value_at_death": "above",  # lower is better: above is worse
    "duel.lost_without_damage_pct": "below",  # lower is better: below is better
    "eco.equipment_lost_at_death": "no_reference",
}


# What an average player has, by metric, in the metric's unit; a total is for one round.
LIKELY = {
    "base.kills": 0.70, "base.deaths": 0.68, "base.assists": 0.16, "base.flash_assists": 0.05,
    "base.assist_score": 0.2, "base.team_kills": 0.004, "base.suicides": 0.002, "base.kpr": 0.70,
    "base.dpr": 0.68, "base.apr": 0.16, "base.adr": 77.0, "base.hs_pct": 46.0, "base.kast": 71.0,
    "base.multikills_1": 0.33, "base.multikills_2": 0.13, "base.multikills_3": 0.03,
    "base.multikills_4": 0.006, "base.multikills_5": 0.001, "base.rounds_with_kill_pct": 47.0,
    "base.survival_pct": 33.0,
    "duel.opening_kills": 0.10, "duel.opening_deaths": 0.10, "duel.opening_attempts": 0.20,
    "duel.opening_success_pct": 50.0, "duel.opening_attempt_pct": 20.0,
    "duel.opening_win_conversion_pct": 72.0, "duel.duels_lost": 0.62,
    "duel.lost_without_damage_pct": 31.0, "duel.peeks_lost": 0.30, "duel.dry_peek_pct": 44.0,
    "duel.isolated_deaths": 0.09, "duel.isolated_death_pct": 13.0,
    "duel.nearest_teammate_at_death": 640.0,
    "trade.trade_kills": 0.14, "trade.traded_deaths": 0.20, "trade.traded_death_pct": 30.0,
    "trade.untraded_deaths": 0.14, "trade.trade_kills_w3": 0.10, "trade.traded_deaths_w3": 0.14,
    "trade.traded_death_pct_w3": 21.0, "trade.untraded_deaths_w3": 0.20,
    "trade.slow_trade_pct": 28.0, "trade.kill_opportunities": 0.32,
    "trade.kill_conversion_pct": 44.0, "trade.death_opportunities": 0.38,
    "clutch.attempts_1v1": 0.03, "clutch.wins_1v1": 0.015, "clutch.attempts_1v2": 0.035,
    "clutch.wins_1v2": 0.009, "clutch.attempts_1v3": 0.025, "clutch.wins_1v3": 0.002,
    "clutch.attempts_1v4": 0.01, "clutch.wins_1v4": 0.0, "clutch.attempts_1v5": 0.004,
    "clutch.wins_1v5": 0.0, "clutch.win_pct": 24.0,
    "eco.equipment_lost_at_death": 3900.0,
    "rating.hltv1": 1.0, "rating.hltv2_approx": 1.0, "rating.untraded": 1.0,
    "rating.untraded_level": 1.0,
    "util.thrown_flash": 0.55, "util.thrown_he": 0.30, "util.thrown_molotov": 0.30,
    "util.thrown_smoke": 0.45, "util.thrown_decoy": 0.01, "util.thrown_per_round": 1.61,
    "util.enemies_flashed": 0.42, "util.enemy_blind_time": 1.9, "util.blind_per_flash": 1.6,
    "util.teammates_flashed": 0.08, "util.team_blind_time": 1.1, "util.self_flashed": 0.05,
    "util.flash_to_kill": 0.06, "util.empty_flash_pct": 56.0, "util.he_damage": 6.0,
    "util.he_team_damage": 0.4, "util.fire_damage": 3.2, "util.he_team_hits": 0.02,
    "util.grenade_rounds": 0.80, "util.unused_grenade_round_pct": 20.0,
    "util.unused_value_at_death": 380.0,
}  # fmt: skip


def comparison(m: dict[str, str], enough: bool) -> dict[str, Any]:
    basis = "per_round" if m["unit"] in TOTALS else "value"
    if m["signed"]:
        # Can be negative: the reference sits around zero. Points of a chance, or kills a round.
        most = 2.0 if m["unit"] == "pct" else 0.1
        reference = rand.uniform(-0.3, 0.3) * most
        spread = rand.uniform(0.7, 1.3) * most
    else:
        reference = LIKELY.get(m["id"], 0.2 if basis == "per_round" else 30.0)
        reference *= rand.uniform(0.94, 1.06)
        spread = reference * rand.uniform(0.15, 0.25)
    # Common values (10th to 90th percentile), a little skewed; the session mostly falls inside.
    p10 = reference - spread * rand.uniform(0.7, 1.0)
    p90 = reference + spread * rand.uniform(0.9, 1.4)
    session = reference + rand.uniform(-1.1, 1.1) * spread
    edge = RULER_EDGES.get(m["id"])
    if edge == "below":
        session = p10 - spread * rand.uniform(0.3, 0.8)
    elif edge == "above":
        session = p90 + spread * rand.uniform(0.3, 0.8)
    if not m["signed"]:
        # Percentages and rates stay positive.
        p10 = max(p10, reference * 0.05)
        session = max(session, 0.0)
    if m["unit"] == "pct":
        # And a percentage never passes 100: the whole comparison shrinks together, so that the
        # session keeps its place among the landmarks.
        top = max(session, p90)
        if top > 100:
            scale = 99 / top
            session, reference, p10, p90 = (v * scale for v in (session, reference, p10, p90))
    value = {
        "metric_id": m["id"],
        "version": m["version"],
        "name": m["name"],
        "unit": m["unit"],
        "better": m["better"],
        "basis": basis,
        "session": round(session, 4),
        "reference": round(reference, 4) if enough else None,
        "reference_p10": round(p10, 4) if enough else None,
        "reference_p90": round(p90, 4) if enough else None,
        "delta": round(session - reference, 4) if enough else None,
        "signed": m["signed"],
    }
    if edge == "no_spread":
        del value["reference_p10"], value["reference_p90"]  # an API that predates them
    elif edge == "no_reference":
        value |= {"reference": None, "reference_p10": None, "reference_p90": None, "delta": None}
    return value


# Rates that rest on few cases in every session: under 5 (a clutch rate over 4 clutches, an opening
# conversion over 1 opening kill) they are left out of what stands out; from 5 to 9 (trade
# conversion over 7 chances) they are ranked but say what they stand on.
FEW_CASES = {
    "clutch.win_pct": 4,
    "duel.opening_win_conversion_pct": 1,
    "trade.kill_conversion_pct": 7,
}


def with_cases(values: list[dict[str, Any]], rounds: int) -> list[dict[str, Any]]:
    """What each rate or average stands on, as the API computes it: the rounds played, or the sum
    of its count metrics (per round in a session) times the rounds. Null for totals."""
    per_round = {v["metric_id"]: v["session"] for v in values}
    of = {m["id"]: m["cases"] for m in METRICS}
    for value in values:
        metric = of[value["metric_id"]]
        if not metric:
            cases = None
        elif metric == ["rounds"]:
            cases = rounds
        else:
            cases = round(sum(per_round.get(c) or 0 for c in metric) * rounds)
        cases = FEW_CASES.get(value["metric_id"], cases)
        if cases and metric != ["rounds"] and value["unit"] == "pct":
            # A share of that many cases: 43 % of seven, never 45 %.
            whole = 100 * round(value["session"] / 100 * cases) / cases
            value |= moved_to(value, whole)
        value["cases"] = cases
    return values


HEADLINES = [
    "rating.untraded",
    "rating.untraded_level",
    "base.adr",
    "base.kast",
    "trade.untraded_deaths",
]


Shown = tuple[str, int]
"""The player shown as "you", and the key of the round they are shown in (`REPLAYS`)."""
ISOLATION = 1000.0  # `isolation.radius`, in game units
GRENADES = {
    "Smoke Grenade",
    "Flashbang",
    "High Explosive Grenade",
    "Molotov",
    "Incendiary Grenade",
}


def is_traded(
    kills: list[dict[str, Any]], death: dict[str, Any], team: set[str], rate: float
) -> bool:
    """Whether a death is traded as `trade.untraded_deaths` counts it: its killer killed by the
    victim's `team` within 5 s, both ends included. The victim's own grenade counts, but not on the
    same tick: two players who kill each other trade nothing."""
    return any(
        k["victim"] == death["attacker"]
        and k["attacker"] in team
        and 0 <= k["tick"] - death["tick"] <= 5 * rate
        and (k["attacker"] != death["victim"] or k["tick"] > death["tick"])
        for k in kills
    )


def facts(shown: Shown) -> dict[str, Any]:
    """What a round of the fixture holds for one of its players: the ticks that prove each finding,
    by rule, as `untraded.advice.rules` finds them (`None`: the finding has nothing here)."""
    you, number = shown
    found, tables = REPLAYS[number], TABLES[number]
    rate, kills = found["tickrate"], found["kills"]
    side = {p["steamid"]: p["side"] for p in found["players"]}
    mates = {sid for sid, its in side.items() if its == side[you] and sid != you}
    won = found["winner_side"] == side[you]
    dead = {k["victim"]: k for k in kills}
    death = dead.get(you)
    rows = tables["kill"].filter(tables["kill"]["round"] == found["round"]).to_dicts()
    row = next((k for k in rows if str(k["victim"]) == you), None)
    left = [m for m in mates if m not in dead or (death and dead[m]["tick"] > death["tick"])]
    traded = death is not None and is_traded(kills, death, mates | {you}, rate)
    alone = death is not None and not left
    nobody = death is not None and death["attacker"] is not None and not traded and not alone
    closest = nearest(found, death, left) if nobody else None
    far = closest is not None and closest > ISOLATION
    mine = [k for k in kills if k["attacker"] == you]
    slow = [
        k["tick"]
        for k in mine
        if any(
            d["attacker"] == k["victim"]
            and d["victim"] in mates | {you}
            and 2 * rate < k["tick"] - d["tick"] <= 5 * rate
            for d in kills
        )
    ]
    # Not those after the round's end, where its replay stops.
    blinds = [b for b in found["blinds"] if b["flasher"] == you and b["tick"] <= found["ticks"][-1]]
    flashes = [g for g in found["grenades"] if g["thrower"] == you and g["type"] == "flash"]
    enemies = {b["tick"] for b in blinds if side.get(b["victim"]) != side[you]}
    empty = [
        g["detonate_tick"]
        for g in flashes
        if g["detonate_tick"]
        and g["detonate_tick"] <= found["ticks"][-1]  # not after the replay's end
        and all(abs(t - g["detonate_tick"]) > 8 for t in enemies)
    ]
    dealt = tables["damage"].filter(tables["damage"]["round"] == found["round"]).to_dicts()
    hits = [
        d["tick"]
        for d in dealt
        if d["weapon"] == "hegrenade" and d["is_team_damage"] and str(d["attacker"]) == you
    ]
    assists = sum(k["assister"] == you for k in kills)
    helped = mine or assists
    first = kills[0] if kills else {"attacker": None, "victim": None}
    at = [death["tick"]] if death else []
    return {
        "won": won,
        "side": side[you],
        "kills": len(mine),
        "assists": assists,
        "damage": sum(
            d["damage"] for d in dealt if str(d["attacker"]) == you and not d["is_team_damage"]
        ),
        "traded": traded,
        "kast": bool(helped) or death is None or traded,
        "opening": (first["attacker"] == you) - (first["victim"] == you),
        "death": death,
        "zone": row and row["victim_place"],
        # Neither traded nor to be counted: the last alive, or a death without a killer.
        "untraded": nobody,
        "nearest": closest,
        "proofs": {
            "trade.untraded_deaths": at if nobody else [],
            "pos.recurring_death_spot": at if nobody else [],
            "trade.isolated_deaths": at if far else [],
            "duel.opening_deaths": at if death and death is kills[0] else [],
            "clutch.clutches_lost": at if alone and not won else [],
            "combat.rounds_without_impact": at if death and not helped and not traded else [],
            "trade.slow_trades": slow,
            "util.team_flashes": [b["tick"] for b in blinds if b["victim"] in mates],
            "util.self_flashes": [b["tick"] for b in blinds if b["victim"] == you],
            "util.empty_flashes": empty,
            "util.he_team_hits": hits,
            "util.unused_grenades": at
            if row and GRENADES & set(row["victim_inventory"] or [])
            else [],
        },
    }


def nearest(found: dict[str, Any], death: dict[str, Any], mates: list[str]) -> float:
    """How far the closest of these teammates is from a death."""
    ticks = found["ticks"]
    i = min(range(len(ticks)), key=lambda i: abs(ticks[i] - death["tick"]))
    at = tuple(death[f"victim_{axis}"] for axis in "xyz")
    return min(
        math.dist(at, (p["x"][i], p["y"][i], p["z"][i]))
        for p in found["players"]
        if p["steamid"] in mates and p["x"][i] is not None
    )


FACTS: dict[Shown, dict[str, Any]] = {
    (p["steamid"], key): facts((p["steamid"], key))
    for key, r in REPLAYS.items()
    for p in r["players"]
}
SAMPLE_MATCH = mock_id(1, 1)
SAMPLE_PLAN: list[Shown] = SAMPLE.get("rounds", []) if REPLAYS else []
if SAMPLE_PLAN:  # its score is that of its rounds
    wins = sum(FACTS[shown]["won"] for shown in SAMPLE_PLAN)
    next(m for m in MATCHES if m["id"] == SAMPLE_MATCH).update(
        score_a=wins,
        score_b=len(SAMPLE_PLAN) - wins,
        rounds_played=len(SAMPLE_PLAN),
        my_result="win" if 2 * wins > len(SAMPLE_PLAN) else "loss",
    )


def won_rounds(match: dict[str, Any]) -> list[bool]:
    """Whether the player's team won each round of a match: always the same ones."""
    if match["id"] == SAMPLE_MATCH and SAMPLE_PLAN:
        return [FACTS[shown]["won"] for shown in SAMPLE_PLAN]
    rand = random.Random(f"{match['id']}:won")
    mine, theirs = match["score_a"], match["score_b"]
    if match["my_team"] == "B":
        mine, theirs = theirs, mine
    # Never over before its last round, which the winner takes.
    rest = [True] * (mine - (mine > theirs)) + [False] * (theirs - (mine <= theirs))
    rand.shuffle(rest)
    return [*rest, mine > theirs]


PLANS: dict[str, list[Shown]] = {}
AGES: dict[str, float] = {}
"""How old each match is, 0 (the latest session) to 1: the player gets better, slowly."""


def plan(match: dict[str, Any]) -> list[Shown]:
    """The round of the fixture shown for each round of a match, and who "you" are in it: on the
    side they play (CT for the first twelve), won when their team won it, and as many deaths nobody
    trades as their line has, among as many deaths as a player has."""
    if match["id"] == SAMPLE_MATCH and SAMPLE_PLAN:
        return SAMPLE_PLAN
    if match["id"] not in PLANS:
        rand = random.Random(f"{match['id']}:plan")
        won = won_rounds(match)
        wanted = min(match["my_line"]["untraded_deaths"], len(won))
        deaths = set(rand.sample(range(len(won)), wanted))
        age = AGES.get(match["id"], 1.0)
        # A match without one is a good match: they die less, and are traded.
        falls = round(len(won) * (rand.uniform(0.6, 0.7) + 0.08 * age if wanted else 0.4))
        others = [i for i in range(len(won)) if i not in deaths]
        falling = deaths | set(rand.sample(others, max(0, min(len(others), falls - wanted))))
        chosen = []
        on = set(pool_of(match))
        played = {s: f for s, f in FACTS.items() if s[1] in on}
        for i, victory in enumerate(won):
            side = "CT" if i < 12 else "T"
            pool = [s for s, f in played.items() if (f["side"], f["won"]) == (side, victory)]
            told = [s for s in pool if FACTS[s]["untraded"] == (i in deaths)]
            told = [s for s in told if (FACTS[s]["death"] is not None) == (i in falling)] or told
            # Often the quietest of a few, or every match would be a triumph.
            few = 1 if wanted and rand.random() < 0.45 - 0.25 * age else 2
            quiet = lambda s: (FACTS[s]["kast"] + FACTS[s]["kills"], FACTS[s]["damage"])  # noqa: E731
            chosen.append(min((rand.choice(told or pool) for _ in range(few)), key=quiet))
        PLANS[match["id"]] = chosen
    return PLANS[match["id"]]


BREAK = 448  # the ticks between two rounds, as in the fixture
STARTS: dict[str, list[int]] = {}


def shift(match: dict[str, Any], n: int) -> int:
    """What the ticks of the fixture's round are moved by, as round n of a match: they grow with the
    rounds, as in a demo."""
    if match["id"] not in STARTS:
        starts, tick = [], 3000
        for _, number in plan(match):
            found = REPLAYS[number]
            starts.append(tick - found["start_tick"])
            tick += found["end_tick"] - found["start_tick"] + BREAK
        STARTS[match["id"]] = starts
    return STARTS[match["id"]][n - 1]


def later(found: Any, by: int) -> Any:
    """A replay, or a part of one, with all its ticks moved."""
    if isinstance(found, list):
        return [later(one, by) for one in found]
    if not isinstance(found, dict):
        return found
    out = {}
    for key, value in found.items():
        if key == "ticks":
            out[key] = [tick + by for tick in value]
        elif (key == "tick" or key.endswith("_tick")) and value is not None:
            out[key] = value + by
        else:
            out[key] = later(value, by)
    return out


def shown_in(match: dict[str, Any], n: int) -> Shown | None:
    return plan(match)[n - 1] if REPLAYS else None


def fixture_end(match: dict[str, Any], n: int) -> dict[str, Any] | None:
    """How round n of a match ended, and where its bomb was planted (`None`: it was not)."""
    if (shown := shown_in(match, n)) is None:
        return None
    return {"reason": REPLAYS[shown[1]]["reason"], "site": planted_on(shown[1])}


def planted_on(key: int) -> str | None:
    """Where the bomb of a round was planted (`None`: it was not)."""
    events = REPLAYS[key]["bomb"]["events"]
    return next((e["site"] for e in events if e["type"] == "planted"), None)


def replay_names(shown: Shown) -> dict[str, tuple[str, str]]:
    """Who the fixture's players are in a round: "you" first, their team next, then the others."""
    you, number = shown
    players = REPLAYS[number]["players"]
    side = next(p["side"] for p in players if p["steamid"] == you)
    ids = [p["steamid"] for p in players]
    ids += [str(k) for k in range(1, 11) if str(k) not in ids]  # a bot, whom the kills still name
    mates = [p["steamid"] for p in players if p["side"] == side and p["steamid"] != you]
    mates += [i for i in ids if i not in {p["steamid"] for p in players}][: 4 - len(mates)]
    order = [you, *mates, *(i for i in ids if i != you and i not in mates)]
    return {
        sid: (ME if k == 0 else str(76561190000000100 + k), NAMES[k]) for k, sid in enumerate(order)
    }


def stand_in(found: dict[str, Any], bot: str) -> None:
    """Gives the fixture's bot a place in a round where it is killed: a real demo names nobody
    there. It stands where a teammate starts, until its death."""
    kill = next((k for k in found["kills"] if k["victim"] is None), None)
    if kill is None:
        return
    killer = next(p for p in found["players"] if p["steamid"] == kill["attacker"])
    mate = next(p for p in found["players"] if p["side"] != killer["side"])
    up = [tick < kill["tick"] for tick in found["ticks"]]
    still = {key: next(v for v in mate[key] if v is not None) for key in ("x", "y", "z", "yaw")}
    found["players"].append(
        mate
        | {"steamid": bot}
        | {key: [value] * len(up) for key, value in still.items()}
        | {key: [0] * len(up) for key in ("armor", "flash", "scoped", "defusing")}
        | {"alive": [int(on) for on in up], "hp": [100 if on else 0 for on in up]}
    )
    kill["victim"] = bot
    kill.update({f"victim_{axis}": still[axis] for axis in ("x", "y", "z")})


def replay(match: dict[str, Any], n: int, shown: Shown | None = None) -> dict[str, Any] | None:
    """The replay of round n of a match, or `shown` in its place; none on a map without rounds."""
    if match["map"] not in POOLS:
        return None
    by = 0 if shown else shift(match, n)
    shown = shown or shown_in(match, n)
    if shown is None:
        return None
    found = later(json.loads(json.dumps(REPLAYS[shown[1]])), by)
    names = replay_names(shown)
    rename = lambda sid: names.get(sid, (sid, ""))[0] if sid is not None else None  # noqa: E731
    present = {p["steamid"] for p in found["players"]}
    if bot := next((sid for sid in names if sid not in present), None):
        stand_in(found, bot)
    # "You" are on the match's own team, whichever team the fixture's player is on.
    own = FACTS[shown]["side"]
    mine, theirs = ("A", "B") if match["my_team"] == "A" else ("B", "A")
    for player in found["players"]:
        player["steamid"], player["name"] = names[player["steamid"]]
        player["team"] = mine if player["side"] == own else theirs
    for kill in found["kills"]:
        for key in ("attacker", "victim", "assister"):
            kill[key] = rename(kill[key])
    for grenade in found["grenades"]:
        grenade["thrower"] = rename(grenade["thrower"])
    for blind in found["blinds"]:
        blind["victim"], blind["flasher"] = rename(blind["victim"]), rename(blind["flasher"])
    for event in found["bomb"]["events"]:
        event["player"] = rename(event["player"])
    for swing in (found.get("winprob") or {}).get("swings", []):
        swing["player"] = rename(swing["player"])
    found.update({"match_id": match["id"], "round": n})
    if n % 9 == 0:  # a round the model does not cover: the viewer draws no curve
        found["winprob"] = None
    return found


REPLAY_CACHE: dict[tuple[str, int], bytes] = {}


def replay_gz(match: dict[str, Any], n: int) -> bytes | None:
    """The replay as the API serves it: compact JSON, gzipped."""
    if (match["id"], n) not in REPLAY_CACHE:
        found = replay(match, n)
        if found is None:
            return None
        from untraded.replay import to_json_gz

        REPLAY_CACHE[(match["id"], n)] = to_json_gz(found)
    return REPLAY_CACHE[(match["id"], n)]


def evidence(
    matches: list[dict[str, Any]], rule: str, spot: tuple[str, str] | None = None
) -> list[dict[str, Any]]:
    """The moments of these matches that prove a finding. Those on a map without rounds
    have no replay to open, as an old match in the API. `spot`: the side and the zone of a
    recurring one."""
    found = []
    for match in matches if REPLAYS else []:
        for n, shown in enumerate(plan(match), 1):
            told, names = FACTS[shown], replay_names(shown)
            if spot and spot != (told["side"], told["zone"]):
                continue
            killer = told["death"] and told["death"]["attacker"]
            by = shift(match, n)
            found += [
                {
                    "match_id": match["id"],
                    "round": n,
                    "tick": tick + by,
                    "goto_tick": tick + by - 320,
                    "map": match["map"],
                    "side": told["side"],
                    "killer": names[killer][0] if killer else None,
                    **(
                        {"nearest_teammate_distance": round(told["nearest"], 1)}
                        if rule in ("trade.untraded_deaths", "trade.isolated_deaths")
                        else {}
                    ),
                    **({"zone": spot[1]} if spot else {}),
                }
                for tick in told["proofs"][rule]
            ]
    return found


def recurring(matches: list[dict[str, Any]]) -> tuple[str, str, str]:
    """The map, the side and the bomb site where the most deaths nobody traded are, in these
    matches: a zone every map has."""
    counted: dict[tuple[str, str, str], int] = {}
    for match in matches if REPLAYS else []:
        for told in (FACTS[shown] for shown in plan(match)):
            if told["untraded"] and told["zone"] in ("BombsiteA", "BombsiteB"):
                key = (match["map"], told["side"], told["zone"])
                counted[key] = counted.get(key, 0) + 1
    return max(
        counted, key=lambda key: counted[key], default=(matches[0]["map"], "CT", "BombsiteB")
    )


# Two evidence matches the API cannot serve, to see the report fall back to a plain list of rounds:
# one is missing (404), the other breaks (500). The session of 19 October points to them.
MISSING_MATCH = mock_id(1, 404)
BROKEN_MATCH = mock_id(1, 500)


def unavailable(session_n: int, priority: int, finding: dict[str, Any]) -> dict[str, Any]:
    """The same finding, resting on one match alone, which the API cannot serve."""
    target = {2: MISSING_MATCH, 3: BROKEN_MATCH}.get(priority) if session_n == 1 else None
    if target is None:
        return finding
    first = finding["evidence"][0]["match_id"]
    events = [e for e in finding["evidence"] if e["match_id"] == first]
    ends = won_rounds(next(m for m in MATCHES if m["id"] == first))
    rounds = {e["round"] for e in events}
    lost = sum(not ends[n - 1] for n in rounds)
    counts = {"events": len(events), "rounds_touched": len(rounds), "rounds_lost": lost}
    return finding | {
        "args": finding["args"] | counts,
        "evidence": [e | {"match_id": target} for e in events],
        "cost": lost + 0.25 * (len(rounds) - lost),
    }


# The findings, in the order they are listed: the rule, its metric, that metric's unit and basis,
# its actions. The three priorities first, then the rest of what fired.
PRIORITIES = [
    ("trade.untraded_deaths", "trade.untraded_deaths", "count", "per_round",
     ["adjust.trade_distance", "adjust.play_with_entry", "drill.trade_timing"]),
    ("pos.recurring_death_spot", "pos.recurring_death_spot", "table", "pattern",
     ["adjust.change_position", "adjust.change_timing", "drill.prefire"]),
    ("util.team_flashes", "util.teammates_flashed", "count", "per_round",
     ["adjust.call_your_flashes", "drill.pop_flashes"]),
]  # fmt: skip
OTHERS = [
    ("trade.isolated_deaths", "duel.isolated_death_pct", "pct", "value",
     ["adjust.trade_distance", "adjust.info_before_peek"]),
    ("duel.opening_deaths", "duel.opening_success_pct", "pct", "value",
     ["drill.prefire", "adjust.info_before_peek", "adjust.use_utility_to_peek"]),
    ("clutch.clutches_lost", "clutch.win_pct", "pct", "value",
     ["adjust.clutch_time", "drill.retake_servers"]),
    ("combat.rounds_without_impact", "base.kast", "pct", "value",
     ["adjust.trade_distance", "adjust.use_utility_before_death"]),
    ("trade.slow_trades", "trade.slow_trade_pct", "pct", "value",
     ["drill.trade_timing", "adjust.follow_entry"]),
    ("util.self_flashes", "util.self_flashed", "count", "per_round",
     ["adjust.flash_from_cover", "drill.pop_flashes"]),
    ("util.empty_flashes", "util.empty_flash_pct", "pct", "value",
     ["adjust.flash_with_purpose", "drill.lineups"]),
    ("util.he_team_hits", "util.he_team_hits", "count", "per_round",
     ["adjust.check_team_before_he"]),
    ("util.unused_grenades", "util.unused_grenade_round_pct", "pct", "value",
     ["adjust.use_utility_before_death", "drill.lineups"]),
]  # fmt: skip
MIN_EVENTS = 2


def fired(matches: list[dict[str, Any]], rule: str) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """The moments that prove a finding, and what it says of them besides."""
    if rule != "pos.recurring_death_spot":
        return evidence(matches, rule), {}
    map_, side, zone = recurring(matches)
    on = [m for m in matches if m["map"] == map_]
    return evidence(on, rule, (side, zone)), {
        "map": map_,
        "side": side,
        "zone": zone,
        "history_events": 11,
    }


# The shares whose bad cases are the moments of their finding.
SHARES = {
    "duel.isolated_death_pct",
    "trade.slow_trade_pct",
    "util.empty_flash_pct",
    "util.unused_grenade_round_pct",
}


def quoted(
    matches: list[dict[str, Any]], rounds: int, cases: dict[str, int | None]
) -> dict[str, tuple[float, float]]:
    """The figure each finding quotes and its reference, by metric: the table of the metrics says
    the same. Counted where the replays can be."""
    counts = {rule: len(evidence(matches, rule)) for rule, *_ in PRIORITIES + OTHERS}
    found = {
        metric: (counts[rule] / rounds, counts[rule] / rounds * 0.35)
        for rule, metric, _, basis, _ in PRIORITIES + OTHERS
        if basis == "per_round" and metric != "trade.untraded_deaths"
    }
    for rule, metric, unit, *_ in OTHERS:
        if unit == "pct" and metric in SHARES:
            share = 100 * counts[rule] / max(1, counts[rule], cases.get(metric) or 0)
            found[metric] = (share, share * 0.45)
    return found | {"clutch.win_pct": (0.0, 24.0)}


def chance_of(rule: str, value: dict[str, Any], events: int, rounds: int) -> float | None:
    """How likely that many events are at the reference's rate, as `untraded.advice.engine` counts
    it: a total is a Poisson count, a percentage a binomial one among the metric's cases."""
    from untraded.advice.engine import _binomial_tail, _poisson_tail

    reference = value["reference"]
    if value["unit"] != "pct":
        return round(_poisson_tail(events, reference * rounds), 4)
    bad = reference / 100 if value["better"] == "lower" else 1 - reference / 100
    return round(_binomial_tail(events, max(value["cases"], events), bad), 4) if bad > 0 else None


def findings(session: dict[str, Any], base: list[tuple[Any, ...]]) -> list[dict[str, Any]]:
    """Those of a session that its rounds prove, the most expensive first, with the figures of its
    table of metrics."""
    if not REPLAYS:
        return []
    from untraded.advice import RULES

    values = {v["metric_id"]: v for v in session["_values"]}
    better = {m["id"]: m["better"] for m in METRICS}
    rounds_played = session["rounds"]
    ends = {m["id"]: won_rounds(m) for m in session["_matches"]}
    found: list[dict[str, Any]] = []
    for rule, metric, unit, basis, actions in base:
        events, details = fired(session["_matches"], rule)
        value = values.get(metric)
        now, then = (value["session"], value["reference"]) if value else (None, None)
        if then is not None and (now >= then if better[metric] == "higher" else now <= then):
            continue  # no worse than usual: not a finding
        events = events[: FEW_CASES.get(metric)]
        if len(events) < MIN_EVENTS:
            continue
        rounds = {(e["match_id"], e["round"]) for e in events}
        lost = sum(not ends[match][n - 1] for match, n in rounds)
        chance = chance_of(rule, value, len(events), rounds_played) if value else None
        if chance is not None and chance >= RULES[rule].param("advice.max_chance"):
            continue  # no more than chance gives: not a finding either
        strong = chance is not None and chance < RULES[rule].param("advice.strong_chance")
        found.append(
            {
                "rule_id": rule,
                "rule_version": "1.0.0",
                "message_key": f"advice.{rule}",
                "args": {
                    "metric": metric, "unit": unit, "basis": basis, "session": now,
                    "reference": then, "events": len(events), "rounds_touched": len(rounds),
                    "rounds_lost": lost, "actions": actions,
                    "indicator": "trade.untraded_deaths" if rule.startswith("pos.") else metric,
                    "strong": strong, "chance": chance,
                    **details,
                },
                "evidence": events,
                "cost": lost + 0.25 * (len(rounds) - lost),
            }
        )  # fmt: skip
    return sorted(found, key=lambda f: -f["cost"])


def numbered(session_n: int, found: list[dict[str, Any]], first: int) -> list[dict[str, Any]]:
    listed = []
    for priority, told in enumerate(found, first):
        finding = unavailable(session_n, priority, told)
        id_ = mock_id(3, session_n * 100 + priority)
        listed.append({"id": id_, "priority": priority, "my_vote": VOTES.get(id_)} | finding)
    return listed


def session_findings(
    n: int, session: dict[str, Any]
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """The three priorities of a session, and the rest of what fired. The priorities are the most
    expensive findings, as in the real ones: what costs more than them is left out here."""
    if session["_kind"] == "none" or n in QUIET:
        return [], []
    top, rest = findings(session, PRIORITIES), findings(session, OTHERS)
    if top:
        rest = [f for f in rest if f["cost"] <= top[0]["cost"]]
    while len(top) < 3 and rest:
        top.append(rest.pop(0))
    top.sort(key=lambda f: -f["cost"])
    rest = [f for f in rest if f["cost"] <= top[-1]["cost"]] if top else []
    return numbered(n, top, 1), numbered(n, rest, len(top) + 1)


VOTES: dict[str, int] = {}
KINDS = ["level", "self", "self", "none", "self", "level"] + ["self"] * 17

REFERENCE_MATCHES = {"self": 14, "level": 812, "none": 2}

# Sessions that show the states of the report beyond the default (two matches, a reference with its
# 10th and 90th percentiles): n -> (matches in the session, matches in the reference, landmarks).
# 1: four matches (the context bar sums them up), a reference of 26 of the player's matches;
# 4: a reference of 6 of their matches, under `reference.min_spread_matches` (10): no landmarks;
# 5: a reference by level without landmarks (too few players at that level).
# Sizes 1, 3, 4, 6 and 8 (with the default 2) show how a session row cuts its maps to one line.
SCENARIOS: dict[int, tuple[int, int, bool]] = {
    1: (4, 26, True),
    2: (8, REFERENCE_MATCHES["self"], True),
    3: (1, REFERENCE_MATCHES["none"], True),
    4: (3, 6, False),
    5: (6, 140, False),
}

# The modes of a session's matches (repeated in turn), then those of its reference: n -> (session,
# reference). The default is Premier against Premier.
# 0: FACEIT against its level; 1: FACEIT against the player's FACEIT matches; 2: FACEIT with too few
# of them, so against every mode; 3: FACEIT with no reference; 4: a session that mixes modes; 6: a
# report computed before the modes were noted (none given); 7: scrims against scrims.
SESSION_MODES: dict[int, tuple[list[str], list[str]]] = {
    0: (["faceit"], ["faceit"]),
    1: (["faceit"], ["faceit"]),
    2: (["faceit"], ["faceit", "premier"]),
    3: (["faceit"], []),
    4: (["premier", "faceit"], ["faceit", "premier"]),
    6: (["premier"], []),
    7: (["scrim"], ["scrim"]),
}

# The key figures follow a slow improvement (the newest session first), so the progress page
# draws something readable: (newest value, oldest value, noise, newest reference, oldest one). What a
# match's line says is then counted from its rounds (`agree`), which get better too (`plan`).
HEADLINE_TREND = {
    "rating.untraded": (1.0, 1.0, 0.0, 1.02, 0.97),
    "rating.untraded_level": (1.0, 1.0, 0.0, 1.01, 0.99),
    "base.adr": (80.0, 80.0, 0.0, 80.0, 76.0),
    "base.kast": (71.0, 71.0, 0.0, 72.0, 69.0),
    "trade.untraded_deaths": (0.22, 0.32, 0.015, 0.13, 0.17),
    "duel.dry_peek_pct": (48.0, 61.0, 4.0, 42.0, 45.0),
}


def headline(value: dict[str, Any], n: int, enough: bool) -> dict[str, Any]:
    """A key figure of session `n` (0 = newest) on its trend, instead of a random draw."""
    trend = HEADLINE_TREND.get(value["metric_id"])
    if trend is None:
        return value
    new, old, noise, ref_new, ref_old = trend
    age = n / (len(KINDS) - 1)
    session = new + (old - new) * age + rand.uniform(-noise, noise)
    reference = ref_new + (ref_old - ref_new) * age
    return value | {
        "session": round(session, 4),
        "reference": round(reference, 4) if enough else None,
        "reference_p10": round(reference * 0.86, 4) if enough else None,
        "reference_p90": round(reference * 1.16, 4) if enough else None,
        "delta": round(session - reference, 4) if enough else None,
    }


# A session with a reference where no rule fires: the list says nothing stands out.
QUIET = {2}


def session_advice(n: int, session: dict[str, Any]) -> list[dict[str, Any]]:
    return session_findings(n, session)[0]


def session_others(n: int, session: dict[str, Any]) -> list[dict[str, Any]]:
    return session_findings(n, session)[1]


# What a match's line says, by metric: its total (per round in a session), or an average.
LINE_TOTALS = {
    "base.kills": "kills", "base.deaths": "deaths", "trade.untraded_deaths": "untraded_deaths",
    "base.kpr": "kills", "base.dpr": "deaths",
}  # fmt: skip
LINE_AVERAGES = {
    "base.adr": "adr", "base.kast": "kast", "rating.untraded": "untraded",
    "rating.untraded_level": "level", "rating.hltv1": "hltv1",
}  # fmt: skip


def settle(match: dict[str, Any]) -> None:
    """A match's line is what its replays show. A figure missing on purpose stays so."""
    if not REPLAYS:
        return
    told = [FACTS[shown] for shown in plan(match)]
    match["my_line"] |= {
        "kills": sum(f["kills"] for f in told),
        "deaths": sum(f["death"] is not None for f in told),
        "untraded_deaths": sum(f["untraded"] for f in told),
    } | {k: None if match["my_line"][k] is None else v for k, v in line_of(told).items()}


def line_of(told: list[dict[str, Any]]) -> dict[str, float]:
    """The averages of a line over these rounds."""
    of = len(told)
    kills, deaths = sum(f["kills"] for f in told), sum(f["death"] is not None for f in told)
    adr = sum(f["damage"] for f in told) / of
    return averages(kills, deaths, adr, 100 * sum(f["kast"] for f in told) / of, of)


def counted(told: list[dict[str, Any]]) -> dict[str, float]:
    """What these rounds say of the metrics that can be counted on them: a total is for one round."""
    of = len(told)
    if not of:
        return {}
    each = lambda one: sum(map(one, told)) / of  # noqa: E731
    kills, deaths = each(lambda f: f["kills"]), each(lambda f: f["death"] is not None)
    assists, traded = each(lambda f: f["assists"]), each(lambda f: f["traded"])
    first, fell = each(lambda f: f["opening"] > 0), each(lambda f: f["opening"] < 0)
    many = {f"base.multikills_{n}": each(lambda f, n=n: f["kills"] == n) for n in range(1, 6)}
    return many | {
        "base.kills": kills, "base.kpr": kills, "base.deaths": deaths, "base.dpr": deaths,
        "base.assists": assists, "base.apr": assists, "base.kd_diff": kills - deaths,
        "base.adr": each(lambda f: f["damage"]), "base.kast": 100 * each(lambda f: f["kast"]),
        "base.survival_pct": 100 * (1 - deaths),
        "base.rounds_with_kill_pct": 100 * each(lambda f: f["kills"] > 0),
        "trade.traded_deaths": traded,
        "trade.untraded_deaths": each(lambda f: f["untraded"]),
        "trade.traded_death_pct": 100 * traded / deaths if deaths else 0.0,
        "duel.opening_kills": first, "duel.opening_deaths": fell,
        "duel.opening_attempts": first + fell, "duel.opening_attempt_pct": 100 * (first + fell),
        "duel.opening_success_pct": 100 * first / (first + fell) if first + fell else 0.0,
    }  # fmt: skip


def share_deaths(group: list[dict[str, Any]], total: int) -> None:
    """Spreads a session's deaths without a trade over its matches."""
    for i, match in enumerate(group):
        match["my_line"]["untraded_deaths"] = total // len(group) + (i < total % len(group))


def agree(value: dict[str, Any], group: list[dict[str, Any]], rounds: int) -> dict[str, Any]:
    """A session's figure and the lines of its matches say the same: a total is counted from them,
    an average is theirs, weighted by their rounds. What the lines do not say is counted on the
    rounds when it can be; the rest is drawn, a total being then a whole number of times."""
    metric = value["metric_id"]
    told = [FACTS[shown] for m in group for shown in plan(m)] if REPLAYS else []
    if metric in LINE_TOTALS:
        session = sum(m["my_line"][LINE_TOTALS[metric]] for m in group) / rounds
    elif metric in LINE_AVERAGES:
        key = LINE_AVERAGES[metric]
        having = [m for m in group if m["my_line"][key] is not None]
        if not having:
            return value
        weight = sum(m["rounds_played"] for m in having)
        session = sum(m["my_line"][key] * m["rounds_played"] for m in having) / weight
    elif metric in (known := counted(told)):
        session = known[metric]
    elif value["unit"] == "count":
        session = round(value["session"] * rounds) / rounds
    else:
        return value
    return moved_to(value, session)


def moved_to(value: dict[str, Any], session: float) -> dict[str, Any]:
    """The same comparison with another session's figure."""
    reference = value.get("reference")
    delta = None if reference is None else round(session - reference, 4)
    return value | {"session": round(session, 4), "delta": delta}


def quote(value: dict[str, Any], figures: dict[str, tuple[float, float]]) -> dict[str, Any]:
    """The table of the metrics says what the findings quote."""
    if value["metric_id"] not in figures or value["reference"] is None:
        return value
    session, reference = figures[value["metric_id"]]
    landmarks = {
        "reference_p10": round(reference * 0.7, 4),
        "reference_p90": round(reference * 1.25, 4),
    }
    return moved_to(value | {"reference": round(reference, 4)} | landmarks, session)


def played(match: dict[str, Any]) -> dict[str, Any]:
    """A match of a session, as `GET /sessions` lists it."""
    mine, theirs = (
        (match["score_a"], match["score_b"])
        if match["my_team"] == "A"
        else (match["score_b"], match["score_a"])
    )
    return {
        "match_id": match["id"],
        "map": match["map"],
        "result": match["my_result"],
        "my_score": mine,
        "their_score": theirs,
    }


def play_together(matches: list[dict[str, Any]], n: int) -> None:
    """Puts the matches of session `n` one after the other (the newest first), under an hour apart:
    the first sessions on the last days, then one every five days, over 3 months."""
    days = (0, 1, 3)[n] if n < 3 else 5 * n - 7
    for i, match in enumerate(matches):
        start = NOW - dt.timedelta(days=days, hours=10, minutes=50 * i)
        match |= {"played_at": iso(start), "ended_at": iso(start + dt.timedelta(minutes=38))}


def build_sessions() -> list[dict[str, Any]]:
    ready = [m for m in MATCHES if m["status"] == "ready"]
    found = []
    start = 0
    for n in range(len(KINDS)):
        size, ref_matches, landmarks = SCENARIOS.get(n, (2, REFERENCE_MATCHES[KINDS[n]], True))
        group = ready[start : start + size]
        start += size
        if not group:
            break
        # With the matches that failed between them.
        play_together(MATCHES[MATCHES.index(group[0]) : MATCHES.index(group[-1]) + 1], n)
        modes, reference_modes = SESSION_MODES.get(n, (["premier"], ["premier"]))
        for i, match in enumerate(group):
            match["mode"] = modes[i % len(modes)]
            AGES[match["id"]] = n / (len(KINDS) - 1)
        enough = KINDS[n] != "none"
        rounds = sum(m["rounds_played"] for m in group)
        values = [headline(comparison(m, enough), n, enough) for m in METRICS]
        if n > 0:  # those of the latest session are set with its matches
            rate = next(v["session"] for v in values if v["metric_id"] == "trade.untraded_deaths")
            share_deaths(group, round(rate * rounds))
        for match in group:
            settle(match)
        values = with_cases([agree(v, group, rounds) for v in values], rounds)
        figures = quoted(group, rounds, {v["metric_id"]: v["cases"] for v in values})
        values = [quote(v, figures) for v in values]
        if not landmarks:
            for value in values:
                value |= {"reference_p10": None, "reference_p90": None}
        wins = sum(m["my_result"] == "win" for m in group)
        found.append(
            {
                "id": mock_id(2, n),
                "started_at": group[-1]["played_at"],
                "ended_at": group[0]["ended_at"],
                "matches": len(group),
                "rounds": rounds,
                "wins": wins,
                "losses": len(group) - wins,
                "ties": 0,
                "enough": enough,
                "modes": modes,
                "headlines": [v for h in HEADLINES for v in values if v["metric_id"] == h],
                "_values": values,
                "_matches": group,
                "_kind": KINDS[n],
                "_reference_matches": ref_matches,
                "_reference_modes": reference_modes,
            }
        )
    return found


SESSIONS = build_sessions()
for match in MATCHES:
    if match["status"] == "ready":
        settle(match)
PUBLIC = {"_values", "_matches", "_kind", "_reference_matches", "_reference_modes"}


def summary(session: dict[str, Any]) -> dict[str, Any]:
    """A session as `GET /sessions` lists it: its matches in the order played, and its first
    priority (null when no rule fired)."""
    n = SESSIONS.index(session)
    first = next(iter(session_advice(n, session)), None)
    top = (
        {
            "rule_id": first["rule_id"],
            "message_key": first["message_key"],
            "args": first["args"],
            "cost": first["cost"],
            "rounds_touched": first["args"]["rounds_touched"],
            "rounds_lost": first["args"]["rounds_lost"],
        }
        if first
        else None
    )
    return {k: v for k, v in session.items() if k not in PUBLIC} | {
        "maps": [played(m) for m in reversed(session["_matches"])],
        "top_priority": top,
    }


def report(n: int) -> dict[str, Any]:
    session = SESSIONS[n]
    kind = session["_kind"]
    faceit = session["_reference_modes"] == ["faceit"]
    previous = SESSIONS[n + 1] if n + 1 < len(SESSIONS) else None
    history = list(reversed(SESSIONS[n : n + 5]))
    follow = []
    if previous is not None:
        for indicator, name, unit, basis, better in [
            ("trade.untraded_deaths", "Untraded deaths (5 s)", "count", "per_round", "lower"),
            ("duel.dry_peek_pct", "Peeks without the flash", "pct", "value", "lower"),
        ]:
            # The sessions' own figures: the trend, the key figures and the metrics table agree.
            found = [next(v for v in s["_values"] if v["metric_id"] == indicator) for s in history]
            values = [v["session"] for v in found]
            follow.append(
                {
                    "rule_id": "trade.untraded_deaths" if indicator.startswith("trade") else "util.wasted_utility",
                    "indicator": indicator, "name": name, "unit": unit, "basis": basis, "better": better,
                    "then": values[-2] if len(values) > 1 else None, "now": values[-1],
                    "reference": found[-1]["reference"],
                    "history": [{"session_id": s["id"], "started_at": s["started_at"], "value": v} for s, v in zip(history, values, strict=True)],
                }
            )  # fmt: skip
    return summary(session) | {
        "reference": {
            "kind": kind,
            "modes": session["_reference_modes"],
            "level_low": (1750 if faceit else 15000) if kind == "level" else None,
            "level_high": (2500 if faceit else 22500) if kind == "level" else None,
            "since": "2026-09-20",
            "until": "2026-10-19",
            "matches": session["_reference_matches"],
            "rounds": session["_reference_matches"] * 22,
            "enough": kind != "none",
            "min_matches": 5,
            "min_rounds": 100,
        },
        "match_list": session["_matches"],
        "metrics": session["_values"],
        "advice": session_advice(n, session),
        "other_findings": session_others(n, session),
        "follow_up": follow,
        "top_habit": top_habit(),
    }


def player_rating(match_id: str, steam_id: str) -> dict[str, Any] | None:
    """`GET /matches/{id}/players/{steam_id}/rating`, as in `apps/api` (rating 2.0): the parts add
    up to the match rating, and the level sits closer to 1.00."""
    match = next((m for m in MATCHES if m["id"] == match_id), None)
    if match is None or match["status"] != "ready":
        return None
    rand = random.Random(match_id + steam_id)  # the same rating at every request
    # What the table of the players says, for each of them.
    lines = {p["steam_id"]: p["line"] for p in match_detail(match)["players"]}
    line_ = lines.get(steam_id)
    value = line_["untraded"] if line_ else round(rand.uniform(0.7, 1.4), 2)
    if value is None:
        return {"value": None, "margin": None, "rounds": None, "parts": [], "level": None}
    parts = {
        "shooting": round(rand.uniform(0.6, 1.3), 2),
        "utility": round(rand.uniform(0.0, 0.12), 2),
        "trade": round(rand.uniform(0.0, 0.06), 2),
        "objective": round(rand.uniform(-0.04, 0.08), 2),
        "taken": -round(rand.uniform(0.7, 1.2), 2),
        "team": -round(rand.uniform(0.0, 0.02), 2),
        "baseline": 1.0,
    }
    parts["balance"] = round(value - sum(parts.values()), 2)
    return {
        "value": value,
        "margin": round(rand.uniform(0.3, 0.5), 2),
        "rounds": match["rounds_played"],
        "parts": [{"part": k, "points": v} for k, v in parts.items()],
        "level": line_["level"] if line_ else round(1 + (value - 1) * 0.4, 2),
    }


def player_metrics(match_id: str, steam_id: str) -> dict[str, Any]:
    rand = random.Random(match_id + steam_id)  # the same figures at every request
    match = next((m for m in MATCHES if m["id"] == match_id and m["status"] == "ready"), None)
    players = match_detail(match)["players"] if match else []
    line_ = next((p["line"] for p in players if p["steam_id"] == steam_id), None) or {}
    told = [FACTS[s] for s in plan(match)] if match and steam_id == ME and REPLAYS else []
    # What the player's line says of the match, its metrics say too.
    known = {
        "base.kills": "kills", "base.deaths": "deaths", "base.adr": "adr", "base.kast": "kast",
        "trade.untraded_deaths": "untraded_deaths", "rating.untraded": "untraded",
        "rating.untraded_level": "level",
    }  # fmt: skip
    of = (match and match["rounds_played"]) or 22
    scopes = {"match": of, "ct": min(12, of), "t": max(0, of - 12)}
    seen = {"match": told, "ct": told[:12], "t": told[12:]}
    values = []
    for m in METRICS:
        usual = LIKELY.get(m["id"], 0.0) * rand.uniform(0.8, 1.2)
        for scope, rounds in scopes.items():
            total = m["unit"] in TOTALS
            value = usual * rand.uniform(0.9, 1.1) * (rounds if total else 1)
            if m["id"] in (found := counted(seen[scope])):
                value = found[m["id"]] * (rounds if total else 1)
            elif seen[scope] and known.get(m["id"]) in (averages_ := line_of(seen[scope])):
                value = averages_[known[m["id"]]]
            elif (said := line_.get(known.get(m["id"], ""))) is not None:
                share = rounds / of if total else 1.06 if scope == "ct" else 0.94
                value = said * (share if scope != "match" or total else 1)
            if m["unit"] == "count":
                value = round(value)
            elif m["unit"] == "pct":
                value = min(100.0, value)
            if scope == "match" and line_.get(known.get(m["id"], "")) is not None:
                value = line_[known[m["id"]]]
            values.append({"metric_id": m["id"], "version": m["version"], "name": m["name"], "unit": m["unit"], "better": m["better"], "scope": scope, "value": round(value, 3)})  # fmt: skip
    return {"match_id": match_id, "steam_id": steam_id, "metrics": values}


# Uploads, as in `apps/api` (`uploads.py`). `/mock/uploads/<refusal>` sets why a new demo would be
# refused before it is sent (`off`, `disk_full`, `consent`, `quota`, `busy`, or `none`), and
# `/mock/uploads/left/<n>` how many may still be sent today. A demo is processed for 20 s, three at
# once at most (`busy`), then its file name decides what became of it: `notademo`, `corrupt`,
# `compet` (Competitive), `notme` (the player is not in it) or `broken` (parsing failed); any
# other name becomes a match. One named `badmagic` is refused while it is sent (`not_a_demo`).
#
# A team's uploads (`POST /uploads?team=<slug>`, `GET /teams/<slug>/uploads`, E4 contract in the
# QG): Northwind has three, by its coach and its players. `/mock/team-uploads/<refusal>` sets why
# a team's new demo would be refused (`not_enough_roster`, `roster_not_agreed`, `quota`, `busy`,
# `consent`, or `none`); a viewer is refused (`forbidden`) whatever it says. A team demo named
# `short` is refused after its analysis (`not_enough_roster`: fewer than 3 of the roster on one
# side), one named `unagreed` too (`roster_not_agreed`: fewer than 3 of those agreed).
UPLOAD_MAX = 400_000_000
UPLOAD_SUFFIXES = (".dem.bz2", ".dem.gz", ".dem.zst", ".dem")
UPLOAD_STATUS = {"off": 503, "disk_full": 507, "consent": 409, "quota": 429, "busy": 429}
UPLOAD_OUTCOMES = {
    "notademo": "not_a_demo",
    "corrupt": "corrupt",
    "compet": "unsupported_mode",
    "notme": "not_a_player",
    "broken": "parse_failed",
}
UPLOAD_STATE: dict[str, Any] = {"refusal": None, "team_refusal": None, "left": 20}
TEAM_UPLOAD_STATUS = {
    "not_enough_roster": 409,
    "roster_not_agreed": 409,
    "quota": 429,
    "busy": 429,
    "consent": 409,
}
PROCESSING = dt.timedelta(seconds=20)


def upload(n: int, outcome: str, mode: str, days: int) -> dict[str, Any]:
    match = MATCHES[1 + n]
    return {
        "upload_id": mock_id(5, n),
        "match_id": match["id"],
        "received_at": iso(NOW - dt.timedelta(days=days)),
        "mode": mode,
        "map": match["map"],
        "played_at": match["played_at"],
        "_outcome": outcome,
        "_ready_at": NOW - dt.timedelta(days=days),
    }


UPLOADS = [
    upload(0, "ready", "faceit", 1),
    upload(1, "not_a_player", "faceit", 2),
    upload(2, "unsupported_mode", "faceit", 3),
    upload(3, "parse_failed", "scrim", 4),
]


TEAM_UPLOADS: dict[str, list[dict[str, Any]]] = {
    "northwind": [
        upload(6, "ready", "scrim", 1) | {"sent_by": "Kestrel"},
        upload(7, "not_enough_roster", "scrim", 2) | {"sent_by": "Brindle"},
        upload(8, "ready", "esea", 5) | {"sent_by": None},  # a sender since erased
    ],
}


def upload_refusal(items: list[dict[str, Any]]) -> str | None:
    """Why a demo would be refused now: what was set, the day's limit, three under way."""
    if UPLOAD_STATE["refusal"]:
        return str(UPLOAD_STATE["refusal"])
    if UPLOAD_STATE["left"] <= 0:
        return "quota"
    under_way = sum(upload_line(u)["state"] in ("fetching", "processing") for u in items)
    return "busy" if under_way >= 3 else None


def team_upload_refusal(team: dict[str, Any]) -> str | None:
    """Why the signed-in member may not send a demo for the team now (`GET` and `POST`)."""
    if UPLOAD_STATE["refusal"] in ("off", "disk_full"):
        return str(UPLOAD_STATE["refusal"])
    if not can(team, "matches.upload"):
        return "forbidden"
    refusal = UPLOAD_STATE["team_refusal"]
    roster = [m["agreed"] for m in team["_members"] if m["roster"]]
    if not refusal and len(roster) >= 3 and sum(roster) < 3:
        refusal = "roster_not_agreed"
    return str(refusal) if refusal else upload_refusal(TEAM_UPLOADS.get(team["slug"], []))


def team_uploads_get(handler: Handler, path: str) -> bool:
    """`GET /teams/<slug>/uploads`; `False` for any other path."""
    found = re.fullmatch(r"/teams/([^/]+)/uploads", path)
    if found is None:
        return False
    if not handler.signed_in():
        handler.reply(401, {"detail": "not signed in"})
        return True
    team = TEAMS.get(urllib.parse.unquote(found[1]).lower())
    if team is None or mine(team) is None:
        refused(handler, 404, "team_not_found")
        return True
    if agreement(handler, "GET", path, {}):
        return True
    if not can(team, "matches.read"):
        refused(handler, 403, "forbidden")
        return True
    handler.reply(
        200,
        {
            "items": [upload_line(u) for u in TEAM_UPLOADS.get(team["slug"], [])],
            "refusal": team_upload_refusal(team),
            "left": UPLOAD_STATE["left"] if can(team, "matches.upload") else None,
            "faceit_checked": False,
            "max_bytes": UPLOAD_MAX,
        },
    )
    return True


def upload_line(item: dict[str, Any]) -> dict[str, Any]:
    line = {"sent_by": None} | {k: v for k, v in item.items() if not k.startswith("_")}
    outcome = item["_outcome"]
    now = dt.datetime.now(dt.UTC)
    if "_fetched_at" in item and now < item["_fetched_at"]:
        return line | {"state": "fetching", "reason": None, "map": None}
    if now < item["_ready_at"]:
        return line | {"state": "processing", "reason": None, "map": None}
    if outcome == "ready":
        return line | {"state": "ready", "reason": None}
    state = "failed" if outcome in ("parse_failed", "expired", "download_failed") else "refused"
    return line | {"state": state, "reason": outcome}


def receive_upload(handler: Handler, query: str) -> None:
    """`POST /uploads`: the checks before the body, then the body read and dropped."""
    args = dict(re.findall(r"([a-z_]+)=([^&]*)", query))
    name = urllib.parse.unquote(args.get("name", ""))
    size = int(handler.headers.get("content-length") or 0)
    refusal = upload_refusal(UPLOADS)
    if refusal == "off":
        return handler.reply(503, {"detail": "uploads are off here"})
    if args.get("mode") not in ("faceit", "esea", "scrim"):
        return handler.reply(422, {"detail": {"field": "mode"}})
    try:
        played = dt.datetime.fromisoformat(urllib.parse.unquote(args.get("played_at", "")))
    except ValueError:
        played = None
    if played is None or played.tzinfo is None:
        return handler.reply(422, {"detail": {"field": "played_at"}})
    team = None
    if "team" in args:
        team = TEAMS.get(urllib.parse.unquote(args["team"]).lower())
        if team is None or mine(team) is None:
            return handler.reply(404, {"detail": {"reason": "team_not_found"}})
        if must_agree(team) and not handler.demo():
            return handler.reply(403, {"detail": {"reason": "team_consent_required"}})
        refusal = team_upload_refusal(team)
        if refusal == "forbidden":
            return handler.reply(403, {"detail": {"reason": "forbidden"}})
        if refusal in TEAM_UPLOAD_STATUS:
            return handler.reply(TEAM_UPLOAD_STATUS[refusal], {"detail": {"reason": refusal}})
    if refusal:
        return handler.reply(UPLOAD_STATUS[refusal], {"detail": {"reason": refusal}})
    if not name.lower().endswith(UPLOAD_SUFFIXES):
        return handler.reply(422, {"detail": {"reason": "not_a_demo"}})
    if size > UPLOAD_MAX:
        return handler.reply(413, {"detail": {"reason": "too_large"}})
    left = size
    while left > 0:
        chunk = handler.rfile.read(min(left, 1 << 20))
        if not chunk:
            break
        left -= len(chunk)
    if "badmagic" in name.lower():
        return handler.reply(422, {"detail": {"reason": "not_a_demo"}})
    UPLOAD_STATE["left"] -= 1
    team_only = {"short": "not_enough_roster", "unagreed": "roster_not_agreed"}
    outcomes = UPLOAD_OUTCOMES | (team_only if team else {})
    outcome = next((o for key, o in outcomes.items() if key in name.lower()), "ready")
    if team and outcome == "not_a_player":
        outcome = "not_enough_roster"  # a team's demo needs its roster, not its sender
    n = len(UPLOADS) + sum(len(items) for items in TEAM_UPLOADS.values())
    match = sent_match(n)
    item = {
        "upload_id": mock_id(5, 100 + n),  # clear of the seeded ones
        "match_id": match["id"],
        "received_at": iso(dt.datetime.now(dt.UTC)),
        "mode": args["mode"],
        "map": match["map"],
        "played_at": played.astimezone(dt.UTC).isoformat().replace("+00:00", "Z"),
        "_outcome": outcome,
        "_ready_at": dt.datetime.now(dt.UTC) + PROCESSING,
    }
    if team is not None:
        TEAM_UPLOADS.setdefault(team["slug"], []).insert(0, item | {"sent_by": "you"})
        return handler.reply(202, {"upload_id": item["upload_id"]})
    UPLOADS.insert(0, item)
    LIBRARY["sent"].insert(0, item)
    return handler.reply(202, {"upload_id": item["upload_id"]})


# The FACEIT import. `/mock/faceit/<state>` goes back to a fresh start in that state:
# - the extension: `linked` (the default), `unlinked`, `noinstall` (unlinked, no install links),
#   `firefox` (unlinked, the install link for Firefox alone), `firefox_linked` (the same, linked and
#   used), `firefox_unused` (the same, linked by a code that no extension ever used),
#   `disabled` (the instance takes no links), `cut` (the same, with an extension still linked),
#   `other` (linked, but this browser's extension to another account: the mark is not its own
#   until it is linked again), `missing` (an API without these routes: 404);
# - FACEIT: `nokey`, `not_found`, `unavailable`, `empty` (nothing left), `many` (64 matches), `slow`
#   (6 s), `hang` (past the site's wait), `broken` (500);
# - a refusal of the links: `consent`, `quota`, `busy`, `disk_full`;
# - linking: `refuse_off`, `refuse_consent`, `refuse_error` (500).
# `POST /faceit/links` takes the last token given; a link whose address holds `expired` or `broken`
# is downloaded then fails, another one joins the uploads.
FACEIT_STATES: dict[str, dict[str, Any]] = {
    "linked": {},
    "unlinked": {"linked": False},
    "noinstall": {"linked": False, "install": ()},
    "firefox": {"linked": False, "install": ("firefox",)},
    "firefox_linked": {"install": ("firefox",)},
    "firefox_unused": {"install": ("firefox",), "used": False},
    "disabled": {"linked": False, "enabled": False},
    "cut": {"enabled": False},
    "other": {"other": True},
    "missing": {"missing": True},
    "nokey": {"faceit": "off"},
    "not_found": {"faceit": "not_found"},
    "unavailable": {"faceit": "unavailable"},
    "empty": {"count": 0},
    "many": {"count": 64, "hours": 10},
    "slow": {"wait": 6},
    "hang": {"wait": 20},
    "broken": {"broken": True},
    "consent": {"refusal": "consent", "token": (409, "consent")},
    "quota": {"refusal": "quota"},
    "busy": {"refusal": "busy"},
    "disk_full": {"refusal": "disk_full"},
    "refuse_off": {"linked": False, "token": (503, "off")},
    "refuse_consent": {"linked": False, "token": (409, "consent")},
    "refuse_error": {"linked": False, "token": (500, None)},
}
FACEIT: dict[str, Any] = {}
FACEIT_ROUTES = re.compile(r"/extension|/extension/token|/faceit/(matches|links(/[0-9a-f-]+)?)")
FACEIT_LINK = re.compile(
    r"https://(?:[a-z0-9-]+\.)+(?:faceit-cdn\.net|backblazeb2\.com)/[^?]*"
    r"(1-[0-9a-f-]{36})[^?/]*\.dem\.(?:zst|gz)(?:\?.*)?"
)


MOCK_TOKEN = "utx_mock_token_of_the_linked_state"
"""The extension's in the states that start linked: a real one may be given it by hand."""


def link_mark(token: str) -> str:
    """As the database computes it (migration 0040)."""
    text = "untraded-link:" + hashlib.sha256(token.encode()).hexdigest()
    return hashlib.sha256(text.encode()).hexdigest()[:16]


def set_faceit(name: str) -> bool:
    if name not in FACEIT_STATES:
        return False
    state = FACEIT_STATES[name]
    items = []
    for n in range(state.get("count", 8)):
        faceit_id = f"1-{mock_id(6, n + 1)}"
        items.append(
            {
                "faceit_id": faceit_id,
                "url": f"https://www.faceit.com/en/cs2/room/{faceit_id}",
                "finished_at": iso(NOW - dt.timedelta(hours=3 + state.get("hours", 19) * n)),
                "map": None,
                # A best-of-three, its first map here already.
                "maps_left": [2, 3] if n == 6 else None,
            }
        )
    linked = state.get("linked", True)
    FACEIT.clear()
    FACEIT.update(state)
    FACEIT.update(
        items=items,
        linked_at=iso(NOW - dt.timedelta(days=3)) if linked else None,
        last_used_at=(
            iso(NOW - dt.timedelta(hours=20)) if linked and state.get("used", True) else None
        ),
        bearer=MOCK_TOKEN if linked and not state.get("other") else None,
    )
    return True


set_faceit("linked")


def faceit_request(handler: Handler, method: str, path: str, body: dict[str, Any]) -> bool:
    """The extension's and FACEIT's routes; `False` for any other path."""
    if FACEIT.get("missing") or not FACEIT_ROUTES.fullmatch(path):
        return False
    session = handler.signed_in()
    given = (handler.headers.get("authorization") or "").removeprefix("Bearer ")
    token = given.startswith("utx_") and given == FACEIT["bearer"]
    allowed = session if path.startswith("/extension") else token or session
    if method == "POST" and path == "/faceit/links":
        allowed = token
    if not allowed:
        handler.reply(401, {"detail": "not signed in"})
        return True
    now = iso(dt.datetime.now(dt.UTC).replace(microsecond=0))
    if token:
        FACEIT["last_used_at"] = now
    enabled = FACEIT.get("enabled", True)
    if (method, path) == ("GET", "/extension"):
        shops = {
            "firefox": "https://addons.mozilla.org/",
            "chrome": "https://chromewebstore.google.com/",
        }
        listed = FACEIT.get("install", tuple(shops))
        install = {name: url if name in listed else None for name, url in shops.items()}
        state = {k: FACEIT[k] for k in ("linked_at", "last_used_at")}
        held = FACEIT["bearer"] or "utx_of_this_account_in_another_browser"
        state["link_mark"] = link_mark(held) if FACEIT["linked_at"] else None
        handler.reply(200, {"enabled": enabled, "install": install} | state)
    elif (method, path) == ("POST", "/extension/token"):
        status, reason = FACEIT.get("token", (201, None) if enabled else (503, "off"))
        if status != 201:
            handler.reply(status, {"detail": {"reason": reason}})
        else:
            FACEIT.update(bearer=f"utx_{uuid.uuid4().hex}", linked_at=now, last_used_at=None)
            handler.reply(201, {"token": FACEIT["bearer"]})
    elif (method, path) == ("DELETE", "/extension/token"):
        FACEIT.update(bearer=None, linked_at=None, last_used_at=None)
        handler.reply(204)
    elif (method, path) == ("GET", "/faceit/matches"):
        time.sleep(FACEIT.get("wait", 0))
        refusal = FACEIT.get("refusal") if enabled else "off"
        # As the API: FACEIT is asked only for a player who agreed and linked the extension.
        asked = enabled and FACEIT["linked_at"] and refusal != "consent" and not handler.demo()
        faceit = FACEIT.get("faceit", "ok") if asked else "off"
        if FACEIT.get("broken"):
            handler.reply(500, {"detail": "internal error"})
        else:
            items = FACEIT["items"] if faceit == "ok" else []
            handler.reply(200, {"faceit": faceit, "refusal": refusal, "items": items})
    elif (method, path) == ("POST", "/faceit/links"):
        receive_link(handler, str(body.get("url", "")), enabled)
    elif method == "GET" and path.startswith("/faceit/links/"):
        found = next((u for u in UPLOADS if u["upload_id"] == path.rsplit("/", 1)[1]), None)
        if found is None:
            handler.reply(404, {"detail": {"reason": "not_found"}})
        else:
            line = upload_line(found)
            match_id = line["match_id"] if line["state"] == "ready" else None
            handler.reply(
                200, {"state": line["state"], "reason": line["reason"], "match_id": match_id}
            )
    else:
        handler.reply(405, {"detail": "method not allowed"})
    return True


def receive_link(handler: Handler, url: str, enabled: bool) -> None:
    """`POST /faceit/links`: the checks of the API, then an upload that is first downloaded."""
    refusal = FACEIT.get("refusal") if enabled else "off"
    if refusal:
        return handler.reply(UPLOAD_STATUS[refusal], {"detail": {"reason": refusal}})
    found = FACEIT_LINK.fullmatch(url)
    if found is None:
        return handler.reply(422, {"detail": {"reason": "bad_link"}})
    if any(u.get("_faceit_id") == found[1] for u in UPLOADS):
        return handler.reply(409, {"detail": {"reason": "already"}})
    FACEIT["items"] = [i for i in FACEIT["items"] if i["faceit_id"] != found[1]]
    outcomes = {"expired": "expired", "broken": "download_failed"}
    now = dt.datetime.now(dt.UTC)
    n = len(UPLOADS)
    match = sent_match(n)
    item = {
        "upload_id": mock_id(5, 200 + n),
        "match_id": match["id"],
        "received_at": iso(now.replace(microsecond=0)),
        "mode": "faceit",
        "map": match["map"],
        "played_at": match["played_at"],
        "_faceit_id": found[1],
        "_outcome": next((o for key, o in outcomes.items() if key in url), "ready"),
        "_fetched_at": now + PROCESSING / 2,
        "_ready_at": now + PROCESSING,
    }
    UPLOADS.insert(0, item)
    LIBRARY["sent"].insert(0, item)
    return handler.reply(202, {"upload_id": item["upload_id"]})


# What the signed-in player has so far (`/mock/library/<state>`), for `/matches`, `/sessions` and
# `/uploads`; the public demo always has everything. The FACEIT matches are the newest ready ones of
# `MATCHES`, renamed: their pages open as usual.
LIBRARIES: dict[str, dict[str, int]] = {
    # ready FACEIT matches; matches being analysed; demos the server still downloads; failed ones
    "none": {},
    "fetching": {"fetching": 1},
    "importing": {"parsing": 3, "fetching": 1},
    "failed": {"failed": 2},
    "few": {"ready": 3},  # a first session, with no reference yet
    "leveling": {"ready": 1},  # the same, which FACEIT is confirming: its level may come
    "fewimporting": {"ready": 3, "parsing": 1},
    "enough": {"ready": 6},  # enough for the next session, not for the latest
}
LIBRARY: dict[str, Any] = {"state": "all", "sent": []}
"""`sent`: the uploads received since the state was set, newest first; in `all`, they are among
`UPLOADS` like the others."""
FIRST_SESSION = mock_id(2, 900)


def library_matches() -> list[dict[str, Any]]:
    if LIBRARY["state"] == "all":
        return MATCHES
    has = LIBRARIES[LIBRARY["state"]]
    ready = [m | {"mode": "faceit"} for m in MATCHES if m["status"] == "ready"]
    # A demo being analysed is among the uploads only, as in the API: it joins the matches once read.
    sent = {u["match_id"] for u in LIBRARY["sent"] if upload_line(u)["state"] == "ready"}
    had = has.get("ready", 0)
    return [m for n, m in enumerate(ready) if n < had or m["id"] in sent]


def sent_match(n: int) -> dict[str, Any]:
    """The match a demo sent now becomes, the `n`th upload: in a library, one it does not have."""
    if LIBRARY["state"] == "all":
        return MATCHES[1 + n % 10]
    ready = [m for m in MATCHES if m["status"] == "ready"]
    first = LIBRARIES[LIBRARY["state"]].get("ready", 0)
    return ready[(first + len(LIBRARY["sent"])) % len(ready)]


def library_uploads() -> list[dict[str, Any]]:
    if LIBRARY["state"] == "all":
        return UPLOADS
    has = LIBRARIES[LIBRARY["state"]]
    now = dt.datetime.now(dt.UTC)
    later = now + dt.timedelta(hours=1)
    fetching, parsing = has.get("fetching", 0), has.get("parsing", 0)
    states = [{"_fetched_at": later, "_ready_at": later}] * fetching
    states += [{"_ready_at": later}] * parsing
    return (
        LIBRARY["sent"]
        + [
            upload(4 + n, "ready", "faceit", 0) | state | {"match_id": mock_id(1, 950 + n)}
            for n, state in enumerate(states)
        ]
        + [upload(7 + n, "parse_failed", "faceit", 1) for n in range(has.get("failed", 0))]
    )


def first_session() -> dict[str, Any] | None:
    """The one session of a player who has just started: no reference, no priority."""
    ready = [m for m in library_matches() if m["status"] == "ready"]
    if not ready:
        return None
    latest, before = ready[0], ready[1:4]
    base = next(n for n, kind in enumerate(KINDS) if kind == "none")
    found = report(base)
    return found | {
        "id": FIRST_SESSION,
        "started_at": latest["played_at"],
        "ended_at": latest["ended_at"],
        "matches": 1,
        "rounds": latest["rounds_played"],
        "wins": int(latest["my_result"] == "win"),
        "losses": int(latest["my_result"] == "loss"),
        "maps": [played(latest)],
        "match_list": [latest],
        "follow_up": [],
        "top_habit": None,
        "reference": found["reference"]
        | {
            "matches": len(before),
            "rounds": sum(m["rounds_played"] for m in before),
            "level_pending": LIBRARY["state"] == "leveling",
        },
    }


def library_sessions() -> list[dict[str, Any]]:
    if LIBRARY["state"] == "all":
        return [summary(s) for s in SESSIONS]
    first = first_session()
    return [first] if first else []


# Onboarding and admin, as in `apps/api` (`onboarding.py`, `admin.py`).
CONSENT_VERSION = "3"
AUTH_CODE = re.compile(r"(?<![A-Z0-9-])[A-Z0-9]{4}-[A-Z0-9]{5}-[A-Z0-9]{4}(?![A-Z0-9-])")
SHARE_CODE = re.compile(r"CSGO(?:-[A-Za-z0-9]{5}){5}(?![A-Za-z0-9-])")


def find_code(pattern: re.Pattern[str], text: str) -> str | None:
    found = pattern.search(re.sub(r"\s+", "", text))
    return found.group(0) if found else None


def place_codes(auth_text: str, share_text: str) -> tuple[str | None, str | None]:
    """As the API does (`onboarding.place_codes`): two codes pasted the other way round are put
    back in place."""
    auth = find_code(AUTH_CODE, auth_text.upper())
    share = find_code(SHARE_CODE, share_text)
    if auth is None and share is None:
        swapped_auth = find_code(AUTH_CODE, share_text.upper())
        swapped_share = find_code(SHARE_CODE, auth_text)
        if swapped_auth and swapped_share:
            return swapped_auth, swapped_share
    return auth, share


def consent(
    analysis: bool = True, corpus: bool = False, version: str = CONSENT_VERSION
) -> dict[str, Any]:
    return {
        "text_version": version,
        "analysis": analysis,
        "research_corpus": analysis and corpus,
        "recorded_at": iso(NOW - dt.timedelta(days=6)),
    }


def source(enabled: bool = True, error: str | None = None) -> dict[str, Any]:
    last = iso(NOW - dt.timedelta(minutes=40))
    return {"enabled": enabled, "last_success_at": last, "last_error": error}


STATES: dict[str, dict[str, Any]] = {
    "joined": {"consent": None, "source": None},
    "newcomer": {"consent": None, "source": None, "admin": False},
    "consented": {"consent": consent(), "source": None},
    "followed": {"consent": consent(corpus=True), "source": source()},
    "error": {"consent": consent(), "source": source(error="403")},
    "unreadable": {"consent": consent(), "source": source(error="unreadable")},
    "withdrawn": {"consent": consent(analysis=False), "source": source(enabled=False)},
    "outdated": {"consent": consent(corpus=True, version="2"), "source": source()},
    "nokey": {"consent": consent(), "source": None, "can_add_source": False},
    "player": {"consent": consent(corpus=True), "source": source(), "admin": False},
}
ME_STATE: dict[str, Any] = {}


def set_state(name: str) -> bool:
    if name not in STATES:
        return False
    ME_STATE.clear()
    ME_STATE.update({"admin": True, "can_add_source": True} | STATES[name])
    return True


set_state("followed")


def me() -> dict[str, Any]:
    return {
        "id": mock_id(9, 1),
        "steam_id": ME,
        "display_name": "you",
        "consent_version": CONSENT_VERSION,
        **ME_STATE,
    }


def player(
    n: int,
    name: str,
    state: str,
    *,
    error: str | None = None,
    matches: int = 0,
    corpus: bool = False,
) -> dict[str, Any]:
    joined = state != "invited"
    consented = state in ("consented", "followed", "paused", "withdrawn")
    sourced = state in ("followed", "paused", "withdrawn")
    return {
        "steam_id": str(76561190000000100 + n),
        "display_name": name,
        "state": state,
        "invited_at": iso(NOW - dt.timedelta(days=12 - n)),
        "joined_at": iso(NOW - dt.timedelta(days=10 - n)) if joined else None,
        "last_seen_at": iso(NOW - dt.timedelta(hours=3 * n + 1)) if joined else None,
        "consent": consent(analysis=state != "withdrawn", corpus=corpus) if consented else None,
        "source": {
            "id": mock_id(8, n),
            "enabled": state == "followed",
            "last_success_at": iso(NOW - dt.timedelta(hours=n)) if state != "withdrawn" else None,
            "last_error": error,
        }
        if sourced
        else None,
        "matches": matches,
        "last_match_at": iso(NOW - dt.timedelta(days=n % 4)) if matches else None,
        "demo": False,
    }


def demo_account(steam_id: int, name: str, matches: int) -> dict[str, Any]:
    """An invented account of the demo (`import-demo`): consent for analysis only, no source.
    The API hides them from the admin's list unless `demo=true` (a fake SteamID, below every
    real one; the mock's other players are fake too, but stand for real ones)."""
    return player(9, name, "consented", matches=matches) | {
        "steam_id": str(steam_id),
        "last_seen_at": None,
        "demo": True,
    }


# Steam accounts that signed in without an invitation and asked for one.
INVITATION_REQUESTS: list[dict[str, Any]] = [
    {
        "steam_id": "76561199000000201",
        "persona_name": "night_owl",
        "requested_at": iso(NOW - dt.timedelta(days=2)),
    },
    {
        "steam_id": "76561199000000202",
        "persona_name": None,
        "requested_at": iso(NOW - dt.timedelta(hours=5)),
    },
]


PLAYERS: list[dict[str, Any]] = [
    # The admin is a player too: erasing them from the admin answers 409 (settings only).
    player(0, "you", "followed", matches=12) | {"steam_id": ME},
    player(1, "Kestrel", "followed", matches=41, corpus=True),
    player(2, "Brindle", "followed", error="403", matches=17),
    player(3, "Oxide", "followed", error="412", matches=9),
    player(4, "Tamsin", "paused", matches=23),
    player(5, "Vireo", "consented"),
    player(6, "Quill", "joined"),
    player(7, "Marlow", "withdrawn", matches=5),
    player(8, "Juno", "invited"),
    player(9, "Sorrel", "followed", error="unreadable", matches=6),
    player(10, "Wren", "paused", matches=8) | {"consent": None},  # added by the command line
    demo_account(76561190000100001, "Demo", 30),
    demo_account(76561190000150001, "Corvo", 30),
    demo_account(76561190000150002, "Lumen", 28),
]


def store_disk(free: int) -> dict[str, int]:
    """The worker's thresholds on the store's disk: downloads wait below 5 GB, analyses 2.5."""
    return {
        "total": 48_000_000_000,
        "free": free,
        "min_free": 5_000_000_000,
        "parse_min_free": 2_500_000_000,
    }


FUNNEL = {"state": "few"}
FUNNEL_STATES: dict[str, tuple[list[int], int, int, tuple[int, int, int]]] = {
    # The visits (landing, demo, steam, back, of which known), then the accounts (account, consent,
    # source, match, report), over 30 days; the requests; the days at the limit; who came back.
    "few": ([42, 11, 9, 8, 3, 4, 3, 2, 2, 1], 1, 0, (5, 3, 2)),
    "many": ([1840, 610, 402, 371, 96, 251, 228, 149, 131, 126], 12, 0, (143, 61, 48)),
    "empty": ([0] * 10, 0, 0, (0, 0, 0)),
    "full": ([10450, 610, 402, 371, 96, 251, 228, 149, 131, 126], 0, 1, (143, 61, 48)),
    "off": ([0, 0, 0, 0, 0, 4, 3, 2, 2, 1], 0, 0, (5, 3, 3)),
    "stopped": ([42, 11, 9, 8, 3, 4, 3, 2, 2, 1], 1, 0, (5, 3, 2)),
    "short": ([42, 11, 9, 8, 3, 4, 3, 2, 2, 1], 1, 0, (0, 0, 0)),
}
"""Invented, as everything here."""


def funnel(days: int) -> dict[str, Any]:
    """`GET /admin/funnel`: the state's numbers, scaled to the period; counted for 45 days."""
    state = FUNNEL["state"]
    numbers, requests, full, (old, again, week) = FUNNEL_STATES[state]
    scale = {7: 0.25, 30: 1.0, 90: 1.4}[days]
    landing, demo, steam, back, known, *accounts = (math.ceil(n * scale) for n in numbers)
    landing = max(landing, 10_000 + 90 * days) if full else landing
    today = NOW.date()
    first = today - dt.timedelta(days=days - 1)
    off, empty = state == "off", state == "empty"

    def step(key: str, count: int | None, of: int | None) -> dict[str, Any]:
        return {"key": key, "count": count, "reached": None if of is None else count, "of": of}

    visits = [("landing", landing, None), ("demo", demo, landing), ("steam", steam, landing)]
    visits.append(("back", back, steam))
    made, consent, source, match, report = accounts
    return {
        "days": days,
        "since": first.isoformat(),
        "counting": state not in ("off", "stopped"),
        "counted_since": None if off or empty else (today - dt.timedelta(days=45)).isoformat(),
        "full_days": full,
        "daily_limit": 10_000,
        "steps": [step(k, None if off else n, None if off else of) for k, n, of in visits]
        + [
            step("account", made, None if off or empty else back - known),
            step("consent", consent, made),
            step("source", source, consent),
            step("match", match, source),
            step("report", report, match),
        ],
        "known": known,
        "requests": requests,
        "returned": None
        if state == "short"
        else {
            "since": (today - dt.timedelta(days=min(29, days + 7))).isoformat(),
            "until": (today - dt.timedelta(days=8)).isoformat(),
            "accounts": old,
            "seen_again": again,
            "first_week": week,
        },
    }


HEALTH: dict[str, Any] = {
    "database_bytes": 412_000_000,
    "jobs": {"done": 1284, "queued": 3, "running": 1, "failed": 2},
    "failed_jobs": [
        {
            "kind": "download",
            "attempts": 3,
            "error": "demo URL expired (HTTP 404)",
            "at": iso(NOW - dt.timedelta(hours=5)),
        },
        {
            "kind": "parse",
            "attempts": 1,
            "error": "truncated demo: unexpected end of file",
            "at": iso(NOW - dt.timedelta(days=2)),
        },
    ],
    "matches_7_days": {"ready": 58, "parsing": 1, "unavailable": 3, "failed": 1},
    "sources": {"total": 5, "paused": 1, "erroring": 2},
    "backups": {
        "last": {
            "name": "untraded-2026-10-20.dump",
            "at": iso(NOW - dt.timedelta(hours=19)),
            "bytes": 96_000_000,
        },
        "daily": 7,
        "weekly": 4,
        "offsite": {"ok": True, "at": iso(NOW - dt.timedelta(hours=18)), "target": "storage box"},
    },
    "disk": {"total": 48_000_000_000, "free": 21_500_000_000},
    "store_disk": store_disk(21_500_000_000),
}
HEALTH_GOOD = json.loads(json.dumps(HEALTH))
HEALTH_STATES: dict[str, dict[str, Any]] = {
    "good": {},
    "low": {
        "disk": {"total": 48_000_000_000, "free": 4_000_000_000},
        "store_disk": store_disk(4_000_000_000),
    },
    "late": {
        "backups": HEALTH_GOOD["backups"]
        | {
            "last": HEALTH_GOOD["backups"]["last"] | {"at": iso(NOW - dt.timedelta(hours=52))},
            "offsite": {
                "ok": True,
                "at": iso(NOW - dt.timedelta(hours=51)),
                "message": "dumps and Parquet copied to the Storage Box",
            },
        },
        "disk": {"total": 48_000_000_000, "free": 8_000_000_000},
        "store_disk": store_disk(8_000_000_000),
    },
    "failing": {
        "failed_jobs": [],
        "sources": {"total": 5, "paused": 1, "erroring": 0},
        "backups": HEALTH_GOOD["backups"]
        | {
            "last": None,
            "offsite": {
                "ok": False,
                "at": iso(NOW - dt.timedelta(hours=20)),
                "message": "copy failed, see journalctl -u untraded-offsite",
            },
        },
        "disk": {"total": 48_000_000_000, "free": 2_000_000_000},
        # Under both of the worker's thresholds: downloads and analyses wait.
        "store_disk": store_disk(2_000_000_000),
    },
}


# Teams, as in `docs/contrat-api-equipes.md` (QG) and `apps/api` once it serves them. Two teams
# hold the signed-in player: Northwind, where they are the owner (with a coach, five starters,
# a stand-in and a viewer), and Ashgrove, where they only view. `/mock/teams/<state>` switches
# them: `owner` (the default), `coach` (Northwind has another owner), `viewer` (Ashgrove only) or
# `none` (no team), or `coowner` (Northwind's owner with Kestrel, a second owner: they may step
# down), or `roles` (a coach who may configure the roles). Invitation links: `mock-valid` joins Harbor Five as a player, `mock-member`
# points to a team they are already in (409), `mock-changed` is refused as when the team's text
# changes while it is read (403 `team_consent_required`), any other token is invalid (404); joining
# again takes a link made since the departure (404 otherwise). Signing in with
# `/auth/steam?team_invite=<token>` comes back to `/join/<token>`. A refusal carries its code as
# the `detail`, as the API's team routes send it (`refusals` in `deps.py`). Joining needs the consent, not the codes:
# `/mock/state/joined` (no consent) or `consented` (no codes) shows a newcomer. Withdrawing the
# consent leaves every team, and the last owner of one is refused (409), as erasing is.
# The team agreement: `toagree` (Northwind's owner has yet to agree: every route of the team answers
# 403 but its agreement, leaving, no longer sharing one's solo matches and deleting the team),
# `toagreeplayer` (the same for one of its players), `newtext` (as the owner, having agreed to an
# earlier version and sharing their solo matches),
# `unknowntext` (the API asks for a version the site has no text for), `pending` (Northwind seen
# by its owner, four of the roster yet to agree: a match sent for the team is refused) and
# `pendingcount` (the same seen by a player, who reads how many and no name).
PERMISSIONS = [
    "matches.read", "matches.upload", "review.comment", "review.manage", "roster.edit",
    "members.manage", "settings.edit", "team.delete", "stratbook.edit", "discord.manage",
]  # fmt: skip
DEFAULT_ROLES = {
    "owner": ["*"],
    "coach": ["matches.read", "matches.upload", "review.comment", "review.manage", "roster.edit", "members.manage", "stratbook.edit", "discord.manage"],
    "player": ["matches.read", "matches.upload", "review.comment"],
    "viewer": ["matches.read"],
}  # fmt: skip
ROLE_ORDER = list(DEFAULT_ROLES)
AGREEMENT_STATES = ("toagree", "toagreeplayer", "newtext", "unknowntext", "pending", "pendingcount")
TEAM_TEXT = {"version": "1"}
"""`UNTRADED_TEAM_CONSENT_VERSION`; each team's `_agreed` is the version the player agreed to."""
ME_USER = mock_id(9, 1)


def roles_of(team_n: int) -> list[dict[str, Any]]:
    return [
        {"id": mock_id(20 + team_n, i), "name": name, "permissions": perms}
        for i, (name, perms) in enumerate(DEFAULT_ROLES.items())
    ]


def member(
    team_n: int, n: int, name: str, role: str, roster: str | None, days: int
) -> dict[str, Any]:
    me_ = n == 0
    return {
        "user_id": ME_USER if me_ else mock_id(30 + team_n, n),
        "steam_id": ME if me_ else str(76561190000000200 + team_n * 20 + n),
        "display_name": "you" if me_ else name,
        "_role": role,
        "joined_at": iso(NOW - dt.timedelta(days=days)),
        "roster": roster,
        "agreed": True,
    }


def build_teams(state: str) -> dict[str, dict[str, Any]]:
    if state in AGREEMENT_STATES:
        built = build_teams("owner")
        northwind = built["northwind"]
        if state in ("pending", "pendingcount"):
            for m in northwind["_members"]:
                m["agreed"] = m["display_name"] not in ("Oxide", "Tamsin", "Vireo", "Quill")
        else:
            northwind["_agreed"] = "0" if state == "newtext" else None
            northwind["_share"] = state == "newtext"
        if state in ("pendingcount", "toagreeplayer"):  # seen by a player, the coach owning it
            for m in northwind["_members"]:
                if m["_role"] in ("owner", "coach"):
                    m["_role"] = "player" if m["_role"] == "owner" else "owner"
        return built
    my_role = {"owner": "owner", "coach": "coach", "coowner": "owner", "roles": "coach"}.get(state)
    northwind = [
        member(1, 1, "Kestrel", "coach" if state == "owner" else "owner", None, 40),
        member(1, 2, "Brindle", "player", "starter", 38),
        member(1, 3, "Oxide", "player", "starter", 38),
        member(1, 4, "Tamsin", "player", "starter", 30),
        member(1, 5, "Vireo", "player", "starter", 21),
        member(1, 6, "Quill", "player", "standin", 12),
        member(1, 7, "Marlow", "viewer", None, 3),
    ]
    if my_role:
        northwind.insert(
            0, member(1, 0, "you", my_role, "starter" if my_role == "owner" else None, 41)
        )
    else:
        northwind[3]["roster"] = "starter"
    ashgrove = [
        member(2, 1, "Juno", "owner", "starter", 60),
        member(2, 2, "Pike", "player", "starter", 58),
        member(2, 3, "Wren", "player", "starter", 50),
        member(2, 4, "Sable", "coach", None, 45),
    ]
    if state != "none":
        ashgrove.append(member(2, 0, "you", "viewer", None, 9))
    harbor = [
        # The admin's player Kestrel owns Harbor Five: erasing them from the admin is refused.
        member(3, 1, "Kestrel", "owner", "starter", 20) | {"steam_id": "76561190000000101"},
        member(3, 2, "Lark", "player", "starter", 18),
    ]
    if state == "new":  # a team just made: nobody else yet, no match
        harbor = [member(3, 0, "you", "owner", "starter", 0)]
    teams = {
        "northwind": (1, "Northwind", northwind, 41),
        "ashgrove": (2, "Ashgrove Academy", ashgrove, 61),
        "harbor-five": (3, "Harbor Five", harbor, 21),
    }
    return {
        slug: {
            "id": mock_id(10, n),
            "name": name,
            "slug": slug,
            "created_at": iso(NOW - dt.timedelta(days=days)),
            "_n": n,
            "_members": members,
            "_share": False,
            "_agreed": TEAM_TEXT["version"],
        }
        for slug, (n, name, members, days) in teams.items()
    }


TEAM_STATES = ("owner", "coach", "viewer", "none", "coowner", "roles", "new", *AGREEMENT_STATES)
TEAM_MODE = {"open": True}
"""`UNTRADED_TEAMS`, switched by `/mock/team-mode/<mode>`."""
TEAMS: dict[str, dict[str, Any]] = build_teams("owner")
INVITATIONS: list[dict[str, Any]] = []
INVITE_TOKENS = {
    "mock-valid": "harbor-five",
    "mock-member": "northwind",
    "mock-changed": "harbor-five",
}
LEFT: set[str] = set()
"""The teams the player left: joining one again takes a link made since."""


def reset_teams(state: str) -> None:
    LEFT.clear()
    TEAM_TEXT["version"] = "9" if state == "unknowntext" else "1"
    TEAMS.clear()
    TEAMS.update(build_teams(state))
    INVITATIONS.clear()
    if state == "roles":  # a coach who may configure the roles, next to a manager they may not
        roles = team_roles(TEAMS["northwind"])
        roles[1]["permissions"] = [*DEFAULT_ROLES["coach"], "roles.manage"]
        roles.append({"id": mock_id(21, 9), "name": "manager", "permissions": ROLE_MANAGER})
    if state in ("owner", "coach", "coowner", "roles", "pending"):
        INVITATIONS.append(invitation(TEAMS["northwind"], "player", 5, uses=2, days=2))
    seed_review()
    seed_stratbook()
    set_discord("linked")


def invitation(
    team: dict[str, Any], role: str, max_uses: int, *, uses: int = 0, days: int = 0
) -> dict[str, Any]:
    created = NOW - dt.timedelta(days=days)
    return {
        "id": str(uuid.uuid4()),
        "_team": team["slug"],
        "role": role_named(team, role),
        "max_uses": max_uses,
        "uses": uses,
        "expires_at": iso(created + dt.timedelta(days=7)),
        "created_at": iso(created),
    }


def team_roles(team: dict[str, Any]) -> list[dict[str, Any]]:
    """A team's roles: the four defaults until they are edited (`/teams/<slug>/roles`)."""
    roles: list[dict[str, Any]] = team.setdefault("_roles", roles_of(team["_n"]))
    return roles


def role_named(team: dict[str, Any], name: str) -> dict[str, Any]:
    return next(r for r in team_roles(team) if r["name"] == name)


def role_by_id(team: dict[str, Any], role_id: str) -> dict[str, Any] | None:
    return next((r for r in team_roles(team) if r["id"] == role_id), None)


def mine(team: dict[str, Any]) -> dict[str, Any] | None:
    return next((m for m in team["_members"] if m["user_id"] == ME_USER), None)


def can(team: dict[str, Any], permission: str) -> bool:
    found = mine(team)
    if found is None:
        return False
    perms = role_named(team, found["_role"])["permissions"]
    return "*" in perms or permission in perms


def stronger(team: dict[str, Any], name: str, than: str) -> bool:
    """A role the player may not give: the owner's, or one with a permission they lack."""
    if name == "owner":
        return True
    mine_ = role_named(team, than)["permissions"]
    return "*" not in mine_ and not set(role_named(team, name)["permissions"]) <= set(mine_)


# Configurable roles (`docs/contrat-api-roles.md` in the HQ): a role is created, renamed, given
# other permissions and deleted by whoever holds `roles.manage`, never beyond their own role.
ROLE_PERMISSIONS = {*PERMISSIONS, "roles.manage"} - {"team.delete"}
ROLE_NEEDS_READ = {
    "matches.upload", "review.comment", "review.manage", "stratbook.edit", "discord.manage",
}  # fmt: skip
ROLE_MANAGER = ["matches.read", "roster.edit", "members.manage", "settings.edit"]


def role_write(
    handler: Handler, team: dict[str, Any], method: str, role_id: str | None, body: dict[str, Any]
) -> None:
    """`POST /teams/<slug>/roles`, `PATCH` and `DELETE /teams/<slug>/roles/<id>`."""
    roles, me_ = team_roles(team), mine(team)
    assert me_ is not None
    my = role_named(team, me_["_role"])
    held = ROLE_PERMISSIONS if "*" in my["permissions"] else set(my["permissions"])
    role = role_by_id(team, role_id) if role_id else None
    if (method == "POST") != (role_id is None):
        return handler.reply(404, {"detail": "not found"})
    if not can(team, "roles.manage"):
        return refused(handler, 403, "forbidden")
    if role_id and role is None:
        return refused(handler, 404, "role_not_found")
    if role and (role is my or "*" in role["permissions"] or not set(role["permissions"]) <= held):
        return refused(handler, 403, "role_too_high")
    if role and method == "DELETE":
        links = [i for i in INVITATIONS if i["_team"] == team["slug"] and i["role"] is role]
        if links or any(m["_role"] == role["name"] for m in team["_members"]):
            return refused(handler, 409, "role_in_use")
        roles.remove(role)
        return handler.reply(204)
    if role and "name" not in body and "permissions" not in body:
        return handler.reply(422, {"detail": "nothing to change"})
    name = " ".join(str(body.get("name", role["name"] if role else "")).split())
    perms = body.get("permissions", role["permissions"] if role else [])
    if "name" in body or role is None:
        if not 1 <= len(name) <= 32 or name.lower() == "owner":
            return refused(handler, 422, "invalid_name")
        if any(r is not role and r["name"].lower() == name.lower() for r in roles):
            return refused(handler, 409, "role_name_taken")
    if not isinstance(perms, list) or len({*map(str, perms)}) != len(perms):
        return refused(handler, 422, "unknown_permission")
    if not set(perms) <= ROLE_PERMISSIONS:
        return refused(handler, 422, "unknown_permission")
    if set(perms) & ROLE_NEEDS_READ and "matches.read" not in perms:
        return refused(handler, 422, "needs_matches_read")
    if not set(perms) <= held:
        return refused(handler, 403, "role_too_high")
    if role is None:
        if len(roles) >= 12:
            return refused(handler, 409, "too_many_roles")
        roles.append({"id": str(uuid.uuid4()), "name": name, "permissions": perms})
    else:
        for m in team["_members"]:
            if m["_role"] == role["name"]:
                m["_role"] = name
        role.update(name=name, permissions=perms)
    return handler.reply(201 if role is None else 200, team_out(team))


ROSTER_ORDER = {"starter": 0, "standin": 1, None: 2}


def team_member(team: dict[str, Any], m: dict[str, Any]) -> dict[str, Any]:
    public = {k: v for k, v in m.items() if not k.startswith("_")}
    own = m["user_id"] == ME_USER
    return public | {
        "role": role_named(team, m["_role"]),
        "share_solo": team["_share"] if own else None,
        "agreed": m["agreed"] if names_waiting(team) else None,
    }


def names_waiting(team: dict[str, Any]) -> bool:
    """Whether the player reads who has yet to agree; the others read how many."""
    return can(team, "members.manage") or can(team, "roster.edit")


def team_out(team: dict[str, Any]) -> dict[str, Any]:
    found = mine(team)
    assert found is not None
    members = sorted(
        team["_members"], key=lambda m: (ROSTER_ORDER[m["roster"]], m["display_name"].lower())
    )
    return {
        "id": team["id"],
        "name": team["name"],
        "slug": team["slug"],
        "created_at": team["created_at"],
        "my_role": role_named(team, found["_role"]),
        "roles": team_roles(team),
        "members": [team_member(team, m) for m in members],
        "waiting": sum(not m["agreed"] for m in members),
    }


def must_agree(team: dict[str, Any]) -> bool:
    """Whether the player, a member, has yet to agree to the team's current text."""
    return bool(team["_agreed"] != TEAM_TEXT["version"])


def agreement(handler: Handler, method: str, path: str, body: dict[str, Any]) -> bool:
    """`GET` and `POST /teams/<slug>/agreement`, and the refusal of the team's other routes until
    then, but those that take no agreement; `False` when the route may answer. The demo is asked
    nothing."""
    found = re.fullmatch(r"/teams/([^/]+)(/.*)?", path)
    team = TEAMS.get(urllib.parse.unquote(found[1]).lower()) if found else None
    me_ = mine(team) if team else None
    if found is None or team is None or me_ is None or not handler.signed_in():
        return False
    waiting = must_agree(team) and not handler.demo()
    if found[2] != "/agreement":
        # Leaving, no longer sharing one's solo matches, the owner's deletion of the team.
        if (
            not waiting
            or (method == "DELETE" and found[2] == f"/members/{ME_USER}")
            or (method == "PUT" and found[2] == "/share-solo" and not body.get("share"))
            or (method == "DELETE" and not found[2] and me_["_role"] == "owner")
        ):
            return False
        refused(handler, 403, "team_consent_required")
    elif method == "GET":
        handler.reply(
            200,
            {
                "team_name": team["name"],
                "role": me_["_role"],
                "text_version": TEAM_TEXT["version"],
                "agreed_version": team["_agreed"],
                "required": waiting,
                "share_solo": team["_share"],
            },
        )
    elif method != "POST":
        handler.reply(405, {"detail": "Method Not Allowed"})
    elif body.get("text_version") != TEAM_TEXT["version"]:
        refused(handler, 403, "team_consent_required")
    else:
        team["_agreed"] = TEAM_TEXT["version"]
        handler.reply(204)
    return True


def workspaces(demo: bool = False) -> list[dict[str, Any]]:
    personal = {
        "id": mock_id(11, 0),
        "kind": "personal",
        "name": "you",
        "slug": f"u-{ME}",
        "role": "owner",
        "permissions": ["*"],
        "agreement_required": False,
    }
    teams = [
        {
            "id": t["id"],
            "kind": "team",
            "name": t["name"],
            "slug": t["slug"],
            "role": found["_role"],
            "permissions": []
            if must_agree(t) and not demo
            else role_named(t, found["_role"])["permissions"],
            "agreement_required": must_agree(t) and not demo,
        }
        for t in TEAMS.values()
        if (found := mine(t))
    ]
    return [personal, *teams]


def last_owner_anywhere() -> bool:
    """Whether the player is the only owner of a team: they hand it over before withdrawing their
    consent or erasing their account."""
    for team in TEAMS.values():
        owners = [m for m in team["_members"] if m["_role"] == "owner"]
        if len(owners) == 1 and owners[0]["user_id"] == ME_USER:
            return True
    return False


def admin_team(team: dict[str, Any]) -> dict[str, Any]:
    pages = TEAM_MATCH_PAGES.get(team["_n"])
    return {
        "id": team["id"],
        "name": team["name"],
        "slug": team["slug"],
        "members": len(team["_members"]),
        "created_at": team["created_at"],
        "sent_matches": len(pages[0]) // 3 if pages else 0,
        "demo": False,
    }


# A team's matches (`docs/contrat-api-equipes-e3.md` in the HQ), drawn from the player's own
# matches so that the 2D viewer opens them too: Northwind has 30 (every other match, every 7th a
# teammate's shared solo match, with no side), Ashgrove 3, Harbor Five none (the empty state).
OPPONENTS = ["Halyard", "Corvid", "Ember", "Lumen", "Sorrel"]
TEAM_MATCH_PAGES = {1: (range(0, 60, 2), 7), 2: (range(1, 12, 4), 0)}


def our_result(match: dict[str, Any], ours: str | None) -> str | None:
    if ours is None or match["status"] != "ready":
        return None
    mine, theirs = (
        (match["score_a"], match["score_b"])
        if ours == "A"
        else (match["score_b"], match["score_a"])
    )
    return "win" if mine > theirs else "loss" if mine < theirs else "tie"


def team_matches(team: dict[str, Any]) -> list[dict[str, Any]]:
    indexes, shared_every = TEAM_MATCH_PAGES.get(team["_n"], (range(0), 0))
    if team["_n"] == 1 and OVERLAY["state"] == "many":
        indexes, shared_every = range(60), 0
    roster = [m for m in team["_members"] if m["roster"]][:5]
    found = []
    for k, i in enumerate(indexes):
        base = MATCHES[i]
        shared = shared_every > 0 and k % shared_every == shared_every - 1
        ours = None if shared else base["my_team"]
        players = roster[1:2] if shared else roster
        found.append(
            {
                key: base[key]
                for key in (
                    "id",
                    "played_at",
                    "ended_at",
                    "mode",
                    "status",
                    "map",
                    "score_a",
                    "score_b",
                    "rounds_played",
                )
            }
            | {
                "reason": "shared" if shared else "roster",
                "our_team": ours,
                "our_result": our_result(base, ours),
                "team_players": sorted(
                    (
                        {
                            "steam_id": m["steam_id"],
                            "name": m["display_name"],
                            "team": base["my_team"],
                        }
                        for m in players
                    ),
                    key=lambda p: p["name"].lower(),
                ),
            }
        )
    return found


def team_match_detail(team: dict[str, Any], summary_: dict[str, Any]) -> dict[str, Any]:
    """A team's match page: the player's match, its five on the team's side played by the
    roster, each roster player marked as a member."""
    base = next(m for m in MATCHES if m["id"] == summary_["id"])
    detail = match_detail(base)
    ours = iter(summary_["team_players"])
    opponents = iter(OPPONENTS)
    players = []
    for p in detail["players"]:
        mate = next(ours, None) if p["team"] == base["my_team"] else None
        if mate:
            p = p | {"steam_id": mate["steam_id"], "name": mate["name"]}
        elif p["team"] != base["my_team"]:
            p = p | {"name": next(opponents)}
        players.append(p | {"member": mate is not None})
    public = {k: v for k, v in detail.items() if not k.startswith("my_")}
    return public | summary_ | {"players": players}


def team_overview(team: dict[str, Any]) -> dict[str, Any]:
    items = team_matches(team)
    since = NOW - dt.timedelta(days=30)
    recent = [
        m["our_result"]
        for m in items
        if m["our_result"] and dt.datetime.fromisoformat(m["played_at"]) >= since
    ]
    return {
        "matches": len(items),
        "recent": items[:5],
        "record": {
            "days": 30,
            "wins": recent.count("win"),
            "losses": recent.count("loss"),
            "ties": recent.count("tie"),
        },
    }


def team_matches_get(
    handler: Handler, team: dict[str, Any], page: str, rest: str | None, query: str
) -> None:
    """`GET /teams/{slug}/matches[/{id}]`, `/overview`, `/stats`, `/findings` and `/rounds`, as
    in `apps/api` (`team_matches.py`, `team_stats.py`, `team_findings.py`, `team_rounds.py`)."""
    if not can(team, "matches.read"):
        return refused(handler, 403, "forbidden")
    if page == "overview" and rest is None:
        return handler.reply(200, team_overview(team))
    if page == "stats" and rest is None:
        return handler.reply(*team_stats(team, query))
    if page == "findings" and rest is None:
        return handler.reply(*team_findings(team, query))
    if page == "rounds" and rest is None:
        return handler.reply(*team_rounds(team, query))
    if page == "rounds" and rest == "overlay":
        return handler.reply(*team_overlay(team, query))
    if page != "matches":
        return refused(handler, 404, "team_not_found")
    items = team_matches(team)
    if rest is None:
        return handler.reply(*match_page(items, query))
    found = next((m for m in items if m["id"] == rest), None)
    if found is None:
        return refused(handler, 404, "match_not_found")
    return handler.reply(200, team_match_detail(team, found))


# A team's tactical numbers (`GET /teams/{slug}/stats`, E6 contract in the HQ): counts drawn per
# match from its id, so that they stay the same from one request to the next, over the matches
# whose side is known. Every fourth of them waits for the backfill (`pending`) on Northwind.
TEAM_STATS_METRICS = [
    {"id": m, "version": "1.0.0"}
    for m in (
        "team.buy",
        "team.post_plant",
        "team.retake",
        "team.site_t",
        "team.take_t",
        "team.trades",
    )
]
BUYS = ("pistol", "eco", "semi", "force", "full")


def _won(rng: random.Random, rounds: int, rate: float) -> int:
    return sum(rng.random() < rate for _ in range(rounds))


# E10a takes: the maps with zones, and each kind of take's rate, so that the page shows a gap
# above the rest, one below, and small rows (B before 0:40): per match, T rounds on each. The
# mock teams play few matches, so each match's takes are drawn TAKE_DRAWS times, as a team
# that plays its maps often would have them; they no longer add up to `rounds`.
TAKE_MAPS = (
    "de_ancient",
    "de_anubis",
    "de_cache",
    "de_dust2",
    "de_inferno",
    "de_mirage",
    "de_nuke",
)
TAKE_SPREAD = {
    ("A", "early"): (3, 5),
    ("A", "late"): (1, 3),
    ("B", "early"): (0, 2),
    ("B", "late"): (2, 4),
}
TAKE_DRAWS = 4
TAKE_RATES = {("A", "early"): 0.85, ("A", "late"): 0.6, ("B", "early"): 0.35, ("B", "late"): 0.25}


def _take_gap(n: int, won: int, rest_n: int, rest_won: int) -> list[float] | None:
    """A normal interval of the difference, where the API bootstraps over matches."""
    if n < 20 or rest_n < 20:
        return None
    p, q = won / n, rest_won / rest_n
    half = 1.96 * math.sqrt(p * (1 - p) / n + q * (1 - q) / rest_n)
    return [round(p - q - half, 4), round(p - q + half, 4)]


def _take_count(rounds: int, won: int, c: list[int]) -> dict[str, Any]:
    gap = _take_gap(c[0], c[1], rounds - c[0], won - c[1])
    return {"rounds": c[0], "won": c[1], "smokes": c[2], "smokes_won": c[3], "gap": gap}


def _draw_takes(rng: random.Random, left: int, cell: dict[tuple[str, str], list[int]]) -> None:
    for (site, when), rate in TAKE_RATES.items():
        n = min(left, rng.randint(*TAKE_SPREAD[site, when]))
        left -= n
        won = [rng.random() < rate for _ in range(n)]
        smoked = [rng.random() < 0.6 for _ in range(n)]
        c = cell.setdefault((site, when), [0, 0, 0, 0])
        c[0] += n
        c[1] += sum(won)
        c[2] += sum(smoked)
        c[3] += sum(w and s for w, s in zip(won, smoked, strict=True))
    c = cell.setdefault(("none", ""), [0, 0, 0, 0])
    c[0] += left
    c[1] += _won(rng, left, 0.2)


def _takes(
    counted: list[dict[str, Any]], pending: list[dict[str, Any]]
) -> tuple[list[dict[str, Any]], list[str]]:
    """A map whose matches all wait for their metrics comes with no round, as the API sends it."""
    cells: dict[str, dict[tuple[str, str], list[int]]] = {
        m["map"]: {} for m in pending if m["map"] in TAKE_MAPS
    }
    for m in counted:
        if m["map"] not in TAKE_MAPS:
            continue
        rng = random.Random(f"{m['id']}:takes")
        cell = cells.setdefault(m["map"], {})
        for _ in range(TAKE_DRAWS):
            _draw_takes(rng, (m["rounds_played"] or 24) // 2, cell)
    out = []
    for map_, cell in sorted(cells.items()):
        rounds = sum(c[0] for c in cell.values())
        won = sum(c[1] for c in cell.values())
        count = functools.partial(_take_count, rounds, won)
        sites = []
        for site in ("A", "B"):
            if (site, "early") not in cell:
                continue
            early, late = cell[(site, "early")], cell[(site, "late")]
            total = [a + b for a, b in zip(early, late, strict=True)]
            if total[0]:
                sites.append(
                    {"site": site, "all": count(total), "early": count(early), "late": count(late)}
                )
        if cell.get(("none", ""), [0])[0]:
            sites.append(
                {"site": "none", "all": count(cell[("none", "")]), "early": None, "late": None}
            )
        out.append({"map": map_, "rounds": rounds, "won": won, "sites": sites})
    others = sorted({m["map"] for m in counted + pending if m["map"] and m["map"] not in TAKE_MAPS})
    return out, others


def stats_matches(
    team: dict[str, Any], args: dict[str, list[str]]
) -> tuple[list[str], list[dict[str, Any]], list[dict[str, Any]]] | str:
    """The matches the team's stats and rounds read, from the filters they share: the maps of the
    period, the matches counted and those pending. The reason of a refusal (422) otherwise."""
    map_ = args.get("map", [None])[0]
    type_ = args.get("type", ["all"])[0]
    try:
        days = int(args.get("days", ["30"])[0])
    except ValueError:
        return "days is an integer"
    if not 1 <= days <= 365 or type_ not in ("all", "scrim", "official"):
        return "days is 1 to 365, type all, scrim or official"
    if map_ is not None and not re.fullmatch(r"[a-z0-9_]{1,40}", map_):
        return "invalid map"
    since = NOW - dt.timedelta(days=days)
    chosen = [
        m
        for m in team_matches(team)
        if m["status"] == "ready"
        and m["our_team"]
        and dt.datetime.fromisoformat(m["played_at"]) >= since
        and (type_ == "all" or (m["mode"] == "scrim") == (type_ == "scrim"))
    ]
    maps = sorted({m["map"] for m in chosen if m["map"]})
    # Before the map filter: the same matches wait whatever the map asked.
    waiting = {m["id"] for k, m in enumerate(chosen) if team["_n"] == 1 and k % 4 == 3}
    chosen = [m for m in chosen if map_ is None or m["map"] == map_]
    return (
        maps,
        [m for m in chosen if m["id"] not in waiting],
        [m for m in chosen if m["id"] in waiting],
    )


def tilt(map_: str, side: str, buy: str, enemy: str, plant: str) -> float:
    """How much likelier a round of this kind is won, so that something stands out."""
    if buy == "pistol":
        return 0.08
    odds = {("de_inferno", "T"): 0.1, ("de_dust2", "CT"): 0.35, ("de_train", "T"): 6.0}
    odd = odds.get((map_, side), 1.0)
    if side == "CT" and plant != "none":
        odd *= 0.4
    return odd * (6.0 if buy == enemy == "full" else 1.0)


def drawn_rounds(m: dict[str, Any]) -> list[dict[str, Any]]:
    """A match's rounds from our side, always the same ones: the stats count them and the round
    list shows them, so that a number and its list agree here as in the API."""
    rng = random.Random(m["id"])
    ours = m["our_team"]
    final = (m["score_a"], m["score_b"]) if ours == "A" else (m["score_b"], m["score_a"])
    us_score = them_score = 0
    found = []
    for n in range(1, (m["rounds_played"] or 0) + 1):
        side = "CT" if n <= 12 else "T"
        if n in (1, 13):
            buy = enemy = "pistol"
        else:
            buy = rng.choices(BUYS[1:], [2, 1, 2, 8])[0]
            enemy = rng.choices(BUYS[1:], [2, 1, 2, 8])[0]
        plant = rng.choices(["A", "B", "none", "unknown"], [30, 26, 43, 1])[0]
        alive = plant != "none"
        odd = tilt(m["map"], side, buy, enemy, plant)
        left = (final[0] - us_score) * odd, final[1] - them_score
        won = rng.random() < left[0] / (left[0] + left[1])
        found.append(
            {
                "match_id": m["id"],
                "round": n,
                "map": m["map"],
                "played_at": m["played_at"],
                "mode": m["mode"],
                "match_score_us": final[0],
                "match_score_them": final[1],
                "score_us": us_score,
                "score_them": them_score,
                "side": side,
                "won": won,
                "reason": rng.choice(
                    ["elimination", "bomb_exploded" if won == (side == "T") else "bomb_defused"]
                )
                if alive
                else rng.choice(["elimination", "time_ran_out"]),
                "buy": buy,
                "enemy_buy": enemy,
                "plant": plant,
                "us": max(1, rng.randint(2, 5) - (not won)) if alive else None,
                "them": max(1, rng.randint(1, 4)) if alive else None,
                "opening": rng.choices(["won", "lost", None], [12, 12, 1])[0],
            }
        )
        us_score, them_score = us_score + won, them_score + (not won)
    return found


def team_rounds(team: dict[str, Any], query: str) -> tuple[int, dict[str, Any]]:
    """`GET /teams/{slug}/rounds`, as in `apps/api` (`team_rounds.py`)."""
    args = urllib.parse.parse_qs(query)
    chosen = stats_matches(team, args)
    if isinstance(chosen, str):
        return 422, {"detail": chosen}
    maps, counted, pending = chosen
    asked = {name: values[0] for name, values in args.items()}
    choices = {
        "side": ("CT", "T"),
        "buy": BUYS,
        "enemy_buy": BUYS,
        "plant": ("A", "B", "unknown", "none", "any"),
        "opening": ("won", "lost"),
        "result": ("won", "lost"),
    }
    situation = asked.get("situation")
    if any(not asked[name].isdigit() for name in ("limit", "offset") if name in asked):
        return 422, {"detail": "limit and offset are integers"}
    if any(asked[name] not in known for name, known in choices.items() if name in asked) or (
        situation is not None and not re.fullmatch(r"\d{1,2}v\d{1,2}", situation)
    ):
        return 422, {"detail": "invalid filter"}
    limit, offset = int(asked.get("limit", "50")), int(asked.get("offset", "0"))
    slug = team["slug"]

    def tags(r: dict[str, Any]) -> list[str]:
        return sorted_tags(REVIEW["tags"].get((slug, r["match_id"], r["round"]), []))

    def kept(r: dict[str, Any]) -> bool:
        plant = asked.get("plant")
        return (
            all(r[f] == asked[f] for f in ("side", "buy", "enemy_buy", "opening") if f in asked)
            and ("result" not in asked or r["won"] == (asked["result"] == "won"))
            and (plant is None or r["plant"] == plant or (plant == "any" and r["plant"] != "none"))
            and (situation is None or f"{r['us']}v{r['them']}" == situation)
            and ("tag" not in asked or asked["tag"].lower() in (t.lower() for t in tags(r)))
        )

    listed = [r for m in counted for r in drawn_rounds(m) if kept(r)]
    listed.sort(key=lambda r: r["round"])
    listed.sort(key=lambda r: r["played_at"], reverse=True)
    items = [
        r
        | {
            "tags": tags(r),
            "comments": sum(
                (c["_team"], c["match_id"], c["round"]) == (slug, r["match_id"], r["round"])
                for c in REVIEW["comments"]
            ),
        }
        for r in listed[offset : offset + limit]
    ]
    return 200, {
        "items": items,
        "limit": limit,
        "offset": offset,
        "total": len(listed),
        "won": sum(r["won"] for r in listed),
        "matches": len({r["match_id"] for r in listed}),
        "pending": len(pending),
        "maps": maps,
        "permissions": review_permissions(team),
    }


# A team's rounds laid over the radar (`GET /teams/{slug}/rounds/overlay`): the API's own summary
# (`uv run`) of the replays the viewer opens, each match a few pixels off the others, as a map only
# has a few rounds; none on a map without any (`POOLS`).
# `/mock/overlay/<state>` switches it.
OVERLAY_STATES = {
    "on": "each round as the viewer replays it",
    "varied": "players and rounds mixed, so that no two rounds look alike, as with real ones; the "
    "viewer then shows another round",
    "many": "as `varied`, with every match of the player: over 100 rounds on a map",
    "partial": "as `varied`, one round in six without a replay",
    "none": "no replay at all (an instance without `UNTRADED_STORE_DIR`)",
    "slow": "as `varied`, after 4 seconds",
    "busy": "503, too many requests are reading replays",
    "failed": "500",
}
OVERLAY = {"state": "on"}
OVERLAY_LIMIT = 100


@functools.lru_cache
def round_summary(key: int) -> dict[str, Any] | None:
    """The summary of a round (`REPLAYS`), as a match on its map gets it."""
    from untraded_api.team_overlay import summarize

    base = REPLAYS[key]
    you = next(p["steamid"] for p in base["players"] if p["side"] == "CT")
    found = replay({"id": "", "map": base["map"], "my_team": "A"}, 1, (you, key))
    return found and summarize(found)


def moved(track: dict[str, Any], dx: int, dy: int, wait: int, seconds: float) -> dict[str, Any]:
    """A track a few pixels away, its player `wait` seconds late, cut at the round's end."""
    kept = max(1, int(seconds) + 1 - track["from"])
    p = (track["p"][:2] * wait + track["p"])[: 2 * kept]
    out = {"from": track["from"], "p": [v + (dy if i % 2 else dx) for i, v in enumerate(p)]}
    if "low" in track:
        out["low"] = (track["low"][:1] * wait + track["low"])[:kept]
    return out


def nudged(point: list[int] | None, dx: int, dy: int) -> list[int] | None:
    return point and [point[0] + dx, point[1] + dy, *point[2:]]


def moved_grenade(grenade: dict[str, Any], dx: int, dy: int, wait: float) -> dict[str, Any]:
    """A grenade thrown a few pixels away, `wait` seconds later."""
    p = [v + (dy if i % 2 else dx) for i, v in enumerate(grenade["p"])]
    return grenade | {"t": round(max(0, grenade["t"] + wait), 1), "p": p}


def moved_kill(kill: dict[str, Any], a: tuple[int, int], b: tuple[int, int]) -> dict[str, Any]:
    """A kill with its killer and its victim a few pixels away."""
    return kill | {"from": nudged(kill["from"], *a), "at": nudged(kill["at"], *b)}


def drawn_overlay(r: dict[str, Any], varied: bool) -> dict[str, Any] | None:
    """What a round of the list looks like, without what the list says of it."""
    pool = POOLS.get(r["map"])
    if not pool:
        return None
    planted = r["plant"] != "none"
    n = r["round"]
    rng = random.Random(f"{r['match_id']}:{n if varied else 0}")
    if varied:
        site = r["plant"] if planted else None
        key = rng.choice([k for k in pool if planted_on(k) == site] or pool)
    else:
        shown = shown_in(next(m for m in MATCHES if m["id"] == r["match_id"]), n)
        key = shown[1] if shown else pool[0]
    base = round_summary(key)
    if base is None:
        return None
    seconds, plant, tracks = base["seconds"], base["plant"], base["tracks"]
    grenades, kills = base["grenades"], base["kills"]
    if planted and plant is None:  # the list draws its plants on its own: one is made up
        plant = {"t": round(seconds * 0.6, 1), "at": None}
    off = lambda: (rng.randint(-7, 7), rng.randint(-7, 7))  # noqa: E731
    if varied:
        others = [round_summary(k) or base for k in pool]
        tracks = {
            side: [
                moved(
                    other[i] if rng.random() < 0.35 and i < len(other) else track,
                    *off(),
                    rng.randint(0, 5),
                    seconds,
                )
                for i, track in enumerate(found)
                for other in [rng.choice(others)["tracks"][side]]
            ]
            for side, found in tracks.items()
        }
        # Each thrown where another round's was once in three, or not at all once in six.
        pools = {
            key: [g for o in others for g in o["grenades"] if (g["side"], g["type"]) == key]
            for key in {(g["side"], g["type"]) for g in grenades}
        }
        drawn = [
            moved_grenade(
                rng.choice(pools[g["side"], g["type"]]) if rng.random() < 0.35 else g,
                *off(),
                rng.randint(-40, 40) / 10,
            )
            for g in grenades
            if rng.random() > 1 / 6
        ]
        grenades = sorted((g for g in drawn if g["t"] <= seconds - 2), key=lambda g: g["t"])
        kills = [moved_kill(k, off(), off()) for k in kills]
    else:
        dx, dy = off()
        tracks = {s: [moved(track, dx, dy, 0, seconds) for track in f] for s, f in tracks.items()}
        grenades = [moved_grenade(g, dx, dy, 0) for g in grenades]
        kills = [moved_kill(k, (dx, dy), (dx, dy)) for k in kills]
    found = {"tracks": tracks, "grenades": grenades, "kills": kills}
    return base | {"plant": plant if planted else None} | found


def team_overlay(team: dict[str, Any], query: str) -> tuple[int, dict[str, Any]]:
    state = OVERLAY["state"]
    if state == "slow":
        time.sleep(4)
    if state == "busy":
        return 503, {"detail": "busy"}
    if state == "failed":
        return 500, {"detail": "internal error"}
    args = {k: v[0] for k, v in urllib.parse.parse_qs(query).items()}
    if "map" not in args:
        return 422, {"detail": "map is required"}
    code, listed = team_rounds(team, f"{query}&limit={OVERLAY_LIMIT}&offset=0")
    if code != 200:
        return code, listed
    rounds: list[dict[str, Any]] = []
    scale, levels = None, False
    for i, r in enumerate(listed["items"]):
        if state == "none" or (state == "partial" and i % 6 == 2):
            continue
        try:
            found = drawn_overlay(r, varied=state != "on")
        except ImportError:  # without `uv run`: no replay either
            found = None
        if found is None:
            continue
        found = dict(found)
        scale, levels = found.pop("scale"), found.pop("levels")
        ours = ("match_id", "round", "played_at", "side", "won", "score_us", "score_them")
        rounds.append({k: r[k] for k in ours} | found)
    return 200, {
        "map": args["map"],
        "scale": scale,
        "levels": levels,
        "limit": OVERLAY_LIMIT,
        **{k: listed[k] for k in ("total", "won", "matches", "pending")},
        "unavailable": len(listed["items"]) - len(rounds),
        "rounds": rounds,
    }


def team_findings(team: dict[str, Any], query: str) -> tuple[int, dict[str, Any]]:
    """`GET /teams/{slug}/findings`: the API's own statistics over the drawn rounds. Without the
    API installed (`uv run`), an older API's answer: the site then shows no findings."""
    try:
        from untraded_api import team_findings as api
    except ImportError:
        return 404, {"detail": "Not Found"}
    args = urllib.parse.parse_qs(query)
    chosen = stats_matches(team, args)
    if isinstance(chosen, str):
        return 422, {"detail": chosen}
    _, counted, pending = chosen
    rows = []
    rounds = [r for m in counted for r in drawn_rounds(m)]
    for r in rounds:
        of = [("team.buy", r["buy"], r["enemy_buy"])]
        if r["side"] == "T":
            of.append(("team.site_t", r["plant"], ""))
        if r["plant"] != "none":
            metric = "team.post_plant" if r["side"] == "T" else "team.retake"
            of.append((metric, r["plant"], f"{r['us']}v{r['them']}"))
        match = uuid.UUID(r["match_id"])
        rows += [(match, r["map"], metric, key, sub, 1, int(r["won"])) for metric, key, sub in of]
    said = api.read(api.pools_of(rows))
    answer = api.TeamFindings(
        map=args.get("map", [None])[0],
        days=int(args.get("days", ["30"])[0]),
        type=args.get("type", ["all"])[0],
        matches=len(counted),
        rounds=len(rounds),
        pending=len(pending),
        compared=said.compared,
        work=said.work,
        strengths=said.strengths,
        closest=said.closest,
        min_rounds=api.MIN_ROUNDS,
        min_matches=api.MIN_MATCHES,
        margin=api.MARGIN,
    )
    return 200, answer.model_dump(mode="json")


def team_stats(team: dict[str, Any], query: str) -> tuple[int, dict[str, Any]]:
    """Validates the filters as the API does, then counts the drawn rounds."""
    args = urllib.parse.parse_qs(query)
    chosen = stats_matches(team, args)
    if isinstance(chosen, str):
        return 422, {"detail": chosen}
    maps, counted, pending = chosen
    roster = [p for p in team["_members"] if p["roster"]][:5]
    rounds = [r for m in counted for r in drawn_rounds(m)]
    deaths: dict[str, list[int]] = {p["steam_id"]: [0, 0] for p in roster}
    links: dict[tuple[str, str], int] = {}
    for m in counted:
        rng = random.Random(f"{m['id']}:trades")
        for victim in roster:
            n = rng.randint(10, 19)
            traded = 0
            for trader in roster:
                if trader is victim or rng.random() < 0.3:
                    continue
                k = rng.randint(0, 3)
                traded += k
                key = (trader["steam_id"], victim["steam_id"])
                links[key] = links.get(key, 0) + k
            deaths[victim["steam_id"]][0] += n
            deaths[victim["steam_id"]][1] += min(n, traded)

    def count(of: list[dict[str, Any]]) -> dict[str, int]:
        return {"rounds": len(of), "won": sum(r["won"] for r in of)}

    def block(side: str) -> dict[str, Any]:
        planted = [r for r in rounds if r["side"] == side and r["plant"] != "none"]
        situations = sorted(
            {(r["us"], r["them"]) for r in planted}, key=lambda s: (s[1] - s[0], -s[0])
        )
        return count(planted) | {
            "by_site": [
                {"site": s, **count([r for r in planted if r["plant"] == s])} for s in ("A", "B")
            ],
            "by_situation": [
                {"us": s[0], "them": s[1]}
                | count([r for r in planted if (r["us"], r["them"]) == s])
                for s in situations
            ],
        }

    names = {p["steam_id"]: p["display_name"] for p in roster}
    players = [s for s, d in deaths.items() if d[0] > 0]
    takes, takes_unavailable = _takes(counted, pending)
    sites = [
        {"map": m, "site": s}
        | count([r for r in rounds if (r["map"], r["side"], r["plant"]) == (m, "T", s)])
        for m in sorted({r["map"] for r in rounds})
        for s in ("A", "B", "none", "unknown")
    ]
    return 200, {
        "map": args.get("map", [None])[0],
        "days": int(args.get("days", ["30"])[0]),
        "type": args.get("type", ["all"])[0],
        "maps": maps,
        "matches": len(counted),
        "rounds": len(rounds),
        "pending": len(pending),
        "trade_window_s": 5.0,
        "metrics": TEAM_STATS_METRICS,
        "sites": [row for row in sites if row["rounds"]],
        "post_plant": block("T"),
        "retakes": block("CT"),
        "economy": [
            {
                "buy": b,
                **count([r for r in rounds if r["buy"] == b]),
                "against": [
                    {
                        "buy": e,
                        **count([r for r in rounds if (r["buy"], r["enemy_buy"]) == (b, e)]),
                    }
                    for e in BUYS
                ],
            }
            for b in BUYS
        ],
        "trades": {
            "players": [
                {"steam_id": s, "name": names[s], "deaths": deaths[s][0], "traded": deaths[s][1]}
                for s in sorted(players, key=lambda s: (-deaths[s][0], names[s].lower()))
            ],
            "links": [
                {"trader": t, "victim": v, "count": n}
                for (t, v), n in sorted(links.items())
                if n > 0
            ],
        },
        "takes": takes,
        "takes_unavailable": takes_unavailable,
    }


def refused(handler: Handler, status: int, code: str) -> None:
    """A refusal as the team routes send it: the stable code as the `detail`."""
    return handler.reply(status, {"detail": code})


def team_get(handler: Handler, path: str, query: str = "") -> bool:
    """The team routes read with GET; `False` when the path is none of them."""
    if found := re.fullmatch(r"/team-invitations/([^/]+)", path):
        if not TEAM_MODE["open"]:
            refused(handler, 403, "teams_closed")
            return True
        slug = INVITE_TOKENS.get(urllib.parse.unquote(found[1]))
        if slug is None or slug not in TEAMS:
            refused(handler, 404, "invitation_invalid")
            return True
        team = TEAMS[slug]
        handler.reply(
            200,
            {
                "team_name": team["name"],
                "role": "player",
                "expires_at": iso(NOW + dt.timedelta(days=5)),
                "text_version": TEAM_TEXT["version"],
            },
        )
        return True
    if not path.startswith("/teams/"):
        return False
    if not handler.signed_in():
        handler.reply(401, {"detail": "not signed in"})
        return True
    if agreement(handler, "GET", path, {}):
        return True
    if found := re.fullmatch(r"/teams/([^/]+)(/.+)", path):
        reviewed = TEAMS.get(urllib.parse.unquote(found[1]).lower())
        if reviewed and mine(reviewed) is not None and review_get(handler, reviewed, found[2]):
            return True
        if reviewed and mine(reviewed) and stratbook_get(handler, reviewed, found[2], query):
            return True
        if reviewed and mine(reviewed) and found[2] == "/discord":
            if can(reviewed, "matches.read"):
                handler.reply(200, discord_out(reviewed))
            else:
                refused(handler, 403, "forbidden")
            return True
    if found := re.fullmatch(
        r"/teams/([^/]+)/(matches|overview|stats|findings|rounds)(?:/([^/]+))?", path
    ):
        team = TEAMS.get(urllib.parse.unquote(found[1]).lower())
        if team is None or mine(team) is None:
            refused(handler, 404, "team_not_found")
        else:
            team_matches_get(handler, team, found[2], found[3], query)
        return True
    found = re.fullmatch(r"/teams/([^/]+)(/invitations)?", path)
    team = TEAMS.get(urllib.parse.unquote(found[1]).lower()) if found else None
    if found is None or team is None or mine(team) is None:
        refused(handler, 404, "team_not_found")
        return True
    if found[2]:
        if not can(team, "members.manage"):
            refused(handler, 403, "forbidden")
            return True
        active = [
            {k: v for k, v in i.items() if not k.startswith("_")}
            for i in INVITATIONS
            if i["_team"] == team["slug"]
        ]
        handler.reply(200, active)
        return True
    handler.reply(200, team_out(team))
    return True


def team_write(handler: Handler, method: str, path: str, body: dict[str, Any]) -> bool:
    """The team routes that write; `False` when the path is none of them."""
    if method == "POST" and (found := re.fullmatch(r"/team-invitations/([^/]+)/accept", path)):
        slug = INVITE_TOKENS.get(urllib.parse.unquote(found[1]))
        if not TEAM_MODE["open"]:
            refused(handler, 403, "teams_closed")
        elif slug is None or slug not in TEAMS or slug in LEFT:
            refused(handler, 404, "invitation_invalid")
        elif not (
            ME_STATE["consent"]
            and ME_STATE["consent"]["analysis"]
            and ME_STATE["consent"]["text_version"] == CONSENT_VERSION
        ):
            refused(handler, 403, "consent_required")
        elif mine(TEAMS[slug]):
            refused(handler, 409, "already_member")
        elif body.get("text_version") != TEAM_TEXT["version"] or found[1] == "mock-changed":
            refused(handler, 403, "team_consent_required")
        else:
            TEAMS[slug]["_members"].append(member(3, 0, "you", "player", None, 0))
            TEAMS[slug]["_agreed"] = TEAM_TEXT["version"]
            handler.reply(200, {"slug": slug})
        return True
    if method == "POST" and path == "/admin/teams":
        if not ME_STATE["admin"]:
            handler.reply(404, {"detail": "not found"})
            return True
        if not TEAM_MODE["open"]:
            refused(handler, 403, "teams_closed")
            return True
        name = str(body.get("name", "")).strip()
        slug = str(body.get("slug", "")).strip().lower()
        owner = str(body.get("owner_steam_id", "")).strip()
        if not name or len(name) > 64:
            handler.reply(422, {"detail": {"field": "name"}})
        elif not re.fullmatch(r"[a-z0-9-]{3,32}", slug) or re.fullmatch(r"u-\d+", slug):
            refused(handler, 422, "slug_invalid")
        elif slug in TEAMS:
            refused(handler, 409, "slug_taken")
        elif owner != ME and not any(p["steam_id"] == owner for p in PLAYERS if p["joined_at"]):
            refused(handler, 422, "owner_unknown")
        else:
            n = 100 + len(TEAMS)
            owner_name = next((p["display_name"] for p in PLAYERS if p["steam_id"] == owner), "you")
            first = member(n, 0 if owner == ME else 1, owner_name, "owner", None, 0)
            first |= {"steam_id": owner, "agreed": False}
            TEAMS[slug] = {
                "id": mock_id(10, n),
                "name": name,
                "slug": slug,
                "created_at": iso(dt.datetime.now(dt.UTC)),
                "_n": n,
                "_members": [first],
                "_share": False,
                "_agreed": None,  # its owner agrees at their first visit
            }
            handler.reply(201, admin_team(TEAMS[slug]))
        return True
    if method == "DELETE" and (found := re.fullmatch(r"/admin/teams/([^/]+)", path)):
        if not ME_STATE["admin"]:
            handler.reply(403, {"detail": "admins only"})
        elif (slug := urllib.parse.unquote(found[1]).lower()) not in TEAMS:
            refused(handler, 404, "team_not_found")
        else:
            del TEAMS[slug]
            handler.reply(202)
        return True
    found = re.fullmatch(r"/teams/([^/]+)(/.*)?", path)
    if found is None:
        return False
    team = TEAMS.get(urllib.parse.unquote(found[1]).lower())
    if team is None or mine(team) is None:
        refused(handler, 404, "team_not_found")
        return True
    if agreement(handler, method, path, body):
        return True
    rest = found[2] or ""
    if review_write(handler, team, method, rest, body):
        return True
    if stratbook_write(handler, team, method, rest, body):
        return True
    if discord_write(handler, team, method, rest, body):
        return True
    me_member = mine(team)
    assert me_member is not None
    my_role = me_member["_role"]
    owners = [m for m in team["_members"] if m["_role"] == "owner"]

    def target(user_id: str) -> dict[str, Any] | None:
        return next((m for m in team["_members"] if m["user_id"] == user_id), None)

    if rest == "" and method == "PATCH":
        if not can(team, "settings.edit"):
            refused(handler, 403, "forbidden")
            return True
        team["name"] = str(body.get("name", team["name"])).strip() or team["name"]
        handler.reply(200, team_out(team))
    elif rest == "" and method == "DELETE":
        if not can(team, "team.delete"):
            refused(handler, 403, "forbidden")
            return True
        del TEAMS[team["slug"]]
        handler.reply(202)
    elif (m := re.fullmatch(r"/members/([^/]+)", rest)) and method == "PATCH":
        who = target(m[1])
        role = role_by_id(team, str(body.get("role_id", "")))
        if not can(team, "members.manage"):
            refused(handler, 403, "forbidden")
        elif who is None or role is None:
            handler.reply(422, {"detail": {"field": "role_id"}})
        elif stronger(team, role["name"], my_role) or (
            who["_role"] == "owner" and my_role != "owner"
        ):
            refused(handler, 403, "role_too_high")
        elif who["_role"] == "owner" and len(owners) == 1:
            refused(handler, 409, "last_owner")
        else:
            who["_role"] = role["name"]
            handler.reply(200, team_member(team, who))
    elif (m := re.fullmatch(r"/members/([^/]+)", rest)) and method == "DELETE":
        who = target(m[1])
        if who is None:
            handler.reply(404, {"detail": "no such member"})
        elif who is not me_member and not can(team, "members.manage"):
            refused(handler, 403, "forbidden")
        elif who is not me_member and who["_role"] == "owner" and my_role != "owner":
            refused(handler, 403, "role_too_high")
        elif who["_role"] == "owner" and len(owners) == 1:
            refused(handler, 409, "last_owner")
        else:
            team["_members"].remove(who)
            if who is me_member:
                LEFT.add(team["slug"])
            else:  # removed by someone else: the team's links are revoked
                INVITATIONS[:] = [i for i in INVITATIONS if i["_team"] != team["slug"]]
            handler.reply(204)
    elif rest == "/owner" and method == "POST":
        who = target(str(body.get("user_id", "")))
        if my_role != "owner":
            refused(handler, 403, "forbidden")
        elif who is None:
            refused(handler, 409, "not_a_member")
        elif not who["agreed"]:
            refused(handler, 409, "member_must_agree")
        else:
            # As the API: the member becomes the owner, the owner takes their former role.
            who["_role"], me_member["_role"] = "owner", who["_role"]
            handler.reply(200, team_out(team))
    elif rest == "/invitations" and method == "POST":
        role = role_by_id(team, str(body.get("role_id", "")))
        uses = body.get("max_uses")
        if not can(team, "members.manage"):
            refused(handler, 403, "forbidden")
        elif role is None:
            handler.reply(422, {"detail": {"field": "role_id"}})
        elif stronger(team, role["name"], my_role):
            refused(handler, 403, "role_too_high")
        elif not TEAM_MODE["open"]:
            refused(handler, 403, "teams_closed")
        elif not isinstance(uses, int) or not 1 <= uses <= 20:
            handler.reply(422, {"detail": {"field": "max_uses"}})
        else:
            made = invitation(team, role["name"], uses)
            INVITATIONS.insert(0, made)
            out = {k: v for k, v in made.items() if not k.startswith("_")}
            # The token is shown once; every token but `mock-valid` and `mock-member` is invalid.
            handler.reply(201, out | {"token": f"mock-{uuid.uuid4().hex}"})
    elif (m := re.fullmatch(r"/invitations/([^/]+)", rest)) and method == "DELETE":
        if not can(team, "members.manage"):
            refused(handler, 403, "forbidden")
        else:
            INVITATIONS[:] = [
                i for i in INVITATIONS if not (i["id"] == m[1] and i["_team"] == team["slug"])
            ]
            handler.reply(204)
    elif (m := re.fullmatch(r"/roster/(\d+)", rest)) and method in ("PUT", "DELETE"):
        who = next((x for x in team["_members"] if x["steam_id"] == m[1]), None)
        if not can(team, "roster.edit"):
            refused(handler, 403, "forbidden")
        elif who is None:
            refused(handler, 409, "not_a_member")
        elif method == "PUT":
            if body.get("role") not in ("starter", "standin"):
                handler.reply(422, {"detail": {"field": "role"}})
            elif not who["agreed"]:
                refused(handler, 409, "member_must_agree")
            else:
                who["roster"] = body["role"]
                handler.reply(200, team_member(team, who))
        else:
            who["roster"] = None
            handler.reply(204)
    elif (m := re.fullmatch(r"/roles(?:/([^/]+))?", rest)) and method != "PUT":
        role_write(handler, team, method, m[1], body)
    elif rest == "/share-solo" and method == "PUT":
        team["_share"] = bool(body.get("share"))
        handler.reply(204)
    else:
        handler.reply(404, {"detail": "not found"})
    return True


# A team's report in Discord (`docs/contrat-api-discord.md` in the HQ): a channel's webhook, the
# moment and the language of the messages. Northwind is linked, Ashgrove is not.
# `/mock/discord/<state>` switches them: `linked` (the default), `gone` (Discord no longer knows
# Northwind's webhook), `unusable` (its channel takes no webhook message: a forum, say),
# `unreachable` (Discord stopped answering), `none` (no team linked),
# `reader` (Ashgrove linked too, where the player only views) or `off` (an instance without a
# secret key). No address is ever called: one whose token holds `missing` is unknown to Discord
# (`webhook_not_found`), one that holds `forum` is a channel that takes no message
# (`webhook_unusable`, as a test sent to such a channel), one that holds `down` finds Discord
# silent (`discord_unreachable`), and
# the eleventh address or test sent for a team is `rate_limited`. The address itself is never kept.
DISCORD_STATES = ("linked", "gone", "unusable", "unreachable", "none", "reader", "off")
DISCORD: dict[str, Any] = {"available": True, "links": {}, "writes": {}}
DISCORD_WEBHOOK = re.compile(
    r"https://(?:(?:ptb|canary)\.)?discord(?:app)?\.com/api/webhooks/\d+/[A-Za-z0-9_-]+"
)


def set_discord(state: str) -> None:
    def link(error: str | None = None) -> dict[str, Any]:
        return {
            "mode": "match",
            "locale": "fr",
            "linked_at": iso(NOW - dt.timedelta(days=12)),
            "last_posted_at": iso(NOW - dt.timedelta(hours=20)),
            "last_error": error,
        }

    links = {}
    if state != "none":
        links["northwind"] = link(
            {
                "gone": "webhook_gone",
                "unusable": "webhook_unusable",
                "unreachable": "discord_unreachable",
            }.get(state)
        )
    if state == "reader":
        links["ashgrove"] = link() | {"mode": "evening", "locale": "en"}
    DISCORD.update(available=state != "off", links=links, writes={})


def discord_out(team: dict[str, Any]) -> dict[str, Any]:
    return {
        "available": DISCORD["available"],
        "can_manage": can(team, "discord.manage") and can(team, "matches.read"),
        "link": DISCORD["links"].get(team["slug"]),
    }


def discord_write(
    handler: Handler, team: dict[str, Any], method: str, rest: str, body: dict[str, Any]
) -> bool:
    """`PUT` and `DELETE /teams/<slug>/discord`, `POST /teams/<slug>/discord/test`; `False` for
    any other path."""
    routes = {("/discord", "PUT"), ("/discord", "DELETE"), ("/discord/test", "POST")}
    if (rest, method) not in routes:
        return False
    slug, links = team["slug"], DISCORD["links"]
    if not (can(team, "discord.manage") and can(team, "matches.read")):
        refused(handler, 403, "forbidden")
        return True
    if not DISCORD["available"]:
        refused(handler, 503, "discord_unavailable")
        return True
    if method != "PUT" and slug not in links:
        refused(handler, 409, "not_linked")
        return True
    if method == "POST" or body.get("webhook_url") is not None:  # the writes that call Discord
        DISCORD["writes"][slug] = DISCORD["writes"].get(slug, 0) + 1
    if method != "DELETE" and DISCORD["writes"].get(slug, 0) > 10:
        refused(handler, 429, "rate_limited")
    elif method == "DELETE":
        del links[slug]
        handler.reply(204)
    elif method == "POST" and links[slug]["last_error"] == "webhook_unusable":
        refused(handler, 409, "webhook_unusable")
    elif method == "POST":
        handler.reply(204)
    else:
        url = body.get("webhook_url")
        if body.get("mode") not in ("match", "evening"):
            refused(handler, 422, "mode_invalid")
        elif body.get("locale") not in ("fr", "en"):
            refused(handler, 422, "locale_invalid")
        elif not (isinstance(url, str) and DISCORD_WEBHOOK.fullmatch(url)) and (
            url is not None or slug not in links
        ):
            refused(handler, 422, "webhook_invalid")
        elif url and "missing" in url.rsplit("/", 1)[1]:
            refused(handler, 404, "webhook_not_found")
        elif url and "forum" in url.rsplit("/", 1)[1]:
            refused(handler, 409, "webhook_unusable")
        elif url and "down" in url.rsplit("/", 1)[1]:
            refused(handler, 502, "discord_unreachable")
        else:
            kept = {} if url else links[slug]
            links[slug] = (
                {
                    "linked_at": iso(dt.datetime.now(dt.UTC)),
                    "last_posted_at": None,
                    "last_error": None,
                }
                | kept
                | {"mode": body["mode"], "locale": body["locale"]}
            )
            handler.reply(200, discord_out(team))
    return True


# A team's review (`docs/contrat-api-equipes-e7.md` in the HQ): comments on a round, tags on a
# round and playlists of rounds, kept in memory and reset with the teams (`/mock/teams/<state>`).
# Northwind's latest match comes with comments (by the player and Kestrel, at instants of the round
# or on the whole round, a reply written after the message it answers but ordered before it by the
# API, one by an erased member: no name), tags, and two playlists: one across three matches, one
# named with characters a page could take for markup. Refusals carry the API's codes (`refusals`
# in `deps.py`).
REVIEW: dict[str, Any] = {"comments": [], "tags": {}, "playlists": []}
COMMENT_MAX, TAG_MAX, TAGS_PER_ROUND = 2000, 32, 10
UNSAFE = re.compile(
    r"[\x01-\x08\x0b-\x1f\x7f\u061c\u200b\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]"
)


def fixture_of(match_id: str, n: int) -> dict[str, Any] | None:
    """The fixture's round shown as round n of a match, its bounds as its replay has them."""
    match = next((m for m in MATCHES if m["id"] == match_id and m["status"] == "ready"), None)
    shown = shown_in(match, n) if match else None
    if match is None or shown is None:
        return None
    base, by = REPLAYS[shown[1]], shift(match, n)
    return base | {key: base[key] + by for key in ("start_tick", "freeze_end_tick", "end_tick")}


def round_tick(match_id: str, n: int, share: float) -> int:
    """A tick at `share` of round `n`'s replay, past its freeze time: where a comment can be."""
    base = fixture_of(match_id, n)
    if base is None:
        return 3250
    start, end = base["freeze_end_tick"], base["end_tick"]
    return int(start + share * (end - start))


def tick_in_round(match_id: str, n: int, tick: int) -> bool:
    base = fixture_of(match_id, n)
    return base is None or base["start_tick"] <= tick <= base["end_tick"]


def seed_review() -> None:
    REVIEW["comments"].clear()
    REVIEW["tags"].clear()
    REVIEW["playlists"].clear()
    team = TEAMS.get("northwind")
    if team is None:
        return
    matches = [m for m in team_matches(team) if m["status"] == "ready" and m["rounds_played"]]
    if len(matches) < 2:
        return
    first, second = matches[0], matches[1]
    third = matches[2] if len(matches) > 2 else second
    kestrel = next((m for m in team["_members"] if m["display_name"] == "Kestrel"), None)
    k_id, k_name = (kestrel["user_id"], "Kestrel") if kestrel else (None, None)
    said = [
        (3, round_tick(first["id"], 3, 0.45), ME_USER, "you",
         "We gave up B too early. Hold the default\nuntil the flash."),
        (3, None, k_id, k_name, "Agreed. <b>Quill</b> rotates on the first sound, not the second."),
        (3, round_tick(first["id"], 3, 0.7), k_id, k_name, "Here: two of us on the same angle, nobody on short."),
        (7, None, None, None, "Second contact: nobody traded the entry."),
        (7, round_tick(first["id"], 7, 0.3), k_id, k_name, "{name} & <i>friends</i>: the flash came late."),
    ]  # fmt: skip
    for n, (round_n, tick, author, name, body) in enumerate(said):
        REVIEW["comments"].append(
            {
                "id": mock_id(70, n),
                "_team": "northwind",
                "match_id": first["id"],
                "round": round_n,
                "tick": tick,
                "body": body,
                "_author": author,
                "author_name": name,
                "created_at": iso(NOW - dt.timedelta(hours=20 - n)),
                "edited_at": iso(NOW - dt.timedelta(hours=2)) if n == 0 else None,
            }
        )
    REVIEW["tags"][("northwind", first["id"], 3)] = ["Retake", "B site"]
    REVIEW["tags"][("northwind", first["id"], 7)] = ["Trade"]
    REVIEW["tags"][("northwind", second["id"], 1)] = ["Pistol"]
    REVIEW["playlists"].extend(
        [
            {
                "id": mock_id(71, 1),
                "_team": "northwind",
                "name": "Failed retakes on B",
                "description": "Before Thursday's practice: what we do after the plant.",
                "created_at": iso(NOW - dt.timedelta(days=3)),
                "updated_at": iso(NOW - dt.timedelta(hours=5)),
                "_rounds": [
                    (first["id"], 3),
                    (second["id"], 1),
                    (first["id"], 7),
                    (third["id"], 5),
                    (second["id"], 4),
                ],
            },
            {
                "id": mock_id(71, 2),
                "_team": "northwind",
                "name": '<script>alert(1)</script> & "quotes"',
                "description": "",
                "created_at": iso(NOW - dt.timedelta(days=1)),
                "updated_at": iso(NOW - dt.timedelta(days=1)),
                "_rounds": [],
            },
        ]
    )


def review_permissions(team: dict[str, Any]) -> dict[str, bool]:
    return {"comment": can(team, "review.comment"), "manage": can(team, "review.manage")}


def comment_out(team: dict[str, Any], c: dict[str, Any]) -> dict[str, Any]:
    allowed = review_permissions(team)
    own = c["_author"] == ME_USER
    public = {k: v for k, v in c.items() if not k.startswith("_")}
    return public | {
        "mine": own,
        "can_edit": own and allowed["comment"],
        "can_delete": (own and allowed["comment"]) or allowed["manage"],
    }


def team_match_ids(team: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {m["id"]: m for m in team_matches(team)}


def sorted_tags(tags: list[str]) -> list[str]:
    return sorted(tags, key=lambda t: (t.lower(), t))


def round_tags(team: dict[str, Any], match_id: str) -> list[dict[str, Any]]:
    return [
        {"round": n, "tags": sorted_tags(tags)}
        for (slug, m, n), tags in sorted(REVIEW["tags"].items(), key=lambda kv: kv[0][2])
        if slug == team["slug"] and m == match_id and tags
    ]


def playlist_summary(team: dict[str, Any], p: dict[str, Any]) -> dict[str, Any]:
    seen = team_match_ids(team)
    public = {k: v for k, v in p.items() if not k.startswith("_")}
    return public | {"rounds": sum(1 for m, _ in p["_rounds"] if m in seen)}


def playlist_out(team: dict[str, Any], p: dict[str, Any]) -> dict[str, Any]:
    seen = team_match_ids(team)
    items = []
    for match_id, n in p["_rounds"]:
        match = seen.get(match_id)
        if match is None:
            continue
        items.append(
            {
                "match_id": match_id,
                "round": n,
                "map": match["map"],
                "played_at": match["played_at"],
                "mode": match["mode"],
                "score_a": match["score_a"],
                "score_b": match["score_b"],
                "our_team": match["our_team"],
                "winner_team": "A" if n % 3 else "B",
                "tags": sorted_tags(REVIEW["tags"].get((team["slug"], match_id, n), [])),
                "comments": sum(
                    1
                    for c in REVIEW["comments"]
                    if c["_team"] == team["slug"] and c["match_id"] == match_id and c["round"] == n
                ),
            }
        )
    return playlist_summary(team, p) | {"items": items, "permissions": review_permissions(team)}


def clean_line(value: Any, low: int, high: int) -> str | None:
    if not isinstance(value, str):
        return None
    cleaned = " ".join(value.split())
    return cleaned if low <= len(cleaned) <= high and not UNSAFE.search(cleaned) else None


def clean_body(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    cleaned = value.replace("\r\n", "\n").replace("\r", "\n").strip(" \t\n")
    return cleaned if 1 <= len(cleaned) <= COMMENT_MAX and not UNSAFE.search(cleaned) else None


def review_get(handler: Handler, team: dict[str, Any], rest: str) -> bool:
    """`GET` of the review routes; `False` for any other path."""
    review = re.fullmatch(r"/matches/([^/]+)/review", rest)
    playlist = re.fullmatch(r"/playlists(?:/([^/]+))?", rest)
    if not (review or playlist or rest == "/review/tags"):
        return False
    if not can(team, "matches.read"):
        refused(handler, 403, "forbidden")
        return True
    slug = team["slug"]
    if review:
        if review[1] not in team_match_ids(team):
            refused(handler, 404, "match_not_found")
            return True
        comments = sorted(
            (c for c in REVIEW["comments"] if c["_team"] == slug and c["match_id"] == review[1]),
            key=lambda c: (c["round"], c["tick"] is not None, c["tick"] or 0, c["created_at"]),
        )
        playlists = sorted(
            (p for p in REVIEW["playlists"] if p["_team"] == slug), key=lambda p: p["name"].lower()
        )
        handler.reply(
            200,
            {
                "comments": [comment_out(team, c) for c in comments],
                "tags": round_tags(team, review[1]),
                "playlists": [
                    {
                        "id": p["id"],
                        "name": p["name"],
                        "rounds": sorted(n for m, n in p["_rounds"] if m == review[1]),
                    }
                    for p in playlists
                ],
                "permissions": review_permissions(team),
            },
        )
        return True
    if rest == "/review/tags":
        counts: dict[str, list[str]] = {}
        for (owner, _, _), tags in REVIEW["tags"].items():
            if owner == slug:
                for tag in tags:
                    counts.setdefault(tag.lower(), []).append(tag)
        handler.reply(
            200,
            [
                {"label": max(set(v), key=v.count), "rounds": len(v)}
                for _, v in sorted(counts.items(), key=lambda kv: (-len(kv[1]), kv[0]))
            ],
        )
        return True
    ours = [p for p in REVIEW["playlists"] if p["_team"] == slug]
    if playlist and playlist[1] is None:
        listed = sorted(ours, key=lambda p: p["name"].lower())
        handler.reply(200, [playlist_summary(team, p) for p in listed])
        return True
    found = next((p for p in ours if playlist and p["id"] == playlist[1]), None)
    if found is None:
        refused(handler, 404, "playlist_not_found")
    else:
        handler.reply(200, playlist_out(team, found))
    return True


def review_write(
    handler: Handler, team: dict[str, Any], method: str, rest: str, body: dict[str, Any]
) -> bool:
    """The review routes that write; `False` for any other path."""
    on_round = re.fullmatch(r"/matches/([^/]+)/rounds/(\d+)/(comments|tags)", rest)
    comment = re.fullmatch(r"/comments/([^/]+)", rest)
    playlist = re.fullmatch(
        r"/playlists(?:/([^/]+)(/rounds(?:/batch|/([^/]+)/(\d+))?|/order)?)?", rest
    )
    if not (on_round or comment or playlist):
        return False
    if not can(team, "matches.read"):
        refused(handler, 403, "forbidden")
        return True
    slug = team["slug"]
    seen = team_match_ids(team)
    now = iso(dt.datetime.now(dt.UTC))

    def round_ok(match_id: str, n: int) -> bool:
        match = seen.get(match_id)
        if match is None:
            refused(handler, 404, "match_not_found")
            return False
        if match["status"] != "ready" or not 1 <= n <= (match["rounds_played"] or 0):
            refused(handler, 404, "round_not_found")
            return False
        return True

    if on_round and method == "POST" and on_round[3] == "comments":
        n = int(on_round[2])
        text = clean_body(body.get("body"))
        tick = body.get("tick")
        if not can(team, "review.comment"):
            refused(handler, 403, "forbidden")
        elif not round_ok(on_round[1], n):
            pass
        elif text is None:
            refused(handler, 422, "comment_invalid")
        elif tick is not None and (
            not isinstance(tick, int)
            or isinstance(tick, bool)
            or not tick_in_round(on_round[1], n, tick)
        ):
            refused(handler, 422, "tick_invalid")
        else:
            made = {
                "id": str(uuid.uuid4()),
                "_team": slug,
                "match_id": on_round[1],
                "round": n,
                "tick": tick,
                "body": text,
                "_author": ME_USER,
                "author_name": "you",
                "created_at": now,
                "edited_at": None,
            }
            REVIEW["comments"].append(made)
            handler.reply(201, comment_out(team, made))
        return True
    if on_round and method == "PUT" and on_round[3] == "tags":
        n = int(on_round[2])
        if not can(team, "review.manage"):
            refused(handler, 403, "forbidden")
            return True
        if not round_ok(on_round[1], n):
            return True
        wanted: list[str] = []
        for raw in body.get("tags") or []:
            cleaned = clean_line(raw, 1, TAG_MAX)
            if cleaned is None:
                refused(handler, 422, "tag_invalid")
                return True
            if cleaned.lower() not in (w.lower() for w in wanted):
                wanted.append(cleaned)
        if len(wanted) > TAGS_PER_ROUND:
            refused(handler, 409, "tag_limit")
        else:
            REVIEW["tags"][(slug, on_round[1], n)] = wanted
            handler.reply(200, {"round": n, "tags": sorted_tags(wanted)})
        return True
    if comment and method in ("PATCH", "DELETE"):
        found = next(
            (c for c in REVIEW["comments"] if c["id"] == comment[1] and c["_team"] == slug), None
        )
        if found is None or found["match_id"] not in seen:
            refused(handler, 404, "comment_not_found")
        elif method == "PATCH":
            text = clean_body(body.get("body"))
            if found["_author"] != ME_USER or not can(team, "review.comment"):
                refused(handler, 403, "forbidden")
            elif text is None:
                refused(handler, 422, "comment_invalid")
            else:
                found["body"] = text
                found["edited_at"] = now
                handler.reply(200, comment_out(team, found))
        elif not comment_out(team, found)["can_delete"]:
            refused(handler, 403, "forbidden")
        else:
            REVIEW["comments"].remove(found)
            handler.reply(204)
        return True
    if playlist is None:
        handler.reply(404, {"detail": "not found"})
        return True
    if not can(team, "review.manage"):
        refused(handler, 403, "forbidden")
        return True

    def several(asked: Any) -> list[tuple[str, int]] | None:
        """The rounds of the body, all of the team's; `None` once refused."""
        refs = [(str(r.get("match_id")), r.get("round")) for r in asked]
        return refs if all(round_ok(m, n) for m, n in refs) else None

    if playlist[1] is None and method == "POST":
        name = clean_line(body.get("name"), 1, 80)
        about = clean_line(body.get("description", ""), 0, 280)
        if name is None:
            refused(handler, 422, "name_invalid")
        elif about is None:
            refused(handler, 422, "description_invalid")
        elif sum(1 for p in REVIEW["playlists"] if p["_team"] == slug) >= 50:
            refused(handler, 409, "playlist_limit")
        elif (first := several(body.get("rounds") or [])) is not None:
            made = {"id": str(uuid.uuid4()), "_team": slug, "name": name, "description": about,
                    "created_at": now, "updated_at": now,
                    "_rounds": list(dict.fromkeys(first))}  # fmt: skip
            REVIEW["playlists"].append(made)
            handler.reply(201, playlist_out(team, made))
        return True
    found_p = next(
        (p for p in REVIEW["playlists"] if p["id"] == playlist[1] and p["_team"] == slug), None
    )
    if found_p is None:
        refused(handler, 404, "playlist_not_found")
        return True
    part = playlist[2]
    if part is None and method == "PATCH":
        name, about = body.get("name"), body.get("description")
        clean_name = None if name is None else clean_line(name, 1, 80)
        clean_about = None if about is None else clean_line(about, 0, 280)
        if name is not None and clean_name is None:
            refused(handler, 422, "name_invalid")
        elif about is not None and clean_about is None:
            refused(handler, 422, "description_invalid")
        else:
            found_p["name"] = clean_name or found_p["name"]
            if clean_about is not None:
                found_p["description"] = clean_about
            found_p["updated_at"] = now
            handler.reply(200, playlist_out(team, found_p))
    elif part is None and method == "DELETE":
        REVIEW["playlists"].remove(found_p)
        handler.reply(204)
    elif part == "/rounds/batch" and method == "POST":
        added = several(body.get("rounds") or [])
        if added is not None:
            together = list(dict.fromkeys(found_p["_rounds"] + added))
            if len(together) > 100:
                refused(handler, 409, "playlist_full")
                return True
            found_p["_rounds"] = together
            found_p["updated_at"] = now
            handler.reply(200, playlist_out(team, found_p))
    elif part == "/rounds" and method == "POST":
        match_id, number = str(body.get("match_id", "")), body.get("round")
        if not isinstance(number, int):
            handler.reply(422, {"detail": [{"loc": ["body", "round"]}]})
        elif round_ok(match_id, number):
            if (match_id, number) not in found_p["_rounds"]:
                if len(found_p["_rounds"]) >= 100:
                    refused(handler, 409, "playlist_full")
                    return True
                found_p["_rounds"].append((match_id, number))
                found_p["updated_at"] = now
            handler.reply(200, playlist_out(team, found_p))
    elif part and part.startswith("/rounds/") and method == "DELETE":
        key = (playlist[3], int(playlist[4]))
        if key in found_p["_rounds"]:
            found_p["_rounds"].remove(key)
            found_p["updated_at"] = now
        handler.reply(204)
    elif part == "/order" and method == "PUT":
        given = [(str(r.get("match_id")), r.get("round")) for r in body.get("rounds") or []]
        visible = [r for r in found_p["_rounds"] if r[0] in seen]
        if len(set(given)) != len(given) or set(given) != set(visible):
            refused(handler, 422, "order_invalid")
        else:
            found_p["_rounds"] = given + [r for r in found_p["_rounds"] if r[0] not in seen]
            found_p["updated_at"] = now
            handler.reply(200, playlist_out(team, found_p))
    else:
        handler.reply(404, {"detail": "not found"})
    return True


# A team's stratbook (`docs/contrat-api-stratbook.md` in the HQ) and the clips its lineups carry
# (`docs/contrat-api-clips.md`): lineups on two maps of Northwind (the owner writes them) and one
# of Ashgrove (a viewer only reads). A clip sent here is kept in memory, `pending` for a few
# seconds then `ready` and played back with range requests; the seeded `ready` clip has a
# thumbnail and no file (503 `store_unavailable`). `/mock/clips/off` closes the sending of clips
# (an instance without a clip store), `/mock/clips/on` opens it again. Strats and execs: a few of
# Northwind's on Mirage and Inferno and one each of Ashgrove's, with the API's refusals.
STRATBOOK_MAPS = [*MAPS, "de_overpass", "de_vertigo", "de_cache"]
LINEUP_CHOICES = {
    "side": ("T", "CT"),
    "site": ("A", "B", "mid"),
    "grenade": ("smoke", "flash", "molotov", "he"),
    "throw": ("stand", "jump", "run", "walk", "runjump"),
}
SETPOS = re.compile(r"setpos( -?\d+(\.\d+)?){3}; ?setang( -?\d+(\.\d+)?){2,3}")
LINEUPS_MAX = 300
PLANS_MAX = 150
STRAT_KINDS = ("default", "pistol", "eco", "antieco", "force", "retake")
GAME_ROLES = ("igl", "entry", "awp", "support", "lurker", "anchor", "rotator")
CLIP_MAX = 30_000_000
CLIP_PENDING = 6.0
CLIPS_STATE = {"off": False}
CLIPS: dict[str, dict[str, Any]] = {}
LINEUPS: list[dict[str, Any]] = []
STRATS: list[dict[str, Any]] = []
EXECS: list[dict[str, Any]] = []
THUMBNAIL = (
    "/9j/4AAQSkZJRgABAgAAAQABAAD//gAPTGF2YzYzLjEuMTAyAP/bAEMACD4+ST5JVVVVVVVVZF1kaGhoZGRkZGho"
    "aHBwcIODg3BwcGhocHB8fIODj5OPh4eDh5OTm5uburqystnZ4P/////EAFIAAAMBAQEBAAAAAAAAAAAAAAACAwEF"
    "BgcBAQEBAAAAAAAAAAAAAAAAAAABAhABAAAAAAAAAAAAAAAAAAAAABEBAAAAAAAAAAAAAAAAAAAAAP/AABEIACQA"
    "QAMBEgACEgADEgD/2gAMAwEAAhEDEQA/APlJmhgUMKCpgBQwAqYAVaAGAAAAPPGQBUygKmAFDACpgA7QAAAAAHCA"
    "AuABYAC4AFgAHAAAAAAD/9k="
)  # a 64 x 36 grey JPEG


def seed_clip(n: int, slug: str, state: str, reason: str | None = None) -> str:
    clip_id = mock_id(41, n)
    CLIPS[clip_id] = {"_team": slug, "_state": state, "reason": reason, "_data": None}
    return clip_id


def seed_stratbook() -> None:
    CLIPS.clear()
    LINEUPS.clear()
    STRATS.clear()
    EXECS.clear()
    rows: list[tuple[Any, ...]] = [
        ("northwind", "de_mirage", "T", "A", "smoke", "jump", "Stairs from T spawn", "Kestrel",
         "Left corner of the T spawn dumpster", "Top of the antenna, one notch left",
         "setpos -1230.5 -1140 -103.97; setang -38.5 -165.2", "https://example.com/watch?v=stairs", ("ready", None)),
        ("northwind", "de_mirage", "T", "A", "smoke", "stand", "Jungle from the palace exit", "you",
         "Against the right wall of the palace exit", "The gap between the two roofs", None, None, ("pending", None)),
        ("northwind", "de_mirage", "T", "A", "flash", "run", "Pop flash over A ramp", "Brindle",
         "Three steps behind the ramp box", "Above the lamp", None, None, ("rejected", "too_long")),
        ("northwind", "de_mirage", "T", "mid", "smoke", "jump", "Window from T spawn", None,
         "Back of the spawn, on the manhole", "", "setpos 1422 -367 -103.97; setang -27.9 -173.6 0", None, None),
        ("northwind", "de_mirage", "CT", "B", "molotov", "stand", "Apartments from B site", "Kestrel",
         "Behind the bench", "Top left of the apartments door", None, "https://example.com/b-molly", None),
        ("northwind", "de_mirage", "CT", "A", "he", "walk", "Ramp from CT stairs", "Oxide", "", "", None, None, None),
        ("northwind", "de_inferno", "T", "B", "smoke", "stand", "CT from the top of banana", "Kestrel",
         "On the sandbags at the top of banana", "The tip of the left roof", None, None, None),
        ("northwind", "de_inferno", "CT", "B", "molotov", "runjump", "Banana from the site", "Brindle",
         "Next to the fountain", "Over the wall, at the chimney", None, None, None),
        ("ashgrove", "de_ancient", "T", "B", "smoke", "jump", "Cave from the T ramp", "Juno",
         "Right corner of the ramp", "The second branch", "setpos 10.5 -2200 30; setang -30 90", None, None),
    ]  # fmt: skip
    for n, (slug, map_, side, site, grenade, throw, title, author, from_, aim, pos, url, clip) in enumerate(rows):  # fmt: skip
        at = iso(NOW - dt.timedelta(days=n + 1))
        LINEUPS.append({
            "id": mock_id(40, n), "_team": slug, "map": map_, "side": side, "site": site,
            "grenade": grenade, "throw": throw, "title": title, "from_text": from_, "aim_text": aim,
            "setpos": pos, "video_url": url, "author_name": author, "created_at": at, "updated_at": at,
            "clip_id": seed_clip(n, slug, *clip) if clip else None,
        })  # fmt: skip
    role = lambda name: {"kind": "role", "role": name}  # noqa: E731
    brindle = {"kind": "player", "user_id": mock_id(31, 2), "name": "Brindle"}
    gone = {"kind": "player", "user_id": mock_id(31, 9), "name": "Halden"}  # left the roster
    strats: list[tuple[Any, ...]] = [
        ("de_ancient", "T", "default", "Default, cave control first", "Juno", [], "", [(role("igl"), "Take cave with two, hold mid with one")], "ashgrove"),
        ("de_mirage", "T", "default", "Default 1-3-1, late A split", "Kestrel", ["default", "late round"],
         "Call the split at 0:45 at the latest. If mid is lost early, regroup B apartments.",
         [(role("igl"), "Hold top mid with the AWP's cover, call the pace"),
          (role("awp"), "Peek mid from T ramp after the window smoke"),
          (brindle, "Lurk B apartments, show presence at 1:20"),
          (None, "Trade in pairs on the A split, palace and ramp together")]),
        ("de_mirage", "T", "pistol", "Pistol: B rush with two flashes", "you", ["pistol"], "",
         [(role("entry"), "First out of apartments, clear bench"),
          (role("support"), "Pop flash over the apartments wall"),
          (gone, "Plant for short, default spot")]),
        ("de_mirage", "CT", "retake", "A retake from CT and jungle", None, [], "Wait for the two smokes before peeking.",
         [(role("rotator"), "Smoke stairs from CT"), (role("anchor"), "Call the bomb's side")]),
        ("de_inferno", "T", "eco", "Eco: banana control then B stack", "Brindle", ["eco"], "", [(None, "Five banana, one molotov for car")]),
    ]  # fmt: skip
    for n, (map_, side, kind, title, author, tags, notes, steps, *team) in enumerate(strats):
        at = iso(NOW - dt.timedelta(days=n + 2))
        STRATS.append({
            "id": mock_id(42, n), "_team": team[0] if team else "northwind", "map": map_, "side": side, "kind": kind,
            "title": title, "steps": [{"who": who, "text": text} for who, text in steps],
            "notes": notes, "tags": tags, "clip_id": None, "video_url": None,
            "author_name": author, "created_at": at, "updated_at": at,
        })  # fmt: skip
    execs: list[tuple[Any, ...]] = [
        ("de_ancient", "T", "B", "B through cave", "0:50", "Juno", None, [(role("support"), "Smoke cave", mock_id(40, 8))], [], "ashgrove"),
        ("de_mirage", "T", "A", "A execute, three smokes", "1:15", "Kestrel", "https://example.com/a-exec",
         [(role("support"), "Smoke stairs", mock_id(40, 0)), (brindle, "Smoke jungle", mock_id(40, 1)),
          (role("entry"), "Pop flash and go first off the ramp", mock_id(40, 2)), (role("lurker"), "Hold palace for the late flank", None)],
         ["Smokes land together on the IGL's count", "Flash, then ramp and palace go at once", "Plant for jungle, two players under palace"]),
        ("de_mirage", "CT", "B", "B site crossfire on contact", "", "Oxide", None,
         [(role("anchor"), "Molotov apartments on the first sound", mock_id(40, 4)), (None, "Fall back to market after the first kill", None)], []),
    ]  # fmt: skip
    for n, (map_, side, site, title, timing, author, url, tasks, steps, *team) in enumerate(execs):
        at = iso(NOW - dt.timedelta(days=n + 3))
        EXECS.append({
            "id": mock_id(43, n), "_team": team[0] if team else "northwind", "map": map_, "side": side, "site": site,
            "title": title, "timing": timing, "steps": steps, "notes": "",
            "tasks": [{"who": who, "text": text, "lineup_id": lineup} for who, text, lineup in tasks],
            "clip_id": None, "video_url": url, "author_name": author, "created_at": at, "updated_at": at,
        })  # fmt: skip


def clip_state(clip: dict[str, Any]) -> str:
    if clip["_state"] == "pending" and time.time() >= clip.get("_ready_at", float("inf")):
        clip["_state"] = "ready"
    return str(clip["_state"])


def lineup_out(lineup: dict[str, Any]) -> dict[str, Any]:
    clip = CLIPS.get(lineup["clip_id"] or "")
    carried = clip and {
        "id": lineup["clip_id"],
        "status": clip_state(clip),
        "duration_ms": 14200 if clip_state(clip) == "ready" else None,
        "has_thumbnail": clip_state(clip) == "ready",
    }
    return {k: v for k, v in lineup.items() if not k.startswith("_")} | {"clip": carried}


def clip_refusal(handler: Handler, team: dict[str, Any]) -> str | None:
    if CLIPS_STATE["off"]:
        return "off"
    if handler.demo():
        return "demo"
    return None if can(team, "stratbook.edit") and can(team, "matches.read") else "forbidden"


def send_bytes(handler: Handler, data: bytes, kind: str) -> None:
    """A clip or its thumbnail, with the range requests a video player makes."""
    start, end, status = 0, len(data) - 1, 200
    if asked := re.fullmatch(r"bytes=(\d*)-(\d*)", handler.headers.get("range") or ""):
        if asked[1]:
            start, end = int(asked[1]), min(int(asked[2] or end), end)
        elif asked[2]:
            start = max(len(data) - int(asked[2]), 0)
        if start > end:
            return handler.reply(416, headers={"content-range": f"bytes */{len(data)}"})
        status = 206
    handler.send_response(status)
    handler.send_header("content-type", kind)
    handler.send_header("accept-ranges", "bytes")
    handler.send_header("cache-control", "private, no-cache")
    handler.send_header("x-content-type-options", "nosniff")
    if status == 206:
        handler.send_header("content-range", f"bytes {start}-{end}/{len(data)}")
    handler.send_header("content-length", str(end - start + 1))
    handler.end_headers()
    handler.wfile.write(data[start : end + 1])


def stratbook_get(handler: Handler, team: dict[str, Any], rest: str, query: str) -> bool:
    """`GET` of the stratbook, its lineups and the team's clips; `False` for any other path."""
    clip = re.fullmatch(r"/clips(?:/([^/]+)(/thumbnail)?)?", rest)
    plans = {"/stratbook/lineups": LINEUPS, "/stratbook/strats": STRATS, "/stratbook/execs": EXECS}
    if not (clip or rest == "/stratbook" or rest in plans):
        return False
    slug = team["slug"]
    if clip and clip[1]:
        found = CLIPS.get(clip[1])
        readable = found and found["_team"] == slug and can(team, "matches.read")
        if not found or not readable or clip_state(found) != "ready":
            refused(handler, 404, "clip_not_found")
        elif clip[2]:
            send_bytes(handler, base64.b64decode(THUMBNAIL), "image/jpeg")
        elif found["_data"] is None:
            refused(handler, 503, "store_unavailable")
        else:
            send_bytes(handler, found["_data"], found["_kind"])
        return True
    if not can(team, "matches.read"):
        refused(handler, 403, "forbidden")
    elif clip:
        items = [
            {"id": i, "state": clip_state(c), "reason": c["reason"]}
            for i, c in CLIPS.items()
            if c["_team"] == slug
        ]
        handler.reply(200, {
            "items": items, "max_clip_bytes": CLIP_MAX, "max_seconds": 30,
            "can_edit": can(team, "stratbook.edit"), "refusal": clip_refusal(handler, team),
        })  # fmt: skip
    elif rest == "/stratbook":
        counts = {
            kind: [x["map"] for x in rows if x["_team"] == slug]
            for kind, rows in (("lineups", LINEUPS), ("strats", STRATS), ("execs", EXECS))
        }
        maps = [
            {"map": m} | {kind: found_.count(m) for kind, found_ in counts.items()}
            for m in STRATBOOK_MAPS
            if any(m in found_ for found_ in counts.values())
        ]
        can_edit = can(team, "stratbook.edit") and not handler.demo()
        roster = [
            {"user_id": m["user_id"], "name": m["display_name"]}
            for m in team["_members"]
            if m["roster"] and m["agreed"] and can_edit
        ]
        handler.reply(200, {"can_edit": can_edit, "maps": maps, "roster": roster})
    else:
        map_ = urllib.parse.parse_qs(query).get("map", [""])[0]
        if map_ not in STRATBOOK_MAPS:
            refused(handler, 422, "map_invalid")
        else:
            found_ = [x for x in plans[rest] if x["_team"] == slug and x["map"] == map_]
            found_.sort(key=lambda x: x["created_at"], reverse=True)
            handler.reply(200, [lineup_out(x) for x in found_])
    return True


def lineup_refusal(team: dict[str, Any], body: dict[str, Any], current: str | None) -> str | None:
    """Why a lineup is refused, the texts cleaned in place; `None` when it may be kept."""
    if body.get("map") not in STRATBOOK_MAPS or any(
        body.get(k) not in LINEUP_CHOICES[k] for k in ("side", "site")
    ):
        return "map_invalid"
    title = clean_line(body.get("title"), 1, 80)
    if title is None:
        return "title_invalid"
    texts = [clean_line(body.get(k, ""), 0, 200) for k in ("from_text", "aim_text")]
    if None in texts or any(body.get(k) not in LINEUP_CHOICES[k] for k in ("grenade", "throw")):
        return "text_invalid"
    pos = body.get("setpos")
    if pos is not None and not (isinstance(pos, str) and len(pos) <= 120 and SETPOS.fullmatch(pos)):
        return "setpos_invalid"
    url = body.get("video_url")
    if url is not None and not (
        isinstance(url, str) and len(url) <= 300 and re.fullmatch(r"https://[^\s/]\S*", url)
    ):
        return "url_invalid"
    clip_id = body.get("clip_id")
    if clip_id is not None:
        if CLIPS.get(clip_id, {}).get("_team") != team["slug"]:
            return "clip_not_found"
        if any(x["clip_id"] == clip_id and x["id"] != current for x in LINEUPS + STRATS + EXECS):
            return "clip_in_use"
    body.update(title=title, from_text=texts[0], aim_text=texts[1])
    return None


def clean_who(team: dict[str, Any], who: Any, kept: dict[str, Any] | None) -> Any:
    """Who a step is for as the API keeps it (the name of a player on the roster who agreed to the
    team, or the one the element already keeps); `False` for 'who_invalid'."""
    if who is None:
        return None
    if not isinstance(who, dict):
        return False
    if who.get("kind") == "role":
        return {"kind": "role", "role": who["role"]} if who.get("role") in GAME_ROLES else False
    on_roster = next(
        (
            m
            for m in team["_members"]
            if m["roster"] and m["agreed"] and m["user_id"] == who.get("user_id")
        ),
        None,
    )
    if who.get("kind") == "player" and on_roster:
        return {"kind": "player", "user_id": on_roster["user_id"], "name": on_roster["display_name"]}  # fmt: skip
    rows = [*kept.get("steps", []), *kept.get("tasks", [])] if kept else []
    named = (r["who"] for r in rows if r["who"] and r["who"]["kind"] == "player")
    wanted = who.get("user_id") if who.get("kind") == "player" else None
    return next((w for w in named if w["user_id"] == wanted), False)


def plan_refusal(
    team: dict[str, Any], kind: str, body: dict[str, Any], kept: dict[str, Any] | None
) -> str | None:
    """Why a strat or an exec is refused, cleaned in place; `None` when it may be kept."""
    sites = LINEUP_CHOICES["site"] if kind == "execs" else (None,)
    if (
        body.get("map") not in STRATBOOK_MAPS
        or body.get("side") not in LINEUP_CHOICES["side"]
        or body.get("site") not in sites
    ):
        return "map_invalid"
    title = clean_line(body.get("title"), 1, 80)
    if title is None:
        return "title_invalid"
    notes = body.get("notes", "")
    notes = notes.replace("\r\n", "\n").replace("\r", "\n") if isinstance(notes, str) else None
    url = body.get("video_url")
    rows, tags = body.get("tasks" if kind == "execs" else "steps", []), body.get("tags", [])
    lines = body.get("steps", []) if kind == "execs" else []
    timing = clean_line(body.get("timing", ""), 0, 40)
    if (
        not isinstance(notes, str) or len(notes.strip()) > 2000 or UNSAFE.search(notes)
        or not all(isinstance(x, list) and len(x) <= 12 for x in (rows, lines)) or timing is None
        or not all(isinstance(r, dict) for r in rows)
        or None in (texts := [clean_line(r.get("text"), 1, 200) for r in rows])
        or None in (lines := [clean_line(x, 1, 200) for x in lines])
        or not isinstance(tags, list) or len(tags) > 8
        or None in (tags := [clean_line(x, 1, 24) for x in tags])
        or len({str(x).lower() for x in tags}) < len(tags)
        or (kind == "strats" and body.get("kind") not in STRAT_KINDS)
    ):  # fmt: skip
        return "text_invalid"
    if url is not None and not (
        isinstance(url, str) and len(url) <= 300 and re.fullmatch(r"https://[^\s/]\S*", url)
    ):
        return "url_invalid"
    who = [clean_who(team, r.get("who"), kept) for r in rows]
    if any(w is False for w in who):
        return "who_invalid"
    on_map = {x["id"] for x in LINEUPS if x["_team"] == team["slug"] and x["map"] == body["map"]}
    if kind == "execs" and any(r.get("lineup_id") not in (None, *on_map) for r in rows):
        return "lineup_invalid"
    clip_id = body.get("clip_id")
    if clip_id is not None:
        if CLIPS.get(clip_id, {}).get("_team") != team["slug"]:
            return "clip_not_found"
        current = kept["id"] if kept else None
        if any(x["clip_id"] == clip_id and x["id"] != current for x in LINEUPS + STRATS + EXECS):
            return "clip_in_use"
    new = [{"who": w, "text": text} for w, text in zip(who, texts, strict=True)]
    if kind == "execs":
        for task, row in zip(new, rows, strict=True):
            task["lineup_id"] = row.get("lineup_id")
        body.update(tasks=new, steps=lines, timing=timing)
    else:
        body.update(steps=new, tags=tags)
    body.update(title=title, notes=notes.replace("\r\n", "\n").strip(" \t\n"))
    return None


PLAN_FIELDS = {
    "strats": ("map", "side", "kind", "title", "steps", "notes", "tags", "clip_id", "video_url"),
    "execs": ("map", "side", "site", "title", "timing", "tasks", "steps", "notes", "clip_id", "video_url"),
}  # fmt: skip


def plan_write(
    handler: Handler, team: dict[str, Any], method: str, kind: str, target: str | None,
    body: dict[str, Any],
) -> None:  # fmt: skip
    """The writes of a team's strats and execs, each sent whole."""
    rows = STRATS if kind == "strats" else EXECS
    slug = team["slug"]
    kept = next((x for x in rows if x["_team"] == slug and x["id"] == target), None)
    if (target is None) != (method == "POST") or method not in ("POST", "PUT", "DELETE"):
        handler.reply(405, {"detail": "method not allowed"})
    elif target and kept is None:
        refused(handler, 404, "strat_not_found" if kind == "strats" else "exec_not_found")
    elif method == "DELETE":
        assert kept is not None
        CLIPS.pop(kept["clip_id"] or "", None)
        rows.remove(kept)
        handler.reply(204)
    elif kept is None and sum(x["_team"] == slug for x in rows) >= PLANS_MAX:
        refused(handler, 409, "stratbook_full")
    elif code := plan_refusal(team, kind, body, kept):
        refused(handler, 404 if code == "clip_not_found" else 409 if code == "clip_in_use" else 422, code)  # fmt: skip
    else:
        new = {k: body.get(k) for k in PLAN_FIELDS[kind]} | {"updated_at": iso(dt.datetime.now(dt.UTC))}  # fmt: skip
        if kept is None:
            kept = {"id": str(uuid.uuid4()), "_team": slug, "author_name": "you", "created_at": new["updated_at"]}  # fmt: skip
            rows.append(kept)
        elif kept["clip_id"] != new["clip_id"]:  # a replaced clip goes with its file
            CLIPS.pop(kept["clip_id"] or "", None)
        kept.update(new)
        handler.reply(201 if method == "POST" else 200, lineup_out(kept))


def stratbook_write(
    handler: Handler, team: dict[str, Any], method: str, rest: str, body: dict[str, Any]
) -> bool:
    """The writes of the lineups, strats and execs, and `DELETE /clips/<id>`; `False` for any
    other path."""
    lineup = re.fullmatch(r"/stratbook/lineups(?:/([^/]+))?", rest)
    plan = re.fullmatch(r"/stratbook/(strats|execs)(?:/([^/]+))?", rest)
    clip = re.fullmatch(r"/clips/([^/]+)", rest)
    if not (lineup or plan or (clip and method == "DELETE")):
        return False
    slug = team["slug"]
    if not (can(team, "stratbook.edit") and can(team, "matches.read")):
        refused(handler, 403, "forbidden")
        return True
    if clip:
        if CLIPS.get(clip[1], {}).get("_team") != slug:
            refused(handler, 404, "clip_not_found")
            return True
        del CLIPS[clip[1]]
        for x in LINEUPS + STRATS + EXECS:
            x["clip_id"] = None if x["clip_id"] == clip[1] else x["clip_id"]
        handler.reply(204)
        return True
    if plan:
        plan_write(handler, team, method, plan[1], plan[2], body)
        return True
    assert lineup is not None
    kept = next((x for x in LINEUPS if x["_team"] == slug and x["id"] == lineup[1]), None)
    if (lineup[1] is None) != (method == "POST") or method not in ("POST", "PUT", "DELETE"):
        handler.reply(405, {"detail": "method not allowed"})
    elif lineup[1] and kept is None:
        refused(handler, 404, "lineup_not_found")
    elif method == "DELETE":
        assert kept is not None
        CLIPS.pop(kept["clip_id"] or "", None)
        LINEUPS.remove(kept)
        for task in (t for x in EXECS for t in x["tasks"]):  # the tasks keep their text
            task["lineup_id"] = None if task["lineup_id"] == kept["id"] else task["lineup_id"]
        handler.reply(204)
    elif kept is None and sum(x["_team"] == slug for x in LINEUPS) >= LINEUPS_MAX:
        refused(handler, 409, "stratbook_full")
    elif code := lineup_refusal(team, body, lineup[1]):
        refused(handler, 404 if code == "clip_not_found" else 409 if code == "clip_in_use" else 422, code)  # fmt: skip
    else:
        fields = ("map", "side", "site", "grenade", "throw", "title", "from_text", "aim_text", "setpos", "clip_id", "video_url")  # fmt: skip
        new = {k: body.get(k) for k in fields} | {"updated_at": iso(dt.datetime.now(dt.UTC))}
        if kept is None:
            kept = {"id": str(uuid.uuid4()), "_team": slug, "author_name": "you", "created_at": new["updated_at"]}  # fmt: skip
            LINEUPS.append(kept)
        elif kept["clip_id"] != new["clip_id"]:  # a replaced clip goes with its file
            CLIPS.pop(kept["clip_id"] or "", None)
        if kept.get("map") not in (None, new["map"]):  # moved to another map: as a deletion
            for task in (t for x in EXECS for t in x["tasks"] if t["lineup_id"] == kept["id"]):
                task["lineup_id"] = None
        kept.update(new)
        handler.reply(201 if method == "POST" else 200, lineup_out(kept))
    return True


def receive_clip(handler: Handler, path: str) -> bool:
    """`POST /teams/<slug>/clips`: the raw file as the body; `False` for any other path."""
    found = re.fullmatch(r"/teams/([^/]+)/clips", path)
    if not found:
        return False
    team = TEAMS.get(urllib.parse.unquote(found[1]).lower())
    size = handler.headers.get("content-length")

    def no(status: int, reason: str) -> bool:
        handler.close_connection = True  # the body is not read
        handler.reply(status, {"detail": {"reason": reason}})
        return True

    if not handler.signed_in():
        handler.close_connection = True
        handler.reply(401, {"detail": "not signed in"})
        return True
    if team is None or mine(team) is None:
        return no(404, "team_not_found")
    if must_agree(team) and not handler.demo():
        return no(403, "team_consent_required")
    if refusal := clip_refusal(handler, team):
        return no(503 if refusal == "off" else 403, refusal)
    if size is None:
        return no(411, "length_required")
    if int(size) > CLIP_MAX:
        return no(413, "too_large")
    if sum(c["_team"] == team["slug"] and clip_state(c) == "pending" for c in CLIPS.values()) >= 3:
        return no(429, "busy")
    data = handler.rfile.read(int(size))
    kind = "video/mp4" if data[4:8] == b"ftyp" else "video/webm" if data[:4] == b"\x1aE\xdf\xa3" else None  # fmt: skip
    if kind is None:
        handler.reply(422, {"detail": {"reason": "not_a_video"}})
        return True
    clip_id = str(uuid.uuid4())
    CLIPS[clip_id] = {
        "_team": team["slug"], "_state": "pending", "reason": None, "_data": data, "_kind": kind,
        "_ready_at": time.time() + CLIP_PENDING,
    }  # fmt: skip
    handler.reply(202, {"clip_id": clip_id})
    return True


reset_teams("owner")


def find_source(source_id: str) -> dict[str, Any] | None:
    return next((p for p in PLAYERS if p["source"] and p["source"]["id"] == source_id), None)


# Habits over 30 days (`GET /me/habits`, lots G and G2; `apps/api/src/untraded_api/habits.py`).
# `/mock/habits/<state>` switches what the page shows (see `HABIT_STATES`); `PUT
# /me/settings/habits` keeps the player's reference, mode and manual bands in memory.
HABIT_STATES = (
    "habits", "unplaced", "few", "fewpremier", "noband", "unpublished", "none", "top",
    "faceit", "both", "faceitfew", "faceitnoband", "faceitunpublished", "faceitoff",
)  # fmt: skip
"""`habits` (the default): habits in every family, some placed; `unplaced`: no band can place a
player yet (`percentile_reason`); `few`: fewer than 8 matches; `fewpremier`: enough matches but
fewer than 8 Premier ones served by Valve (only positions); `top`: the player's band is the highest
published, so "level above" falls back on it (`reference_fallback`); `noband`: no Premier rating and no
band chosen; `unpublished`: a band this instance does not publish; `none`: nothing stands out.
FACEIT (lot G2): `faceit`: a FACEIT-only player, compared in their ELO band; `both`: Premier and
FACEIT matches (auto takes FACEIT, with more; the page offers both); `faceitfew`: fewer than 8
checked FACEIT matches; `faceitnoband`: no known ELO and none chosen; `faceitunpublished`: an ELO
band this instance does not publish; `faceitoff`: the instance has no FACEIT key (FACEIT is
compared, as the mode played most, but nothing can be checked)."""
HABIT_STATE: dict[str, Any] = {
    "state": "habits", "reference": "level", "band": None, "mode": "auto", "faceit_band": None,
}  # fmt: skip
HABIT_BANDS = list(range(5000, 30001, 2500))
"""The Premier bands this mock publishes (`level_reference`), for the manual choice."""
HABIT_ELO_BANDS = list(range(500, 3751, 250))
"""The FACEIT ELO bands this mock publishes."""
HABIT_MODES = {
    # state: comparable Premier matches, comparable FACEIT matches
    "few": (3, 0), "fewpremier": (3, 0), "faceit": (0, 13), "both": (9, 12), "faceitfew": (0, 3),
    "faceitnoband": (0, 11), "faceitunpublished": (0, 11), "faceitoff": (0, 0),
}  # fmt: skip
HABIT_CATALOGUE = [
    # metric, family, unit, direction, value, median, percentile, cases, rounds, cost
    # Of the 212, 85 with a teammate alive to trade, five a match as the sessions say.
    ("trade.traded_death_pct", "duels", "share", "low_is_bad", 0.35, 0.44, 12, 212, 85, 16.3),
    ("duel.opening_success_pct", "duels", "share", "low_is_bad", 0.38, 0.5, 18, 96, 60, 11.5),
    ("duel.lost_without_damage_pct", "duels", "share", "high_is_bad", 0.36, 0.28, 22, 140, 50, 11.2),
    ("duel.nearest_teammate_at_death", "duels", "units", "high_is_bad", 812.0, 640.0, 24, 212, 212, 57.0),
    ("eco.equipment_lost_at_death", "economy", "dollars", "high_is_bad", 4380.0, 3720.0, 20, 212, 212, 37.6),
    ("clutch.win_pct", "economy", "share", "low_is_bad", 0.12, 0.22, None, 41, 36, 4.1),
]  # fmt: skip
HABIT_SPOTS = [("de_mirage", "T", "Apartments", 0.38, 9, 5.3), ("de_inferno", "CT", "BombsiteB", 0.31, 6, 2.1)]  # fmt: skip


HABIT_PROOFS = {
    "trade.traded_death_pct": "trade.untraded_deaths",
    "duel.opening_success_pct": "duel.opening_deaths",
    "duel.nearest_teammate_at_death": "trade.isolated_deaths",
    "clutch.win_pct": "clutch.clutches_lost",
}
"""The rule whose moments show a habit, for those a replay can show."""


def habit_evidence(
    seed: int, count: int, metric: str, map_: str | None = None, side: str | None = None
) -> list[dict[str, Any]]:
    """Rounds of the player's ready matches of the last 30 days (on `map_` and `side` when given),
    most recent first: rounds that show the habit, one in each match."""
    recent = [
        m
        for m in MATCHES
        if m["status"] == "ready"
        and dt.datetime.fromisoformat(m["played_at"].replace("Z", "+00:00"))
        >= NOW - dt.timedelta(days=30)
        and map_ in (None, m["map"])
    ]
    picks = [recent[(seed + 3 * i) % len(recent)] for i in range(count)]
    found: list[dict[str, Any]] = []
    for i, m in enumerate(picks):
        rounds = [
            n for n in range(1, m["rounds_played"] + 1) if side in (None, "CT" if n <= 12 else "T")
        ]
        if REPLAYS:
            told = {n: FACTS[plan(m)[n - 1]] for n in rounds}
            rule = HABIT_PROOFS.get(metric)
            rounds = (
                [n for n in rounds if told[n]["proofs"][rule]]
                if rule
                else [n for n in rounds if told[n]["death"]]
            )
        rounds = [n for n in rounds if {"match_id": m["id"], "round": n} not in found]
        if rounds:
            found.append({"match_id": m["id"], "round": rounds[(seed * 5 + 7 * i) % len(rounds)]})
    return found


def habits_out(reference: str, asked_mode: str = "") -> dict[str, Any]:
    state = HABIT_STATE["state"]
    above = reference == "above"
    premier_n, faceit_n = HABIT_MODES.get(state, (12, 0))
    faceit_off = state == "faceitoff"
    setting = asked_mode or HABIT_STATE["mode"]
    # As `habit_rules.choose_mode`: the setting, else the mode with more comparable matches (FACEIT
    # on a tie), else the one played more (here: FACEIT in the FACEIT states).
    if setting in ("premier", "faceit"):
        mode: str | None = setting
    elif premier_n or faceit_n:
        mode = "faceit" if faceit_n >= premier_n else "premier"
    else:
        mode = "faceit" if state.startswith("faceit") else "premier"
    elo = mode == "faceit"
    if elo:
        width, bands, manual = 250, HABIT_ELO_BANDS, HABIT_STATE["faceit_band"]
        # Without a FACEIT key, the API reads no ELO and ignores a band chosen by hand.
        manual = None if faceit_off else manual
        rated = None if state in ("faceitnoband", "faceitoff") or faceit_n == 0 else 2250
        unpublished = state == "faceitunpublished"
    else:
        width, bands, manual = 2500, HABIT_BANDS, HABIT_STATE["band"]
        rated = None if state == "noband" or (mode is None or premier_n == 0) else 20000
        rated = HABIT_BANDS[-1] if state == "top" else rated
        unpublished = state == "unpublished"
    if manual is not None:
        own, source = manual, "manual"
    elif rated is not None:
        own, source = rated, "faceit" if elo else "premier"
    else:
        own, source = None, None
    published = not unpublished and own is not None
    compared = None if not published else min(own + (width if above else 0), bands[-1])
    band = {
        "low": own,
        "high": own + width if own is not None else None,
        "source": source,
        "unit": "elo" if elo else "rating",
        "used_low": compared - width if compared is not None else None,
        "used_high": compared + 2 * width if compared is not None else None,
        "players": ((64 if above else 81) if elo else (240 if above else 291))
        if compared is not None
        else None,
    }
    compared_matches = faceit_n if elo else premier_n
    matches = 5 if state == "few" else 14 if faceit_off else 17
    few_compared = compared_matches < 8
    # Without a band, why: the instance cannot read ELOs, or the player has none.
    missing = (
        "faceit_unavailable" if faceit_off and elo else "no_band" if own is None else "no_reference"
    )
    habits: list[dict[str, Any]] = []
    not_enough: list[dict[str, str]] = []
    if state not in ("few", "none"):
        for n, (metric_id, family, unit, direction, value, median, pct, cases, rounds, cost) in enumerate(HABIT_CATALOGUE):  # fmt: skip
            if not published or few_compared:
                reason = "too_few_cases" if published else missing
                not_enough.append({"id": metric_id, "reason": reason})
                continue
            if metric_id == "clutch.win_pct" and above:
                not_enough.append({"id": metric_id, "reason": "no_reference"})
                continue
            shift = (1.08 if above else 1.0) * (1.03 if elo else 1.0)
            placed = pct is not None and state != "unplaced"
            habits.append(
                {
                    "id": metric_id, "family": family, "metric_id": metric_id, "version": "1.0.0",
                    "value": value, "median": round(median * shift, 3) if unit == "share" else median * shift,
                    "unit": unit,
                    "percentile": (max(1, pct - 6) if above else pct) if placed else None,
                    "percentile_reason": None if placed else "few_repeat_players",
                    "direction": direction, "cases": cases, "chance": 0.003 + 0.004 * n,
                    "rounds": rounds, "cost": cost * (1.2 if above else 1.0),
                    "map": None, "side": None, "zone": None,
                    "evidence": habit_evidence(n, 6 if n % 3 else 4, metric_id),
                }
            )  # fmt: skip
        not_enough.append(
            {"id": "trade.slow_trade_pct", "reason": "too_few_cases" if published else missing}
        )
        for n, (map_, side, zone, share, deaths, cost) in enumerate(HABIT_SPOTS):
            habits.append(
                {
                    "id": f"pos.recurring_death_spot:{map_}:{side.lower()}:{zone}",
                    "family": "positions", "metric_id": "pos.recurring_death_spot",
                    "version": "1.0.0", "value": share, "median": None, "unit": "share",
                    "percentile": None, "percentile_reason": None, "direction": "high_is_bad",
                    "cases": round(deaths / share), "chance": None, "rounds": deaths,
                    "cost": cost, "map": map_, "side": side, "zone": zone,
                    "evidence": habit_evidence(
                        10 + n, min(deaths, 6), "pos.recurring_death_spot", map_, side
                    ),
                }
            )  # fmt: skip
        habits.sort(key=lambda h: -h["cost"])
    return {
        "window_days": 30,
        "matches": matches,
        "compared_matches": compared_matches,
        "min_matches": 8,
        "mode": mode,
        "faceit_available": not faceit_off,
        "modes": {"premier": premier_n, "faceit": faceit_n},
        "settings": {
            "reference": HABIT_STATE["reference"],
            "mode": HABIT_STATE["mode"],
            "band": HABIT_STATE["band"],
            "faceit_band": HABIT_STATE["faceit_band"],
        },
        "band": band,
        "reference": "above" if above else "level",
        "reference_fallback": above and own is not None and published and own >= bands[-1],
        "habits": habits,
        "not_enough": not_enough,
    }


def top_habit() -> dict[str, Any] | None:
    """The costliest habit, as `GET /sessions/{id}` recalls it (the player's stored reference)."""
    found = habits_out(str(HABIT_STATE["reference"]))
    return (
        found["habits"][0] if found["matches"] >= found["min_matches"] and found["habits"] else None
    )


def habits_get(handler: Handler, path: str, query: str) -> bool:
    if path == "/me/habits":
        params = urllib.parse.parse_qs(query)
        asked = params.get("reference", [""])[0]
        mode = params.get("mode", [""])[0]
        if asked not in ("", "level", "above") or mode not in ("", "premier", "faceit"):
            handler.reply(
                422, {"detail": "reference" if mode in ("", "premier", "faceit") else "mode"}
            )
            return True
        handler.reply(200, habits_out(asked or str(HABIT_STATE["reference"]), mode))
        return True
    if found := re.fullmatch(r"/mock/habits/(\w+)", path):
        if found[1] not in HABIT_STATES:
            handler.reply(404, {"detail": f"states: {', '.join(HABIT_STATES)}"})
            return True
        HABIT_STATE.update(state=found[1], band=None, mode="auto", faceit_band=None)
        handler.reply(303, headers={"location": f"{WEB}/habits"})
        return True
    return False


def habits_put(handler: Handler, path: str, body: dict[str, Any]) -> bool:
    if path != "/me/settings/habits":
        return False
    reference = body.get("reference")
    band = body.get("band")
    mode = body.get("mode", "auto")
    faceit_band = body.get("faceit_band")
    if reference not in ("level", "above") or mode not in ("auto", "premier", "faceit"):
        handler.reply(
            422, {"detail": "reference" if mode in ("auto", "premier", "faceit") else "mode"}
        )
    elif band is not None and (not isinstance(band, int) or band not in HABIT_BANDS):
        handler.reply(422, {"detail": "band_invalid"})
    elif faceit_band is not None and (
        not isinstance(faceit_band, int) or faceit_band not in HABIT_ELO_BANDS
    ):
        handler.reply(422, {"detail": "faceit_band_invalid"})
    else:
        HABIT_STATE.update(reference=reference, band=band, mode=mode, faceit_band=faceit_band)
        handler.reply(204)
    return True


# Counting in the level references (`/me/settings/references`, lot R; `apps/api/src/untraded_api/
# onboarding.py`): the player's choice, kept in memory.
REFERENCES: dict[str, bool] = {"opt_out": False}


def references_put(handler: Handler, path: str, body: dict[str, Any]) -> bool:
    if path != "/me/settings/references":
        return False
    opt_out = body.get("opt_out")
    if not isinstance(opt_out, bool):
        handler.reply(422, {"detail": "opt_out"})
    else:
        REFERENCES["opt_out"] = opt_out
        handler.reply(204)
    return True


# The report that comes to the player (`docs/contrat-api-notifications-forme.md` in the HQ;
# `apps/api/src/untraded_api/notifications.py`). `/mock/notifications/<state>` switches it:
# `new` (the default: both channels offered, nothing on), `on` (both on, two devices), `elsewhere`
# (the app's on, for another device), `nodevice` (on, its last device gone), `paused` (both set up,
# then turned off), `unlinked` (the app's on, Discord not linked), `unreachable` (the bot cannot
# write to the player), `noserver` (the same, on an instance that gives no Discord server),
# `pushonly` and `discordonly` (an instance with the keys of one channel), `off` (without any).
# Discord is not asked: its link comes back linked at once. The other outcomes show on
# `/settings?discord=denied`, `expired`, `unavailable` and `error`. The public key is a real one,
# so that a browser subscribes with it; nobody has its private key, so nothing is ever sent.
NOTIFY_STATES = (
    "new", "on", "elsewhere", "nodevice", "paused", "unlinked", "unreachable", "noserver",
    "pushonly", "discordonly", "off",
)  # fmt: skip
NOTIFY_KEY = (
    "BHzYzSlBbBXMw_KCFWGw5ktWN8SjcBGeTSahWUKBYqu6GCpq37MuVW_fMnl-HDVd4n3saZAKqhHWEyLoyPtzS1Q"
)
NOTIFY: dict[str, Any] = {}
# The test messages asked for: how each will go, and how many more times it is asked for before the
# answer comes. `on` sends; `nodevice` and `unreachable` say so; `unlinked` is a worker without the
# keys; `elsewhere` fails. The fourth is one too many, until the state is set again.
NOTIFY_TESTS: dict[str, dict[str, Any]] = {}
NOTIFY_TEST_OUTCOMES = {
    "nodevice": "no_device",
    "unreachable": "unreachable",
    "noserver": "unreachable",
    "unlinked": "unavailable",
    "elsewhere": "failed",
}


def set_notifications(state: str) -> None:
    def device(n: int, label: str, days: int, sent: int | None) -> dict[str, Any]:
        return {
            "id": mock_id(0x9000, n),
            "label": label,
            "created_at": iso(NOW - dt.timedelta(days=days)),
            "last_ok_at": None if sent is None else iso(NOW - dt.timedelta(days=sent)),
        }

    phone = device(1, "Chrome · Android", 21, 1)
    unknown = device(2, "", 9, None)
    devices = {
        "on": [phone, unknown],
        "elsewhere": [phone],
        "paused": [phone],
        "unlinked": [phone, unknown],
    }.get(state, [])
    linked = state in ("on", "paused", "unreachable", "noserver")
    NOTIFY_TESTS.clear()
    NOTIFY.clear()
    NOTIFY.update(
        locale="en",
        test=NOTIFY_TEST_OUTCOMES.get(state, "sent"),
        push={
            "available": state not in ("discordonly", "off"),
            "enabled": state in ("on", "elsewhere", "nodevice", "unlinked"),
            "devices": devices,
        },
        discord={
            "available": state not in ("pushonly", "off"),
            "enabled": linked and state != "paused",
            "linked": linked,
            "linked_at": iso(NOW - dt.timedelta(days=12)) if linked else None,
            "unreachable": state in ("unreachable", "noserver"),
            "server_url": None if state == "noserver" else "https://discord.gg/untraded-mock",
        },
    )


set_notifications("new")


def notifications_request(
    handler: Handler, method: str, path: str, query: str, body: dict[str, Any]
) -> bool:
    """The routes of `/me/notifications`; `False` for any other path."""
    prefix = "/me/notifications"
    if path != prefix and not path.startswith(f"{prefix}/"):
        return False
    push, on_discord, rest = NOTIFY["push"], NOTIFY["discord"], path[len(prefix) :]
    device = re.fullmatch(r"/push/([0-9a-f-]{36})", rest)
    if (method, rest) == ("GET", ""):
        key = NOTIFY_KEY if push["available"] else None
        shown = {name: value for name, value in NOTIFY.items() if name != "test"}
        handler.reply(200, shown | {"push": push | {"public_key": key}})
    elif (method, rest) == ("POST", "/test"):
        channel = body.get("channel")
        if channel not in ("push", "discord"):
            handler.reply(422, {"detail": "invalid"})
        elif not NOTIFY[channel]["available"]:
            refused(handler, 409, f"{channel}_unavailable")
        elif not NOTIFY[channel]["enabled"]:
            refused(handler, 409, "channel_off")
        elif any(test["left"] > 0 for test in NOTIFY_TESTS.values()):
            refused(handler, 409, "test_waiting")
        elif len(NOTIFY_TESTS) >= 3:
            refused(handler, 429, "rate_limited")
        else:
            kept = str(uuid.uuid4())
            outcome = NOTIFY["test"]
            if channel == "push" and outcome == "unreachable":  # Discord's answer only
                outcome = "sent" if push["devices"] else "no_device"
            NOTIFY_TESTS[kept] = {"outcome": outcome, "left": 2}
            handler.reply(202, {"id": kept})
    elif method == "GET" and rest.startswith("/test/"):
        test = NOTIFY_TESTS.get(rest.removeprefix("/test/"))
        if test is None:
            refused(handler, 404, "test_not_found")
        else:
            test["left"] = max(0, test["left"] - 1)
            handler.reply(200, {"outcome": None if test["left"] else test["outcome"]})
    elif (method, rest) == ("GET", "/discord/link"):
        # The demo account, or an instance without the application, comes back at once.
        outcome = "unavailable"
        if on_discord["available"] and not handler.demo():
            locale = urllib.parse.parse_qs(query).get("locale", ["en"])[0]
            on_discord.update(
                enabled=True, linked=True, linked_at=iso(dt.datetime.now(dt.UTC)), unreachable=False
            )
            NOTIFY["locale"] = locale if locale in ("fr", "en") else "en"
            outcome = "linked"
        handler.reply(303, headers={"location": f"{WEB}/settings?discord={outcome}"})
    elif (method, rest) == ("PUT", ""):
        switches = [body.get("push"), body.get("discord")]
        if (
            body.keys() - {"push", "discord", "locale"}
            or any(value is not None and not isinstance(value, bool) for value in switches)
            or body.get("locale") not in (None, "fr", "en")
        ):
            handler.reply(422, {"detail": "invalid"})
        elif body.get("push") and not push["available"]:
            refused(handler, 409, "push_unavailable")
        elif body.get("discord") and not on_discord["available"]:
            refused(handler, 409, "discord_unavailable")
        elif body.get("discord") and not on_discord["linked"]:
            refused(handler, 409, "discord_not_linked")
        else:
            for channel, value in zip((push, on_discord), switches, strict=True):
                if value is not None:
                    channel["enabled"] = value
            NOTIFY["locale"] = body.get("locale") or NOTIFY["locale"]
            handler.reply(204)
    elif (method, rest) == ("POST", "/push"):
        endpoint, keys = body.get("endpoint"), body.get("keys")
        if not push["available"]:
            refused(handler, 409, "push_unavailable")
        elif not isinstance(endpoint, str) or not endpoint.startswith("https://"):
            refused(handler, 422, "endpoint_invalid")
        elif not isinstance(keys, dict) or not (keys.get("p256dh") and keys.get("auth")):
            refused(handler, 422, "keys_invalid")
        else:
            # The same browser subscribed again is the same device.
            kept = str(uuid.uuid5(uuid.NAMESPACE_URL, endpoint))
            others = [d for d in push["devices"] if d["id"] != kept]
            added = {
                "id": kept,
                "label": browser_label(handler.headers.get("user-agent") or ""),
                "created_at": iso(dt.datetime.now(dt.UTC)),
                "last_ok_at": None,
            }
            push["devices"] = [added, *others][:10]
            handler.reply(201, {"id": kept})
    elif method == "DELETE" and device:
        left = [d for d in push["devices"] if d["id"] != device[1]]
        if len(left) == len(push["devices"]):
            refused(handler, 404, "device_not_found")
        else:
            push["devices"] = left
            handler.reply(204)
    elif (method, rest) == ("DELETE", "/discord"):
        on_discord.update(enabled=False, linked=False, linked_at=None, unreachable=False)
        handler.reply(204)
    else:
        handler.reply(404, {"detail": "not found"})
    return True


def browser_label(agent: str) -> str:
    """A rough `webpush.label`: the browser and its system."""
    browsers = (("Edg/", "Edge"), ("Firefox/", "Firefox"), ("Chrome/", "Chrome"), ("Safari/", "Safari"))  # fmt: skip
    systems = (("Android", "Android"), ("iPhone", "iPhone"), ("Windows", "Windows"), ("Mac OS", "Mac"), ("Linux", "Linux"))  # fmt: skip
    found = [next((name for mark, name in known if mark in agent), "") for known in (browsers, systems)]  # fmt: skip
    return " · ".join(name for name in found if name)


def read_body(handler: BaseHTTPRequestHandler) -> dict[str, Any]:
    size = int(handler.headers.get("content-length") or 0)
    data: dict[str, Any] = json.loads(handler.rfile.read(size) or b"{}")
    return data


class Server(ThreadingHTTPServer):
    # Five by default: a few visitors at once, each page asking for several things, overflow it.
    request_queue_size = 128


class Handler(BaseHTTPRequestHandler):
    def signed_in(self) -> bool:
        return f"{COOKIE}=" in (self.headers.get("cookie") or "")

    def demo(self) -> bool:
        """The public demo's session (`/auth/demo`): read-only, as in `apps/api` (#138)."""
        return f"{COOKIE}=demo" in (self.headers.get("cookie") or "")

    def send_raw(self, gzipped: bytes) -> None:
        """A replay, as the API sends it: gzipped JSON that never changes."""
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-encoding", "gzip")
        self.send_header("cache-control", "private, max-age=86400")
        self.send_header("content-length", str(len(gzipped)))
        self.end_headers()
        self.wfile.write(gzipped)

    def reply(self, status: int, body: Any = None, headers: dict[str, str] | None = None) -> None:
        data = b"" if body is None else json.dumps(body).encode()
        self.send_response(status)
        if body is not None:
            self.send_header("content-type", "application/json")
        for name, value in (headers or {}).items():
            self.send_header(name, value)
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        path, _, query = self.path.partition("?")
        if path == "/health":
            return self.reply(200, {"status": "ok"})
        if path == "/signup":
            counted = FUNNEL["state"] not in ("off", "stopped")
            return self.reply(200, SIGNUP | {"counted": counted})
        if found := re.fullmatch(r"/mock/signup/(\w+)", path):
            if found[1] not in ("invite", "open", "full"):
                return self.reply(404, {"detail": "modes: invite, open, full"})
            SIGNUP.update(
                mode="invite" if found[1] == "invite" else "open", full=found[1] == "full"
            )
            return self.reply(303, headers={"location": f"{WEB}/"})
        if found := re.fullmatch(r"/mock/matches/(\w+)", path):
            if found[1] not in MATCH_LISTS:
                return self.reply(404, {"detail": f"states: {', '.join(MATCH_LISTS)}"})
            MATCH_LIST["state"] = found[1]
            return self.reply(303, headers={"location": f"{WEB}/matches"})
        if path == "/auth/demo":
            cookie = f"{COOKIE}=demo; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400"
            return self.reply(303, headers={"location": f"{WEB}/", "set-cookie": cookie})
        if path == "/auth/steam":
            if SIGNUP["full"]:
                # As the API when the beta is full: no session, the request for a place instead.
                return self.reply(303, headers={"location": f"{WEB}/?signin=full"})
            cookie = f"{COOKIE}=mock; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000"
            # A team invitation link comes back to its page, where nothing is joined yet (and
            # leads nowhere while team mode is off).
            invite = urllib.parse.parse_qs(query).get("team_invite", [""])[0]
            invite = invite if TEAM_MODE["open"] else ""
            # As the API: the web's `/faceit`, opened signed out, goes on after the sign-in.
            sent = (self.headers.get("cookie") or "").split("; ")
            back = f"{WEB}/faceit" if "untraded_go=faceit" in sent else f"{WEB}/"
            if invite:
                back = f"{WEB}/join/{urllib.parse.quote(invite, safe='')}"
            return self.reply(303, headers={"location": back, "set-cookie": cookie})
        if faceit_request(self, "GET", path, {}):
            return None
        if team_uploads_get(self, path):
            return None
        if team_get(self, path, query):
            return None
        if not self.signed_in():
            return self.reply(401, {"detail": "not signed in"})
        if found := re.fullmatch(r"/mock/state/(\w+)", path):
            if not set_state(found[1]):
                return self.reply(404, {"detail": f"states: {', '.join(STATES)}"})
            return self.reply(303, headers={"location": f"{WEB}/"})
        if found := re.fullmatch(r"/mock/teams/(\w+)", path):
            if found[1] not in TEAM_STATES:
                return self.reply(404, {"detail": f"states: {', '.join(TEAM_STATES)}"})
            reset_teams(found[1])
            return self.reply(303, headers={"location": f"{WEB}/"})
        if found := re.fullmatch(r"/mock/overlay/(\w+)", path):
            if found[1] not in OVERLAY_STATES:
                return self.reply(404, {"detail": f"states: {', '.join(OVERLAY_STATES)}"})
            OVERLAY["state"] = found[1]
            back = f"{WEB}/teams/northwind/rounds?view=radar"
            return self.reply(303, headers={"location": back})
        if found := re.fullmatch(r"/mock/clips/(on|off)", path):
            CLIPS_STATE["off"] = found[1] == "off"
            return self.reply(303, headers={"location": f"{WEB}/teams/northwind/stratbook"})
        if found := re.fullmatch(r"/mock/discord/(\w+)", path):
            if found[1] not in DISCORD_STATES:
                return self.reply(404, {"detail": f"states: {', '.join(DISCORD_STATES)}"})
            set_discord(found[1])
            return self.reply(303, headers={"location": f"{WEB}/teams/northwind/members"})
        if found := re.fullmatch(r"/mock/faceit/(\w+)", path):
            if not set_faceit(found[1]):
                return self.reply(404, {"detail": f"states: {', '.join(FACEIT_STATES)}"})
            return self.reply(303, headers={"location": f"{WEB}/upload"})
        if found := re.fullmatch(r"/mock/library/(\w+)", path):
            if found[1] != "all" and found[1] not in LIBRARIES:
                return self.reply(404, {"detail": f"states: all, {', '.join(LIBRARIES)}"})
            # A fresh start: what was sent before is gone, or its matches would be refused again.
            sent = {u["upload_id"] for u in LIBRARY["sent"]}
            UPLOADS[:] = [u for u in UPLOADS if u["upload_id"] not in sent]
            LIBRARY.update(state=found[1], sent=[])
            return self.reply(303, headers={"location": f"{WEB}/"})
        if found := re.fullmatch(r"/mock/team-mode/(\w+)", path):
            if found[1] not in ("on", "off"):
                return self.reply(404, {"detail": "modes: on, off"})
            TEAM_MODE["open"] = found[1] == "on"
            return self.reply(303, headers={"location": f"{WEB}/admin/teams"})
        if found := re.fullmatch(r"/mock/health/(\w+)", path):
            if found[1] not in HEALTH_STATES:
                return self.reply(404, {"detail": f"states: {', '.join(HEALTH_STATES)}"})
            HEALTH.clear()
            HEALTH.update(json.loads(json.dumps(HEALTH_GOOD)) | HEALTH_STATES[found[1]])
            return self.reply(303, headers={"location": f"{WEB}/admin/health"})
        if found := re.fullmatch(r"/mock/funnel/(\w+)", path):
            if found[1] not in FUNNEL_STATES:
                return self.reply(404, {"detail": f"states: {', '.join(FUNNEL_STATES)}"})
            FUNNEL["state"] = found[1]
            return self.reply(303, headers={"location": f"{WEB}/admin/funnel"})
        if habits_get(self, path, query):
            return None
        if found := re.fullmatch(r"/mock/notifications/(\w+)", path):
            if found[1] not in NOTIFY_STATES:
                return self.reply(404, {"detail": f"states: {', '.join(NOTIFY_STATES)}"})
            set_notifications(found[1])
            return self.reply(303, headers={"location": f"{WEB}/settings#notifications"})
        if notifications_request(self, "GET", path, query, {}):
            return None
        if path == "/me/settings/references":
            if not self.signed_in():
                return self.reply(401, {"detail": "not signed in"})
            # The demo account is left out of the references (`import-demo`).
            return self.reply(200, {"opt_out": True} if self.demo() else dict(REFERENCES))
        if path == "/me":
            if self.demo():
                demo = me() | STATES["followed"] | {"admin": False, "can_add_source": False}
                # The demo sees the teams too, to check that no page offers it a write.
                return self.reply(
                    200,
                    demo
                    | {"display_name": "demo", "demo": True, "workspaces": workspaces(demo=True)},
                )
            return self.reply(
                200,
                me() | {"demo": False, "workspaces": workspaces(), "teams_open": TEAM_MODE["open"]},
            )
        if found := re.fullmatch(r"/uploads/faceit/(1-[0-9a-f-]{36})", path):
            # The match's start, as FACEIT's Data API gives it (#139): two hours ago here.
            played = dt.datetime.now(dt.UTC).replace(microsecond=0) - dt.timedelta(hours=2)
            return self.reply(200, {"played_at": played.isoformat().replace("+00:00", "Z")})
        if found := re.fullmatch(r"/mock/uploads/left/(\d+)", path):
            UPLOAD_STATE["left"] = int(found[1])
            return self.reply(303, headers={"location": f"{WEB}/upload"})
        if found := re.fullmatch(r"/mock/uploads/(\w+)", path):
            choice = None if found[1] == "none" else found[1]
            if choice is not None and choice not in UPLOAD_STATUS:
                return self.reply(404, {"detail": f"refusals: none, {', '.join(UPLOAD_STATUS)}"})
            UPLOAD_STATE["refusal"] = choice
            return self.reply(303, headers={"location": f"{WEB}/upload"})
        if found := re.fullmatch(r"/mock/team-uploads/(\w+)", path):
            choice = None if found[1] == "none" else found[1]
            if choice is not None and choice not in TEAM_UPLOAD_STATUS:
                return self.reply(
                    404, {"detail": f"refusals: none, {', '.join(TEAM_UPLOAD_STATUS)}"}
                )
            UPLOAD_STATE["team_refusal"] = choice
            return self.reply(303, headers={"location": f"{WEB}/teams/northwind/upload"})
        if path == "/uploads":
            return self.reply(
                200,
                {
                    "items": [
                        upload_line(u) for u in (UPLOADS if self.demo() else library_uploads())
                    ],
                    "refusal": upload_refusal(UPLOADS),
                    "left": UPLOAD_STATE["left"],
                    "faceit_checked": True,
                    "max_bytes": UPLOAD_MAX,
                },
            )
        if path == "/admin/teams":
            if not ME_STATE["admin"]:
                return self.reply(404, {"detail": "not found"})
            return self.reply(200, [admin_team(t) for t in TEAMS.values()])
        if path.startswith("/admin/") and not ME_STATE["admin"]:
            return self.reply(403, {"detail": "admins only"})
        if path == "/admin/players":
            demo = urllib.parse.parse_qs(query).get("demo", [""])[0] == "true"
            listed = [p for p in PLAYERS if demo or not p["demo"]]
            hidden = 0 if demo else len(PLAYERS) - len(listed)
            real = [p for p in PLAYERS if not p["demo"] and p["state"] != "invited"]
            return self.reply(
                200,
                {
                    "items": listed,
                    "demo_hidden": hidden,
                    "signup": SIGNUP["mode"],
                    "accounts": len(real),
                    "max_users": len(real) if SIGNUP["full"] else 200,
                },
            )
        if path == "/admin/health":
            return self.reply(200, HEALTH)
        if path == "/admin/funnel":
            days = int((re.search(r"days=(\d+)", query) or [0, 30])[1])
            if days not in (7, 30, 90):
                return self.reply(422, {"detail": "days: 7, 30 or 90"})
            return self.reply(200, funnel(days))
        if path == "/admin/invitation-requests":
            return self.reply(200, {"items": INVITATION_REQUESTS})
        offset = int((re.search(r"offset=(\d+)", query) or [0, 0])[1])
        if path == "/matches":
            items = MATCHES if self.demo() else MATCH_LISTS[MATCH_LIST["state"]]()
            return self.reply(*match_page(items, query))
        if path == "/sessions":
            # As the API: `limit` from 1 to 100, 20 by default.
            limit = min(100, max(1, int((re.search(r"limit=(\d+)", query) or [0, 20])[1])))
            items = [summary(s) for s in SESSIONS] if self.demo() else library_sessions()
            items = items[offset : offset + limit]
            return self.reply(200, {"items": items, "limit": limit, "offset": offset})
        # As FastAPI: an id that is not a UUID is refused before any lookup.
        if found := re.fullmatch(r"/(sessions|matches)/([^/]+)(/.*)?", path):
            try:
                uuid.UUID(found[2])
            except ValueError:
                return self.reply(
                    422,
                    {
                        "detail": [
                            {
                                "type": "uuid_parsing",
                                "loc": [
                                    "path",
                                    {"sessions": "session_id"}.get(found[1], "match_id"),
                                ],
                                "msg": "Input should be a valid UUID",
                                "input": found[2],
                            }
                        ]
                    },
                )
        if path == f"/sessions/{FIRST_SESSION}" and (first := first_session()):
            return self.reply(200, first)
        if found := re.fullmatch(r"/sessions/([0-9a-f-]+)", path):
            for n, session in enumerate(SESSIONS):
                if session["id"] == found[1]:
                    return self.reply(200, report(n))
        if found := re.fullmatch(r"/matches/([0-9a-f-]+)/rounds/(\d+)/replay", path):
            n = int(found[2])
            for match in MATCHES:
                if match["id"] == found[1] and match["status"] == "ready":
                    data = replay_gz(match, n) if 1 <= n <= match["rounds_played"] else None
                    if data is not None:
                        return self.send_raw(data)
            return self.reply(404, {"detail": "no such replay"})
        if found := re.fullmatch(r"/matches/([0-9a-f-]+)/players/(\d+)/rating", path):
            rating = player_rating(found[1], found[2])
            return self.reply(200 if rating else 404, rating or {"detail": "no such player"})
        if found := re.fullmatch(r"/matches/([0-9a-f-]+)/players/(\d+)", path):
            return self.reply(200, player_metrics(found[1], found[2]))
        if found := re.fullmatch(r"/matches/([0-9a-f-]+)", path):
            if found[1] == BROKEN_MATCH:
                return self.reply(500, {"detail": "internal error"})
            for match in MATCHES:
                if match["id"] == found[1]:
                    return self.reply(200, match_detail(match))
        return self.reply(404, {"detail": "not found"})

    def do_POST(self) -> None:
        if self.demo() and not self.path.startswith("/auth/logout"):
            return refused(self, 403, "demo")
        path, _, query = self.path.partition("?")
        if path == "/uploads":
            if not self.signed_in():
                return self.reply(401, {"detail": "not signed in"})
            return receive_upload(self, query)
        if receive_clip(self, path):
            return None
        if path == "/signup/landing":
            return self.reply(204)
        if path == "/auth/invitation-request":
            # The real API checks the signed cookie of a refused sign-in; here, it is recorded.
            return self.reply(303, headers={"location": f"{WEB}/?signin=requested"})
        size = int(self.headers.get("content-length") or 0)
        body = json.loads(self.rfile.read(size) or b"{}")
        if self.path == "/auth/logout":
            return self.reply(204, headers={"set-cookie": f"{COOKIE}=; Path=/; Max-Age=0"})
        if faceit_request(self, "POST", path, body):
            return None
        if not self.signed_in():
            return self.reply(401, {"detail": "not signed in"})
        if team_write(self, "POST", path, body):
            return None
        if notifications_request(self, "POST", path, query, body):
            return None
        if self.path == "/me/erase":
            if body.get("confirm") is not True:
                return self.reply(422, {"detail": {"field": "confirm"}})
            if last_owner_anywhere():
                return refused(self, 409, "owner_must_hand_over")
            # Signed out at once; signing in again starts from a followed player.
            set_state("followed")
            return self.reply(202, headers={"set-cookie": f"{COOKIE}=; Path=/; Max-Age=0"})
        if self.path == "/me/consent":
            if body.get("analysis") and body.get("text_version") != CONSENT_VERSION:
                return self.reply(409, {"detail": "this is not the current consent text"})
            if not body.get("analysis"):
                if last_owner_anywhere():
                    return refused(self, 409, "owner_must_hand_over")
                for team in TEAMS.values():
                    team["_members"] = [m for m in team["_members"] if m["user_id"] != ME_USER]
            ME_STATE["consent"] = consent(
                analysis=bool(body.get("analysis")),
                corpus=bool(body.get("research_corpus")),
                version=body.get("text_version") or CONSENT_VERSION,
            )
            if not body.get("analysis") and ME_STATE["source"]:
                ME_STATE["source"]["enabled"] = False
            return self.reply(204)
        if self.path.startswith("/admin/") and not ME_STATE["admin"]:
            return self.reply(403, {"detail": "admins only"})
        if self.path == "/admin/invitations":
            steam_id = str(body.get("steam_id", "")).strip()
            name = str(body.get("display_name", "")).strip()
            # As in the API, a demo account's fake id (below every real one) is refused.
            fake = steam_id.isdigit() and int(steam_id) < 76561197960265728
            if not re.fullmatch(r"7656119\d{10}", steam_id) or fake:
                return self.reply(422, {"detail": {"field": "steam_id"}})
            if not name or len(name) > 64:
                return self.reply(422, {"detail": {"field": "display_name"}})
            if steam_id == ME or any(p["steam_id"] == steam_id for p in PLAYERS):
                return self.reply(409, {"detail": "already invited or a user"})
            invited = player(0, name, "invited") | {"steam_id": steam_id, "invited_at": iso(NOW)}
            PLAYERS.insert(0, invited)
            INVITATION_REQUESTS[:] = [r for r in INVITATION_REQUESTS if r["steam_id"] != steam_id]
            return self.reply(201, invited)
        if found := re.fullmatch(r"/admin/sources/([0-9a-f-]+)/(pause|resume)", self.path):
            owner = find_source(found[1])
            if owner is None:
                return self.reply(404, {"detail": "no such source"})
            agreed = (owner["consent"] or {"analysis": owner["steam_id"] == ME})["analysis"]
            if found[2] == "resume" and not agreed:
                return self.reply(409, {"detail": "no_consent"})
            owner["source"]["enabled"] = found[2] == "resume"
            if owner["state"] in ("followed", "paused"):
                owner["state"] = "followed" if found[2] == "resume" else "paused"
            return self.reply(204)
        if found := re.fullmatch(r"/advice/([0-9a-f-]+)/feedback", self.path):
            vote = body.get("vote")
            if vote not in (-1, 0, 1):
                return self.reply(422, {"detail": "vote must be -1, 0 or 1"})
            if vote:
                VOTES[found[1]] = vote
            else:
                VOTES.pop(found[1], None)
            return self.reply(204)
        return self.reply(404, {"detail": "not found"})

    def do_PUT(self) -> None:
        if self.demo() and not self.path.startswith("/auth/logout"):
            return refused(self, 403, "demo")
        body = read_body(self)
        if not self.signed_in():
            return self.reply(401, {"detail": "not signed in"})
        if team_write(self, "PUT", self.path, body):
            return None
        if habits_put(self, self.path, body):
            return None
        if references_put(self, self.path, body):
            return None
        if notifications_request(self, "PUT", self.path, "", body):
            return None
        if self.path != "/me/source":
            return self.reply(404, {"detail": "not found"})
        if not ME_STATE["can_add_source"]:
            return self.reply(503, {"detail": "codes cannot be stored here"})
        if not (ME_STATE["consent"] and ME_STATE["consent"]["analysis"]):
            return self.reply(409, {"detail": "consent first"})
        auth_code, share_code = place_codes(
            str(body.get("auth_code", "")), str(body.get("share_code", ""))
        )
        if auth_code is None:
            return self.reply(422, {"detail": {"field": "auth_code"}})
        if share_code is None:
            return self.reply(422, {"detail": {"field": "share_code"}})
        if auth_code == "STEA-MDOWN-0503":
            return self.reply(503, {"detail": "Steam did not answer"})
        if auth_code == "XXXX-XXXXX-XXXX":
            return self.reply(422, {"detail": {"field": "auth_code"}})
        if share_code == "CSGO-00000-00000-00000-00000-00000":
            return self.reply(422, {"detail": {"field": "share_code"}})
        ME_STATE["source"] = source()
        return self.reply(204)

    def do_DELETE(self) -> None:
        if self.demo() and not self.path.startswith("/auth/logout"):
            return refused(self, 403, "demo")
        if faceit_request(self, "DELETE", self.path, {}):
            return None
        if not self.signed_in():
            return self.reply(401, {"detail": "not signed in"})
        if team_write(self, "DELETE", self.path, {}):
            return None
        if notifications_request(self, "DELETE", self.path, "", {}):
            return None
        if not ME_STATE["admin"]:
            return self.reply(403, {"detail": "admins only"})
        if found := re.fullmatch(r"/admin/players/(\d+)", self.path):
            if found[1] == ME:
                return self.reply(409, {"detail": "erase your own account from your settings"})
            if any(
                m["steam_id"] == found[1] and m["_role"] == "owner"
                for t in TEAMS.values()
                for m in t["_members"]
            ):
                return refused(self, 409, "owner_must_hand_over")
            for p in PLAYERS:
                if p["steam_id"] == found[1]:
                    PLAYERS.remove(p)
                    return self.reply(202)
            return self.reply(404, {"detail": "no such player"})
        if found := re.fullmatch(r"/admin/invitation-requests/(\d+)", self.path):
            for r in INVITATION_REQUESTS:
                if r["steam_id"] == found[1]:
                    INVITATION_REQUESTS.remove(r)
                    return self.reply(204)
            return self.reply(404, {"detail": "no such request"})
        if found := re.fullmatch(r"/admin/invitations/(\d+)", self.path):
            for p in PLAYERS:
                if p["steam_id"] == found[1] and p["state"] == "invited":
                    PLAYERS.remove(p)
                    return self.reply(204)
            return self.reply(404, {"detail": "no such invitation"})
        if found := re.fullmatch(r"/admin/sources/([0-9a-f-]+)", self.path):
            owner = find_source(found[1])
            if owner is None:
                return self.reply(404, {"detail": "no such source"})
            owner["source"] = None
            if owner["state"] in ("followed", "paused"):
                owner["state"] = "consented"
            return self.reply(204)
        return self.reply(404, {"detail": "not found"})

    def do_PATCH(self) -> None:
        if self.demo():
            return refused(self, 403, "demo")
        body = read_body(self)
        if not self.signed_in():
            return self.reply(401, {"detail": "not signed in"})
        if not team_write(self, "PATCH", self.path, body):
            self.reply(404, {"detail": "not found"})
        return None

    def log_message(self, *_: object) -> None:
        pass


if __name__ == "__main__":
    print(f"mock Untraded API on http://127.0.0.1:{PORT} (web: {WEB})", flush=True)
    Server(("127.0.0.1", PORT), Handler).serve_forever()
