# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The player's habits over 30 days (`GET /me/habits`) and their settings
(`PUT /me/settings/habits`). Computed when read, from what the database holds: the player's own
matches and the level references, which are anonymous aggregates. The rules are in
`untraded_api.habit_rules`; `docs/habits.md` explains them.

Everything runs as the player (row-level security): their own matches and settings only. A team
never sees its members' habits.
"""

# No `from __future__ import annotations`: FastAPI reads the dependencies from the annotations.

import datetime as dt
import logging
import uuid
from collections import Counter, defaultdict
from typing import Annotated, Any, Literal

import psycopg
from fastapi import APIRouter, HTTPException, Query, status
from pydantic import BaseModel

from untraded_api import habit_rules as rules
from untraded_api.db import Database
from untraded_api.deps import ConnDep, UserDep
from untraded_api.settings import FIRST_REAL_STEAM_ID

router = APIRouter(prefix="/me", tags=["habits"])
log = logging.getLogger("untraded.api")

RANK_DAYS = 90
"""The player's band is that of their latest Premier rating of this many days."""


class BandOut(BaseModel):
    low: int | None
    """The band of the player's rating (2,500 points wide); null without one."""
    high: int | None
    source: Literal["premier", "manual"] | None
    """`premier`: the latest Premier rating of 90 days; `manual`: chosen in the settings."""
    used_low: int | None
    used_high: int | None
    """The ratings the band compared with pooled (widened when it is thin); null when it is not
    published."""
    players: int | None
    """Players behind that reference."""


class RoundOut(BaseModel):
    match_id: uuid.UUID
    round: int


class HabitOut(BaseModel):
    id: str
    """The metric, or for a death spot `pos.recurring_death_spot:<map>:<side>:<zone>`."""
    family: Literal["duels", "economy", "positions"]
    metric_id: str
    version: str | None
    value: float
    """The player's mean of their per-match values over the window (a share 0-1 for a
    percentage). For a death spot, the share of the side's untraded deaths in the zone."""
    median: float | None
    """The band's median of the per-match values, in the same unit; null for a position."""
    unit: Literal["share", "per_round", "count", "seconds", "units", "dollars"]
    percentile: int | None
    """Where the player falls among the band's players, 0-100, low on the bad side (random-effects
    model of the band); null for a position, or when the band has too few players seen twice."""
    percentile_reason: Literal["few_repeat_players"] | None
    """Why `percentile` is null for a metric compared with the band: `few_repeat_players` (fewer
    than 30 players of the band seen at least twice). Null otherwise, and for a position."""
    direction: Literal["low_is_bad", "high_is_bad"]
    cases: int
    """What the value stands on over the window: deaths, duels, rounds..."""
    chance: float | None
    """How likely chance alone gives it; null for a position."""
    rounds: int
    """Cases touched: for a percentage, the bad ones (untraded deaths, duels lost...); for a value,
    its cases; for a death spot, the deaths in the zone."""
    cost: float
    map: str | None
    side: str | None
    zone: str | None
    evidence: list[RoundOut]
    """Up to six rounds that show it, most recent first."""


class MissingOut(BaseModel):
    id: str
    reason: Literal["too_few_cases", "no_band", "no_reference"]


class HabitsOut(BaseModel):
    window_days: int
    matches: int
    """The player's matches in the window (every mode)."""
    compared_matches: int
    """Those compared with the level: Premier, served by Valve."""
    min_matches: int
    band: BandOut
    reference: Literal["level", "above"]
    reference_fallback: bool
    """`above` was asked for, but no band is published above the player's: the comparison is
    with their own band. False otherwise (always for `level`)."""
    habits: list[HabitOut]
    """Costliest first."""
    not_enough: list[MissingOut]


class HabitSettingsIn(BaseModel):
    reference: Literal["level", "above"]
    band: int | None = None
    """A band chosen by hand (its low end, a multiple of 2,500 that is published), meant for a
    player without a recent Premier rating; it replaces their rating while set. Null to use their
    rating."""


OWN = """
EXISTS (
    SELECT 1 FROM workspace_match wm JOIN workspace w ON w.id = wm.workspace_id
    WHERE wm.match_id = m.id AND wm.reason = 'own' AND w.kind = 'personal'
      AND w.created_by = %(user)s
)
"""
"""The player's own matches, as their list of matches: not one a team sent for itself."""

