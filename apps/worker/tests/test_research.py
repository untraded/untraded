# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The demos the research corpus may keep, against PostgreSQL: box 2, and `credit.py`."""

from __future__ import annotations

import datetime as dt
import io
import uuid
from typing import Any

import psycopg
import pytest

from untraded_worker import cli, research
from untraded_worker.credit import vouched

KEEPER, OTHER, SENDER = 1, 2, 3
"""`KEEPER` ticked box 2, `OTHER` and `SENDER` agree to the analysis alone."""


@pytest.fixture
def db(conn: psycopg.Connection[Any]) -> psycopg.Connection[Any]:
    conn.execute(
        "TRUNCATE match, player, app_user, workspace, metric_definition, metric_current CASCADE"
    )
    for steam_id in (KEEPER, OTHER, SENDER):
        conn.execute("INSERT INTO player (steam_id, last_name) VALUES (%s, 'p')", (steam_id,))
        conn.execute(
            "INSERT INTO app_user (steam_id, display_name) VALUES (%s, 'u')",
            (steam_id,),
        )
        _agrees(conn, steam_id, corpus=steam_id == KEEPER)
    return conn


def _agrees(
    db: psycopg.Connection[Any],
    steam_id: int,
    *,
    analysis: bool = True,
    corpus: bool = False,
    version: str = "3",
) -> None:
    db.execute(
        "INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by, "
        "recorded_at) SELECT id, %s, %s, %s, 'test', clock_timestamp() "
        "FROM app_user WHERE steam_id = %s",
        (version, analysis, corpus, steam_id),
    )


def _match(db: psycopg.Connection[Any], *players: int) -> uuid.UUID:
    """A parsed match of these players, with no source yet."""
    row = db.execute(
        "INSERT INTO match (mode, status, map, played_at, demo_key) VALUES "
        "('premier', 'ready', 'de_nuke', '2026-12-01', 'demos/' || gen_random_uuid() || '.dem') "
        "RETURNING id"
    ).fetchone()
    assert row is not None
    for steam_id in players:
        db.execute(
            "INSERT INTO match_player (match_id, steam_id, team, name, rounds_on_team) "
            "VALUES (%s, %s, 'A', 'p', 20)",
            (row[0], steam_id),
        )
    return uuid.UUID(str(row[0]))


def _served(db: psycopg.Connection[Any], match_id: uuid.UUID) -> None:
    db.execute(
        "INSERT INTO match_source (match_id, kind, external_id, received_at) "
        "VALUES (%s, 'valve_bot', %s, clock_timestamp())",
        (match_id, f"CSGO-{match_id}"),
    )


def _sent(
    db: psycopg.Connection[Any],
    match_id: uuid.UUID,
    steam_id: int,
    *,
    team: bool = False,
    rejected: str | None = None,
) -> None:
    """A demo this player sent, for themselves or for a team of theirs."""
    if team:
        source = db.execute(
            "WITH w AS (INSERT INTO workspace (kind, name, slug, created_by) "
            "SELECT 'team', 't', 't-' || left(md5(random()::text), 12), id "
            "FROM app_user WHERE steam_id = %s "
            "RETURNING id) "
            "INSERT INTO ingest_source (workspace_id, kind) SELECT id, 'upload' FROM w "
            "RETURNING id",
            (steam_id,),
        ).fetchone()
    else:
        source = db.execute(
            "INSERT INTO ingest_source (user_id, kind) "
            "SELECT id, 'upload' FROM app_user WHERE steam_id = %s RETURNING id",
            (steam_id,),
        ).fetchone()
    assert source is not None
    db.execute(
        "INSERT INTO match_source (match_id, kind, external_id, source_id, rejected) "
        "VALUES (%s, 'upload', gen_random_uuid()::text, %s, %s)",
        (match_id, source[0], rejected),
    )


def _confirmed(db: psycopg.Connection[Any], match_id: uuid.UUID) -> None:
    db.execute(
        "INSERT INTO faceit_match_check (match_id, faceit_id, verified, checked_at) "
        "VALUES (%s, %s, true, now())",
        (match_id, f"1-{match_id}"),
    )


def _listed(db: psycopg.Connection[Any]) -> dict[uuid.UUID, dict[str, Any]]:
    rows = [dict(zip(research.COLUMNS, row, strict=True)) for row in research.demos(db)]
    return {row["match_id"]: row for row in rows}


@pytest.mark.db
def test_a_match_that_counts_for_a_player_of_box_2_is_listed(
    db: psycopg.Connection[Any],
) -> None:
    served, sent = _match(db, KEEPER, OTHER), _match(db, KEEPER, OTHER)
    _served(db, served)
    _sent(db, sent, KEEPER)
    db.execute("UPDATE match SET demo_deleted_at = now() WHERE id = %s", (sent,))

    listed = _listed(db)
    assert set(listed) == {served, sent}
    assert [listed[m]["valve_served"] for m in (served, sent)] == [True, False]
    assert [listed[m]["on_server"] for m in (served, sent)] == [True, False]
    assert {row["consenting_players"] for row in listed.values()} == {str(KEEPER)}


