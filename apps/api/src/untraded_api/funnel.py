# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Where players stop, from the landing page to coming back: the admin's sign-up page.

Two kinds of numbers. Before an account, the totals of `signup_steps`: visits, not people, since
nothing tells one visitor from another. From the account on, nothing is recorded for this page:
each number is read from what the accounts already have (consent, sources, matches, reports,
sign-in sessions). An erased account therefore leaves it at once.

Numbers only: no name, no Steam ID, no account id.
"""

# No `from __future__ import annotations`: FastAPI reads the dependencies from the annotations.

import datetime as dt
from typing import Annotated, Literal

from fastapi import APIRouter, Query
from pydantic import BaseModel, BeforeValidator

from untraded_api.deps import AdminDep, SettingsDep
from untraded_api.settings import FIRST_REAL_STEAM_ID

router = APIRouter(prefix="/admin", tags=["admin"])

DAILY_LIMIT = 10_000
"""The most a step counts in a day (`signup_count`, migration 0036)."""
Days = Annotated[Literal[7, 30, 90], BeforeValidator(int), Query()]
"""The periods of the page; read as a number first, since an address only holds text."""
WEEK = dt.timedelta(days=7)


class FunnelStep(BaseModel):
    key: str
    """`landing`, `demo`, `steam`, `back`, then `account`, `consent`, `source`, `match` and
    `report`."""
    count: int | None
    """Null when visits are not counted, and none was in the period."""
    reached: int | None = None
    of: int | None = None
    """The share of the step before: `reached` out of `of`. Null without a step before to compare
    with. `reached` is `count`, but for the accounts (those made on a day with a visit counted, but
    for the first, counted from the hour it began only. Approximate all the same: a day when
    counting was turned off or on is counted in part too, and an account added from the command line
    never came back from Steam)."""


class Returned(BaseModel):
    """The accounts old enough to have come back, and those that did."""

    since: dt.date
    until: dt.date
    """The accounts were made between these days, both included."""
    accounts: int
    seen_again: int
    """Seen a day or more after they were made."""
    first_week: int
    """Of those, the ones certainly seen between a day and 7 days after. A sign-in session keeps
    when it was last used only: for someone seen later, when they first came back is not known."""


class Funnel(BaseModel):
    days: int
    since: dt.date
    """The first day of the period; the last one is today (UTC)."""
    counting: bool
    """`UNTRADED_SIGNUP_COUNTS`: whether visits are being counted."""
    counted_since: dt.date | None
    """The first day with a visit counted, ever; null when there is none."""
    full_days: int
    """Days of the period when a step reached `daily_limit`: its number is worth nothing."""
    daily_limit: int = DAILY_LIMIT
    steps: list[FunnelStep]
    known: int
    """Of the returns from Steam, those to an account that existed."""
    requests: int
    """The invitation requests of the period still waiting."""
    returned: Returned | None
    """Null when sign-in sessions are too short to tell (`UNTRADED_SESSION_DAYS`)."""


ACCOUNTS = """
WITH account AS (
    SELECT u.id, u.steam_id, u.created_at
    FROM app_user u
    WHERE u.deleted_at IS NULL AND u.steam_id >= %(first_real)s AND u.created_at >= %(start)s
), reached AS (
    SELECT a.created_at,
           EXISTS (SELECT 1 FROM consent_current c
                   WHERE c.user_id = a.id AND c.analysis) AS consent,
           EXISTS (SELECT 1 FROM ingest_source s WHERE s.user_id = a.id AND s.kind = 'valve_bot')
           OR EXISTS (SELECT 1 FROM extension_token t WHERE t.user_id = a.id)
           OR EXISTS (SELECT 1 FROM ingest_source s JOIN match_source ms ON ms.source_id = s.id
                      WHERE s.user_id = a.id AND s.kind = 'upload') AS source,
           EXISTS (SELECT 1 FROM workspace w
                   JOIN workspace_match wm ON wm.workspace_id = w.id AND wm.reason = 'own'
                   JOIN match m ON m.id = wm.match_id AND m.status = 'ready'
                   WHERE w.created_by = a.id AND w.kind = 'personal') AS match,
           EXISTS (SELECT 1 FROM play_session p WHERE p.steam_id = a.steam_id) AS report
    FROM account a
)
SELECT count(*),
       count(*) FILTER (WHERE (created_at AT TIME ZONE 'UTC')::date
                              IN (SELECT day FROM signup_count
                                  WHERE day > (SELECT min(day) FROM signup_count))),
       count(*) FILTER (WHERE consent),
       count(*) FILTER (WHERE consent AND (source OR match)),
       count(*) FILTER (WHERE consent AND match),
       count(*) FILTER (WHERE consent AND match AND report)
