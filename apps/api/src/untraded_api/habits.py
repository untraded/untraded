# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The player's habits over 30 days (`GET /me/habits`) and their settings
(`PUT /me/settings/habits`). Computed when read, from what the database holds: the player's own
matches and the level references, which are anonymous aggregates. The rules are in
`untraded_api.habit_rules`; `docs/habits.md` explains them.

Everything runs as the player (row-level security): their own matches and settings only. A team
never sees its members' habits. The comparison with a level is made in one mode, Premier or FACEIT
(`habit_rules.choose_mode`): the player's FACEIT band comes from their own ELO
(`my_faceit_elo()`); nobody else's ELO is readable here.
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
from untraded_api.deps import ConnDep, SettingsDep, UserDep
from untraded_api.settings import FIRST_REAL_STEAM_ID

router = APIRouter(prefix="/me", tags=["habits"])
log = logging.getLogger("untraded.api")

RANK_DAYS = 90
"""The player's band is that of their latest Premier rating of this many days."""


class BandOut(BaseModel):
    low: int | None
    """The band of the player's level: their Premier rating (2,500 points wide) or their FACEIT
    ELO (250 wide), as `unit` says; null without one."""
    high: int | None
    unit: Literal["rating", "elo"]
    """`elo` when FACEIT is compared, else `rating` (also when nothing is)."""
    source: Literal["premier", "faceit", "manual"] | None
    """`premier`: the latest Premier rating of 90 days; `faceit`: their FACEIT ELO (read from
    FACEIT in the last 7 days, else that of their latest verified FACEIT match); `manual`: chosen
    in the settings, for the mode compared."""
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
    reason: Literal["too_few_cases", "no_band", "no_reference", "faceit_unavailable"]
    """`faceit_unavailable`: FACEIT is compared, but this instance cannot verify FACEIT matches
    (no FACEIT key)."""


class ModesOut(BaseModel):
    """The player's matches of the window that a level reference counts, per mode."""

    premier: int
    """Premier, served by Valve."""
    faceit: int
    """FACEIT, confirmed by FACEIT's statistics."""


class SettingsOut(BaseModel):
    """The player's habit settings as stored (`PUT /me/settings/habits`)."""

    reference: Literal["level", "above"]
    mode: Literal["auto", "premier", "faceit"]
    band: int | None
    faceit_band: int | None


class HabitsOut(BaseModel):
    window_days: int
    matches: int
    """The player's matches in the window (every mode)."""
    compared_matches: int
    """Those compared with the level: of the mode compared, counted by its references."""
    mode: Literal["premier", "faceit"] | None
    """The mode compared with the level: the player's choice, else the one where they have more
    matches to compare (FACEIT on a tie); null when they played neither."""
    modes: ModesOut
    faceit_available: bool
    """This instance compares FACEIT players: its API has a FACEIT key, or FACEIT bands are
    published (the worker verifies with its own). False: FACEIT counts for no comparison, and is
    compared only to say so (`faceit_unavailable`)."""
    min_matches: int
    band: BandOut
    reference: Literal["level", "above"]
    reference_fallback: bool
    """`above` was asked for, but no band is published above the player's: the comparison is
    with their own band. False otherwise (always for `level`)."""
    habits: list[HabitOut]
    """Costliest first."""
    not_enough: list[MissingOut]
    settings: SettingsOut


class HabitSettingsIn(BaseModel):
    reference: Literal["level", "above"]
    band: int | None = None
    """A Premier band chosen by hand (its low end, a multiple of 2,500 that is published), meant
    for a player without a recent Premier rating; it replaces their rating while set. Null to use
    their rating; absent: unchanged."""
    mode: Literal["auto", "premier", "faceit"] | None = None
    """The mode compared with the level; absent (or null): unchanged (`auto` at first)."""
    faceit_band: int | None = None
    """A FACEIT band chosen by hand (its low end, a multiple of 250 that is published); it
    replaces their ELO while set. Null to use their ELO; absent: unchanged."""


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
       ),
       m.mode = 'faceit' AND EXISTS (
           SELECT 1 FROM faceit_match_check fc WHERE fc.match_id = m.id AND fc.verified
       ),
       m.mode::text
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


