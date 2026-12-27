# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""One FACEIT import for everyone who played the match (`lobby`), against PostgreSQL: the players
of the `premier-half` fixture are 1 to 10; `SENDER` sends, `MATE` and `RIVAL` played too."""

from __future__ import annotations

import dataclasses
import datetime as dt
import uuid
from pathlib import Path
from typing import Any

import polars as pl
import psycopg
import pytest
from test_team_access import _agree_team

from untraded_worker import lobby, queue, team_access
from untraded_worker.analysis import Analysis
from untraded_worker.erase import drop_team_matches, erase_player
from untraded_worker.jobs import ParseJob
from untraded_worker.load import load_match, refresh_access
from untraded_worker.sessions import SessionJob, move_match, queue_sessions
from untraded_worker.store import LocalStore

SENDER, MATE, RIVAL = 1, 2, 6
FACEIT_ID = "1-0a1b2c3d-0000-4000-8000-000000000001"
pytestmark = pytest.mark.db


@pytest.fixture
def db(conn: psycopg.Connection[Any]) -> psycopg.Connection[Any]:
    conn.execute(
        "TRUNCATE match, player, app_user, workspace, metric_definition, metric_current CASCADE"
    )
    return conn


@pytest.fixture
def store(tmp_path: Path) -> LocalStore:
    return LocalStore(tmp_path)


def consent(
    db: psycopg.Connection[Any], steam_id: int, analysis: bool, *, version: str = "3"
) -> None:
    db.execute(
        "INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by, "
        "recorded_at) SELECT id, %s, %s, false, 'test', clock_timestamp() "
        "FROM app_user WHERE steam_id = %s",
        (version, analysis, steam_id),
    )


def user(
    db: psycopg.Connection[Any], steam_id: int, *, consents: bool = True, version: str = "3"
) -> uuid.UUID:
    row = db.execute(
        "INSERT INTO app_user (steam_id, display_name) VALUES (%s, 'u') RETURNING id", (steam_id,)
    ).fetchone()
    assert row is not None
    db.execute(
        "INSERT INTO workspace (kind, name, slug, created_by) VALUES ('personal', 'w', %s, %s)",
        (f"u-{steam_id}", row[0]),
    )
    consent(db, steam_id, consents, version=version)
    return uuid.UUID(str(row[0]))


def upload(
    db: psycopg.Connection[Any], match_id: uuid.UUID, sender: uuid.UUID, *, team: bool = False
) -> str:
    """The match's demo sent by a player, or for the team `sender`."""
    column = "workspace_id" if team else "user_id"
    db.execute(
        f"INSERT INTO ingest_source ({column}, kind) SELECT %(s)s, 'upload' "
        f"WHERE NOT EXISTS (SELECT 1 FROM ingest_source WHERE {column} = %(s)s)",
        {"s": sender},
    )
    external = str(uuid.uuid4())
    db.execute(
        "INSERT INTO match_source (match_id, kind, external_id, source_id) "
        f"SELECT %s, 'upload', %s, id FROM ingest_source WHERE {column} = %s",
        (match_id, external, sender),
    )
    return external


