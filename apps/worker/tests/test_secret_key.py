# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""`change-secret-key`: everything UNTRADED_SECRET_KEY protects moves to another key, or nothing
does, whatever happens meanwhile."""

from __future__ import annotations

import base64
import logging
import threading
import time
import uuid
from collections.abc import Callable
from typing import Any

import psycopg
import pytest
from test_team_access import _team, _user

from untraded_store import discord
from untraded_store.discord import Webhook
from untraded_store.secrets_box import decrypt, encrypt, try_decrypt
from untraded_worker import cli, secret_key
from untraded_worker.secret_key import FORMER, NEW, SEALED, ChangeError, Counts, change, keys

OLD_KEY, NEW_KEY, OTHER_KEY = bytes(range(32)), bytes(range(32, 64)), bytes(32)
HOOK = Webhook("123456789012345678", "aB3_-" * 13 + "xyz")
SHARE_CODE = "CSGO-aaaaa-bbbbb-ccccc-ddddd-eeeee"
CODES, HOOKS, FORMER_HOOKS, SHARES, FOLLOWED = (s.what for s in SEALED)


def _encoded(key: bytes) -> str:
    return base64.b64encode(key).decode()


# ===========================================================================================
# Without a database
# ===========================================================================================


def test_the_keys_come_from_the_environment() -> None:
    assert keys({FORMER: _encoded(OLD_KEY), NEW: _encoded(NEW_KEY)}) == (OLD_KEY, NEW_KEY)


@pytest.mark.parametrize(
    ("environment", "said"),
    [
        ({NEW: _encoded(NEW_KEY)}, f"missing {FORMER} "),
        ({FORMER: _encoded(OLD_KEY)}, f"missing {NEW} "),
        ({FORMER: "a secret typed wrong!", NEW: _encoded(NEW_KEY)}, f"{FORMER} is not base64"),
        ({FORMER: _encoded(OLD_KEY), NEW: "clé"}, f"{NEW} is not base64"),
        ({FORMER: _encoded(OLD_KEY), NEW: _encoded(b"short")}, f"{NEW} must be 32 bytes"),
        # The same key, written another way.
        ({FORMER: _encoded(OLD_KEY), NEW: _encoded(OLD_KEY).rstrip("=")}, "are the same key"),
    ],
)
def test_wrong_keys_are_refused_without_showing_them(
    environment: dict[str, str], said: str
) -> None:
    with pytest.raises(ChangeError, match=said) as refused:
        keys(environment)
    for value in environment.values():
        assert value not in str(refused.value)


def test_a_badly_written_database_address_is_not_shown(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setenv("UNTRADED_DATABASE_URL", "postgresql://untraded:PASS%zzWORD@127.0.0.1:1/x")
    monkeypatch.setenv(FORMER, _encoded(OLD_KEY))
    monkeypatch.setenv(NEW, _encoded(NEW_KEY))
    assert cli.main(["change-secret-key"]) == 1
    assert "no connection to the database" in caplog.text
    assert "PASS" not in caplog.text


# ===========================================================================================
# With PostgreSQL
# ===========================================================================================


@pytest.fixture
def db(conn: psycopg.Connection[Any]) -> psycopg.Connection[Any]:
    conn.execute("TRUNCATE match, player, app_user, workspace, team_discord_removal CASCADE")
    return conn


def _auth_code(n: int) -> str:
    return f"AAAA-{n:05d}-BBBB"


def _source(db: psycopg.Connection[Any], n: int, key: bytes) -> uuid.UUID:
    """A followed player, the authentication code sealed as the API and the collector do."""
    user, source = _user(db, 76561198000000000 + n), uuid.uuid4()
    db.execute(
        "INSERT INTO ingest_source (id, user_id, kind, config, secret) "
        "VALUES (%s, %s, 'valve_bot', '{}', %s)",
        (source, user, encrypt(key, _auth_code(n), str(source))),
    )
    return source


def _fill(db: psycopg.Connection[Any], first: int, key: bytes) -> dict[str, Any]:
    """One value of each kind sealed with `key`, for the player `first`: their row's id by kind."""
    source = _source(db, first, key)
    team = _team(db, 76561198000000000 + first, [], slug=f"team-{first}")
    db.execute(
        "INSERT INTO team_discord (workspace_id, webhook_sealed, webhook_id, mode, locale) "
        "VALUES (%s, %s, %s, 'match', 'en')",
        (team, discord.seal(key, HOOK, team), HOOK.id),
    )
    # Its team may be gone: the address stays bound to it.
    gone = uuid.uuid4()
    removal = db.execute(
        "INSERT INTO team_discord_removal (workspace_id, webhook_sealed, message_ids) "
        "VALUES (%s, %s, ARRAY['42']) RETURNING id",
        (gone, discord.seal(key, HOOK, gone)),
    ).fetchone()
    match = db.execute(
        "INSERT INTO match (mode, status) VALUES ('premier', 'pending') RETURNING id"
    ).fetchone()
    assert removal is not None
    assert match is not None
    db.execute(
        "INSERT INTO demo_request (match_id, source_id, sealed_code, next_ask_at) "
        "VALUES (%s, %s, %s, now())",
        (match[0], source, encrypt(key, SHARE_CODE, str(match[0]))),
    )
    follower = db.execute(
        "INSERT INTO match_follower (match_id, source_id, sealed_code) VALUES (%s, %s, %s) "
        "RETURNING id",
        (match[0], source, encrypt(key, SHARE_CODE, str(match[0]))),
    ).fetchone()
    assert follower is not None
    return {
        CODES: source,
        HOOKS: team,
        FORMER_HOOKS: removal[0],
        SHARES: match[0],
        FOLLOWED: follower[0],
    }