def _settings(conn: psycopg.Connection[Any], user: uuid.UUID) -> SettingsOut:
    row = conn.execute(
        "SELECT reference, band, mode, faceit_band FROM habits_setting WHERE user_id = %s",
        (user,),
    ).fetchone()
    if row is None:
        return SettingsOut(reference="level", mode="auto", band=None, faceit_band=None)
    return SettingsOut(reference=row[0], band=row[1], mode=row[2], faceit_band=row[3])


def _published(conn: psycopg.Connection[Any], mode: rules.Mode = "premier") -> list[int]:
    rows = conn.execute(
        "SELECT DISTINCT band_low FROM level_reference WHERE mode = %s ORDER BY band_low", (mode,)
    ).fetchall()
    return [r[0] for r in rows]


def _band(
    conn: psycopg.Connection[Any],
    user: uuid.UUID,
    steam: int,
    mode: rules.Mode | None,
    manual: int | None,
    reference: Literal["level", "above"],
    now: dt.datetime,
    faceit_available: bool,
) -> rules.Band:
    if mode is None:
        return rules.Band(None, None, None, None, None, None)
    width = rules.WIDTH[mode]
    if mode == "faceit" and not faceit_available:
        return rules.Band(None, None, None, None, None, None, width=width, unavailable=True)
    source: Literal["premier", "faceit", "manual"] | None
    own: int | None
    if manual is not None:
        own, source = manual, "manual"
    elif mode == "faceit":
        row = conn.execute("SELECT my_faceit_elo()").fetchone()
        level = row[0] if row else None
        own = None if level is None else level // width * width
        source = None if level is None else "faceit"
    else:
        row = conn.execute(
            RANK, {"steam": steam, "user": user, "since": now - dt.timedelta(days=RANK_DAYS)}
        ).fetchone()
        own = row[0] // width * width if row else None
        source = "premier" if row else None
    compared = rules.band_to_compare(own, reference, _published(conn, mode))
    if compared is None:
        return rules.Band(own, source, None, None, None, None, width=width)
    rows = conn.execute(
        "SELECT metric_id, version, value, mean, within_var, between_var, used_low, used_high, "
        "players "
        "FROM level_reference WHERE mode = %s AND band_low = %s",
        (mode, compared),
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
        width=width,
    )