@dataclasses.dataclass
class Lobby:
    """Adds analysed FACEIT matches of the ten players."""

    db: psycopg.Connection[Any]
    store: LocalStore
    analysis: Analysis

    def match(
        self,
        sender: uuid.UUID | None,
        *,
        days: float = 1,
        team: bool = False,
        map_name: str = "de_nuke",
    ) -> uuid.UUID:
        """A match played `days` ago that `sender` sent (None: Valve served it, and the bot found
        it just now), as the analysis leaves it."""
        played = dt.datetime.now(dt.UTC) - dt.timedelta(days=days)
        row = self.db.execute(
            "INSERT INTO match (mode, status, played_at, ended_at) "
            "VALUES (%s, 'ready', %s, %s) RETURNING id",
            ("faceit" if sender else "premier", played, played + dt.timedelta(minutes=40)),
        ).fetchone()
        assert row is not None
        match_id = uuid.UUID(str(row[0]))
        if sender:
            upload(self.db, match_id, sender, team=team)
        else:
            self.db.execute(
                "INSERT INTO match_source (match_id, kind, external_id, received_at) "
                "VALUES (%s, 'valve_bot', %s, clock_timestamp())",
                (match_id, str(match_id)),
            )
        tables = dict(self.analysis.tables)
        tables["match"] = tables["match"].with_columns(pl.lit(match_id.hex * 2).alias("match_id"))
        load_match(self.db, match_id, dataclasses.replace(self.analysis, tables=tables))
        prefix = f"matches/{match_id}"
        self.store.write_tables(prefix, tables)
        self.db.execute(
            "UPDATE match SET parquet_prefix = %s, map = %s WHERE id = %s",
            (prefix, map_name, match_id),
        )
        refresh_access(self.db, match_id)
        queue_sessions(self.db, match_id)
        return match_id

    def check(self, match_id: uuid.UUID, *, verified: bool = True, fid: str = FACEIT_ID) -> None:
        """What `faceit_check` writes."""
        self.db.execute(
            "INSERT INTO faceit_match_check (match_id, faceit_id, verified, reason, checked_at) "
            "VALUES (%s, %s, %s, %s, clock_timestamp())",
            (match_id, fid, verified, None if verified else "score"),
        )

    def spread(self) -> None:
        lobby.Spread()(self.db)

    def work(self) -> int:
        """Runs the queued `session` jobs, the ones they queue included; returns how many."""
        done = 0
        while True:
            row = self.db.execute(
                "DELETE FROM job WHERE id = (SELECT min(id) FROM job WHERE kind = 'session') "
                "RETURNING id, payload"
            ).fetchone()
            if row is None:
                return done
            SessionJob(self.store)(self.db, queue.Job(row[0], "session", row[1], 1, 5))
            done += 1

    def seen_by(self, match_id: uuid.UUID) -> list[int]:
        rows = self.db.execute(
            "SELECT u.steam_id FROM workspace_match wm JOIN workspace w ON w.id = wm.workspace_id "
            "JOIN app_user u ON u.id = w.created_by "
            "WHERE wm.match_id = %s AND wm.reason = 'own' ORDER BY 1",
            (match_id,),
        ).fetchall()
        return [int(r[0]) for r in rows]

    def sessions(self, steam_id: int) -> list[uuid.UUID]:
        """The matches in the player's sessions, the oldest first."""
        rows = self.db.execute(
            "SELECT sm.match_id FROM play_session s "
            "JOIN play_session_match sm ON sm.session_id = s.id "
            "JOIN match m ON m.id = sm.match_id WHERE s.steam_id = %s ORDER BY m.played_at",
            (steam_id,),
        ).fetchall()
        return [r[0] for r in rows]


@pytest.fixture
def played(db: psycopg.Connection[Any], store: LocalStore, analysis: Analysis) -> Lobby:
    return Lobby(db, store, analysis)


def test_a_confirmed_match_reaches_every_consenting_player(
    db: psycopg.Connection[Any], played: Lobby
) -> None:
    sender = user(db, SENDER)
    user(db, MATE)
    user(db, RIVAL)
    user(db, 3, consents=False)
    closed = user(db, 4)
    db.execute("UPDATE app_user SET deleted_at = now() WHERE id = %s", (closed,))
    user(db, 77)  # registered, but they did not play it
    match_id = played.match(sender)
    assert played.work() == 1
    assert played.seen_by(match_id) == [SENDER]

    played.spread()  # not checked yet: nothing moves
    assert played.seen_by(match_id) == [SENDER]
    played.check(match_id)
    played.spread()
    assert played.seen_by(match_id) == [SENDER, MATE, RIVAL]
    played.work()
    for steam_id in (SENDER, MATE, RIVAL):
        assert played.sessions(steam_id) == [match_id]
    for steam_id in (3, 4, 77):
        assert played.sessions(steam_id) == []
    # In step: the next turns find nothing to do.
    played.spread()
    assert db.execute("SELECT count(*) FROM job").fetchone() == (0,)


def test_a_match_faceit_does_not_confirm_stays_its_senders(
    db: psycopg.Connection[Any], played: Lobby
) -> None:
    sender = user(db, SENDER)
    user(db, MATE)
    match_id = played.match(sender)
    played.check(match_id, verified=False)
    played.spread()
    assert played.seen_by(match_id) == [SENDER]
    played.work()
    assert played.sessions(MATE) == []


