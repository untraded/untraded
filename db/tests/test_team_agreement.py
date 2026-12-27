# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A member's agreement to share their matches with a team (migration 0037), against PostgreSQL
(UNTRADED_TEST_DATABASE_URL; skipped otherwise), as the API role under row-level security, and
what the migration does to the teams that exist. The tests empty the database's users, workspaces
and matches."""

from __future__ import annotations

import hashlib
import os
import threading
import time
from collections.abc import Iterator
from typing import Any

import psycopg
import pytest
from alembic import command

from untraded_db.cli import config

TEST_URL = os.environ.get("UNTRADED_TEST_DATABASE_URL", "")
URL = TEST_URL.replace("postgresql+psycopg://", "postgresql://", 1)
pytestmark = [
    pytest.mark.db,
    pytest.mark.skipif(not TEST_URL, reason="UNTRADED_TEST_DATABASE_URL is not set"),
]
EMPTY = (
    "TRUNCATE match, app_user, player, invitation, invitation_request, job, workspace, "
    "metric_definition CASCADE"
)
OWNER, PLAYER, THIRD, NEWCOMER, SILENT = 1, 2, 3, 4, 5
TOKEN = hashlib.sha256(b"link").digest()
NEW_TOKEN = hashlib.sha256(b"new link").digest()
JOIN = "SELECT accept_team_invitation(%s, %s, %s)"
AGREE = "SELECT agree_to_team(%s, %s, %s)"


@pytest.fixture
def conn() -> Iterator[psycopg.Connection[Any]]:
    with psycopg.connect(URL, autocommit=True) as connection:
        connection.execute(EMPTY)
        try:
            yield connection
        finally:
            connection.execute(EMPTY)


class Team:
    """A team its owner has yet to agree to, as `create_team` leaves it. `people`: the users made
    with it, its owner first; their consents were written by `by`."""

    def __init__(
        self,
        conn: psycopg.Connection[Any],
        slug: str = "team",
        people: tuple[int, ...] = (OWNER, PLAYER),
        by: str = "site",
    ) -> None:
        self.conn = conn
        self.users = {steam_id: self.user(steam_id, by=by) for steam_id in people}
        self.id = str(self.one("SELECT create_team('Team', %s, %s)", slug, people[0]))

    def one(self, sql: str, *params: object) -> Any:
        row = self.conn.execute(sql, params).fetchone()
        return None if row is None else row[0]

    def user(self, steam_id: int, *, by: str = "site", version: str | None = "3") -> str:
        user = str(
            self.one(
                "INSERT INTO app_user (steam_id, display_name) VALUES (%s, 'u') RETURNING id",
                steam_id,
            )
        )
        self.conn.execute(
            """
            WITH space AS (
                INSERT INTO workspace (kind, name, slug, created_by)
                VALUES ('personal', 'w', %(slug)s, %(user)s) RETURNING id),
            role AS (
                INSERT INTO workspace_role (workspace_id, name, permissions)
                SELECT id, 'owner', ARRAY['*'] FROM space RETURNING id, workspace_id)
            INSERT INTO membership (workspace_id, user_id, role_id)
            SELECT workspace_id, %(user)s, id FROM role
            """,
            {"slug": f"u-{steam_id}", "user": user},
        )
        if version is not None:
            self.consent(user, by=by, version=version)
        return user

    def consent(self, user: str, *, by: str = "site", version: str = "3") -> None:
        self.conn.execute(
            "INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by) "
            "VALUES (%s, %s, true, false, %s)",
            (user, version, by),
        )

    def add(self, steam_id: int, role: str = "player") -> str:
        """A member who has yet to agree, as those from before the migration."""
        user = self.users.get(steam_id) or self.user(steam_id)
        self.users[steam_id] = user
        self.conn.execute(
            "INSERT INTO membership (workspace_id, user_id, role_id) SELECT %s, %s, id "
            "FROM workspace_role WHERE workspace_id = %s AND name = %s",
            (self.id, user, self.id, role),
        )
        self.conn.execute("SELECT follow_member(%s, %s)", (self.id, user))
        return user

    def as_(self, steam_id: int, sql: str, *params: object) -> Any:
        """What the statement gives the user, as the API role: its first value, or the code it is
        refused with."""
        try:
            with self.conn.transaction():
                self.conn.execute("SET LOCAL ROLE untraded_api")
                self.conn.execute(
                    "SELECT set_config('app.user_id', %s, true)", (self.users[steam_id],)
                )
                return self.one(sql, *params)
        except psycopg.Error as error:
            if error.sqlstate == "UT001":
                return error.diag.message_primary
            if error.sqlstate == "42501":
                return "denied"
            raise

    def journal(self, steam_id: int) -> list[tuple[Any, ...]]:
        return self.conn.execute(
            "SELECT accepted, text_version, recorded_by FROM team_agreement "
            "WHERE user_id = %s AND workspace_id = %s ORDER BY id",
            (self.users[steam_id], self.id),
        ).fetchall()

    def link(self, token: bytes = TOKEN, *, role: str = "player", uses: int = 5) -> None:
        """An invitation link of the owner's, as a player unless said otherwise."""
        role = self.one(
            "SELECT id FROM workspace_role WHERE workspace_id = %s AND name = %s", self.id, role
        )
        made = self.as_(
            OWNER,
            "SELECT create_team_invitation(%s, gen_random_uuid(), %s, %s, %s)::text",
            self.id,
            token,
            role,
            uses,
        )
        assert made in (None, ""), made

    def join(self, steam_id: int, token: bytes = TOKEN) -> Any:
        return self.as_(steam_id, JOIN, token, "3", "1")

    def remove(self, by: int, steam_id: int) -> None:
        done = self.as_(by, "SELECT remove_member(%s, %s)", self.id, self.users[steam_id])
        assert done in (None, ""), done

    def withdraw(self, steam_id: int) -> None:
        """The player withdraws their consent to the analysis, as the API does."""
        assert self.as_(steam_id, "SELECT leave_my_teams()") in (None, "")
        self.conn.execute(
            "INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by) "
            "VALUES (%s, '3', false, false, 'site')",
            (self.users[steam_id],),
        )

    def on_roster(self, steam_id: int) -> int:
        """Their rows of the roster, history included."""
        return int(self.one("SELECT count(*) FROM roster_member WHERE steam_id = %s", steam_id))

    def roster(self, *steam_ids: int) -> None:
        for steam_id in steam_ids:
            self.conn.execute(
                "INSERT INTO player (steam_id, last_name) VALUES (%s, 'p') ON CONFLICT DO NOTHING",
                (steam_id,),
            )
            self.conn.execute(
                "INSERT INTO roster_member (roster_id, steam_id, valid_from) "
                "SELECT id, %s, '2020-01-01' FROM roster WHERE workspace_id = %s",
                (steam_id, self.id),
            )

    def match(self, reason: str) -> str:
        """A match the team sees, for that reason."""
        match = self.one("INSERT INTO match (mode, status) VALUES ('scrim', 'ready') RETURNING id")
        self.conn.execute(
            "INSERT INTO workspace_match (workspace_id, match_id, reason, our_team) "
            "VALUES (%s, %s, %s::access_reason, 'A')",
            (self.id, match, reason),
        )
        return str(match)


