# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Which teams see a match (`refresh_access`, `refresh_team_access`) and how an erasure leaves
its teams, against PostgreSQL. The `premier-half` fixture has players 1 to 5 on side A and 6 to
10 on side B."""

from __future__ import annotations

import threading
import time
import uuid
from pathlib import Path
from typing import Any

import psycopg
import pytest

from untraded_worker import cli, queue, team_access
from untraded_worker.analysis import Analysis
from untraded_worker.erase import EraseError, erase_player
from untraded_worker.load import load_match, refresh_access
from untraded_worker.runner import Worker
from untraded_worker.store import LocalStore
from untraded_worker.team_access import refresh_matches

pytestmark = pytest.mark.db


@pytest.fixture
def db(conn: psycopg.Connection[Any]) -> psycopg.Connection[Any]:
    conn.execute(
        "TRUNCATE match, player, app_user, workspace, metric_definition, metric_current, "
        "invitation CASCADE"
    )
    return conn


def _user(db: psycopg.Connection[Any], steam_id: int, *, consents: bool = True) -> uuid.UUID:
    row = db.execute(
        "INSERT INTO app_user (steam_id, display_name) VALUES (%s, 'u') RETURNING id", (steam_id,)
    ).fetchone()
    assert row is not None
    db.execute(
        "INSERT INTO workspace (kind, name, slug, created_by) VALUES ('personal', 'w', %s, %s)",
        (f"u-{steam_id}", row[0]),
    )
    db.execute(
        "INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by) "
        "VALUES (%s, '2', %s, false, 'test')",
        (row[0], consents),
    )
    return uuid.UUID(str(row[0]))


def _agree_team(db: psycopg.Connection[Any], team: object, *steam_ids: int) -> None:
    """The players agreed to share their matches with the team, still members of it or not."""
    params = {"team": team, "players": list(steam_ids)}
    db.execute(
        "INSERT INTO team_agreement (user_id, workspace_id, text_version, accepted, recorded_by) "
        "SELECT id, %(team)s, '1', true, 'test' FROM app_user WHERE steam_id = ANY(%(players)s)",
        params,
    )
    db.execute(
        "UPDATE membership SET agreed_version = '1' WHERE workspace_id = %(team)s "
        "AND user_id IN (SELECT id FROM app_user WHERE steam_id = ANY(%(players)s))",
        params,
    )


def _team(
    db: psycopg.Connection[Any], owner: int, roster: list[int], *, slug: str = "team"
) -> uuid.UUID:
    """A team as `create_team` makes it, with `roster` (registered players) on its roster since
    2020; they and the owner agreed to it."""
    row = db.execute("SELECT create_team('Team', %s, %s)", (slug, owner)).fetchone()
    assert row is not None
    team = uuid.UUID(str(row[0]))
    for steam_id in roster:
        db.execute(
            "INSERT INTO roster_member (roster_id, steam_id, valid_from) "
            "SELECT id, %s, '2020-01-01' FROM roster WHERE workspace_id = %s",
            (steam_id, team),
        )
    _agree_team(db, team, owner, *roster)
    return team


def _match(db: psycopg.Connection[Any], analysis: Analysis) -> uuid.UUID:
    row = db.execute(
        "INSERT INTO match (mode, played_at, status) VALUES ('premier', now(), 'ready') "
        "RETURNING id"
    ).fetchone()
    assert row is not None
    match_id = uuid.UUID(str(row[0]))
    db.execute(
        "INSERT INTO match_source (match_id, kind, external_id) VALUES (%s, 'valve_bot', %s)",
        (match_id, str(match_id)),
    )
    load_match(db, match_id, analysis)
    return match_id


def _reason(db: psycopg.Connection[Any], team: uuid.UUID, match_id: uuid.UUID) -> str | None:
    row = db.execute(
        "SELECT reason::text FROM workspace_match WHERE workspace_id = %s AND match_id = %s",
        (team, match_id),
    ).fetchone()
    return str(row[0]) if row else None


def test_three_roster_players_on_the_same_side_open_the_match(
    db: psycopg.Connection[Any], analysis: Analysis
) -> None:
    for steam_id in (1, 2, 3, 6):
        _user(db, steam_id)
    match_id = _match(db, analysis)
    team = _team(db, 1, [1, 2, 6])
    refresh_access(db, match_id)
    assert _reason(db, team, match_id) is None  # 2 on side A, 1 on side B: they only met
    db.execute(
        "INSERT INTO roster_member (roster_id, steam_id, valid_from) "
        "SELECT id, 3, '2020-01-01' FROM roster WHERE workspace_id = %s",
        (team,),
    )
    refresh_access(db, match_id)
    assert _reason(db, team, match_id) is None  # player 3 has yet to agree to the team
    _agree_team(db, team, 3)
    refresh_access(db, match_id)
    assert _reason(db, team, match_id) == "roster"
    # A name without a round is not one of its players: a demo can add any.
    db.execute(
        "UPDATE match_player SET rounds_on_team = 0 WHERE match_id = %s AND steam_id = 3",
        (match_id,),
    )
    refresh_access(db, match_id)
    assert _reason(db, team, match_id) is None


def _agree(db: psycopg.Connection[Any], user: uuid.UUID, version: str) -> None:
    db.execute(
        "INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by, "
        "recorded_at) VALUES (%s, %s, true, false, 'test', clock_timestamp())",
        (user, version),
    )


def test_a_match_only_faceit_brings_does_not_open_to_the_roster(
    db: psycopg.Connection[Any], analysis: Analysis
) -> None:
    users = {steam_id: _user(db, steam_id) for steam_id in (1, 2, 3, 6, 7)}
    for steam_id in (1, 2, 3):
        _agree(db, users[steam_id], "3")  # no version of the text covers teams
    match_id = _match(db, analysis)
    team = _team(db, 1, [1, 2, 3])
    db.execute(
        "INSERT INTO workspace_player (workspace_id, steam_id, share_solo) VALUES (%s, 1, true) "
        "ON CONFLICT (workspace_id, steam_id) DO UPDATE SET share_solo = true",
        (team,),
    )

    def sent_by(steam_id: int) -> None:
        db.execute(
            "INSERT INTO ingest_source (user_id, kind) SELECT %(u)s, 'upload' WHERE NOT EXISTS "
            "(SELECT 1 FROM ingest_source WHERE user_id = %(u)s)",
            {"u": users[steam_id]},
        )
        db.execute("DELETE FROM match_source")
        db.execute(
            "INSERT INTO match_source (match_id, kind, external_id, source_id) "
            "SELECT %s, 'upload', %s, id FROM ingest_source WHERE user_id = %s",
            (match_id, str(uuid.uuid4()), users[steam_id]),
        )
        refresh_access(db, match_id)

    def seen() -> Any:
        return db.execute(
            "SELECT reason::text, our_team::text FROM workspace_match WHERE workspace_id = %s",
            (team,),
        ).fetchone()

    db.execute(
        "INSERT INTO faceit_match_check (match_id, faceit_id, verified) VALUES (%s, %s, true)",
        (match_id, "1-0a1b2c3d-0000-4000-8000-000000000001"),
    )
    # An opponent sent it. It counts for player 1, who shares it as any match of theirs: without a
    # side, the numbers of the two others stay out of the team's.
    sent_by(6)
    assert seen() == ("shared", None)
    # Nor does one bring them that a member outside the roster sent without sharing it.
    db.execute(
        "INSERT INTO workspace_player (workspace_id, steam_id, share_solo) VALUES (%s, 7, false)",
        (team,),
    )
    sent_by(7)
    assert seen() == ("shared", None)
    db.execute("UPDATE workspace_player SET share_solo = true WHERE steam_id = 7")
    refresh_access(db, match_id)
    assert seen() == ("shared", None)  # who sent it has yet to agree to the team
    _agree_team(db, team, 7)
    refresh_access(db, match_id)
    assert seen() == ("shared", "A")  # shared by who sent it: as before
    sent_by(6)
    db.execute("UPDATE workspace_player SET share_solo = false")
    refresh_access(db, match_id)
    assert seen() is None
    # It counts for the three of them all the same.
    held = "SELECT count(*) FROM workspace_match WHERE match_id = %s AND reason = 'own'"
    assert db.execute(held, (match_id,)).fetchone() == (4,)
    # One of them sent it: as before, whatever the text.
    sent_by(2)
    assert seen() == ("roster", "A")
    for steam_id in (1, 2, 3):
        _agree(db, users[steam_id], "2")
    refresh_access(db, match_id)
    assert seen() == ("roster", "A")
    # Not when that one played no round: a name a demo adds brings nothing, for a side either.
    db.execute(
        "UPDATE match_player SET rounds_on_team = 0 WHERE match_id = %s AND steam_id = 3",
        (match_id,),
    )
    db.execute(
        "INSERT INTO workspace_player (workspace_id, steam_id, share_solo) VALUES (%s, 2, true)",
        (team,),
    )
    refresh_access(db, match_id)
    assert seen() == ("shared", None)


def test_a_player_without_consent_counts_for_no_roster_and_shares_nothing(
    db: psycopg.Connection[Any], analysis: Analysis
) -> None:
    _user(db, 1)
    _user(db, 2)
    third = _user(db, 3, consents=False)
    match_id = _match(db, analysis)
    team = _team(db, 1, [1, 2, 3])
    refresh_access(db, match_id)
    assert _reason(db, team, match_id) is None
    db.execute(
        "INSERT INTO workspace_player (workspace_id, steam_id, share_solo) VALUES (%s, 3, true)",
        (team,),
    )
    refresh_access(db, match_id)
    assert _reason(db, team, match_id) is None
    db.execute(
        "INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by) "
        "VALUES (%s, '2', true, false, 'test')",
        (third,),
    )
    refresh_access(db, match_id)
    assert _reason(db, team, match_id) == "roster"


def test_a_roster_change_queues_the_job_that_recomputes_the_access(
    db: psycopg.Connection[Any], analysis: Analysis
) -> None:
    owner = _user(db, 1)
    for steam_id in (2, 3):
        _user(db, steam_id)
    match_id = _match(db, analysis)
    team = _team(db, 1, [1, 2])
    refresh_access(db, match_id)
    assert _reason(db, team, match_id) is None
    # Player 3 joins (as the database functions would let them), then goes on the roster.
    db.execute(
        "INSERT INTO membership (workspace_id, user_id, role_id) "
        "SELECT %s, u.id, r.id FROM app_user u, workspace_role r "
        "WHERE u.steam_id = 3 AND r.workspace_id = %s AND r.name = 'player'",
        (team, team),
    )
    _agree_team(db, team, 3)
    with db.transaction():
        db.execute("SELECT set_config('app.user_id', %s, true)", (str(owner),))
        db.execute("SELECT set_roster_member(%s, 3, 'starter')", (team,))
    jobs = db.execute("SELECT kind, payload->>'steam_id' FROM job").fetchall()
    assert jobs == [("refresh_team_access", "3")]
    worker = Worker("", {"refresh_team_access": team_access.refresh_team_access})
    assert worker.step(db)
    assert _reason(db, team, match_id) == "roster"
    assert db.execute("SELECT status::text FROM job").fetchall() == [("done",)]


def test_a_match_waits_for_three_agreements_and_stays_after_a_departure(
    db: psycopg.Connection[Any], analysis: Analysis
) -> None:
    users = {steam_id: _user(db, steam_id) for steam_id in (1, 2, 3)}
    match_id = _match(db, analysis)
    team = _team(db, 1, [1, 2])
    # Player 3, a member since before the agreement existed, is on the roster and shares: neither
    # counts yet.
    db.execute(
        "INSERT INTO membership (workspace_id, user_id, role_id) "
        "SELECT %s, %s, id FROM workspace_role WHERE workspace_id = %s AND name = 'player'",
        (team, users[3], team),
    )
    db.execute("SELECT follow_member(%s, %s)", (team, users[3]))
    db.execute("UPDATE workspace_player SET share_solo = true WHERE steam_id = 3")
    db.execute(
        "INSERT INTO roster_member (roster_id, steam_id, valid_from) "
        "SELECT id, 3, '2020-01-01' FROM roster WHERE workspace_id = %s",
        (team,),
    )
    refresh_access(db, match_id)
    assert _reason(db, team, match_id) is None

    def as_third(sql: str, params: tuple[Any, ...]) -> None:
        with db.transaction():
            db.execute("SELECT set_config('app.user_id', %s, true)", (str(users[3]),))
            db.execute(sql, params)
        assert Worker("", {"refresh_team_access": team_access.refresh_team_access}).step(db)

    as_third("SELECT agree_to_team(%s, '1', '2')", (team,))
    assert _reason(db, team, match_id) == "roster"
    as_third("SELECT remove_member(%s, %s)", (team, users[3]))
    assert _reason(db, team, match_id) == "roster"  # played together before: the team's
    journal = db.execute(
        "SELECT accepted, text_version, recorded_by FROM team_agreement WHERE user_id = %s "
        "ORDER BY id",
        (users[3],),
    ).fetchall()
    assert journal == [(True, "1", "site"), (False, "1", "left")]
    # Not when the consent to the analysis goes.
    db.execute(
        "INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by) "
        "VALUES (%s, '2', false, false, 'test')",
        (users[3],),
    )
    refresh_access(db, match_id)
    assert _reason(db, team, match_id) is None


def test_a_withdrawal_closes_the_match_to_the_team_and_leaves_it_to_its_player(
    db: psycopg.Connection[Any], conninfo: str, analysis: Analysis
) -> None:
    users = {steam_id: _user(db, steam_id) for steam_id in (1, 2, 3, 9)}
    match_id = _match(db, analysis)
    team = _team(db, 9, [1, 2, 3])
    db.execute(
        "INSERT INTO membership (workspace_id, user_id, role_id, agreed_version) "
        "SELECT %s, %s, id, '1' FROM workspace_role WHERE workspace_id = %s AND name = 'player'",
        (team, users[3], team),
    )
    refresh_access(db, match_id)
    assert _reason(db, team, match_id) == "roster"
    own = "SELECT w.created_by FROM workspace_match wm JOIN workspace w ON w.id = wm.workspace_id "
    own += "WHERE wm.reason = 'own' AND w.created_by = %s"

    # What the site (`onboarding.give_consent`) and the collector's command both run, in order.
    with psycopg.connect(conninfo) as change:
        change.execute("SELECT set_config('app.user_id', %s, true)", (str(users[3]),))
        change.execute("SELECT leave_my_teams()")
        change.execute(
            "INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by, "
            "recorded_at) VALUES (%s, '2', false, false, 'test', clock_timestamp())",
            (users[3],),
        )
        change.execute("SELECT pause_my_sources()")
        change.execute("SELECT queue_my_team_access()")
    journal = "SELECT accepted, text_version, recorded_by FROM team_agreement WHERE user_id = %s "
    journal += "ORDER BY id DESC LIMIT 1"
    assert db.execute(journal, (users[3],)).fetchone() == (False, "1", "consent withdrawn")
    team_access.refresh_player(db, 3)
    assert _reason(db, team, match_id) is None
    assert db.execute(own, (users[3],)).fetchone() is not None  # theirs still, as all they had

    # Agreeing to the analysis again does not agree to the team again.
    _agree(db, users[3], "2")
    team_access.refresh_player(db, 3)
    assert _reason(db, team, match_id) is None


def test_an_agreement_is_to_one_team_only(db: psycopg.Connection[Any], analysis: Analysis) -> None:
    for steam_id in (1, 2, 3):
        _user(db, steam_id)
    match_id = _match(db, analysis)
    one = _team(db, 1, [1, 2, 3], slug="one")
    two = _team(db, 1, [1, 2, 3], slug="two")
    db.execute("DELETE FROM team_agreement WHERE workspace_id = %s", (two,))
    refresh_access(db, match_id)
    assert (_reason(db, one, match_id), _reason(db, two, match_id)) == ("roster", None)


def test_a_full_refresh_recomputes_every_match(
    db: psycopg.Connection[Any], analysis: Analysis
) -> None:
    for steam_id in (1, 2, 3):
        _user(db, steam_id)
    match_id = _match(db, analysis)
    team = _team(db, 1, [1, 2, 3])
    assert _reason(db, team, match_id) is None  # loaded, never refreshed
    assert team_access.refresh_all(db) == 1
    assert _reason(db, team, match_id) == "roster"
    assert team_access.refresh_player(db, 1) == 1


def test_an_erased_player_leaves_the_roster_and_the_team_loses_what_they_opened(
    db: psycopg.Connection[Any], analysis: Analysis, tmp_path: Path
) -> None:
    for steam_id in (1, 2, 3):
        _user(db, steam_id)
    match_id = _match(db, analysis)
    team = _team(db, 1, [1, 2, 3])
    db.execute(
        "INSERT INTO membership (workspace_id, user_id, role_id) "
        "SELECT %s, u.id, r.id FROM app_user u, workspace_role r "
        "WHERE u.steam_id = 3 AND r.workspace_id = %s AND r.name = 'player'",
        (team, team),
    )
    db.execute(
        "INSERT INTO workspace_player (workspace_id, steam_id, share_solo) VALUES (%s, 3, true)",
        (team,),
    )
    refresh_access(db, match_id)
    assert _reason(db, team, match_id) == "roster"
    queue.enqueue(db, "refresh_team_access", {"steam_id": "3"})

    erase_player(db, LocalStore(tmp_path), 3)
    for table in ("roster_member", "workspace_player"):
        count = db.execute(f"SELECT count(*) FROM {table} WHERE steam_id = 3").fetchone()
        assert count == (0,), table
    assert db.execute(
        "SELECT count(*) FROM membership WHERE workspace_id = %s", (team,)
    ).fetchone() == (1,)
    assert _reason(db, team, match_id) is None  # the match stays (others' match), not the team's
    assert db.execute("SELECT count(*) FROM job WHERE kind = 'refresh_team_access'").fetchone() == (
        0,
    )


def _link(db: psycopg.Connection[Any], team: uuid.UUID) -> None:
    db.execute(
        "INSERT INTO team_invitation (id, workspace_id, token_hash, role_id, max_uses, expires_at) "
        "SELECT gen_random_uuid(), %s, sha256(%s::text::bytea), id, 5, now() + interval '7 days' "
        "FROM workspace_role WHERE workspace_id = %s AND name = 'player'",
        (team, str(team), team),
    )


def test_an_erasure_revokes_the_links_of_the_players_teams(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    """Of the team they are a member of and of the one they left; no other team's."""
    for steam_id in (1, 3):
        _user(db, steam_id)
    teams = {slug: _team(db, 1, [], slug=slug) for slug in ("member", "left", "other")}
    for slug, team in teams.items():
        _link(db, team)
        if slug == "member":
            db.execute(
                "INSERT INTO membership (workspace_id, user_id, role_id) "
                "SELECT %s, u.id, r.id FROM app_user u, workspace_role r "
                "WHERE u.steam_id = 3 AND r.workspace_id = %s AND r.name = 'player'",
                (team, team),
            )
    db.execute(
        "INSERT INTO team_agreement (user_id, workspace_id, accepted, recorded_by) "
        "SELECT id, %s, false, 'left' FROM app_user WHERE steam_id = 3",
        (teams["left"],),
    )
    erase_player(db, LocalStore(tmp_path), 3)
    live = db.execute(
        "SELECT w.slug::text FROM team_invitation i JOIN workspace w ON w.id = i.workspace_id "
        "WHERE i.revoked_at IS NULL"
    ).fetchall()
    assert live == [("other",)]


