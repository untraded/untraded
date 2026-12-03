# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
from __future__ import annotations

import datetime as dt
from typing import Any

import psycopg
import pytest

from untraded_worker import queue
from untraded_worker.cli import _kinds


def test_backoff_doubles_up_to_one_hour() -> None:
    delays = [queue.backoff(n) for n in range(1, 10)]
    assert delays[:4] == [dt.timedelta(seconds=s) for s in (30, 60, 120, 240)]
    assert delays[-1] == dt.timedelta(hours=1)
    assert delays == sorted(delays)
    assert queue.backoff(1000) == dt.timedelta(hours=1)  # no overflow


def _status(conn: psycopg.Connection[Any], job_id: int) -> tuple[Any, ...]:
    row = conn.execute(
        "SELECT status::text, attempts, locked_by, last_error, run_at > now(), finished_at "
        "FROM job WHERE id = %s",
        (job_id,),
    ).fetchone()
    assert row is not None
    return tuple(row)


@pytest.mark.db
def test_claim_takes_the_highest_priority_ready_job(conn: psycopg.Connection[Any]) -> None:
    low = queue.enqueue(conn, "parse", {"match": 1})
    high = queue.enqueue(conn, "parse", {"match": 2}, priority=20)
    queue.enqueue(conn, "download")
    job = queue.claim(conn, ["parse"], "w1")
    assert job is not None
    assert (job.id, job.kind, job.payload, job.attempts) == (high, "parse", {"match": 2}, 1)
    assert _status(conn, high)[:3] == ("running", 1, "w1")
    second = queue.claim(conn, ["parse"], "w1")
    assert second is not None
    assert second.id == low
    assert queue.claim(conn, ["parse"], "w1") is None


@pytest.mark.db
def test_a_locked_job_is_skipped_by_another_worker(
    conn: psycopg.Connection[Any], conninfo: str
) -> None:
    first = queue.enqueue(conn, "parse")
    second = queue.enqueue(conn, "parse")
    with psycopg.connect(conninfo) as other:  # an open transaction keeps its row lock
        taken = queue.claim(other, ["parse"], "w1")
        assert taken is not None
        assert taken.id == first
        mine = queue.claim(conn, ["parse"], "w2")
        assert mine is not None
        assert mine.id == second
        assert queue.claim(conn, ["parse"], "w2") is None
        other.rollback()


@pytest.mark.db
def test_complete(conn: psycopg.Connection[Any]) -> None:
    queue.enqueue(conn, "parse")
    job = queue.claim(conn, ["parse"], "w1")
    assert job is not None
    queue.complete(conn, job)
    status, _, locked_by, error, _, finished = _status(conn, job.id)
    assert (status, locked_by, error) == ("done", None, None)
    assert finished is not None


@pytest.mark.db
def test_a_failed_job_comes_back_later_then_dies(conn: psycopg.Connection[Any]) -> None:
    job_id = queue.enqueue(conn, "parse", max_attempts=2)
    job = queue.claim(conn, ["parse"], "w1")
    assert job is not None
    assert not queue.fail(conn, job, "boom")
    assert _status(conn, job_id) == ("queued", 1, None, "boom", True, None)
    assert queue.claim(conn, ["parse"], "w1") is None  # not before its backoff

    conn.execute("UPDATE job SET run_at = now() WHERE id = %s", (job_id,))
    job = queue.claim(conn, ["parse"], "w1")
    assert job is not None
    assert job.attempts == 2
    assert queue.fail(conn, job, "boom again")
    status, attempts, _, error, _, finished = _status(conn, job_id)
    assert (status, attempts, error) == ("dead", 2, "boom again")
    assert finished is not None