@pytest.fixture
def team(conn: psycopg.Connection[Any]) -> Team:
    return Team(conn)


# What a member may do or see, that one who has not agreed may not: each is refused with
# `team_consent_required`, or shows nothing.
REFUSED = (
    "SELECT rename_team(%(team)s, 'x')",
    "SELECT set_my_share_solo(%(team)s, true)",
    "SELECT transfer_team_ownership(%(team)s, %(other)s)",
    "SELECT remove_member(%(team)s, %(other)s)",
    "SELECT set_member_role(%(team)s, %(other)s, %(role)s)",
    "SELECT create_team_invitation(%(team)s, gen_random_uuid(), sha256('y'), %(role)s, 1)",
    "SELECT set_roster_member(%(team)s, 2, 'starter')",
    "SELECT remove_roster_member(%(team)s, 2)",
    "SELECT create_team_role(%(team)s, 'helper', ARRAY['matches.read'])",
)


def test_an_owner_who_has_not_agreed_is_held_everywhere_then_let_in(team: Team) -> None:
    other = team.add(PLAYER)
    match = team.match("team")
    params = {
        "team": team.id,
        "other": other,
        "role": team.one(
            "SELECT id FROM workspace_role WHERE workspace_id = %s AND name = 'viewer'", team.id
        ),
    }

    def refusals() -> set[str]:
        found = set()
        for sql in REFUSED:
            try:
                with team.conn.transaction():
                    team.conn.execute("SET LOCAL ROLE untraded_api")
                    team.conn.execute(
                        "SELECT set_config('app.user_id', %s, true)", (team.users[OWNER],)
                    )
                    team.conn.execute(sql, params)
                    raise psycopg.Rollback
            except psycopg.Error as error:
                if error.sqlstate != "UT001":
                    raise
                found.add(str(error.diag.message_primary))
        return found

    def sees() -> tuple[Any, ...]:
        return tuple(
            team.as_(OWNER, sql, *args)
            for sql, *args in (
                ("SELECT count(*) FROM match",),
                ("SELECT count(*) FROM workspace WHERE kind = 'team'",),
                ("SELECT count(*) FROM membership WHERE workspace_id = %s", team.id),
                ("SELECT has_permission(%s, 'matches.read')", team.id),
                ("SELECT visible_match(%s)", match),
                ("SELECT my_permissions(%s)", team.id),
                ("SELECT count(*) FROM agreed_players(%s)", team.id),
            )
        )

    assert refusals() == {"team_consent_required"}
    assert sees() == (0, 0, 0, False, False, None, 0)
    assert team.as_(OWNER, "SELECT team_upload_refusal(%s, 0, 0)", team.id) == "team_not_found"
    # Their personal workspace is not concerned, and the team's name is all they read.
    assert team.as_(OWNER, "SELECT count(*) FROM workspace") == 1
    named = "SELECT name || ' ' || role || ' ' || permissions::text FROM my_workspaces() {}"
    assert team.as_(OWNER, named.format("WHERE kind = 'team'")) == "Team owner {}"

    assert team.as_(OWNER, AGREE, team.id, "1", "3") in (None, "")
    assert sees() == (1, 1, 2, True, True, ["*"], 1)
    assert "team_consent_required" not in refusals()
    assert team.journal(OWNER) == [(True, "1", "site")]
    assert team.conn.execute("SELECT kind, payload->>'steam_id' FROM job").fetchall() == [
        ("refresh_team_access", str(OWNER))
    ]