MATCHES = f"""
SELECT m.id::text, m.played_at, mp.rounds_on_team, m.map,
       m.mode = 'premier' AND EXISTS (
           SELECT 1 FROM match_source ms
           WHERE ms.match_id = m.id AND ms.kind = 'valve_bot' AND ms.rejected IS NULL
       )
FROM match m
JOIN match_player mp ON mp.match_id = m.id AND mp.steam_id = %(steam)s
WHERE m.status = 'ready' AND m.played_at >= %(since)s AND mp.rounds_on_team >= %(min_rounds)s
  AND {OWN}
"""

VALUES = """
SELECT v.match_id::text, v.metric_id, v.value
FROM metric_value v
JOIN metric_current c USING (metric_id, version)
WHERE v.match_id = ANY(%(matches)s::uuid[]) AND v.steam_id = %(steam)s AND v.scope = 'match'
  AND v.params_hash = 'default' AND v.metric_id = ANY(%(metrics)s)
"""

RANK = f"""
SELECT mp.rank FROM match_player mp JOIN match m ON m.id = mp.match_id
WHERE mp.steam_id = %(steam)s AND m.mode = 'premier' AND m.status = 'ready' AND mp.rank > 0
  AND m.played_at >= %(since)s AND {OWN}
ORDER BY m.played_at DESC LIMIT 1
"""

DEATHS = """
SELECT rp.match_id::text, rp.round, m.map, rp.side, k.victim_place,
       (rp.death_trade_delay_s IS NULL OR rp.death_trade_delay_s > %(window)s)
       AND EXISTS (
           SELECT 1 FROM round_player o
           WHERE o.match_id = rp.match_id AND o.round = rp.round AND o.team = rp.team
             AND o.steam_id <> rp.steam_id AND (o.survived OR o.death_tick > rp.death_tick)
       )
FROM round_player rp
JOIN match m ON m.id = rp.match_id
JOIN kill k ON k.match_id = rp.match_id AND k.round = rp.round AND k.victim = rp.steam_id
    AND k.tick = rp.death_tick
WHERE rp.steam_id = %(steam)s AND rp.match_id = ANY(%(matches)s::uuid[]) AND rp.deaths > 0
  AND m.map IS NOT NULL
"""

ROUNDS_PLAYED = """
SELECT m.map, rp.side, count(*)
FROM round_player rp JOIN match m ON m.id = rp.match_id
WHERE rp.steam_id = %(steam)s AND rp.match_id = ANY(%(matches)s::uuid[]) AND m.map IS NOT NULL
GROUP BY m.map, rp.side
"""

# The rounds that show a habit: straight from the rounds where the database knows the event, and
# otherwise the evidence of the player's findings on the same metric in their sessions.
ROUND_EVIDENCE = {
    "trade.traded_death_pct": (
        "rp.deaths > 0 AND (rp.death_trade_delay_s IS NULL OR rp.death_trade_delay_s > %(window)s)"
    ),
    "duel.opening_success_pct": "rp.opening_death",
}

ADVICE_EVIDENCE = """
SELECT DISTINCT a.message_args->>'metric', e->>'match_id', (e->>'round')::int
FROM advice a CROSS JOIN LATERAL jsonb_array_elements(a.evidence) e
WHERE a.steam_id = %(steam)s AND a.message_args->>'metric' = ANY(%(metrics)s)
  AND e->>'match_id' = ANY(%(matches)s) AND jsonb_typeof(e->'round') = 'number'
"""


def _settings(conn: psycopg.Connection[Any], user: uuid.UUID) -> tuple[str, int | None]:
    row = conn.execute(
        "SELECT reference, band FROM habits_setting WHERE user_id = %s", (user,)
    ).fetchone()
    return (row[0], row[1]) if row else ("level", None)


def _published(conn: psycopg.Connection[Any]) -> list[int]:
    rows = conn.execute(
        "SELECT DISTINCT band_low FROM level_reference WHERE mode = 'premier' ORDER BY band_low"
    ).fetchall()
    return [r[0] for r in rows]