def test_a_name_without_a_round_gets_nothing(db: psycopg.Connection[Any], played: Lobby) -> None:
    # A coach, or a name added to the demo: `faceit_check` compares those who played only.
    sender = user(db, SENDER)
    user(db, MATE)
    match_id = played.match(sender)
    db.execute(
        "UPDATE match_player SET rounds_on_team = 0 WHERE match_id = %s AND steam_id = %s",
        (match_id, MATE),
    )
    played.check(match_id)
    played.spread()
    assert played.seen_by(match_id) == [SENDER]


def test_a_match_sent_for_a_team_does_not_spread(
    db: psycopg.Connection[Any], played: Lobby
) -> None:
    for steam_id in (SENDER, MATE, 3):
        user(db, steam_id)
    row = db.execute("SELECT create_team('Team', 'team', %s)", (SENDER,)).fetchone()
    assert row is not None
    _agree_team(db, row[0], SENDER)
    match_id = played.match(row[0], team=True)
    # A check cannot confirm one (no FACEIT id is kept for a team): even so, it stays the team's.
    played.check(match_id)
    played.spread()
    assert played.seen_by(match_id) == []
    reasons = "SELECT reason::text FROM workspace_match WHERE match_id = %s"
    assert db.execute(reasons, (match_id,)).fetchall() == [("team",)]
    # The same demo sent by one of its players for themselves: theirs, then everyone's.
    mate = db.execute("SELECT id FROM app_user WHERE steam_id = %s", (MATE,)).fetchone()
    assert mate is not None
    upload(db, match_id, mate[0])
    played.spread()
    assert played.seen_by(match_id) == [SENDER, MATE, 3]


def test_whoever_sent_it_already_keeps_one_copy(db: psycopg.Connection[Any], played: Lobby) -> None:
    first = user(db, SENDER)
    second = user(db, MATE)
    user(db, RIVAL)
    # Two files of one FACEIT match that differ: two matches here.
    one = played.match(first, days=2)
    two = played.match(second, days=2)
    played.check(one)
    played.check(two)
    played.spread()
    assert played.seen_by(one) == [SENDER, RIVAL]
    assert played.seen_by(two) == [MATE]
    played.work()
    assert played.sessions(MATE) == [two]
    assert played.sessions(RIVAL) == [one]
    # The other maps of a best-of-three share its FACEIT id: each counts.
    other_map = played.match(first, days=1.9, map_name="de_inferno")
    played.check(other_map)
    played.spread()
    assert played.seen_by(other_map) == [SENDER, MATE, RIVAL]


def test_a_copy_confirmed_later_does_not_take_the_place_of_the_first(
    db: psycopg.Connection[Any], played: Lobby
) -> None:
    edited = played.match(user(db, SENDER))  # here first, under a name without its FACEIT id
    genuine = played.match(user(db, MATE))
    user(db, RIVAL)
    played.check(genuine)
    played.spread()
    played.check(edited)
    played.spread()
    assert played.seen_by(genuine) == [MATE, RIVAL]
    assert played.seen_by(edited) == [SENDER]


def test_a_teams_copy_does_not_take_the_place_of_a_players(
    db: psycopg.Connection[Any], played: Lobby
) -> None:
    mate = user(db, MATE)
    user(db, RIVAL)
    team = db.execute(
        "INSERT INTO workspace (kind, name, slug) VALUES ('team', 'T', 'team') RETURNING id"
    ).fetchone()
    assert team is not None
    scrim = played.match(team[0], team=True)
    played.check(scrim)
    sent = played.match(mate)
    played.check(sent)  # later, and another file
    played.spread()
    assert played.seen_by(sent) == [MATE, RIVAL]
    assert played.seen_by(scrim) == []


def test_the_same_file_sent_by_two_players_is_one_match(
    db: psycopg.Connection[Any], played: Lobby
) -> None:
    sender = user(db, SENDER)
    mate = user(db, MATE)
    user(db, RIVAL)
    match_id = played.match(sender)
    upload(db, match_id, mate)  # merged by its hash (`jobs.ParseJob`)
    played.check(match_id)
    played.spread()
    played.work()
    assert played.seen_by(match_id) == [SENDER, MATE, RIVAL]
    assert played.sessions(MATE) == [match_id]