def test_agreeing_takes_a_version_and_the_consent_to_the_analysis(team: Team) -> None:
    for version in (None, ""):
        assert team.as_(OWNER, AGREE, team.id, version, "3") == "team_consent_required"
    assert team.as_(OWNER, AGREE, team.id, "1", "4") == "consent_required"  # an older text
    assert team.as_(PLAYER, AGREE, team.id, "1", "3") == "team_not_found"  # not a member
    assert team.journal(OWNER) == []
    # Twice the same version writes once; a new one is added.
    for version in ("1", "1", "2", "2"):
        team.as_(OWNER, AGREE, team.id, version, "3")
    assert team.journal(OWNER) == [(True, "1", "site"), (True, "2", "site")]
    assert team.as_(OWNER, "SELECT agreed_version FROM my_workspaces() WHERE kind = 'team'") == "2"


def test_joining_and_agreeing_are_one_step(team: Team) -> None:
    team.as_(OWNER, AGREE, team.id, "1", "3")
    team.link()
    team.users[NEWCOMER] = team.user(NEWCOMER, version=None)
    # The consent to the analysis first, then the team's.
    assert team.as_(NEWCOMER, JOIN, TOKEN, "3", None) == "consent_required"
    team.consent(team.users[NEWCOMER])
    for version in (None, ""):
        assert team.as_(NEWCOMER, JOIN, TOKEN, "3", version) == "team_consent_required"
    left = "SELECT (SELECT count(*) FROM membership WHERE workspace_id = %s), uses FROM {}"
    counts = team.conn.execute(left.format("team_invitation"), (team.id,)).fetchone()
    assert counts == (1, 0)  # nothing written
    assert team.journal(NEWCOMER) == []

    assert team.as_(NEWCOMER, JOIN, TOKEN, "3", "1") == "team"
    assert team.as_(NEWCOMER, JOIN, TOKEN, "3", "1") == "already_member"
    assert team.journal(NEWCOMER) == [(True, "1", "site")]
    assert team.as_(NEWCOMER, "SELECT has_permission(%s, 'matches.read')", team.id) is True

    # Leaving, then coming back by a new link: agreed again, both written.
    team.remove(NEWCOMER, NEWCOMER)
    assert team.as_(NEWCOMER, "SELECT count(*) FROM my_workspaces() WHERE kind = 'team'") == 0
    team.link(NEW_TOKEN)
    assert team.as_(NEWCOMER, JOIN, NEW_TOKEN, "3", None) == "team_consent_required"
    assert team.join(NEWCOMER, NEW_TOKEN) == "team"
    assert team.journal(NEWCOMER) == [
        (True, "1", "site"),
        (False, "1", "left"),
        (True, "1", "site"),
    ]