@pytest.mark.db
def test_what_counts_for_no_player_of_box_2_is_left_out(db: psycopg.Connection[Any]) -> None:
    for_a_team, refused, anothers = (_match(db, KEEPER, SENDER) for _ in range(3))
    _sent(db, for_a_team, KEEPER, team=True)
    _sent(db, refused, KEEPER, rejected="not_a_player")
    _sent(db, anothers, SENDER)  # it names the player: that proves nothing
    without_box_2 = _match(db, OTHER, SENDER)
    _served(db, without_box_2)
    waiting = _match(db, KEEPER)
    _served(db, waiting)
    db.execute("UPDATE match SET status = 'pending' WHERE id = %s", (waiting,))
    assert _listed(db) == {}


@pytest.mark.db
def test_a_faceit_match_another_player_sent_stays_out(
    db: psycopg.Connection[Any],
) -> None:
    match_id = _match(db, KEEPER, SENDER)
    _sent(db, match_id, SENDER)
    _confirmed(db, match_id)  # it counts for them, but the demo is its sender's to give
    assert _listed(db) == {}
    _agrees(db, SENDER, corpus=True)
    assert _listed(db)[match_id]["consenting_players"] == str(SENDER)
    _agrees(db, SENDER, analysis=False)
    assert _listed(db) == {}
    _sent(db, match_id, KEEPER)  # the same demo, from them this time
    assert _listed(db)[match_id]["consenting_players"] == str(KEEPER)


@pytest.mark.db
def test_a_demo_leaves_the_list_with_its_last_player_of_box_2(
    db: psycopg.Connection[Any],
) -> None:
    match_id = _match(db, KEEPER, OTHER)
    _served(db, match_id)
    _agrees(db, OTHER, corpus=True)
    assert _listed(db)[match_id]["consenting_players"] == f"{KEEPER} {OTHER}"

    _agrees(db, KEEPER)  # box 2 alone is unticked
    assert _listed(db)[match_id]["consenting_players"] == str(OTHER)
    db.execute("UPDATE app_user SET deleted_at = now() WHERE steam_id = %s", (OTHER,))
    assert _listed(db) == {}

    _agrees(db, KEEPER, corpus=True)
    assert set(_listed(db)) == {match_id}
    _agrees(db, KEEPER, analysis=False)
    assert _listed(db) == {}


@pytest.mark.db
def test_the_list_is_the_rule_of_credit(db: psycopg.Connection[Any]) -> None:
    """Every kind of source, every order of agreement and withdrawal: a match is listed for a
    player of box 2 exactly when it counts for them."""
    before, during, after = (_match(db, KEEPER, OTHER, SENDER) for _ in range(3))
    _served(db, before)
    _agrees(db, KEEPER, analysis=False)
    _served(db, during)
    _agrees(db, KEEPER, corpus=True)
    _served(db, after)
    sent, for_a_team, refused, confirmed = (_match(db, KEEPER, OTHER, SENDER) for _ in range(4))
    _sent(db, sent, SENDER)
    _sent(db, for_a_team, SENDER, team=True)
    _sent(db, refused, KEEPER, rejected="corrupt")
    _sent(db, confirmed, SENDER)
    _confirmed(db, confirmed)
    _agrees(db, SENDER, corpus=True, version="2")

    counted = db.execute(
        "SELECT mp.match_id, string_agg(mp.steam_id::text, ' ' ORDER BY mp.steam_id) "
        "FROM match_player mp WHERE mp.steam_id = ANY(%s) "
        f"AND {vouched('mp.match_id', 'mp.steam_id')} GROUP BY mp.match_id",
        ([KEEPER, SENDER],),
    ).fetchall()
    assert {m: row["consenting_players"] for m, row in _listed(db).items()} == dict(counted)
    assert {m for m, _ in counted} == {before, during, after, sent, confirmed}


@pytest.mark.db
def test_the_command_prints_the_list(
    db: psycopg.Connection[Any],
    conninfo: str,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.setenv("UNTRADED_DATABASE_URL", conninfo)
    assert cli.main(["research-demos"]) == 0
    assert capsys.readouterr().out == ",".join(research.COLUMNS) + "\n"

    match_id = _match(db, KEEPER)
    _served(db, match_id)
    assert cli.main(["research-demos"]) == 0
    lines = capsys.readouterr().out.splitlines()
    assert len(lines) == 2
    assert lines[1].startswith(f"{match_id},2026-12-01,de_nuke,")
    assert lines[1].endswith(f".dem,t,{KEEPER},3,t")

    db.execute("UPDATE match SET map = 'de_nuke,x\"' WHERE id = %s", (match_id,))
    assert cli.main(["research-demos"]) == 0
    assert capsys.readouterr().out.splitlines()[1].startswith(f"{match_id},2026-12-01,,")


def test_the_csv_has_its_header_without_rows() -> None:
    out = io.StringIO()
    research.write([], out)
    research.write([("m", dt.date(2026, 12, 1), None, "a.dem", False, "1 2", "3", True)], out)
    header = ",".join(research.COLUMNS) + "\n"
    assert out.getvalue() == f"{header}{header}m,2026-12-01,,a.dem,f,1 2,3,t\n"