def test_sending_their_own_copy_later_replaces_the_shared_one(
    db: psycopg.Connection[Any], played: Lobby
) -> None:
    sender = user(db, SENDER)
    mate = user(db, MATE)
    shared = played.match(sender)
    played.check(shared)
    played.spread()
    played.work()
    assert played.sessions(MATE) == [shared]
    own = played.match(mate)
    played.check(own, verified=False)
    played.spread()
    played.work()
    assert played.seen_by(shared) == [SENDER]
    assert played.sessions(MATE) == [own]


def test_a_withdrawn_consent_takes_the_match_back(
    db: psycopg.Connection[Any], played: Lobby
) -> None:
    sender = user(db, SENDER)
    mate = user(db, MATE)
    shared = played.match(sender, days=2)
    sent = played.match(mate, days=1)
    played.check(shared)
    played.spread()
    played.work()
    assert played.sessions(MATE) == [shared, sent]
    held = "SELECT reference_matches FROM play_session WHERE steam_id = %s ORDER BY started_at"
    assert db.execute(held, (MATE,)).fetchall() == [(0,), (1,)]

    consent(db, MATE, analysis=False)
    played.spread()
    played.work()
    assert played.seen_by(shared) == [SENDER]
    assert db.execute(held, (MATE,)).fetchall() == [(0,)]  # no longer in the reference either
    assert played.sessions(MATE) == [sent]  # what they sent themselves is theirs still
    assert played.sessions(SENDER) == [shared]

    consent(db, MATE, analysis=True)
    played.spread()
    played.work()
    assert played.sessions(MATE) == [shared, sent]


def test_a_match_without_a_report_leaves_the_references_too(
    db: psycopg.Connection[Any], played: Lobby
) -> None:
    sender = user(db, SENDER)
    mate = user(db, MATE)
    old = played.match(sender, days=40)
    sent = played.match(mate, days=20)
    played.check(old)
    played.spread()
    played.work()
    held = "SELECT reference_matches FROM play_session WHERE steam_id = %s"
    assert played.sessions(MATE) == [sent]  # none for a match that old
    assert db.execute(held, (MATE,)).fetchall() == [(1,)]
    consent(db, MATE, analysis=False)
    played.spread()
    played.work()
    assert db.execute(held, (MATE,)).fetchall() == [(0,)]


@pytest.mark.parametrize("before", ["1", "2"])
def test_only_a_text_that_covers_it_brings_the_matches_of_others(
    db: psycopg.Connection[Any], played: Lobby, before: str
) -> None:
    sender = user(db, SENDER, version=before)  # what they agreed to covers what they send
    mate = user(db, MATE, version=before)
    user(db, RIVAL)
    shared = played.match(sender, days=2)
    sent = played.match(mate, days=1)
    played.check(shared)
    played.spread()
    played.work()
    assert played.seen_by(shared) == [SENDER, RIVAL]
    assert played.sessions(SENDER) == [shared]
    assert played.sessions(RIVAL) == [shared]
    assert played.seen_by(sent) == [MATE]
    assert played.sessions(MATE) == [sent]  # their own, as before
    db.execute("DELETE FROM job")
    played.spread()  # nothing is out of step: the first pass leaves them alone, every time
    assert db.execute("SELECT count(*) FROM job").fetchone() == (0,)

    consent(db, MATE, analysis=True, version="3")
    played.spread()
    played.work()
    assert played.seen_by(shared) == [SENDER, MATE, RIVAL]
    assert played.sessions(MATE) == [shared, sent]

    consent(db, MATE, analysis=False, version="3")
    played.spread()
    played.work()
    assert played.seen_by(shared) == [SENDER, RIVAL]
    assert played.sessions(MATE) == [sent]


def test_a_text_of_the_instances_own_covers_it(db: psycopg.Connection[Any], played: Lobby) -> None:
    sender = user(db, SENDER, version="2")
    user(db, MATE, version="club-2026")
    shared = played.match(sender)
    played.check(shared)
    played.spread()
    played.work()
    assert played.seen_by(shared) == [SENDER, MATE]
    assert played.sessions(MATE) == [shared]