def test_a_member_who_has_not_agreed_may_leave(team: Team) -> None:
    player = team.add(PLAYER)
    assert team.as_(PLAYER, "SELECT remove_member(%s, %s)", team.id, player) in (None, "")
    assert team.journal(PLAYER) == [(False, None, "left")]  # they had agreed to nothing
    # The last owner may not, agreed or not.
    owner = team.users[OWNER]
    assert team.as_(OWNER, "SELECT remove_member(%s, %s)", team.id, owner) == "last_owner"
    # Withdrawing the consent to the analysis leaves the teams, waiting or not.
    team.add(THIRD)
    assert team.as_(THIRD, "SELECT leave_my_teams()") in (None, "")
    assert team.journal(THIRD) == [(False, None, "consent withdrawn")]
    assert team.as_(OWNER, "SELECT leave_my_teams()") == "owner_must_hand_over"


def test_an_owner_who_refuses_the_text_deletes_their_team(team: Team) -> None:
    team.add(PLAYER)
    delete = ("SELECT delete_team(%s)", team.id)
    # The owner alone: another member needs the agreement, then the permission.
    assert team.as_(PLAYER, *delete) == "team_consent_required"
    team.as_(PLAYER, AGREE, team.id, "1", "3")
    assert team.as_(PLAYER, *delete) == "forbidden"
    # A team holds back neither their consent nor their account once it is deleted.
    assert team.as_(OWNER, "SELECT leave_my_teams()") == "owner_must_hand_over"
    assert team.as_(OWNER, "SELECT request_my_erasure()") == "owner_must_hand_over"
    assert team.as_(OWNER, *delete) in (None, "")
    assert team.one("SELECT count(*) FROM workspace WHERE kind = 'team'") == 0
    assert team.as_(OWNER, "SELECT leave_my_teams()") in (None, "")
    assert team.as_(OWNER, "SELECT request_my_erasure()") in (None, "")
    assert team.one("SELECT count(*) FROM app_user WHERE deleted_at IS NOT NULL") == 1


def test_stopping_to_share_takes_no_agreement(team: Team) -> None:
    team.add(PLAYER)
    shares = "SELECT share_solo FROM workspace_player WHERE workspace_id = %s AND steam_id = %s"
    share = "SELECT set_my_share_solo(%s, %s)"
    assert team.as_(PLAYER, share, team.id, True) == "team_consent_required"
    team.conn.execute(
        "UPDATE workspace_player SET share_solo = true WHERE steam_id = %s", (PLAYER,)
    )
    team.conn.execute("DELETE FROM job")
    assert team.as_(PLAYER, share, team.id, False) in (None, "")
    assert team.one(shares, team.id, PLAYER) is False
    assert team.one("SELECT payload->>'steam_id' FROM job") == str(PLAYER)
    team.as_(PLAYER, AGREE, team.id, "1", "3")
    assert team.as_(PLAYER, share, team.id, True) in (None, "")
    assert team.one(shares, team.id, PLAYER) is True


def test_an_account_that_is_closing_agrees_to_nothing(team: Team) -> None:
    team.conn.execute("UPDATE app_user SET deleted_at = now() WHERE steam_id = %s", (OWNER,))
    with pytest.raises(psycopg.errors.RaiseException, match="no signed-in user"):
        team.as_(OWNER, AGREE, team.id, "1", "3")
    assert team.journal(OWNER) == []