def _stored(db: psycopg.Connection[Any]) -> dict[str, dict[Any, tuple[str, bytes]]]:
    return {s.what: secret_key._rows(db, s) for s in SEALED}


def _opened(db: psycopg.Connection[Any], key: bytes) -> dict[str, dict[Any, str | None]]:
    return {
        what: {row: try_decrypt(key, value, owner) for row, (owner, value) in rows.items()}
        for what, rows in _stored(db).items()
    }


def _all(counts: Counts) -> dict[str, Counts]:
    return dict.fromkeys((CODES, HOOKS, FORMER_HOOKS, SHARES, FOLLOWED), counts)


@pytest.mark.db
def test_every_sealed_column_of_the_schema_is_known(db: psycopg.Connection[Any]) -> None:
    """A new `bytea` column: seal it with the key and list it in `SEALED`, or name it here."""
    columns = db.execute(
        "SELECT c.table_name, c.column_name FROM information_schema.columns c "
        "JOIN information_schema.tables t USING (table_schema, table_name) "
        "WHERE c.table_schema = 'public' AND c.data_type = 'bytea' "
        "AND t.table_type = 'BASE TABLE'"
    ).fetchall()
    hashes = {(table, column) for table, column in columns if column == "token_hash"}
    assert {table for table, _ in hashes} == {
        "auth_session",
        "extension_token",
        "team_invitation",
    }
    assert set(columns) - hashes == {(s.table, s.column) for s in SEALED}


@pytest.mark.db
def test_everything_moves_to_the_new_key_and_back(db: psycopg.Connection[Any]) -> None:
    rows = _fill(db, 1, OLD_KEY)
    # A source without a code (a team's uploads, for one) has nothing to move.
    db.execute(
        "INSERT INTO ingest_source (user_id, kind) SELECT user_id, 'valve_bot' FROM ingest_source"
    )
    plain = {
        CODES: {rows[CODES]: _auth_code(1)},
        HOOKS: {rows[HOOKS]: HOOK.address},
        FORMER_HOOKS: {rows[FORMER_HOOKS]: HOOK.address},
        SHARES: {rows[SHARES]: SHARE_CODE},
        FOLLOWED: {rows[FOLLOWED]: SHARE_CODE},
    }
    assert change(db, OLD_KEY, NEW_KEY) == _all(Counts(changed=1))
    assert _opened(db, NEW_KEY) == plain
    assert all(text is None for kind in _opened(db, OLD_KEY).values() for text in kind.values())
    # As the worker opens it.
    sealed = _stored(db)[HOOKS][rows[HOOKS]][1]
    assert discord.open_sealed(NEW_KEY, sealed, rows[HOOKS]) == HOOK
    # Back to the former key.
    assert change(db, NEW_KEY, OLD_KEY) == _all(Counts(changed=1))
    assert _opened(db, OLD_KEY) == plain