def test_a_merge_after_a_withdrawn_consent_leaves_no_session(
    db: psycopg.Connection[Any], played: Lobby, store: LocalStore
) -> None:
    sender = user(db, SENDER)
    user(db, MATE)
    rival = user(db, RIVAL)
    match_id = played.match(sender)
    played.check(match_id)
    played.spread()
    played.work()
    assert played.sessions(MATE) == [match_id]
    # The same file comes again before the idle task saw the withdrawal: the merge takes the match
    # out of the list, so it has the session to take away too.
    consent(db, MATE, analysis=False)
    row = db.execute(
        "INSERT INTO match (mode, status, played_at) VALUES ('faceit', 'pending', now()) "
        "RETURNING id"
    ).fetchone()
    assert row is not None
    upload(db, row[0], rival)
    ParseJob(store)._merge(db, row[0], match_id, "demos/none.dem")
    assert played.seen_by(match_id) == [SENDER, RIVAL]
    played.work()
    assert played.sessions(MATE) == []
    assert played.sessions(RIVAL) == [match_id]


def test_a_match_the_bot_finds_after_a_withdrawal_is_not_theirs(
    db: psycopg.Connection[Any], played: Lobby
) -> None:
    user(db, SENDER)
    user(db, MATE)
    before = played.match(None, days=3)
    played.work()
    consent(db, MATE, analysis=False)
    after = played.match(None, days=1)  # found for another player of it
    played.work()
    played.spread()
    played.work()
    assert played.seen_by(before) == [SENDER, MATE]  # what they had stays
    assert played.sessions(MATE) == [before]
    assert played.seen_by(after) == [SENDER]
    assert played.sessions(SENDER) == [before, after]

    # A second withdrawal in a row (the collector's command records one each time) opens nothing.
    consent(db, MATE, analysis=False)
    team_access.refresh_player(db, MATE)
    played.spread()
    played.work()
    assert played.seen_by(after) == [SENDER]
    assert played.sessions(MATE) == [before]

    # They agree again: the idle task alone brings the match, with its report.
    consent(db, MATE, analysis=True)
    played.spread()
    played.work()
    assert played.seen_by(after) == [SENDER, MATE]
    assert played.sessions(MATE) == [before, after]
    assert db.execute(lobby.OUT_OF_STEP, (20,)).fetchall() == []

    # And withdraw again: what counted while they agreed stays, the next one does not come.
    consent(db, MATE, analysis=False)
    late = played.match(None, days=0.1)
    team_access.refresh_player(db, MATE)
    played.spread()
    played.work()
    assert played.sessions(MATE) == [before, after]
    assert played.seen_by(late) == [SENDER]


def test_a_withdrawal_brings_no_report(db: psycopg.Connection[Any], played: Lobby) -> None:
    # They agreed but never gave their codes: nothing was computed for them, and nothing is when
    # they withdraw, by the job the withdrawal queues or by the idle task. Nor is the match, found
    # for someone else, added to their list.
    user(db, SENDER)
    match_id = played.match(None)
    played.work()
    user(db, MATE)
    consent(db, MATE, analysis=False)
    assert db.execute(lobby.OUT_OF_STEP, (20,)).fetchall() == []
    team_access.refresh_player(db, MATE)
    played.spread()
    assert played.seen_by(match_id) == [SENDER]
    assert db.execute("SELECT count(*) FROM job WHERE kind = 'session'").fetchone() == (0,)


def test_a_first_refusal_adds_nothing(db: psycopg.Connection[Any], played: Lobby) -> None:
    user(db, SENDER)
    before = played.match(None, days=2)
    user(db, MATE, consents=False)
    team_access.refresh_player(db, MATE)  # the job a refusal queues
    after = played.match(None, days=1)
    played.spread()
    played.work()
    assert played.seen_by(before) == played.seen_by(after) == [SENDER]
    assert played.sessions(MATE) == []
    assert db.execute(lobby.OUT_OF_STEP, (20,)).fetchall() == []