@pytest.mark.db
def test_abandoned_jobs_are_found(conn: psycopg.Connection[Any]) -> None:
    old = queue.enqueue(conn, "parse")
    recent = queue.enqueue(conn, "parse")
    for _ in range(2):
        assert queue.claim(conn, ["parse"], "w1") is not None
    conn.execute("UPDATE job SET locked_at = now() - interval '1 hour' WHERE id = %s", (old,))
    with conn.transaction():
        assert [j.id for j in queue.abandoned(conn)] == [old]  # gone for 30 minutes
        assert [j.id for j in queue.abandoned(conn, worker="w1")] == [old, recent]
        assert queue.abandoned(conn, worker="w2") == []
        # A worker judges only the kinds it runs (a downloader leaves the parses alone).
        assert queue.abandoned(conn, kinds=["download"]) == []
        assert [j.id for j in queue.abandoned(conn, kinds=["parse"])] == [old]


def test_kinds_lists_drop_empty_items() -> None:
    assert _kinds(None) == []
    assert _kinds("") == []  # an unset variable in compose.yaml
    assert _kinds(" download, parse,,") == ["download", "parse"]


def _match(
    conn: psycopg.Connection[Any], played_hours_before: float | None, *, upload: bool = False
) -> str:
    """A match the collector found now, played that many hours before (None: undated)."""
    row = conn.execute(
        "INSERT INTO match (mode, status, played_at) "
        "VALUES ('premier', 'downloading', now() - %s * interval '1 hour') RETURNING id::text",
        (played_hours_before,),
    ).fetchone()
    assert row is not None
    if upload:
        conn.execute(
            "INSERT INTO match_source (match_id, kind, external_id) VALUES (%s, 'upload', %s)",
            (row[0], row[0]),
        )
    return str(row[0])


def _priority(conn: psycopg.Connection[Any], job_id: int) -> int:
    row = conn.execute("SELECT priority FROM job WHERE id = %s", (job_id,)).fetchone()
    assert row is not None
    return int(row[0])


@pytest.fixture
def matches(conn: psycopg.Connection[Any]) -> psycopg.Connection[Any]:
    conn.execute("TRUNCATE match CASCADE")
    return conn


@pytest.mark.db
def test_a_job_takes_its_priority_from_its_match(matches: psycopg.Connection[Any]) -> None:
    conn = matches
    fresh, old, undated = _match(conn, 2), _match(conn, 24 * 20), _match(conn, None)
    sent = _match(conn, 24 * 200, upload=True)  # an old demo, but a player waits for it
    expected = {
        (fresh, "download"): 10,
        (fresh, "parse"): 11,
        (fresh, "session"): 12,
        (sent, "ingest_upload"): 10,
        (sent, "parse"): 11,
        (old, "download"): 0,
        (old, "parse"): 1,
        (old, "session"): 2,
        (undated, "download"): 0,
    }
    for (match, kind), priority in expected.items():
        job = queue.enqueue(conn, kind, {"match_id": match})
        assert _priority(conn, job) == priority, (match, kind)
    # No match: what someone asked for (an erasure, a team's access, clips).
    assert _priority(conn, queue.enqueue(conn, "erase_player", {"user_id": "x"})) == 10
    assert _priority(conn, queue.enqueue(conn, "parse", {"match_id": "not-a-uuid"})) == 11
    # An operator's explicit priority stays.
    assert _priority(conn, queue.enqueue(conn, "download", {"match_id": old}, priority=7)) == 7


@pytest.mark.db
def test_a_rejected_upload_does_not_make_its_match_interactive(
    matches: psycopg.Connection[Any],
) -> None:
    conn = matches
    match = _match(conn, 24 * 20, upload=True)
    conn.execute("UPDATE match_source SET rejected = 'not_a_player' WHERE match_id = %s", (match,))
    assert _priority(conn, queue.enqueue(conn, "parse", {"match_id": match})) == 1