def _band(
    conn: psycopg.Connection[Any],
    user: uuid.UUID,
    steam: int,
    manual: int | None,
    reference: Literal["level", "above"],
    now: dt.datetime,
) -> rules.Band:
    source: Literal["premier", "manual"] | None
    own: int | None
    if manual is not None:
        own, source = manual, "manual"
    else:
        row = conn.execute(
            RANK, {"steam": steam, "user": user, "since": now - dt.timedelta(days=RANK_DAYS)}
        ).fetchone()
        own = row[0] // rules.BAND * rules.BAND if row else None
        source = "premier" if row else None
    compared = rules.band_to_compare(own, reference, _published(conn))
    if compared is None:
        return rules.Band(own, source, None, None, None, None)
    rows = conn.execute(
        "SELECT metric_id, version, value, mean, within_var, between_var, used_low, used_high, "
        "players "
        "FROM level_reference WHERE mode = 'premier' AND band_low = %s",
        (compared,),
    ).fetchall()
    references = {r[0]: rules.Reference(r[1], r[2], r[3], r[4], r[5]) for r in rows}
    first = rows[0] if rows else None
    return rules.Band(
        own,
        source,
        first[6] if first else None,
        first[7] if first else None,
        first[8] if first else None,
        compared,
        references,
    )


def compute(
    conn: psycopg.Connection[Any],
    user: uuid.UUID,
    reference: Literal["level", "above"] | None = None,
    now: dt.datetime | None = None,
) -> HabitsOut:
    """The user's habits now, against the reference asked for (default: their setting)."""
    now = now or dt.datetime.now(dt.UTC)
    row = conn.execute("SELECT steam_id FROM app_user WHERE id = %s", (user,)).fetchone()
    if row is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "not signed in")
    steam: int = row[0]
    stored, manual = _settings(conn, user)
    chosen: Literal["level", "above"] = reference or ("above" if stored == "above" else "level")
    band = _band(conn, user, steam, manual, chosen, now)
    since = now - dt.timedelta(days=rules.WINDOW_DAYS)
    found = conn.execute(
        MATCHES,
        {"steam": steam, "user": user, "since": since, "min_rounds": rules.MIN_ROUNDS},
    ).fetchall()
    ids = [r[0] for r in found]
    values: dict[str, dict[str, float | None]] = {i: {} for i in ids}
    metrics = sorted(rules.needed_metrics())
    for match_id, metric, value in conn.execute(
        VALUES, {"matches": ids, "steam": steam, "metrics": metrics}
    ):
        values[match_id][metric] = value
    versions = dict(
        conn.execute(
            "SELECT metric_id, version FROM metric_current WHERE metric_id = ANY(%s)", (metrics,)
        ).fetchall()
    )
    matches = [
        rules.MatchValues(r[0], r[1], r[2], bool(r[4]), values[r[0]])
        for r in found
        if r[1] is not None
    ]
    shared = {"steam": steam, "matches": ids, "window": rules.TRADE_WINDOW_S}
    result = rules.habits(
        matches,
        band,
        versions,
        deaths=[rules.Death(*r) for r in conn.execute(DEATHS, shared)],
        evidence=_evidence(conn, shared),
        rounds_played={(r[0], r[1]): r[2] for r in conn.execute(ROUNDS_PLAYED, shared)},
    )
    return HabitsOut(
        window_days=rules.WINDOW_DAYS,
        matches=result.matches,
        compared_matches=result.compared_matches,
        min_matches=rules.MIN_MATCHES,
        band=BandOut(
            low=band.low,
            high=band.high,
            source=band.source,
            used_low=band.used_low,
            used_high=band.used_high,
            players=band.players,
        ),
        reference=chosen,
        reference_fallback=chosen == "above"
        and band.low is not None
        and band.compared_low == band.low,
        habits=[_habit(h) for h in result.habits],
        not_enough=[MissingOut(id=m.id, reason=m.reason) for m in result.not_enough],
    )


def _evidence(
    conn: psycopg.Connection[Any], shared: dict[str, Any]
) -> dict[str, list[rules.RoundRef]]:
    found: dict[str, list[rules.RoundRef]] = {}
    for metric, where in ROUND_EVIDENCE.items():
        rows = conn.execute(
            "SELECT rp.match_id::text, rp.round FROM round_player rp "
            "WHERE rp.steam_id = %(steam)s AND rp.match_id = ANY(%(matches)s::uuid[]) AND " + where,
            shared,
        ).fetchall()
        found[metric] = [rules.RoundRef(r[0], r[1]) for r in rows]
    others = [h.metric for h in rules.CATALOGUE if h.metric not in ROUND_EVIDENCE]
    for metric, match_id, round_number in conn.execute(
        ADVICE_EVIDENCE, {**shared, "metrics": others}
    ):
        found.setdefault(metric, []).append(rules.RoundRef(match_id, round_number))
    return found