FROM reached
"""
"""The accounts made in the period, and how far each has come today: a step counts those that took
the ones before it too, so a number is never above the previous one. A match may come without a
source of the player's own (someone else's import counts for them): that is one way past `source`.
The demo's invented accounts are left out, as everywhere in the admin."""

RETURNED = """
SELECT count(*),
       count(*) FILTER (WHERE EXISTS (
           SELECT 1 FROM auth_session s
           WHERE s.user_id = u.id AND s.last_seen_at >= u.created_at + interval '1 day')),
       count(*) FILTER (WHERE EXISTS (
           SELECT 1 FROM auth_session s
           WHERE s.user_id = u.id
             AND (s.last_seen_at >= u.created_at + interval '1 day'
                  AND s.last_seen_at < u.created_at + interval '7 days'
                  OR s.created_at >= u.created_at + interval '1 day'
                  AND s.created_at < u.created_at + interval '7 days')))
FROM app_user u
WHERE u.deleted_at IS NULL AND u.steam_id >= %(first_real)s
  AND u.created_at >= %(start)s AND u.created_at < %(end)s
"""


def midnight(day: dt.date) -> dt.datetime:
    return dt.datetime.combine(day, dt.time(), dt.UTC)


def returned(
    conn: AdminDep, start: dt.date, today: dt.date, session_ttl: dt.timedelta
) -> Returned | None:
    """The accounts whose 7th day fell in the period. Those older than a sign-in session are left
    out: the session of their first days is deleted, and with it whether they came back."""
    day = dt.timedelta(days=1)
    last = today - WEEK - day  # a full 7 days ago, whatever the hour the account was made
    first = max(start - WEEK - day, today - session_ttl + day)
    if first > last:
        return None
    row = conn.execute(
        RETURNED,
        {
            "first_real": FIRST_REAL_STEAM_ID,
            "start": midnight(first),
            "end": midnight(last + day),
        },
    ).fetchone()
    accounts, seen_again, first_week = row or (0, 0, 0)
    return Returned(
        since=first, until=last, accounts=accounts, seen_again=seen_again, first_week=first_week
    )


@router.get("/funnel")
def funnel(conn: AdminDep, settings: SettingsDep, days: Days = 30) -> Funnel:
    """How many reach each step, over the last `days` days."""
    today = dt.datetime.now(dt.UTC).date()
    start = today - dt.timedelta(days=days - 1)
    totals: dict[str, int] = dict(
        conn.execute(
            "SELECT step, sum(total)::integer FROM signup_count WHERE day >= %s GROUP BY step",
            (start,),
        ).fetchall()
    )
    first, full, new_compared = conn.execute(
        "SELECT min(day), count(DISTINCT day) FILTER (WHERE day >= %(start)s AND total >= %(max)s),"
        " coalesce(sum(total) FILTER (WHERE step = 'back_new' AND day >= %(start)s"
        " AND day > (SELECT min(day) FROM signup_count)), 0)::integer FROM signup_count",
        {"start": start, "max": DAILY_LIMIT},
    ).fetchone() or (None, 0, 0)
    compared = first is not None and first < today
    made, made_counted, consent, source, match, report = conn.execute(
        ACCOUNTS, {"first_real": FIRST_REAL_STEAM_ID, "start": midnight(start)}
    ).fetchone() or (0, 0, 0, 0, 0, 0)
    requests = conn.execute(
        "SELECT count(*) FROM invitation_request WHERE requested_at >= %s", (midnight(start),)
    ).fetchone()

    def visits(key: str, count: int, of: int | None = None) -> FunnelStep:
        if not totals and not settings.signup_counts:
            return FunnelStep(key=key, count=None)
        return FunnelStep(key=key, count=count, reached=None if of is None else count, of=of)

    landing, steam = totals.get("landing", 0), totals.get("steam", 0)
    new, known = totals.get("back_new", 0), totals.get("back_known", 0)
    return Funnel(
        days=days,
        since=start,
        counting=settings.signup_counts,
        counted_since=first,
        full_days=full,
        steps=[
            visits("landing", landing),
            visits("demo", totals.get("demo", 0), landing),
            # Out of the landing page's views, not the demo's: the demo is a detour, not a gate.
            visits("steam", steam, landing),
            visits("back", new + known, steam),
            FunnelStep(
                key="account",
                count=made,
                reached=made_counted if compared else None,
                of=new_compared if compared else None,
            ),
            FunnelStep(key="consent", count=consent, reached=consent, of=made),
            FunnelStep(key="source", count=source, reached=source, of=consent),
            FunnelStep(key="match", count=match, reached=match, of=source),
            FunnelStep(key="report", count=report, reached=report, of=match),
        ],
        known=known,
        requests=requests[0] if requests else 0,
        returned=returned(conn, start, today, settings.session_ttl),
    )