@pytest.mark.db
def test_a_second_run_changes_nothing(db: psycopg.Connection[Any]) -> None:
    _fill(db, 1, OLD_KEY)
    change(db, OLD_KEY, NEW_KEY)
    before = _stored(db)
    assert change(db, OLD_KEY, NEW_KEY) == _all(Counts(current=1))
    assert _stored(db) == before


@pytest.mark.db
def test_what_neither_key_opens_is_left_and_counted(db: psycopg.Connection[Any]) -> None:
    _fill(db, 1, OLD_KEY)
    lost = _fill(db, 2, OTHER_KEY)
    _fill(db, 3, NEW_KEY)
    # A code copied from another row does not open either.
    copied = _source(db, 4, OLD_KEY)
    db.execute(
        "UPDATE ingest_source SET secret = %s WHERE id = %s",
        (encrypt(OLD_KEY, _auth_code(1), str(uuid.uuid4())), copied),
    )
    before = _stored(db)
    found = change(db, OLD_KEY, NEW_KEY)
    assert found == {**_all(Counts(1, 1, 1)), CODES: Counts(1, 1, 2)}
    after = _stored(db)
    for what, row in lost.items():
        assert after[what][row] == before[what][row]
        opened = _opened(db, NEW_KEY)[what]
        assert opened.pop(row) is None
        opened.pop(copied, None)
        assert len(opened) == 2
        assert None not in opened.values()
    assert after[CODES][copied] == before[CODES][copied]
    # With the key they were sealed with, the others follow later.
    assert change(db, OTHER_KEY, NEW_KEY)[HOOKS] == Counts(changed=1, current=2)


@pytest.mark.db
def test_a_dry_run_only_counts_even_while_a_service_writes(
    db: psycopg.Connection[Any], conninfo: str
) -> None:
    rows = _fill(db, 1, OLD_KEY)
    before = _stored(db)
    with psycopg.connect(conninfo) as service:
        service.execute("SELECT 1 FROM ingest_source WHERE id = %s FOR UPDATE", (rows[CODES],))
        assert change(db, OLD_KEY, NEW_KEY, dry_run=True) == _all(Counts(changed=1))
    assert _stored(db) == before