def test_the_others_and_a_member_who_has_not_agreed(team: Team) -> None:
    team.as_(OWNER, AGREE, team.id, "1", "3")
    player = team.add(PLAYER)
    hand_over = ("SELECT transfer_team_ownership(%s, %s)", team.id, player)
    on_roster = ("SELECT set_roster_member(%s, %s, 'starter')", team.id, PLAYER)
    assert team.as_(OWNER, *hand_over) == "member_must_agree"
    assert team.as_(OWNER, *on_roster) == "member_must_agree"
    # On the roster before the migration, they may be taken off it, or removed.
    team.roster(PLAYER)
    off = ("SELECT remove_roster_member(%s, %s)", team.id, PLAYER)
    assert team.as_(OWNER, *off) in (None, "")
    # A second owner who has not agreed is no owner to leave the team to.
    owner_role = "SELECT id FROM workspace_role WHERE workspace_id = %s AND name = 'owner'"
    team.conn.execute(
        "UPDATE membership SET role_id = %s WHERE workspace_id = %s AND user_id = %s",
        (team.one(owner_role, team.id), team.id, player),
    )
    leave = ("SELECT remove_member(%s, %s)", team.id, team.users[OWNER])
    assert team.as_(OWNER, *leave) == "last_owner"
    team.as_(PLAYER, AGREE, team.id, "1", "3")
    assert team.as_(OWNER, *leave) in (None, "")


@pytest.fixture
def open_team(team: Team) -> Team:
    """A team its owner agreed to, with a link, and a member who joined by it."""
    team.as_(OWNER, AGREE, team.id, "1", "3")
    team.link()
    assert team.join(PLAYER) == "team"
    return team


def test_joining_again_takes_a_new_link(open_team: Team) -> None:
    open_team.remove(PLAYER, PLAYER)
    assert open_team.join(PLAYER) == "invitation_invalid"
    # Leaving by oneself changes nothing for the others: the link still works for them.
    open_team.users[NEWCOMER] = open_team.user(NEWCOMER)
    assert open_team.join(NEWCOMER) == "team"
    open_team.link(NEW_TOKEN)
    assert open_team.join(PLAYER, NEW_TOKEN) == "team"
    # The rule follows their last departure.
    open_team.remove(PLAYER, PLAYER)
    assert open_team.join(PLAYER, NEW_TOKEN) == "invitation_invalid"


def test_joining_locks_the_account_before_the_link(open_team: Team) -> None:
    """The team, the account, the link: while the account is held (its erasure), the link is not."""
    open_team.users[NEWCOMER] = open_team.user(NEWCOMER)
    joined: list[Any] = []
    thread = threading.Thread(target=lambda: joined.append(open_team.join(NEWCOMER)))
    waits = "SELECT wait_event_type = 'Lock' FROM pg_stat_activity WHERE pid = %s"
    with psycopg.connect(URL) as erasure, psycopg.connect(URL, autocommit=True) as watch:
        erasure.execute("SELECT 1 FROM app_user WHERE steam_id = %s FOR UPDATE", (NEWCOMER,))
        thread.start()
        try:
            until = time.monotonic() + 10
            while watch.execute(waits, (open_team.conn.info.backend_pid,)).fetchone() != (True,):
                assert time.monotonic() < until, "joining never waited"
                time.sleep(0.05)
            erasure.execute("SELECT 1 FROM team_invitation FOR UPDATE NOWAIT")
        finally:
            erasure.rollback()
            thread.join(10)
    assert joined == ["team"]


def test_removing_a_member_revokes_the_links(open_team: Team) -> None:
    open_team.users[NEWCOMER] = open_team.user(NEWCOMER)
    open_team.remove(OWNER, PLAYER)
    for steam_id in (PLAYER, NEWCOMER):  # whoever holds the link
        assert open_team.join(steam_id) == "invitation_invalid"
    assert open_team.one("SELECT count(*) FROM team_invitation WHERE revoked_at IS NULL") == 0
    open_team.link(NEW_TOKEN)
    for steam_id in (PLAYER, NEWCOMER):
        assert open_team.join(steam_id, NEW_TOKEN) == "team"


def test_joining_again_takes_a_new_link_whatever_role_it_gives(open_team: Team) -> None:
    open_team.link(NEW_TOKEN, role="coach")
    viewer = open_team.one(
        "SELECT id FROM workspace_role WHERE workspace_id = %s AND name = 'viewer'", open_team.id
    )
    change = ("SELECT set_member_role(%s, %s, %s)", open_team.id, open_team.users[PLAYER], viewer)
    assert open_team.as_(OWNER, *change) in (None, "")
    open_team.remove(PLAYER, PLAYER)
    for token in (TOKEN, NEW_TOKEN):
        assert open_team.join(PLAYER, token) == "invitation_invalid"


def test_joining_again_after_consenting_again_takes_a_new_link(open_team: Team) -> None:
    open_team.withdraw(PLAYER)
    open_team.consent(open_team.users[PLAYER])
    assert open_team.join(PLAYER) == "invitation_invalid"
    open_team.link(NEW_TOKEN)
    assert open_team.join(PLAYER, NEW_TOKEN) == "team"


