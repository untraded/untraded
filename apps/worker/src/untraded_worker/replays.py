# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The 2D viewer's round replays (`untraded.replay`), kept next to each match's tables:
`matches/{match_id}/replay/{round}.json.gz`. The parse job writes them; `untraded-worker replays`
writes them for matches parsed before, or again after a format change (`--force`)."""

from __future__ import annotations

import logging
import uuid
from collections.abc import Mapping
from typing import Any

import polars as pl
import psycopg

from untraded.replay import build_replays, to_json_gz
from untraded_worker.store import LocalStore

log = logging.getLogger("untraded.worker")


def replay_key(prefix: str, round_number: int) -> str:
    return f"{prefix}/replay/{round_number}.json.gz"


def write_replays(store: LocalStore, prefix: str, tables: Mapping[str, pl.DataFrame]) -> int:
    """Builds and writes every round's replay; returns how many."""
    return keep(store, prefix, {n: to_json_gz(r) for n, r in build_replays(tables).items()})


def keep(store: LocalStore, prefix: str, replays: Mapping[int, bytes]) -> int:
    """Writes the replays the analysis made (`isolated`); returns how many."""
    for number, replay in replays.items():
        store.write_bytes(replay_key(prefix, number), replay)
    return len(replays)


def hold_ready(conn: psycopg.Connection[Any], match_id: uuid.UUID) -> bool:
    """Locks a match until the end of the transaction; False when it is gone, or no longer ready.
    What only refers to it (a comment, a session) does not wait."""
    row = conn.execute(
        "SELECT 1 FROM match WHERE id = %s AND status = 'ready' FOR NO KEY UPDATE", (match_id,)
    ).fetchone()
    return row is not None


def backfill(conn: psycopg.Connection[Any], store: LocalStore, *, force: bool = False) -> int:
    """Writes the replays of the ready matches that have none (all of them with `force`);
    returns how many matches got replays. A match that fails is logged and skipped. Each match is
    held while its files are written: an erasure meanwhile waits, then deletes them."""
    done = 0
    rows = conn.execute(
        "SELECT id, parquet_prefix FROM match WHERE status = 'ready' "
        "AND parquet_prefix IS NOT NULL ORDER BY parsed_at"
    ).fetchall()
    for match_id, prefix in rows:
        if not force and store.path(f"{prefix}/replay").is_dir():
            continue
        try:
            with conn.transaction():
                if not hold_ready(conn, match_id):
                    continue
                count = write_replays(store, prefix, store.read_tables(prefix))
        except Exception:  # one broken match must not stop the others
            log.exception("replays of match %s failed", match_id)
            continue
        log.info("match %s: %d round replay(s)", match_id, count)
        done += 1
    return done