@pytest.mark.db
def test_a_failure_midway_changes_nothing(
    db: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    _fill(db, 1, OLD_KEY)
    before = _stored(db)
    sealed: list[str] = []

    def failing(key: bytes, text: str, aad: str) -> bytes:
        if len(sealed) == 2:  # the codes and the webhooks are written already
            raise MemoryError
        sealed.append(aad)
        return encrypt(key, text, aad)

    monkeypatch.setattr(secret_key, "encrypt", failing)
    with pytest.raises(MemoryError):
        change(db, OLD_KEY, NEW_KEY)
    assert _stored(db) == before
    monkeypatch.undo()
    assert change(db, OLD_KEY, NEW_KEY) == _all(Counts(changed=1))


@pytest.mark.db
def test_a_connection_lost_midway_changes_nothing(
    db: psycopg.Connection[Any], conninfo: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    _fill(db, 1, OLD_KEY)
    before = _stored(db)
    with psycopg.connect(conninfo, autocommit=True) as running:
        pid = running.info.backend_pid
        sealed: list[str] = []

        def cut(key: bytes, text: str, aad: str) -> bytes:
            sealed.append(aad)
            if len(sealed) == 3:
                db.execute("SELECT pg_terminate_backend(%s)", (pid,))
            return encrypt(key, text, aad)

        monkeypatch.setattr(secret_key, "encrypt", cut)
        with pytest.raises(ChangeError, match="connection to the database was lost"):
            change(running, OLD_KEY, NEW_KEY)
    assert _stored(db) == before


@pytest.mark.db
def test_a_value_that_does_not_read_back_changes_nothing(
    db: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    _fill(db, 1, OLD_KEY)
    before = _stored(db)
    # The last kind only: those before it, already written, are undone too.
    monkeypatch.setattr(
        secret_key,
        "encrypt",
        lambda key, text, aad: encrypt(OTHER_KEY if text == SHARE_CODE else key, text, aad),
    )
    with pytest.raises(ChangeError, match=f"{SHARES} do not read back"):
        change(db, OLD_KEY, NEW_KEY)
    assert _stored(db) == before


@pytest.mark.db
def test_the_databases_refusal_does_not_show_the_row(
    db: psycopg.Connection[Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    _fill(db, 1, OLD_KEY)
    before = _stored(db)
    # The players' codes are written already when the webhooks' own check refuses.
    monkeypatch.setattr(
        secret_key,
        "encrypt",
        lambda key, text, aad: b"short" if text == HOOK.address else encrypt(key, text, aad),
    )
    with pytest.raises(ChangeError, match="violates check constraint") as refused:
        change(db, OLD_KEY, NEW_KEY)
    assert "Failing row" not in str(refused.value)
    assert _stored(db) == before


def _in_background(run: Callable[[], object]) -> threading.Thread:
    thread = threading.Thread(target=run, daemon=True)
    thread.start()
    return thread


def _wait_for_a_blocked_writer(db: psycopg.Connection[Any]) -> None:
    for _ in range(200):
        row = db.execute("SELECT count(*) FROM pg_locks WHERE NOT granted").fetchone()
        if row is not None and row[0]:
            return
        time.sleep(0.02)
    raise AssertionError("nobody waits")


GIVE = "UPDATE ingest_source SET secret = %s WHERE id = %s"


@pytest.mark.db
def test_codes_given_just_before_are_the_ones_moved(
    db: psycopg.Connection[Any], conninfo: str
) -> None:
    source = _source(db, 1, OLD_KEY)
    found: list[dict[str, Counts]] = []

    def run() -> None:
        with psycopg.connect(conninfo, autocommit=True) as conn:
            found.append(change(conn, OLD_KEY, NEW_KEY))

    with psycopg.connect(conninfo) as api:
        # The player's codes are written, not committed yet; another player signs up too.
        api.execute(GIVE, (encrypt(OLD_KEY, "GIVEN", str(source)), source))
        late = _source(api, 2, OLD_KEY)
        running = _in_background(run)
        _wait_for_a_blocked_writer(db)
        api.commit()
    running.join(20)
    assert found[0][CODES] == Counts(changed=2)
    assert _opened(db, NEW_KEY)[CODES] == {source: "GIVEN", late: _auth_code(2)}


@pytest.mark.db
@pytest.mark.parametrize("key", [OLD_KEY, NEW_KEY])
def test_codes_given_meanwhile_are_kept_and_a_second_run_moves_them(
    db: psycopg.Connection[Any], conninfo: str, key: bytes
) -> None:
    source = _source(db, 1, OLD_KEY)

    def give() -> None:
        with psycopg.connect(conninfo, autocommit=True) as api:
            api.execute(GIVE, (encrypt(key, "GIVEN", str(source)), source))

    with psycopg.connect(conninfo) as running:
        running.execute("SELECT 1")  # a transaction around the change's own: the locks stay
        assert change(running, OLD_KEY, NEW_KEY)[CODES] == Counts(changed=1)
        giving = _in_background(give)
        _wait_for_a_blocked_writer(db)  # until the change is committed
        running.commit()
    giving.join(20)
    assert _opened(db, key)[CODES] == {source: "GIVEN"}
    again = Counts(changed=1) if key == OLD_KEY else Counts(current=1)
    assert change(db, OLD_KEY, NEW_KEY)[CODES] == again
    assert _opened(db, NEW_KEY)[CODES] == {source: "GIVEN"}


@pytest.mark.db
def test_a_service_that_keeps_writing_stops_the_change(
    db: psycopg.Connection[Any], conninfo: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    rows = _fill(db, 1, OLD_KEY)
    before = _stored(db)
    monkeypatch.setattr(secret_key, "LOCK_TIMEOUT", "100ms")
    with psycopg.connect(conninfo) as worker:
        # A report being published holds its link's row (`PostJob`).
        worker.execute(
            "SELECT 1 FROM team_discord WHERE workspace_id = %s FOR UPDATE", (rows[HOOKS],)
        )
        with pytest.raises(ChangeError, match="a service is writing"):
            change(db, OLD_KEY, NEW_KEY)
    assert _stored(db) == before


@pytest.fixture
def command(
    db: psycopg.Connection[Any], conninfo: str, monkeypatch: pytest.MonkeyPatch
) -> Callable[..., int]:
    monkeypatch.setenv("UNTRADED_DATABASE_URL", conninfo)

    def run(former: bytes, new: bytes, *options: str) -> int:
        monkeypatch.setenv(FORMER, _encoded(former))
        monkeypatch.setenv(NEW, _encoded(new))
        return cli.main(["change-secret-key", *options])

    return run


@pytest.mark.db
def test_the_command_only_shows_counts(
    db: psycopg.Connection[Any],
    command: Callable[..., int],
    caplog: pytest.LogCaptureFixture,
    capsys: pytest.CaptureFixture[str],
) -> None:
    caplog.set_level(logging.DEBUG)
    rows = _fill(db, 1, OLD_KEY)
    lost = _source(db, 2, OTHER_KEY)
    before = _stored(db)
    assert command(OLD_KEY, NEW_KEY, "--dry-run") == 0
    assert _stored(db) == before
    assert f"{CODES}: 1 to re-encrypt, 0 already with the new key, 1 unreadable" in caplog.text
    assert "nothing was written" in caplog.text
    assert command(OLD_KEY, NEW_KEY) == 0
    assert command(OLD_KEY, NEW_KEY) == 0
    assert f"{CODES}: 1 re-encrypted, 0 already with the new key, 1 unreadable" in caplog.text
    assert f"{SHARES}: 0 re-encrypted, 1 already with the new key, 0 unreadable" in caplog.text
    assert "1 value(s) that neither key opens" in caplog.text
    assert caplog.text.count("nothing to re-encrypt") == 1  # the second run
    captured = capsys.readouterr()
    said = caplog.text + captured.out + captured.err
    for secret in (
        _auth_code(1),
        SHARE_CODE,
        HOOK.id,
        HOOK.token,
        "7656119",
        str(lost),
        *(str(row) for what, row in rows.items() if what != FORMER_HOOKS),
        *(_encoded(key) for key in (OLD_KEY, NEW_KEY)),
    ):
        assert secret not in said


@pytest.mark.db
def test_the_command_fails_when_the_former_key_is_wrong(
    db: psycopg.Connection[Any], command: Callable[..., int], caplog: pytest.LogCaptureFixture
) -> None:
    source = _source(db, 1, OLD_KEY)
    before = _stored(db)
    assert command(OTHER_KEY, NEW_KEY) == 1
    assert f"{FORMER} is not the former key" in caplog.text
    assert command(NEW_KEY, NEW_KEY) == 1
    assert "are the same key" in caplog.text
    assert _stored(db) == before
    assert decrypt(OLD_KEY, before[CODES][source][1], str(source)) == _auth_code(1)


@pytest.mark.db
def test_the_command_has_nothing_to_do_on_a_new_instance(
    db: psycopg.Connection[Any], command: Callable[..., int]
) -> None:
    assert command(OLD_KEY, NEW_KEY) == 0