def compute(
    conn: psycopg.Connection[Any],
    user: uuid.UUID,
    reference: Literal["level", "above"] | None = None,
    now: dt.datetime | None = None,
    *,
    faceit_available: bool = True,
    mode: rules.ModeSetting | None = None,
) -> HabitsOut:
    """The user's habits now, against the reference asked for (default: their setting), in the
    mode asked for (default: their setting). `faceit_available`: this instance verifies FACEIT
    matches (it has a FACEIT key)."""
    now = now or dt.datetime.now(dt.UTC)
    row = conn.execute("SELECT steam_id FROM app_user WHERE id = %s", (user,)).fetchone()
    if row is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "not signed in")
    steam: int = row[0]
    stored = _settings(conn, user)
    chosen: Literal["level", "above"] = reference or stored.reference
    since = now - dt.timedelta(days=rules.WINDOW_DAYS)
    found = conn.execute(
        MATCHES,
        {"steam": steam, "user": user, "since": since, "min_rounds": rules.MIN_ROUNDS},
    ).fetchall()
    kept = [r for r in found if r[1] is not None]
    # One answer for the flag, the mode and the band.
    available = faceit_available or bool(_published(conn, "faceit"))
    comparable: dict[rules.Mode, int] = {
        "premier": sum(1 for r in kept if r[4]),
        "faceit": sum(1 for r in kept if r[5]) if available else 0,
    }
    played: dict[rules.Mode, int] = {
        "premier": sum(1 for r in kept if r[6] == "premier"),
        "faceit": sum(1 for r in kept if r[6] == "faceit"),
    }
    compared_mode = rules.choose_mode(mode or stored.mode, comparable, played)
    manual = stored.faceit_band if compared_mode == "faceit" else stored.band
    band = _band(conn, user, steam, compared_mode, manual, chosen, now, available)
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
    column = 5 if compared_mode == "faceit" else 4
    counted = compared_mode == "premier" or (compared_mode == "faceit" and available)
    matches = [
        rules.MatchValues(r[0], r[1], r[2], counted and bool(r[column]), values[r[0]]) for r in kept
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
        mode=compared_mode,
        modes=ModesOut(premier=comparable["premier"], faceit=comparable["faceit"]),
        faceit_available=available,
        band=BandOut(
            low=band.low,
            high=band.high,
            unit="elo" if compared_mode == "faceit" else "rating",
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
        settings=stored,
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


def top_habit(
    conn: psycopg.Connection[Any], user: uuid.UUID, *, faceit_available: bool = True
) -> HabitOut | None:
    """The costliest habit now, as the session report recalls it. A failure here never fails the
    report: it is logged, and the report has no habit (a savepoint keeps its transaction usable)."""
    try:
        with conn.transaction():
            found = compute(conn, user, faceit_available=faceit_available)
    except Exception:
        log.exception("habits of the session report")
        return None
    return found.habits[0] if found.habits else None


@router.get("/habits")
def get_habits(
    conn: ConnDep,
    user: UserDep,
    settings: SettingsDep,
    reference: Annotated[Literal["level", "above"] | None, Query()] = None,
    mode: Annotated[Literal["auto", "premier", "faceit"] | None, Query()] = None,
) -> HabitsOut:
    """The user's habits over 30 days, against their level or the one above, in Premier or FACEIT
    (default: their settings)."""
    return compute(conn, user, reference, faceit_available=bool(settings.faceit_api_key), mode=mode)


def _valid(band: int | None, width: int, published: list[int]) -> bool:
    return band is None or (band >= 0 and band % width == 0 and band in published)


@router.put("/settings/habits", status_code=status.HTTP_204_NO_CONTENT)
def set_habit_settings(body: HabitSettingsIn, conn: ConnDep, user: UserDep) -> None:
    """The level the habits compare with, the mode, and a band chosen by hand per mode (422
    `band_invalid`, or `faceit_band_invalid`, when a new one is not a band that is published).
    `band`, `mode` and `faceit_band` absent: kept as they are."""
    given = body.model_fields_set
    stored = _settings(conn, user)
    band = body.band if "band" in given else stored.band
    faceit_band = body.faceit_band if "faceit_band" in given else stored.faceit_band
    # A band kept as it was passes, even if it is no longer published (the references moved):
    # changing the mode alone must not fail on it.
    if band != stored.band and not _valid(band, rules.BAND, _published(conn, "premier")):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "band_invalid")
    if faceit_band != stored.faceit_band and not _valid(
        faceit_band, rules.FACEIT_BAND, _published(conn, "faceit")
    ):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "faceit_band_invalid")
    mode = body.mode if body.mode is not None else stored.mode
    conn.execute(
        """
        INSERT INTO habits_setting (user_id, reference, band, mode, faceit_band)
        VALUES (%s, %s, %s, %s, %s)
        ON CONFLICT (user_id) DO UPDATE
        SET reference = excluded.reference, band = excluded.band, mode = excluded.mode,
            faceit_band = excluded.faceit_band, updated_at = now()
        """,
        (user, body.reference, band, mode, faceit_band),
    )


