# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""`untraded-worker change-secret-key`: re-encrypts with a new UNTRADED_SECRET_KEY everything the
former one protects in the database (`SEALED`), so that nobody gives their codes again. It lives in
the worker: the image has the sealed format (`untraded_store.secrets_box`) and the database's own
role, and needs neither Steam nor the bot.

Everything is written in one transaction, read back with the new key before it is committed: all
of it or nothing. A value the new key already opens is skipped, so the command can be run again; one
that neither key opens is left as it is, and counted.

The tables are locked against writes meanwhile. A player who gives their codes then either comes
first, and those codes are re-encrypted, or waits for the end, and theirs replace ours: never the
other way round. When the service that took them still had the former key, a second run moves them
to the new one.

Only counts come out of here: no code, address or identifier, in the logs or in an error."""

from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, LiteralString

import psycopg
from psycopg import sql

from untraded_store.secrets_box import encrypt, secret_key, try_decrypt

NEW, FORMER = "UNTRADED_SECRET_KEY", "UNTRADED_SECRET_KEY_FORMER"
LOCK_TIMEOUT = "15s"
"""How long to wait for a service that is writing: the callers queue behind this command."""


@dataclass(frozen=True)
class Sealed:
    """A column sealed with the key."""

    what: str
    table: LiteralString
    column: LiteralString
    id: LiteralString
    """The row's primary key."""
    owner: LiteralString
    """The column whose value, as text, is the additional authenticated data."""


SEALED = (
    Sealed("players' authentication codes", "ingest_source", "secret", "id", "id"),
    Sealed(
        "teams' Discord webhooks",
        "team_discord",
        "webhook_sealed",
        "workspace_id",
        "workspace_id",
    ),
    Sealed(
        "former Discord webhooks with messages to delete",
        "team_discord_removal",
        "webhook_sealed",
        "id",
        "workspace_id",
    ),
    Sealed(
        "share codes of demos still asked for",
        "demo_request",
        "sealed_code",
        "match_id",
        "match_id",
    ),
    Sealed(
        "share codes of matches other players wait for",
        "match_follower",
        "sealed_code",
        "id",
        "match_id",
    ),
)
"""Everything the key encrypts in the database, in the order the tables are locked. A test compares
it with the schema: a new `bytea` column has to be listed here, or known not to be sealed."""


class ChangeError(Exception):
    """The key was not changed. The message says why, without any secret."""


@dataclass
class Counts:
    changed: int = 0
    """Opened by the former key only: re-encrypted (or to re-encrypt, in a dry run)."""
    current: int = 0
    """Opened by the new key already."""
    unreadable: int = 0
    """Opened by neither: left as they are."""


def keys(environment: Mapping[str, str] = os.environ) -> tuple[bytes, bytes]:
    """The former key and the new one, from the environment only: an argument would show in the
    list of processes. The new one is the variable the services read, so what this command checks
    is what they will open."""
    try:
        former = secret_key(environment.get(FORMER), FORMER)
        new = secret_key(environment.get(NEW), NEW)
    except ValueError as error:
        raise ChangeError(f"nothing was changed: {error}") from None
    if former == new:
        raise ChangeError(
            f"nothing was changed: {FORMER} and {NEW} are the same key, put the new one in {NEW}"
        )
    return former, new


def change(
    conn: psycopg.Connection[Any], former: bytes, new: bytes, *, dry_run: bool = False
) -> dict[str, Counts]:
    """Moves everything `former` opens to `new`; what was found, by kind. With `dry_run`, only
    reads: no lock, and the services may be running."""
    try:
        with conn.transaction():
            if dry_run:
                conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
            else:
                conn.execute(
                    sql.SQL("SET LOCAL lock_timeout = {}").format(sql.Literal(LOCK_TIMEOUT))
                )
                # Readers go on; writers wait, and so does a job that holds a row to write it.
                conn.execute(
                    sql.SQL("LOCK TABLE {} IN EXCLUSIVE MODE").format(
                        sql.SQL(", ").join(sql.Identifier(s.table) for s in SEALED)
                    )
                )
            return {s.what: _change(conn, s, former, new, dry_run=dry_run) for s in SEALED}
    except (psycopg.errors.LockNotAvailable, psycopg.errors.DeadlockDetected):
        raise ChangeError(
            "nothing was changed: a service is writing in the database. Stop them (api, collector, "
            "worker), then run this again"
        ) from None
    except psycopg.Error as error:
        if conn.closed:  # perhaps while it was committed
            raise ChangeError(
                "the connection to the database was lost: run this again, it skips what is done"
            ) from None
        # Not the whole message: its details can hold the row.
        raise ChangeError(
            "nothing was changed: the database refused "
            f"({error.diag.message_primary or type(error).__name__})"
        ) from None


def _change(
    conn: psycopg.Connection[Any], sealed: Sealed, former: bytes, new: bytes, *, dry_run: bool
) -> Counts:
    counts = Counts()
    opened: dict[Any, str] = {}
    changed: list[tuple[bytes, Any]] = []
    before = _rows(conn, sealed)
    for row, (owner, value) in before.items():
        if (text := try_decrypt(new, value, owner)) is not None:
            counts.current += 1
        elif (text := try_decrypt(former, value, owner)) is not None:
            counts.changed += 1
            changed.append((encrypt(new, text, owner), row))
        else:
            counts.unreadable += 1
            continue
        opened[row] = text
    if dry_run or not changed:
        return counts
    with conn.cursor() as cursor:
        cursor.executemany(
            sql.SQL("UPDATE {} SET {} = %s WHERE {} = %s").format(
                sql.Identifier(sealed.table),
                sql.Identifier(sealed.column),
                sql.Identifier(sealed.id),
            ),
            changed,
        )
    after = _rows(conn, sealed)
    if after.keys() != before.keys() or not all(
        try_decrypt(new, value, owner) == opened[row] if row in opened else value == before[row][1]
        for row, (owner, value) in after.items()
    ):
        raise ChangeError(f"nothing was changed: {sealed.what} do not read back with the new key")
    return counts


def _rows(conn: psycopg.Connection[Any], sealed: Sealed) -> dict[Any, tuple[str, bytes]]:
    """By primary key: the additional authenticated data and the sealed value."""
    query = sql.SQL("SELECT {}, {}::text, {} FROM {} WHERE {} IS NOT NULL").format(
        sql.Identifier(sealed.id),
        sql.Identifier(sealed.owner),
        sql.Identifier(sealed.column),
        sql.Identifier(sealed.table),
        sql.Identifier(sealed.column),
    )
    return {row[0]: (row[1], bytes(row[2])) for row in conn.execute(query)}