@pytest.mark.db
def test_a_match_just_played_overtakes_the_backfill_one_match_at_a_time(
    matches: psycopg.Connection[Any],
) -> None:
    conn = matches
    backfill = [queue.enqueue(conn, "download", {"match_id": _match(conn, 24 * 9)}) for _ in "ab"]
    backfill_parse = queue.enqueue(conn, "parse", {"match_id": _match(conn, 24 * 9)})
    fresh = [_match(conn, 1) for _ in "ab"]
    downloads = [queue.enqueue(conn, "download", {"match_id": m}) for m in fresh]

    order = []
    job = queue.claim(conn, ["download", "parse", "session"], "w1")
    assert job is not None
    assert job.id == downloads[0]
    # Its download done, the match's parse comes before the next fresh download.
    parse = queue.enqueue(conn, "parse", {"match_id": fresh[0]})
    queue.complete(conn, job)
    while (job := queue.claim(conn, ["download", "parse", "session"], "w1")) is not None:
        order.append(job.id)
        queue.complete(conn, job)
    assert order == [parse, downloads[1], backfill_parse, *backfill]


@pytest.mark.db
def test_a_job_waiting_for_24_hours_ranks_one_tier_higher(matches: psycopg.Connection[Any]) -> None:
    conn = matches
    starving = queue.enqueue(conn, "download", {"match_id": _match(conn, 24 * 9)})
    fresh = queue.enqueue(conn, "download", {"match_id": _match(conn, 1)})
    fresh_parse = queue.enqueue(conn, "parse", {"match_id": _match(conn, 1)})
    conn.execute(
        "UPDATE job SET queued_since = now() - interval '25 hours', run_at = now() - interval "
        "'25 hours' WHERE id = %s",
        (starving,),
    )
    claimed = []
    while (job := queue.claim(conn, ["download", "parse"], "w1")) is not None:
        claimed.append(job.id)
        queue.complete(conn, job)
    # Aged, the backfill download ties with fresh downloads and was ready first; a fresh match's
    # parse still goes before it.
    assert claimed == [fresh_parse, starving, fresh]


@pytest.mark.db
def test_the_claim_reads_the_queued_jobs_through_the_partial_index(
    conn: psycopg.Connection[Any],
) -> None:
    for _ in range(3):
        queue.enqueue(conn, "parse")
    with conn.transaction():
        conn.execute("SET LOCAL enable_seqscan = off")
        plan = "\n".join(
            str(row[0])
            for row in conn.execute(
                """
                EXPLAIN SELECT id FROM job
                WHERE status = 'queued' AND run_at <= now() AND kind = ANY(%s)
                ORDER BY job_rank(priority, queued_since) DESC, run_at
                LIMIT 1 FOR UPDATE SKIP LOCKED
                """,
                (["parse"],),
            ).fetchall()
        )
    assert "job_ready" in plan, plan
    assert "job_rank" not in plan, plan  # inlined: no function call per row


@pytest.mark.db
def test_a_parse_waits_since_its_match_was_queued(matches: psycopg.Connection[Any]) -> None:
    """Aged downloads must not all pass the parses they produce (raw demos would pile up)."""
    conn = matches
    old_match = _match(conn, 24 * 9)
    conn.execute(
        "UPDATE match SET created_at = now() - interval '25 hours' WHERE id = %s", (old_match,)
    )
    aged_download = queue.enqueue(conn, "download", {"match_id": _match(conn, 24 * 9)})
    conn.execute(
        "UPDATE job SET queued_since = now() - interval '25 hours', run_at = now() - interval "
        "'25 hours' WHERE id = %s",
        (aged_download,),
    )
    parse = queue.enqueue(conn, "parse", {"match_id": old_match})
    session = queue.enqueue(conn, "session", {"match_id": old_match, "steam_id": "1"})
    waited = conn.execute(
        "SELECT id, queued_since < now() - interval '24 hours' FROM job WHERE id = ANY(%s)",
        ([parse, session],),
    ).fetchall()
    assert dict(waited) == {parse: True, session: False}
    job = queue.claim(conn, ["download", "parse"], "w1")
    assert job is not None
    assert job.id == parse  # 1 + 10 against 0 + 10