def test_joining_again_takes_a_new_link_without_an_earlier_agreement(team: Team) -> None:
    team.as_(OWNER, AGREE, team.id, "1", "3")
    team.add(PLAYER)
    team.link()
    team.remove(OWNER, PLAYER)
    assert team.journal(PLAYER) == [(False, None, "removed")]
    assert team.join(PLAYER) == "invitation_invalid"
    # The same when they leave by themselves, the link still open to the others.
    team.add(THIRD)
    team.link(NEW_TOKEN)
    team.remove(THIRD, THIRD)
    assert team.join(THIRD, NEW_TOKEN) == "invitation_invalid"
    assert team.join(PLAYER, NEW_TOKEN) == "team"


def test_withdrawing_the_consent_leaves_the_rosters_history(open_team: Team) -> None:
    former = open_team.add(THIRD)
    open_team.as_(THIRD, AGREE, open_team.id, "1", "3")
    open_team.roster(OWNER, PLAYER, THIRD)
    named = ("SELECT count(*) FROM agreed_players(%s)", open_team.id)
    assert open_team.as_(OWNER, *named) == 3
    # Leaving ends their time on the roster; the matches played before stay the team's.
    open_team.as_(THIRD, "SELECT remove_member(%s, %s)", open_team.id, former)
    assert open_team.on_roster(THIRD) == 1
    assert open_team.as_(OWNER, *named) == 3
    # Withdrawing takes them off it altogether, a member or someone who left.
    open_team.conn.execute("DELETE FROM job")
    for steam_id, still in ((PLAYER, 2), (THIRD, 1)):
        open_team.withdraw(steam_id)
        assert open_team.on_roster(steam_id) == 0
        assert open_team.as_(OWNER, *named) == still
    jobs = open_team.conn.execute(
        "SELECT payload->>'steam_id' FROM job WHERE kind = 'refresh_team_access' ORDER BY 1"
    ).fetchall()
    assert jobs == [(str(PLAYER),), (str(THIRD),)]
    assert open_team.on_roster(OWNER) == 1
    # Consenting and joining again: their time on the roster starts the day they are put back.
    open_team.consent(open_team.users[PLAYER])
    open_team.link(NEW_TOKEN)
    open_team.join(PLAYER, NEW_TOKEN)
    place = ("SELECT set_roster_member(%s, %s, 'starter')", open_team.id, PLAYER)
    assert open_team.as_(OWNER, *place) in (None, "")
    since = "SELECT valid_from = current_date FROM roster_member WHERE steam_id = %s"
    assert open_team.one(since, PLAYER) is True


def test_a_link_waits_for_its_maker(team: Team) -> None:
    team.as_(OWNER, AGREE, team.id, "1", "3")
    team.link()
    team.conn.execute(
        "UPDATE membership SET agreed_version = NULL WHERE workspace_id = %s", (team.id,)
    )
    team.users[NEWCOMER] = team.user(NEWCOMER)
    assert team.as_(NEWCOMER, JOIN, TOKEN, "3", "1") == "invitation_invalid"
    team.as_(OWNER, AGREE, team.id, "1", "3")
    assert team.as_(NEWCOMER, JOIN, TOKEN, "3", "1") == "team"


def test_an_upload_says_whether_the_roster_or_the_agreements_are_short(team: Team) -> None:
    refusal = ("SELECT team_upload_refusal(%s, 0, 0)", team.id)
    team.as_(OWNER, AGREE, team.id, "1", "3")
    team.add(PLAYER)
    team.roster(OWNER, PLAYER)
    assert team.as_(OWNER, *refusal) == "not_enough_roster"
    third = team.add(THIRD)
    team.roster(THIRD)
    assert team.as_(OWNER, *refusal) == "roster_not_agreed"
    team.as_(PLAYER, AGREE, team.id, "1", "3")
    assert team.as_(OWNER, *refusal) == "roster_not_agreed"
    team.as_(THIRD, AGREE, team.id, "1", "3")
    assert team.as_(OWNER, *refusal) is None
    # They agreed once: the matches played with them still count after they left.
    team.as_(THIRD, "SELECT remove_member(%s, %s)", team.id, third)
    assert team.as_(OWNER, *refusal) is None