def test_an_erasure_locks_the_teams_before_the_account(
    db: psycopg.Connection[Any], conninfo: str, tmp_path: Path
) -> None:
    """The order of the teams' functions (migration 0037): while it waits for a team, the
    account is free."""
    for steam_id in (1, 3):
        _user(db, steam_id)
    db.execute("INSERT INTO player (steam_id, last_name) VALUES (3, 'p')")
    team = _team(db, 1, [3])  # they agreed once: the journal names the team
    waits = "SELECT wait_event_type = 'Lock' FROM pg_stat_activity WHERE pid = %s"
    thread = threading.Thread(target=erase_player, args=(db, LocalStore(tmp_path), 3))
    with (
        psycopg.connect(conninfo) as change,
        psycopg.connect(conninfo, autocommit=True) as watch,
    ):
        change.execute("SELECT 1 FROM workspace WHERE id = %s FOR NO KEY UPDATE", (team,))
        thread.start()
        try:
            until = time.monotonic() + 10
            while watch.execute(waits, (db.info.backend_pid,)).fetchone() != (True,):
                assert time.monotonic() < until, "the erasure never waited"
                time.sleep(0.05)
            change.execute("SELECT 1 FROM app_user WHERE steam_id = 3 FOR SHARE NOWAIT")
        finally:
            change.rollback()
            thread.join(10)
    assert db.execute("SELECT count(*) FROM app_user WHERE steam_id = 3").fetchone() == (0,)


