# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Counting the steps before an account: the landing page shown, the demo opened, the way to Steam
and back (migration 0036). A total per day and step, and nothing about who came: no cookie, no
identifier, no address, no browser, no referrer, nothing left with the visitor.

The browser's name is read once, in memory, to leave out the robots that say what they are; it is
neither kept nor logged. Counting happens after the answer is sent, and a failure only logs a line:
no visitor waits for it or sees it. Three limits hold a flood: a rate per step and two writes at a
time here, and the database's 10,000 a day per step.

`UNTRADED_SIGNUP_COUNTS=off` turns it all off. What the admin sees of it: `funnel`.
"""

# No `from __future__ import annotations`: FastAPI reads the dependencies from the annotations.

import logging
import re
import threading
import time
from collections.abc import Callable
from typing import Annotated, Literal

import psycopg
from fastapi import APIRouter, BackgroundTasks, Depends, Request, status

from untraded_api.db import Database
from untraded_api.deps import DatabaseDep, SettingsDep, token_hash

log = logging.getLogger("untraded.api")
router = APIRouter()

Step = Literal["landing", "demo", "steam", "back"]
"""`back`: back from Steam, which the database splits by whether the account existed."""

ROBOT = re.compile(
    # Not the Cubot phones, whose name ends as a robot's.
    r"(?<!cu)bot|crawl|spider|slurp|headless|lighthouse|preview|facebookexternalhit|scanner"
    r"|monitor|uptime|pingdom|archiver",
    re.IGNORECASE,
)
"""What the robots that give their name have in it: search engines, link previews, uptime checks."""

BURST = 60
PER_SECOND = 1.0
"""The most a step counts in a burst, then per second, for the whole site: a flood costs the
database one short write a second."""
WRITING = threading.BoundedSemaphore(2)
"""The writes at the same time. Those of a step wait for the same row: on a slow database they would
otherwise hold every connection and thread of the API. Without a place, a visit is not counted."""
DATABASE_SECONDS = 2.0
"""How long counting waits for the database, before giving up on that one."""


def is_robot(user_agent: str | None) -> bool:
    """Whether the request names itself as something else than a person's browser: every browser's
    name starts with `Mozilla/`, a script's does not."""
    name = user_agent or ""
    return not name.startswith("Mozilla/") or ROBOT.search(name) is not None


class Rate:
    """A bucket of `burst` tokens per step, refilled at `per_second`."""

    def __init__(
        self,
        burst: int = BURST,
        per_second: float = PER_SECOND,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._burst, self._per_second, self._clock = burst, per_second, clock
        self._left: dict[str, tuple[float, float]] = {}
        self._lock = threading.Lock()

    def take(self, step: Step) -> bool:
        with self._lock:
            now = self._clock()
            left, since = self._left.get(step, (float(self._burst), now))
            left = min(float(self._burst), left + (now - since) * self._per_second)
            taken = left >= 1
            self._left[step] = (left - 1 if taken else left, now)
            return taken


def write(db: Database, step: Step, token: str | None) -> None:
    """Adds one to today's total. Never raises: a visit not counted is only a visit not counted."""
    if not WRITING.acquire(blocking=False):
        return
    try:
        with db.transaction(None, timeout=DATABASE_SECONDS) as conn:
            conn.execute(f"SET LOCAL statement_timeout = {int(DATABASE_SECONDS * 1000)}")
            conn.execute(
                "SELECT count_signup_step(%s, %s)", (step, token_hash(token) if token else None)
            )
    except psycopg.Error as error:  # the pool's errors too
        log.warning("a visit was not counted (%s): %s", step, type(error).__name__)
    finally:
        WRITING.release()


class Counter:
    """Counts the step a request reached, once its answer is sent."""

    def __init__(
        self, request: Request, tasks: BackgroundTasks, db: DatabaseDep, settings: SettingsDep
    ) -> None:
        self._request, self._tasks, self._db = request, tasks, db
        self._on = settings.signup_counts

    def __call__(self, step: Step, token: str | None = None) -> None:
        """`token`, for `back`: the session just opened, if any."""
        if not self._on or is_robot(self._request.headers.get("user-agent")):
            return
        rate: Rate = self._request.app.state.signup_rate
        if rate.take(step):
            self._tasks.add_task(write, self._db, step, token)


CounterDep = Annotated[Counter, Depends()]


@router.post("/signup/landing", status_code=status.HTTP_204_NO_CONTENT)
def landing_seen(count: CounterDep) -> None:
    """The landing page was shown in a browser: the page says so once, with an empty request. The
    answer is the same whether it counted or not."""
    count("landing")