def test_the_journal_is_read_by_its_player_and_written_by_no_one(team: Team) -> None:
    team.as_(OWNER, AGREE, team.id, "1", "3")
    team.add(PLAYER)
    team.as_(PLAYER, AGREE, team.id, "1", "3")
    assert team.as_(OWNER, "SELECT count(*) FROM team_agreement") == 1
    for sql in (
        "INSERT INTO team_agreement (user_id, workspace_id, text_version, accepted, recorded_by) "
        "SELECT user_id, workspace_id, '9', true, 'x' FROM team_agreement",
        "UPDATE team_agreement SET accepted = false",
        "DELETE FROM team_agreement",
        "TRUNCATE team_agreement",
        "UPDATE membership SET active = true",
        "SELECT record_team_agreement(gen_random_uuid(), gen_random_uuid(), '1', 'x')",
        "SELECT end_team_membership(gen_random_uuid(), gen_random_uuid(), 'x')",
        "SELECT team_member_caller(gen_random_uuid())",
    ):
        assert team.as_(OWNER, sql) == "denied", sql


def test_a_team_membership_written_by_anyone_opens_nothing(team: Team) -> None:
    # `active` is the trigger's: what the statement says does not matter.
    team.conn.execute("UPDATE membership SET active = true")
    active = "SELECT array_agg(m.active) FROM membership m JOIN workspace w ON w.id = workspace_id "
    assert team.one(active + "WHERE w.kind = 'team'") == [False]
    team.conn.execute("UPDATE membership SET active = false")
    assert team.one(active + "WHERE w.kind = 'personal'") == [True, True]