def test_a_worker_that_starts_settles_the_teams_players_who_have_not_agreed(
    db: psycopg.Connection[Any],
    analysis: Analysis,
    conninfo: str,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for steam_id in (1, 2, 3):
        _user(db, steam_id)
    match_id = _match(db, analysis)
    rostered = _team(db, 1, [1, 2, 3], slug="rostered")
    shared = _team(db, 1, [], slug="shared")
    refresh_access(db, match_id)
    assert _reason(db, rostered, match_id) == "roster"
    assert team_access.settle_unagreed(db) == 0  # everyone agreed: nothing to do
    # Rows the rule of now does not give: 2 of the roster agreed, and player 3, whom the other
    # team follows, never did.
    db.execute(
        "DELETE FROM team_agreement WHERE workspace_id = %s AND user_id = "
        "(SELECT id FROM app_user WHERE steam_id = 3)",
        (rostered,),
    )
    db.execute(
        "INSERT INTO workspace_player (workspace_id, steam_id, share_solo) VALUES (%s, 3, true)",
        (shared,),
    )
    db.execute(
        "INSERT INTO workspace_match (workspace_id, match_id, reason) VALUES (%s, %s, 'shared')",
        (shared, match_id),
    )
    monkeypatch.setenv("UNTRADED_DATABASE_URL", conninfo)
    monkeypatch.setenv("UNTRADED_STORE_DIR", str(tmp_path / "store"))
    monkeypatch.setenv("UNTRADED_UPLOADS_DIR", str(tmp_path / "uploads"))
    run = ["run", "--once", "--kinds", "refresh_team_access"]
    assert cli.main([*run, "--no-housekeeping"]) == 0  # a second worker leaves it to the first
    assert _reason(db, rostered, match_id) == "roster"
    assert cli.main(run) == 0
    assert (_reason(db, rostered, match_id), _reason(db, shared, match_id)) == (None, None)


def test_only_the_players_of_a_teams_matches_are_looked_at_again(
    db: psycopg.Connection[Any], analysis: Analysis
) -> None:
    for steam_id in (1, 2, 3, 4, 11):
        _user(db, steam_id)
    match_id = _match(db, analysis)
    team = _team(db, 1, [1, 2, 3])
    refresh_access(db, match_id)
    # Two on the roster have yet to agree: 4 played the match, 11 is in none.
    db.execute("INSERT INTO player (steam_id, last_name) VALUES (11, 'p') ON CONFLICT DO NOTHING")
    db.execute(
        "INSERT INTO roster_member (roster_id, steam_id, valid_from) "
        "SELECT r.id, p, '2020-01-01' FROM roster r, unnest(ARRAY[4, 11]) p "
        "WHERE r.workspace_id = %s",
        (team,),
    )
    db.execute("DELETE FROM job")
    assert team_access.settle_unagreed(db) == 1
    queued = "SELECT payload->>'steam_id' FROM job WHERE kind = 'refresh_team_access'"
    assert db.execute(queued).fetchall() == [("4",)]
    assert team_access.settle_unagreed(db) == 0  # queued already
    refresh_matches(db, [match_id])
    assert _reason(db, team, match_id) == "roster"  # it rests on the three who agreed


def test_a_worker_runs_its_jobs_when_that_look_fails(
    db: psycopg.Connection[Any],
    analysis: Analysis,
    conninfo: str,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    for steam_id in (1, 2, 3):
        _user(db, steam_id)
    match_id = _match(db, analysis)
    team = _team(db, 1, [1, 2, 3])
    db.execute("DELETE FROM job")
    db.execute("SELECT queue_team_access(1)")

    def broken(_: object) -> int:
        raise psycopg.OperationalError("canceling statement")

    monkeypatch.setattr(team_access, "settle_unagreed", broken)
    monkeypatch.setenv("UNTRADED_DATABASE_URL", conninfo)
    monkeypatch.setenv("UNTRADED_STORE_DIR", str(tmp_path / "store"))
    monkeypatch.setenv("UNTRADED_UPLOADS_DIR", str(tmp_path / "uploads"))
    assert cli.main(["run", "--once", "--kinds", "refresh_team_access"]) == 0
    assert "have not agreed to a team failed" in caplog.text
    assert _reason(db, team, match_id) == "roster"  # the job queued before ran


def test_an_owner_is_not_erased(db: psycopg.Connection[Any], tmp_path: Path) -> None:
    _user(db, 1)
    _team(db, 1, [])
    with pytest.raises(EraseError):
        erase_player(db, LocalStore(tmp_path), 1)
    assert db.execute("SELECT count(*) FROM app_user WHERE steam_id = 1").fetchone() == (1,)