def test_agreeing_and_withdrawing_at_once_loses_no_report(
    db: psycopg.Connection[Any], played: Lobby
) -> None:
    user(db, SENDER)
    user(db, MATE)
    consent(db, MATE, analysis=False)
    match_id = played.match(None)
    consent(db, MATE, analysis=True)
    consent(db, MATE, analysis=False)  # before the idle task ran
    team_access.refresh_player(db, MATE)
    played.spread()
    assert played.seen_by(match_id) == [SENDER]
    consent(db, MATE, analysis=True)
    played.spread()
    played.work()
    assert played.seen_by(match_id) == [SENDER, MATE]
    assert played.sessions(MATE) == [match_id]


def test_a_match_added_after_a_withdrawal_leaves_by_itself(
    db: psycopg.Connection[Any], played: Lobby
) -> None:
    # What an instance holds from before the rule: the list and the reports are put right when the
    # worker is idle, with no command to run.
    user(db, SENDER)
    user(db, MATE)
    before = played.match(None, days=3)
    added = played.match(None, days=1)
    played.work()
    assert played.sessions(MATE) == [before, added]
    consent(db, MATE, analysis=False)
    db.execute(
        "UPDATE match_source SET received_at = clock_timestamp() WHERE match_id = %s", (added,)
    )
    played.spread()
    played.work()
    assert played.seen_by(added) == [SENDER]
    assert played.sessions(MATE) == [before]
    assert played.sessions(SENDER) == [before, added]
    assert db.execute(lobby.OUT_OF_STEP, (20,)).fetchall() == []


def test_a_served_match_nobody_has_any_more_is_deleted(
    db: psycopg.Connection[Any], played: Lobby, store: LocalStore
) -> None:
    # The account it was found for is erased, and the only other player had withdrawn.
    user(db, MATE)
    match_id = played.match(None)
    played.work()
    consent(db, MATE, analysis=False)
    db.execute("UPDATE match_source SET received_at = clock_timestamp()")
    played.spread()
    row = db.execute("SELECT payload FROM job WHERE kind = 'drop_team_matches'").fetchone()
    assert row is not None
    assert row[0] == {"match_ids": [str(match_id)]}
    drop_team_matches(db, store, [match_id])
    assert db.execute("SELECT count(*) FROM match").fetchone() == (0,)


def test_a_player_followed_without_an_answer_gets_the_matches_valve_served(
    db: psycopg.Connection[Any], played: Lobby
) -> None:
    # A self-hosted instance's owner, whose source the collector's command added.
    owner = user(db, SENDER)
    db.execute("DELETE FROM consent")
    db.execute("INSERT INTO ingest_source (user_id, kind) VALUES (%s, 'valve_bot')", (owner,))
    match_id = played.match(None)
    played.work()
    assert played.seen_by(match_id) == [SENDER]
    assert played.sessions(SENDER) == [match_id]

    # Their source paused, then removed (`remove-source`): no longer followed, they get no match
    # found for someone else, and keep what they have, analysed again included.
    db.execute("UPDATE ingest_source SET enabled = false")
    user(db, MATE)
    other = played.match(None, days=0.5)
    played.work()
    assert played.seen_by(other) == [MATE]
    db.execute("DELETE FROM ingest_source")
    refresh_access(db, match_id)
    team_access.refresh_player(db, SENDER)
    played.spread()
    played.work()
    assert SENDER in played.seen_by(match_id)
    assert played.seen_by(other) == [MATE]
    assert played.sessions(SENDER) == [match_id]
    assert db.execute("SELECT count(*) FROM job").fetchone() == (0,)


def test_a_player_who_has_not_answered_yet_gets_nothing_until_they_agree(
    db: psycopg.Connection[Any], played: Lobby
) -> None:
    user(db, SENDER)
    old = played.match(None, days=3)
    late = user(db, MATE)
    db.execute("DELETE FROM consent WHERE user_id = %s", (late,))
    found = played.match(None, days=1)
    team_access.refresh_player(db, MATE)
    played.spread()
    played.work()
    assert played.seen_by(old) == played.seen_by(found) == [SENDER]
    assert played.sessions(MATE) == []

    # They agree: the one found since they signed up comes, with its report.
    consent(db, MATE, analysis=True)
    played.spread()
    played.work()
    assert played.seen_by(found) == [SENDER, MATE]
    assert played.sessions(MATE) == [found]
    assert played.seen_by(old) == [SENDER]
    assert db.execute(lobby.OUT_OF_STEP, (20,)).fetchall() == []