def test_the_migration_asks_real_members_and_keeps_the_demo_open(
    conn: psycopg.Connection[Any],
) -> None:
    team = Team(conn)  # a team of real players
    team.add(PLAYER)
    cfg = config(TEST_URL.replace("postgresql://", "postgresql+psycopg://", 1))
    command.downgrade(cfg, "0040")
    try:
        demo = Team(conn, "demo", (11, 12), by="demo import")
        demo.add(12)
        # Someone whose consents are not all the import's is a real player, wherever they are.
        demo.users[13] = demo.user(13, by="demo import", version="2")
        demo.consent(demo.users[13], version="3")
        demo.add(13)
        # Someone with no consent at all, too.
        demo.users[14] = demo.user(14, version=None)
        demo.add(14)
        seen = {r: team.match(r) for r in ("roster", "shared", "team")}
        # A live link in each team; former players: one consents to the analysis, one withdrew it,
        # one never gave it. The demo's player keeps their place.
        for one, token in ((team, TOKEN), (demo, NEW_TOKEN)):
            conn.execute(
                "INSERT INTO team_invitation (id, workspace_id, token_hash, role_id, max_uses, "
                "created_by, expires_at) SELECT gen_random_uuid(), workspace_id, %s, id, 5, %s, "
                "now() + interval '7 days' FROM workspace_role "
                "WHERE workspace_id = %s AND name = 'player'",
                (token, one.users[OWNER if one is team else 11], one.id),
            )
        for steam_id in (THIRD, NEWCOMER):
            team.users[steam_id] = team.user(steam_id)
        team.users[SILENT] = team.user(SILENT, version=None)
        team.roster(OWNER, THIRD, NEWCOMER, SILENT)
        demo.roster(12)
        conn.execute(
            "UPDATE roster_member SET valid_to = '2026-01-01' WHERE steam_id = ANY(%s)",
            ([THIRD, NEWCOMER, SILENT],),
        )
        conn.execute(
            "INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by) "
            "VALUES (%s, '3', false, false, 'site')",
            (team.users[NEWCOMER],),
        )
        # Members who share their solo matches: a real one, and one of the demo's.
        conn.execute(
            "UPDATE workspace_player SET share_solo = true WHERE steam_id = ANY(%s)",
            ([PLAYER, 12, 13],),
        )
        shown = demo.match("roster")
        # At 0040, every member reads the team.
        assert team.as_(OWNER, "SELECT count(*) FROM match") == 3
        assert demo.as_(13, "SELECT count(*) FROM match") == 1
        assert team.one("SELECT to_regclass('team_agreement')") is None
    finally:
        command.upgrade(cfg, "head")

    # Sharing is off for whoever has yet to agree.
    assert conn.execute(
        "SELECT steam_id FROM workspace_player WHERE share_solo ORDER BY steam_id"
    ).fetchall() == [(12,)]
    # Every link is made anew, and the rosters hold only players who consent to the analysis.
    assert team.one("SELECT count(*) FROM team_invitation WHERE revoked_at IS NULL") == 0
    assert [team.on_roster(s) for s in (OWNER, THIRD, NEWCOMER, SILENT)] == [1, 1, 0, 0]
    assert demo.on_roster(12) == 1
    assert conn.execute(
        "SELECT kind, payload->>'steam_id' FROM job ORDER BY payload->>'steam_id'"
    ).fetchall() == [("refresh_team_access", str(s)) for s in (NEWCOMER, SILENT)]
    assert [team.journal(s) for s in (OWNER, PLAYER)] == [[], []]
    assert [demo.journal(s) for s in (11, 12, 13, 14)] == [
        [(True, "1", "demo import")],
        [(True, "1", "demo import")],
        [],
        [],
    ]
    # The team's own matches stay (with their side), what it saw through its members leaves.
    left = conn.execute(
        "SELECT match_id::text, our_team FROM workspace_match WHERE workspace_id = %s", (team.id,)
    ).fetchall()
    assert left == [(seen["team"], "A")]
    assert conn.execute("SELECT count(*) FROM match").fetchone() == (4,)  # no match is deleted
    # Real members wait; the demo is as it was.
    count = "SELECT count(*) FROM match"
    assert [team.as_(s, count) for s in (OWNER, PLAYER)] == [0, 0]
    assert [demo.as_(s, count) for s in (11, 12, 13, 14)] == [1, 1, 0, 0]
    assert demo.as_(11, "SELECT visible_match(%s)", shown) is True
    team.as_(OWNER, AGREE, team.id, "1", "3")
    assert team.as_(OWNER, count) == 1
    assert team.join(THIRD) == "invitation_invalid"
    fresh = hashlib.sha256(b"made since").digest()
    team.link(fresh)
    assert team.join(THIRD, fresh) == "team"

    # Down again with agreements: the functions of before, and every member is one.
    command.downgrade(cfg, "0040")
    try:
        assert [team.as_(s, count) for s in (OWNER, PLAYER)] == [1, 1]
        assert team.as_(OWNER, "SELECT rename_team(%s, 'Renamed')", team.id) in (None, "")
        paths = conn.execute(
            "SELECT DISTINCT proconfig FROM pg_proc p JOIN pg_namespace n "
            "ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.prosecdef"
        ).fetchall()
        assert paths == [(["search_path=pg_catalog, public, pg_temp"],)]
        grants = team.one(
            "SELECT has_function_privilege('untraded_api', "
            "'accept_team_invitation(bytea, text)', 'EXECUTE') AND NOT "
            "has_function_privilege('untraded_api', 'team_caller(uuid)', 'EXECUTE')"
        )
        assert grants is True
        assert team.as_(OWNER, "SELECT accept_team_invitation(%s, '3')", TOKEN) == (
            "invitation_invalid"
        )
    finally:
        command.upgrade(cfg, "head")
    # The demo's agreements come back; the owner's is asked again.
    assert [team.as_(OWNER, count), demo.as_(11, count)] == [0, 1]


FUNCTIONS = """
SELECT p.oid::regprocedure::text, p.prosrc, p.proconfig, p.prosecdef, p.provolatile,
       pg_get_function_result(p.oid),
       has_function_privilege('untraded_api', p.oid, 'EXECUTE'),
       has_function_privilege('public', p.oid, 'EXECUTE')
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
ORDER BY 1
"""


def test_the_downgrade_puts_every_function_back(conn: psycopg.Connection[Any]) -> None:
    """What the downgrade leaves is what the migrations up to 0040 write: bodies, search paths and
    grants. The teams' migrations are run again (from 0015) to compare."""
    cfg = config(TEST_URL.replace("postgresql://", "postgresql+psycopg://", 1))
    command.downgrade(cfg, "0040")
    try:
        left = conn.execute(FUNCTIONS).fetchall()
        command.downgrade(cfg, "0015")
        command.upgrade(cfg, "0040")
        written = conn.execute(FUNCTIONS).fetchall()
    finally:
        command.upgrade(cfg, "head")
    assert [row[0] for row in left] == [row[0] for row in written]
    for mine, theirs in zip(left, written, strict=True):
        assert mine == theirs, mine[0]