def report(db: Database, faceit_available: bool = True) -> dict[str, Any]:
    """Anonymous aggregates of every real user's habits now, to measure the rules on an instance
    (`untraded-api habits-report`), apart for each mode compared (`by_mode`: every user measured
    in Premier, then in FACEIT), and how the FACEIT matches fared against FACEIT's statistics
    (`faceit_checks`): no Steam ID, name, ELO or user id in it. Read only: each user's habits are
    computed as that user, as the page would, and nothing is written."""
    with db.admin() as conn:
        users = [
            r[0]
            for r in conn.execute(
                "SELECT id FROM app_user WHERE deleted_at IS NULL AND steam_id >= %s",
                (FIRST_REAL_STEAM_ID,),
            )
        ]
        checks = {
            str(r[0]): r[1]
            for r in conn.execute(
                "SELECT coalesce(reason, 'verified'), count(*) FROM faceit_match_check "
                "GROUP BY 1 ORDER BY 1"
            )
        }
        unchecked = conn.execute(
            "SELECT count(*) FROM match m WHERE m.mode = 'faceit' AND m.status = 'ready' "
            "AND NOT EXISTS (SELECT 1 FROM faceit_match_check c WHERE c.match_id = m.id)"
        ).fetchone()
        bands = {
            str(r[0]): r[1]
            for r in conn.execute(
                "SELECT mode, count(DISTINCT band_low) FROM level_reference GROUP BY mode "
                "ORDER BY mode"
            )
        }
    by_mode = {mode: _measure(db, users, mode, faceit_available) for mode in ("premier", "faceit")}
    return {
        "users": len(users),
        "min_matches": rules.MIN_MATCHES,
        "bands_published": bands,
        "faceit_checks": {**checks, "unchecked": unchecked[0] if unchecked else 0},
        "by_mode": by_mode,
    }


def _measure(
    db: Database, users: list[uuid.UUID], mode: rules.Mode, faceit_available: bool
) -> dict[str, Any]:
    measured = 0
    per_player: Counter[int] = Counter()
    fired: Counter[str] = Counter()
    unplaced: Counter[str] = Counter()
    missing: dict[str, Counter[str]] = defaultdict(Counter)
    bands: Counter[str] = Counter()
    compared: Counter[str] = Counter()
    errors = 0
    for user in users:
        try:
            with db.transaction(user) as conn:
                found = compute(conn, user, "level", faceit_available=faceit_available, mode=mode)
                conn.rollback()  # read only, whatever happened
        except (psycopg.Error, HTTPException):
            errors += 1  # counted, never named; a bug in the rules still stops the report
            continue
        if found.matches < found.min_matches:
            continue
        measured += 1
        per_player[len(found.habits)] += 1
        bands[found.band.source or "none"] += 1
        compared[_bucket(found.compared_matches)] += 1
        for habit in found.habits:
            fired[habit.metric_id] += 1
            if habit.percentile_reason is not None:
                unplaced[habit.metric_id] += 1
        for item in found.not_enough:
            missing[item.reason][item.id] += 1
    catalogue = [h.metric for h in rules.CATALOGUE] + [rules.DEATH_SPOT]
    return {
        "players_measured": measured,
        "errors": errors,
        "band_source": dict(bands),
        "compared_matches": dict(sorted(compared.items())),
        "habits_per_player": {str(k): v for k, v in sorted(per_player.items())},
        "fired": {m: fired[m] for m in catalogue},
        "never_fired": [m for m in catalogue if not fired[m]],
        "fired_without_percentile": dict(unplaced),
        "not_enough": {reason: dict(counts) for reason, counts in sorted(missing.items())},
    }


def _bucket(count: int) -> str:
    """A count of matches, in ranges coarse enough to name nobody."""
    if count == 0:
        return "0"
    if count < rules.MIN_MATCHES:
        return f"1-{rules.MIN_MATCHES - 1}"
    return f"{rules.MIN_MATCHES}+"