def test_a_new_player_gets_served_matches_without_a_job_here(
    db: psycopg.Connection[Any], played: Lobby
) -> None:
    # Their sessions come when they are followed (the collector's `joinKnownMatches`).
    match_id = played.match(None)
    user(db, MATE)
    team_access.refresh_player(db, MATE)
    assert played.seen_by(match_id) == [MATE]
    assert db.execute("SELECT count(*) FROM job WHERE kind = 'session'").fetchone() == (0,)


def test_a_consent_change_of_a_team_member_moves_their_sessions_too(
    db: psycopg.Connection[Any], played: Lobby
) -> None:
    # `queue_my_team_access` queues the job for a team's member: it comes before `Spread`.
    sender = user(db, SENDER)
    user(db, MATE, consents=False)
    match_id = played.match(sender)
    played.check(match_id)
    played.spread()
    played.work()
    job = queue.Job(1, "refresh_team_access", {"steam_id": str(MATE)}, 1, 5)
    consent(db, MATE, analysis=True)
    team_access.refresh_team_access(db, job)
    played.work()
    assert played.sessions(MATE) == [match_id]
    consent(db, MATE, analysis=False)
    team_access.refresh_team_access(db, job)
    played.work()
    assert played.sessions(MATE) == []


def test_a_player_who_signs_up_later_finds_the_matches_by_batches(
    db: psycopg.Connection[Any], played: Lobby, monkeypatch: pytest.MonkeyPatch
) -> None:
    sender = user(db, SENDER)
    old = played.match(sender, days=60)
    evening = [played.match(sender, days=3), played.match(sender, days=2.96)]
    for n, match_id in enumerate([old, *evening]):
        played.check(match_id, fid=f"1-0a1b2c3d-0000-4000-8000-00000000001{n}")
    played.spread()
    played.work()

    user(db, MATE)
    monkeypatch.setattr(lobby, "BATCH", 2)
    played.spread()
    assert [m for m in (old, *evening) if MATE in played.seen_by(m)] == evening  # the latest first
    # Two matches of one session: the job of the batch, then one report.
    assert played.work() == 2
    assert played.sessions(MATE) == evening
    # The old one next: in their list and their history, without a report.
    played.spread()
    assert MATE in played.seen_by(old)
    assert played.work() == 1
    assert played.sessions(MATE) == evening


def test_the_reports_gained_come_after_the_matches_just_played(
    db: psycopg.Connection[Any], played: Lobby
) -> None:
    sender = user(db, SENDER)
    for n, days in enumerate((8, 5, 2)):
        played.check(
            played.match(sender, days=days), fid=f"1-0a1b2c3d-0000-4000-8000-00000000002{n}"
        )
    played.work()
    user(db, MATE)
    played.spread()
    row = db.execute("DELETE FROM job WHERE kind = 'session' RETURNING id, payload").fetchone()
    assert row is not None
    assert len(row[1]["gained"]) == 3
    SessionJob(played.store)(db, queue.Job(row[0], "session", row[1], 1, 5))
    queued = db.execute(
        "SELECT j.priority > 0, m.played_at > now() - interval '3 days' FROM job j "
        "JOIN match m ON m.id = (j.payload ->> 'match_id')::uuid ORDER BY m.played_at"
    ).fetchall()
    # The latest first, the others behind.
    assert queued == [(False, False), (False, False), (True, True)]


def test_a_match_gained_joins_the_reference_of_the_sessions_after_it(
    db: psycopg.Connection[Any], played: Lobby
) -> None:
    sender = user(db, SENDER)
    mate = user(db, MATE)
    shared = played.match(sender, days=5)
    own = played.match(mate, days=1)
    played.work()
    held = "SELECT reference_matches FROM play_session WHERE steam_id = %s ORDER BY started_at"
    assert db.execute(held, (MATE,)).fetchall() == [(0,)]
    played.check(shared)
    played.spread()
    played.work()
    assert played.sessions(MATE) == [shared, own]
    assert db.execute(held, (MATE,)).fetchall() == [(0,), (1,)]