def _habit(h: rules.Found) -> HabitOut:
    return HabitOut(
        id=h.id,
        family=h.family,
        metric_id=h.metric_id,
        version=h.version,
        value=h.value,
        median=h.median,
        unit=h.unit,
        percentile=h.percentile,
        percentile_reason=h.percentile_reason,
        direction=h.direction,
        cases=h.cases,
        chance=h.chance,
        rounds=h.rounds,
        cost=h.cost,
        map=h.map,
        side=h.side,
        zone=h.zone,
        evidence=[RoundOut(match_id=uuid.UUID(r.match_id), round=r.round) for r in h.evidence],
    )


def top_habit(conn: psycopg.Connection[Any], user: uuid.UUID) -> HabitOut | None:
    """The costliest habit now, as the session report recalls it. A failure here never fails the
    report: it is logged, and the report has no habit (a savepoint keeps its transaction usable)."""
    try:
        with conn.transaction():
            found = compute(conn, user)
    except Exception:
        log.exception("habits of the session report")
        return None
    return found.habits[0] if found.habits else None


@router.get("/habits")
def get_habits(
    conn: ConnDep,
    user: UserDep,
    reference: Annotated[Literal["level", "above"] | None, Query()] = None,
) -> HabitsOut:
    """The user's habits over 30 days, against their level or the one above (default: their
    setting)."""
    return compute(conn, user, reference)


@router.put("/settings/habits", status_code=status.HTTP_204_NO_CONTENT)
def set_habit_settings(body: HabitSettingsIn, conn: ConnDep, user: UserDep) -> None:
    """The level the habits compare with, and a band chosen by hand (422 `band_invalid` when it is
    not a band that is published)."""
    if body.band is not None and (
        body.band < 0 or body.band % rules.BAND or body.band not in _published(conn)
    ):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "band_invalid")
    conn.execute(
        """
        INSERT INTO habits_setting (user_id, reference, band) VALUES (%s, %s, %s)
        ON CONFLICT (user_id) DO UPDATE
        SET reference = excluded.reference, band = excluded.band, updated_at = now()
        """,
        (user, body.reference, body.band),
    )


def report(db: Database) -> dict[str, Any]:
    """Anonymous aggregates of every real user's habits now, to measure the rules on an instance
    (`untraded-api habits-report`): no Steam ID, name or user id in it. Read only: each user's
    habits are computed as that user, as the page would, and nothing is written."""
    with db.admin() as conn:
        users = [
            r[0]
            for r in conn.execute(
                "SELECT id FROM app_user WHERE deleted_at IS NULL AND steam_id >= %s",
                (FIRST_REAL_STEAM_ID,),
            )
        ]
    measured = 0
    per_player: Counter[int] = Counter()
    fired: Counter[str] = Counter()
    unplaced: Counter[str] = Counter()
    missing: dict[str, Counter[str]] = defaultdict(Counter)
    bands: Counter[str] = Counter()
    errors = 0
    for user in users:
        try:
            with db.transaction(user) as conn:
                found = compute(conn, user, "level")
                conn.rollback()  # read only, whatever happened
        except (psycopg.Error, HTTPException):
            errors += 1  # counted, never named; a bug in the rules still stops the report
            continue
        if found.matches < found.min_matches:
            continue
        measured += 1
        per_player[len(found.habits)] += 1
        bands[found.band.source or "none"] += 1
        for habit in found.habits:
            fired[habit.metric_id] += 1
            if habit.percentile_reason is not None:
                unplaced[habit.metric_id] += 1
        for item in found.not_enough:
            missing[item.reason][item.id] += 1
    catalogue = [h.metric for h in rules.CATALOGUE] + [rules.DEATH_SPOT]
    return {
        "users": len(users),
        "players_measured": measured,
        "errors": errors,
        "min_matches": rules.MIN_MATCHES,
        "band_source": dict(bands),
        "habits_per_player": {str(k): v for k, v in sorted(per_player.items())},
        "fired": {m: fired[m] for m in catalogue},
        "never_fired": [m for m in catalogue if not fired[m]],
        "fired_without_percentile": dict(unplaced),
        "not_enough": {reason: dict(counts) for reason, counts in sorted(missing.items())},
    }