def test_the_senders_erasure_leaves_the_match_to_the_others(
    db: psycopg.Connection[Any], played: Lobby, store: LocalStore
) -> None:
    sender = user(db, SENDER)
    user(db, MATE)
    match_id = played.match(sender)
    played.check(match_id)
    played.spread()
    played.work()
    assert erase_player(db, store, SENDER).matches == 0
    assert played.seen_by(match_id) == [MATE]
    assert played.sessions(MATE) == [match_id]
    assert db.execute("SELECT source_id FROM match_source").fetchall() == [(None,)]
    # Then theirs: nobody is left, the match goes.
    assert erase_player(db, store, MATE).matches == 1
    assert db.execute("SELECT count(*) FROM match").fetchone() == (0,)


def test_a_match_its_last_player_loses_is_deleted(
    db: psycopg.Connection[Any], played: Lobby, store: LocalStore
) -> None:
    sender = user(db, SENDER)
    user(db, MATE)
    match_id = played.match(sender)
    played.check(match_id)
    played.spread()
    played.work()
    erase_player(db, store, SENDER)
    consent(db, MATE, analysis=False)
    played.spread()
    row = db.execute(
        "DELETE FROM job WHERE kind = 'drop_team_matches' RETURNING payload"
    ).fetchone()
    assert row is not None
    drop_team_matches(db, store, [uuid.UUID(i) for i in row[0]["match_ids"]])
    assert db.execute("SELECT count(*) FROM match").fetchone() == (0,)


def test_a_match_that_takes_faceits_date_moves_its_sessions(
    db: psycopg.Connection[Any], played: Lobby
) -> None:
    sender = user(db, SENDER)
    alone = played.match(sender, days=1)
    moved = played.match(sender, days=0.97)  # the sender's word: the same evening
    played.work()
    held = "SELECT matches, reference_matches FROM play_session ORDER BY started_at"
    assert db.execute(held).fetchall() == [(2, 0)]
    true_start = dt.datetime.now(dt.UTC) - dt.timedelta(days=4)
    with db.transaction():
        db.execute("SELECT 1 FROM match WHERE id = %s FOR UPDATE", (moved,))
        assert move_match(db, moved, true_start)
    assert not move_match(db, moved, true_start + dt.timedelta(seconds=30))
    assert db.execute(
        "SELECT played_at, ended_at - played_at FROM match WHERE id = %s", (moved,)
    ).fetchone() == (true_start, dt.timedelta(minutes=40))
    played.work()
    assert db.execute(held).fetchall() == [(1, 0), (1, 1)]
    assert played.sessions(SENDER) == [moved, alone]


def test_a_match_leaves_one_job_for_each_session_behind(
    db: psycopg.Connection[Any], played: Lobby
) -> None:
    sender = user(db, SENDER)
    # An evening held together by its fourth match, of 40 minutes each.
    first, second, third, link, last = (
        played.match(sender, days=days) for days in (1, 0.98, 0.96, 0.9, 0.84)
    )
    played.work()
    assert db.execute("SELECT matches FROM play_session").fetchall() == [(5,)]
    with db.transaction():
        db.execute("SELECT 1 FROM match WHERE id = %s FOR UPDATE", (link,))
        assert move_match(db, link, dt.datetime.now(dt.UTC) - dt.timedelta(days=4))
    queued = db.execute("SELECT payload ->> 'match_id' FROM job WHERE kind = 'session'").fetchall()
    assert sorted(row[0] for row in queued) == sorted(map(str, (link, first, last)))
    played.work()
    held = "SELECT matches FROM play_session ORDER BY started_at"
    assert db.execute(held).fetchall() == [(1,), (3,), (1,)]
    assert {second, third} <= set(played.sessions(SENDER))


def test_an_erased_player_gets_nothing_back(
    db: psycopg.Connection[Any], played: Lobby, store: LocalStore
) -> None:
    sender = user(db, SENDER)
    user(db, MATE)
    match_id = played.match(sender)
    played.check(match_id)
    played.spread()
    played.work()
    assert erase_player(db, store, MATE).matches == 0
    played.spread()
    assert played.seen_by(match_id) == [SENDER]
    assert played.sessions(MATE) == []
    assert db.execute("SELECT count(*) FROM job").fetchone() == (0,)
