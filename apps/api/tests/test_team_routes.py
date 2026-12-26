# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Teams, against PostgreSQL (UNTRADED_TEST_DATABASE_URL; skipped otherwise): the routes, and
the database's own guards under row-level security, as the API role (no BYPASSRLS)."""

from __future__ import annotations

import os
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import httpx
import psycopg
import pytest
from fastapi.testclient import TestClient
from helpers import AGREED, add_user
from psycopg.types.json import Jsonb
from test_app import STATE, steam_answer

from untraded_api import steam as steam_signin
from untraded_api.app import COOKIE, create_app
from untraded_api.deps import token_hash
from untraded_api.settings import Settings
from untraded_worker.erase import erase_player
from untraded_worker.store import LocalStore

URL = os.environ.get("UNTRADED_TEST_DATABASE_URL", "").replace(
    "postgresql+psycopg://", "postgresql://", 1
)
pytestmark = [
    pytest.mark.db,
    pytest.mark.skipif(not URL, reason="UNTRADED_TEST_DATABASE_URL is not set"),
]
ADMIN, OWNER, MEMBER, OTHER, NEWCOMER, LATECOMER = (76561198000000100 + n for n in range(6))


@pytest.fixture
def db() -> Iterator[psycopg.Connection[Any]]:
    with psycopg.connect(URL, autocommit=True) as conn:
        conn.execute(
            "TRUNCATE match, app_user, player, invitation, invitation_request, job, workspace, "
            "metric_definition CASCADE"
        )
        yield conn


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    settings = Settings(
        database_url=URL,
        public_url="http://testserver",
        web_url="http://web",
        cookie_secure=False,
        admins=frozenset({ADMIN}),
        consent_version="3",
        backups_dir=str(tmp_path),
        teams=True,
    )
    steam = httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(500)))
    with TestClient(create_app(settings, steam_client=steam)) as test_client:
        yield test_client


class People:
    """Signed-in users by Steam ID, and requests made as one of them."""

    def __init__(self, db: psycopg.Connection[Any], client: TestClient) -> None:
        self.db = db
        self.client = client
        self.tokens: dict[int, str] = {}

    def add(self, steam_id: int, *, consents: bool = True) -> None:
        self.tokens[steam_id] = add_user(self.db, steam_id)
        if consents:
            self.db.execute(
                "INSERT INTO consent (user_id, text_version, analysis, research_corpus, "
                "recorded_by) SELECT id, '3', true, false, 'test' FROM app_user "
                "WHERE steam_id = %s",
                (steam_id,),
            )

    def call(self, steam_id: int, method: str, url: str, **kwargs: Any) -> httpx.Response:
        self.client.cookies.clear()
        self.client.cookies.set(COOKIE, self.tokens[steam_id])
        response: httpx.Response = self.client.request(method, url, **kwargs)
        return response

    def user_id(self, steam_id: int) -> str:
        row = self.db.execute("SELECT id FROM app_user WHERE steam_id = %s", (steam_id,)).fetchone()
        assert row is not None
        return str(row[0])


@pytest.fixture
def people(db: psycopg.Connection[Any], client: TestClient) -> People:
    found = People(db, client)
    for steam_id in (ADMIN, OWNER, MEMBER, OTHER):
        found.add(steam_id)
    return found


def make_team(people: People) -> dict[str, Any]:
    created = people.call(
        ADMIN,
        "POST",
        "/admin/teams",
        json={"name": " Team  One ", "slug": "Team-One", "owner_steam_id": str(OWNER)},
    )
    assert created.status_code == 201, created.text
    # The owner an admin named agrees to the team's text first, as anyone.
    agreed = people.call(OWNER, "POST", "/teams/team-one/agreement", json=AGREED)
    assert agreed.status_code == 204, agreed.text
    return team_of(people, OWNER)


def team_of(people: People, steam_id: int) -> dict[str, Any]:
    found = people.call(steam_id, "GET", "/teams/team-one")
    assert found.status_code == 200, found.text
    body: dict[str, Any] = found.json()
    return body


def role(team: dict[str, Any], name: str) -> str:
    return str(next(r["id"] for r in team["roles"] if r["name"] == name))


def invite(people: People, team: dict[str, Any], role_name: str, uses: int = 1) -> str:
    invited = people.call(
        OWNER,
        "POST",
        "/teams/team-one/invitations",
        json={"role_id": role(team, role_name), "max_uses": uses},
    )
    assert invited.status_code == 201, invited.text
    return str(invited.json()["token"])


def join(people: People, steam_id: int, team: dict[str, Any], role_name: str) -> None:
    token = invite(people, team, role_name)
    accepted = people.call(steam_id, "POST", f"/team-invitations/{token}/accept", json=AGREED)
    assert accepted.status_code == 200, accepted.text


@contextmanager
def as_api(user_id: str | None) -> Iterator[psycopg.Connection[Any]]:
    """One transaction as the API role, seen as `user_id`; rolled back at the end."""
    with psycopg.connect(URL) as conn:
        conn.execute("SET LOCAL ROLE untraded_api")
        if user_id is not None:
            conn.execute("SELECT set_config('app.user_id', %s, true)", (user_id,))
        try:
            yield conn
        finally:
            conn.rollback()


def outcome(user_id: str, sql: str, params: tuple[Any, ...] = ()) -> str:
    """`ok`, `denied` (no privilege) or the database's refusal code, as the API role."""
    with as_api(user_id) as conn:
        try:
            conn.execute(sql, params)
        except psycopg.errors.InsufficientPrivilege:
            return "denied"
        except psycopg.Error as error:
            if error.sqlstate != "UT001":
                raise
            return str(error.diag.message_primary)
    return "ok"


# ===========================================================================================
# Creating a team
# ===========================================================================================


def test_the_admin_creates_a_team_with_its_owner_and_default_roles(people: People) -> None:
    team = make_team(people)
    assert (team["name"], team["slug"]) == ("Team One", "team-one")
    assert team["my_role"]["name"] == "owner"
    assert team["my_role"]["permissions"] == ["*"]
    assert {r["name"]: r["permissions"] for r in team["roles"]} == {
        "owner": ["*"],
        "coach": [
            "matches.read",
            "matches.upload",
            "review.comment",
            "review.manage",
            "roster.edit",
            "members.manage",
            "stratbook.edit",
            "discord.manage",
        ],
        "player": ["matches.read", "matches.upload", "review.comment"],
        "viewer": ["matches.read"],
    }
    assert [r["name"] for r in team["roles"]] == ["owner", "coach", "player", "viewer"]
    assert [m["steam_id"] for m in team["members"]] == [str(OWNER)]
    listed = people.call(ADMIN, "GET", "/admin/teams").json()
    assert [(t["slug"], t["members"]) for t in listed] == [("team-one", 1)]
    created_by = people.db.execute("SELECT created_by FROM workspace WHERE kind = 'team'")
    assert created_by.fetchall() == [(None,)]  # the admin can still be erased
    me = people.call(OWNER, "GET", "/me").json()
    assert [(w["kind"], w["slug"], w["role"]) for w in me["workspaces"]] == [
        ("personal", f"u-{OWNER}", "owner"),
        ("team", "team-one", "owner"),
    ]


@pytest.mark.parametrize(
    ("slug", "owner", "status", "code"),
    [
        ("u-76561198000000101", OWNER, 422, "slug_invalid"),
        ("ab", OWNER, 422, "slug_invalid"),
        ("bad slug", OWNER, 422, "slug_invalid"),
        ("team-one", OWNER, 409, "slug_taken"),
        ("TEAM-ONE", OWNER, 409, "slug_taken"),
        ("team-two", 76561198000000999, 422, "owner_unknown"),
    ],
)
def test_a_team_needs_a_free_valid_slug_and_a_registered_owner(
    people: People, slug: str, owner: int, status: int, code: str
) -> None:
    make_team(people)
    refused = people.call(
        ADMIN,
        "POST",
        "/admin/teams",
        json={"name": "T", "slug": slug, "owner_steam_id": str(owner)},
    )
    assert (refused.status_code, refused.json()["detail"]) == (status, code)


def test_only_an_admin_creates_or_lists_teams(people: People) -> None:
    assert people.call(OWNER, "GET", "/admin/teams").status_code == 403
    body = {"name": "T", "slug": "mine", "owner_steam_id": str(OWNER)}
    assert people.call(OWNER, "POST", "/admin/teams", json=body).status_code == 403
    assert outcome(people.user_id(OWNER), "SELECT create_team('T', 'mine', %s)", (OWNER,)) == (
        "denied"
    )


def test_a_non_member_does_not_see_the_team(people: People) -> None:
    make_team(people)
    found = people.call(OTHER, "GET", "/teams/team-one")
    assert (found.status_code, found.json()["detail"]) == (404, "team_not_found")
    with as_api(people.user_id(OTHER)) as conn:
        assert conn.execute("SELECT count(*) FROM workspace WHERE kind = 'team'").fetchone() == (0,)


# ===========================================================================================
# Invitation links
# ===========================================================================================


def test_a_member_joins_by_link_after_confirming(people: People) -> None:
    team = make_team(people)
    token = invite(people, team, "viewer", uses=2)
    assert people.db.execute("SELECT count(*) FROM membership").fetchone() == (5,)  # 4 + owner
    preview = people.client.get(f"/team-invitations/{token}")  # signed out: nothing is joined
    assert preview.status_code == 200
    assert {k: preview.json()[k] for k in ("team_name", "role")} == {
        "team_name": "Team One",
        "role": "viewer",
    }
    assert people.db.execute("SELECT count(*) FROM membership").fetchone() == (5,)
    stored = people.db.execute("SELECT token_hash, uses FROM team_invitation").fetchone()
    assert stored == (token_hash(token), 0)  # only the hash is kept

    joined = people.call(MEMBER, "POST", f"/team-invitations/{token}/accept", json=AGREED)
    assert joined.json() == {"slug": "team-one"}
    again = people.call(MEMBER, "POST", f"/team-invitations/{token}/accept", json=AGREED)
    assert (again.status_code, again.json()["detail"]) == (409, "already_member")
    me = people.call(MEMBER, "GET", "/me").json()
    assert [(w["slug"], w["role"], w["permissions"]) for w in me["workspaces"]][1] == (
        "team-one",
        "viewer",
        ["matches.read"],
    )
    listed = people.call(OWNER, "GET", "/teams/team-one/invitations").json()
    assert [(i["uses"], i["max_uses"], i.get("token")) for i in listed] == [(1, 2, None)]


def test_consent_comes_before_joining(people: People) -> None:
    team = make_team(people)
    people.add(NEWCOMER, consents=False)
    token = invite(people, team, "player")
    refused = people.call(NEWCOMER, "POST", f"/team-invitations/{token}/accept", json=AGREED)
    assert (refused.status_code, refused.json()["detail"]) == (403, "consent_required")
    assert people.client.get(f"/team-invitations/{token}").status_code == 200  # not used up
    people.db.execute(
        "INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by) "
        "SELECT id, '1', true, false, 'test' FROM app_user WHERE steam_id = %s",
        (NEWCOMER,),
    )
    refused = people.call(NEWCOMER, "POST", f"/team-invitations/{token}/accept", json=AGREED)
    assert refused.json()["detail"] == "consent_required"  # an older text
    agreed = people.call(
        NEWCOMER,
        "POST",
        "/me/consent",
        json={"text_version": "3", "analysis": True, "research_corpus": False},
    )
    assert agreed.status_code == 204
    assert (
        people.call(NEWCOMER, "POST", f"/team-invitations/{token}/accept", json=AGREED).status_code
        == 200
    )


def test_expired_used_up_and_revoked_links_are_refused(people: People) -> None:
    team = make_team(people)
    people.add(NEWCOMER)
    expired, used, revoked = (invite(people, team, "player") for _ in range(3))
    people.db.execute(
        "UPDATE team_invitation SET expires_at = now() - interval '1 second' WHERE token_hash = %s",
        (token_hash(expired),),
    )
    assert (
        people.call(MEMBER, "POST", f"/team-invitations/{used}/accept", json=AGREED).status_code
        == 200
    )
    listed = people.call(OWNER, "GET", "/teams/team-one/invitations").json()
    revoked_id = next(
        i["id"]
        for i in listed
        if people.db.execute(
            "SELECT token_hash = %s FROM team_invitation WHERE id = %s",
            (token_hash(revoked), i["id"]),
        ).fetchone()
        == (True,)
    )
    assert (
        people.call(OWNER, "DELETE", f"/teams/team-one/invitations/{revoked_id}").status_code == 204
    )
    for token in (expired, used, revoked, "x" * 43):
        preview = people.client.get(f"/team-invitations/{token}")
        assert (preview.status_code, preview.json()["detail"]) == (404, "invitation_invalid")
        accepted = people.call(NEWCOMER, "POST", f"/team-invitations/{token}/accept", json=AGREED)
        assert (accepted.status_code, accepted.json()["detail"]) == (404, "invitation_invalid")
    assert people.call(OWNER, "GET", "/teams/team-one/invitations").json() == []


def test_the_last_use_of_a_link_goes_to_one_person_only(people: People) -> None:
    team = make_team(people)
    people.add(NEWCOMER)
    token = invite(people, team, "player")
    first, second = people.user_id(MEMBER), people.user_id(NEWCOMER)
    results: dict[str, str] = {}

    def accept_second() -> None:
        results["second"] = outcome(
            second, "SELECT accept_team_invitation(%s, '3', '1')", (token_hash(token),)
        )

    with as_api(first) as conn:
        conn.execute("SELECT accept_team_invitation(%s, '3', '1')", (token_hash(token),))
        racer = threading.Thread(target=accept_second)
        racer.start()
        time.sleep(0.5)
        assert racer.is_alive()  # waits on the link's lock
        conn.commit()  # `as_api` rolls back what is left: nothing
    racer.join(timeout=10)
    assert results == {"second": "invitation_invalid"}
    assert people.db.execute("SELECT uses FROM team_invitation").fetchone() == (1,)


def test_a_link_lets_new_accounts_in_within_its_uses(people: People) -> None:
    team = make_team(people)
    token = invite(people, team, "player", uses=1)
    digest = token_hash(token)
    opened = people.db.execute(
        "SELECT open_auth_session(%s, %s, interval '1 day', %s, %s)",
        (NEWCOMER, token_hash("s1"), digest, "  New Comer  "),
    ).fetchone()
    assert opened is not None
    assert opened[0] is not None
    assert people.db.execute(
        "SELECT display_name FROM app_user WHERE steam_id = %s", (NEWCOMER,)
    ).fetchone() == ("New Comer",)
    assert people.db.execute("SELECT uses, signups FROM team_invitation").fetchone() == (0, 1)
    # Its one account is used: another new account is not let in, an existing one signs in.
    refused = people.db.execute(
        "SELECT open_auth_session(%s, %s, interval '1 day', %s, NULL)",
        (LATECOMER, token_hash("s2"), digest),
    ).fetchone()
    assert refused == (None,)
    again = people.db.execute(
        "SELECT open_auth_session(%s, %s, interval '1 day', %s, NULL)",
        (NEWCOMER, token_hash("s3"), digest),
    ).fetchone()
    assert again is not None
    assert again[0] == opened[0]
    assert people.db.execute("SELECT signups FROM team_invitation").fetchone() == (1,)


def test_sign_in_carries_the_link_in_the_sign_in_cookie(people: People) -> None:
    token = "a" * 43
    sent = people.client.get(f"/auth/steam?team_invite={token}", follow_redirects=False)
    assert sent.status_code == 303
    state = sent.cookies.get("untraded_signin")
    assert state is not None
    assert state.endswith(f".{token}")
    plain = people.client.get("/auth/steam?team_invite=bad.token", follow_redirects=False)
    assert "." not in (plain.cookies.get("untraded_signin") or "")


# ===========================================================================================
# Roles and members: no escalation, an owner always
# ===========================================================================================


def test_a_viewer_neither_promotes_themselves_nor_changes_someone_elses_sharing(
    people: People,
) -> None:
    team = make_team(people)
    join(people, MEMBER, team, "viewer")
    member = people.user_id(MEMBER)
    for owner_like in ("owner", "coach"):
        changed = people.call(
            MEMBER,
            "PATCH",
            f"/teams/team-one/members/{member}",
            json={"role_id": role(team, owner_like)},
        )
        assert (changed.status_code, changed.json()["detail"]) == (403, "forbidden")
    for method, url, body in (
        ("POST", "/teams/team-one/invitations", {"role_id": role(team, "viewer"), "max_uses": 1}),
        ("GET", "/teams/team-one/invitations", None),
        ("PUT", f"/teams/team-one/roster/{MEMBER}", {"role": "starter"}),
        ("PATCH", "/teams/team-one", {"name": "Mine"}),
        ("DELETE", "/teams/team-one", None),
        ("POST", "/teams/team-one/owner", {"user_id": member}),
        ("DELETE", f"/teams/team-one/members/{people.user_id(OWNER)}", None),
    ):
        refused = people.call(MEMBER, method, url, json=body)
        assert (refused.status_code, refused.json()["detail"]) == (403, "forbidden"), url

    # The database refuses the same, whatever a route would do.
    team_id, owner_role = team["id"], role(team, "owner")
    for sql in (
        "UPDATE membership SET role_id = %(r)s WHERE workspace_id = %(t)s",
        "INSERT INTO membership (workspace_id, user_id, role_id) VALUES (%(t)s, %(u)s, %(r)s)",
        "UPDATE workspace_role SET permissions = '{*}' WHERE workspace_id = %(t)s",
        "UPDATE workspace_player SET share_solo = true WHERE workspace_id = %(t)s",
        "INSERT INTO team_invitation (id, workspace_id, token_hash, role_id, max_uses, "
        "expires_at) VALUES (gen_random_uuid(), %(t)s, sha256('x'), %(r)s, 1, now())",
    ):
        with as_api(member) as conn, pytest.raises(psycopg.errors.InsufficientPrivilege):
            conn.execute(sql, {"t": team_id, "u": member, "r": owner_role})
    assert outcome(member, "SELECT set_member_role(%s, %s, %s)", (team_id, member, owner_role)) == (
        "forbidden"
    )

    # The owner shares nothing for the member: `share-solo` is the caller's own choice.
    people.call(OWNER, "PUT", "/teams/team-one/share-solo", json={"share": True})
    shares = dict(
        people.db.execute(
            "SELECT steam_id, share_solo FROM workspace_player WHERE workspace_id = %s",
            (team_id,),
        ).fetchall()
    )
    assert shares == {OWNER: True, MEMBER: False}
    assert (
        people.call(MEMBER, "PUT", "/teams/team-one/share-solo", json={"share": True}).status_code
        == 204
    )
    seen = {m["steam_id"]: m["share_solo"] for m in team_of(people, MEMBER)["members"]}
    assert seen == {str(OWNER): None, str(MEMBER): True}  # only their own


def test_a_coach_gives_no_role_stronger_than_theirs(people: People) -> None:
    team = make_team(people)
    join(people, MEMBER, team, "coach")
    join(people, OTHER, team, "player")
    owner, member, other = (people.user_id(s) for s in (OWNER, MEMBER, OTHER))

    def set_role(target: str, name: str) -> httpx.Response:
        return people.call(
            MEMBER, "PATCH", f"/teams/team-one/members/{target}", json={"role_id": role(team, name)}
        )

    assert (set_role(member, "owner").status_code, set_role(member, "owner").json()["detail"]) == (
        403,
        "role_too_high",
    )
    assert set_role(other, "owner").json()["detail"] == "role_too_high"
    assert set_role(owner, "viewer").json()["detail"] == "forbidden"  # the owner is stronger
    made = set_role(other, "coach")
    assert made.status_code == 200
    assert made.json()["role"]["name"] == "coach"
    invited = people.call(
        MEMBER,
        "POST",
        "/teams/team-one/invitations",
        json={"role_id": role(team, "owner"), "max_uses": 1},
    )
    assert (invited.status_code, invited.json()["detail"]) == (403, "role_too_high")
    for uses in (0, 21):
        bad = people.call(
            MEMBER,
            "POST",
            "/teams/team-one/invitations",
            json={"role_id": role(team, "player"), "max_uses": uses},
        )
        assert bad.status_code == 422
    removed = people.call(MEMBER, "DELETE", f"/teams/team-one/members/{owner}")
    assert (removed.status_code, removed.json()["detail"]) == (403, "forbidden")
    assert people.call(MEMBER, "DELETE", f"/teams/team-one/members/{other}").status_code == 204


def test_the_last_owner_stays_until_they_hand_over(people: People) -> None:
    team = make_team(people)
    join(people, MEMBER, team, "player")
    owner, member = people.user_id(OWNER), people.user_id(MEMBER)
    left = people.call(OWNER, "DELETE", f"/teams/team-one/members/{owner}")
    assert (left.status_code, left.json()["detail"]) == (409, "last_owner")
    demoted = people.call(
        OWNER, "PATCH", f"/teams/team-one/members/{owner}", json={"role_id": role(team, "coach")}
    )
    assert (demoted.status_code, demoted.json()["detail"]) == (409, "last_owner")
    stranger = people.call(
        OWNER, "POST", "/teams/team-one/owner", json={"user_id": people.user_id(OTHER)}
    )
    assert (stranger.status_code, stranger.json()["detail"]) == (409, "not_a_member")

    handed = people.call(OWNER, "POST", "/teams/team-one/owner", json={"user_id": member})
    assert handed.status_code == 200
    roles = {m["steam_id"]: m["role"]["name"] for m in handed.json()["members"]}
    assert roles == {str(OWNER): "player", str(MEMBER): "owner"}  # they swap roles
    assert people.call(OWNER, "DELETE", f"/teams/team-one/members/{owner}").status_code == 204
    assert people.call(OWNER, "GET", "/teams/team-one").status_code == 404


@pytest.mark.parametrize("path", ["settings", "admin"])
@pytest.mark.parametrize("state", ["member", "left"])
def test_an_erasure_revokes_the_links_of_the_players_team(
    people: People, tmp_path: Path, path: str, state: str
) -> None:
    team = make_team(people)
    join(people, MEMBER, team, "player")
    token = invite(people, team, "player", uses=5)
    if state == "left":
        left = people.call(MEMBER, "DELETE", f"/teams/team-one/members/{people.user_id(MEMBER)}")
        assert left.status_code == 204
    assert people.client.get(f"/team-invitations/{token}").status_code == 200
    asked = (
        people.call(MEMBER, "POST", "/me/erase", json={"confirm": True})
        if path == "settings"
        else people.call(ADMIN, "DELETE", f"/admin/players/{MEMBER}")
    )
    assert asked.status_code == 202, asked.text
    erase_player(people.db, LocalStore(tmp_path), MEMBER)
    assert people.client.get(f"/team-invitations/{token}").status_code == 404
    assert people.call(OWNER, "GET", "/teams/team-one/invitations").json() == []


def test_an_owner_is_not_erased_before_handing_over(people: People) -> None:
    make_team(people)
    erased = people.call(OWNER, "POST", "/me/erase", json={"confirm": True})
    assert (erased.status_code, erased.json()["detail"]) == (409, "owner_must_hand_over")
    by_admin = people.call(ADMIN, "DELETE", f"/admin/players/{OWNER}")
    assert (by_admin.status_code, by_admin.json()["detail"]) == (409, "owner_must_hand_over")
    # Nothing closed: still signed in, still followed, no erasure queued.
    assert people.call(OWNER, "GET", "/me").status_code == 200
    assert people.db.execute(
        "SELECT deleted_at FROM app_user WHERE steam_id = %s", (OWNER,)
    ).fetchone() == (None,)
    assert people.db.execute("SELECT count(*) FROM job WHERE kind = 'erase_player'").fetchone() == (
        0,
    )
    # Another member is erased as before.
    assert people.call(MEMBER, "POST", "/me/erase", json={"confirm": True}).status_code == 202


def test_deleting_a_team_keeps_its_members_accounts(people: People) -> None:
    team = make_team(people)
    join(people, MEMBER, team, "coach")
    refused = people.call(MEMBER, "DELETE", "/teams/team-one")
    assert (refused.status_code, refused.json()["detail"]) == (403, "forbidden")
    assert people.call(OWNER, "DELETE", "/teams/team-one").status_code == 202
    assert people.db.execute("SELECT count(*) FROM workspace WHERE kind = 'team'").fetchone() == (
        0,
    )
    assert people.call(MEMBER, "GET", "/me").json()["workspaces"][0]["kind"] == "personal"


# ===========================================================================================
# Roster
# ===========================================================================================


def test_the_roster_holds_members_only_and_queues_the_access(people: People) -> None:
    team = make_team(people)
    join(people, MEMBER, team, "player")
    outsider = people.call(
        OWNER, "PUT", f"/teams/team-one/roster/{OTHER}", json={"role": "starter"}
    )
    assert (outsider.status_code, outsider.json()["detail"]) == (409, "not_a_member")
    people.db.execute("DELETE FROM job")  # those of the two who agreed
    put = people.call(OWNER, "PUT", f"/teams/team-one/roster/{MEMBER}", json={"role": "starter"})
    assert put.status_code == 200
    assert put.json()["roster"] == "starter"
    jobs = people.db.execute("SELECT kind, payload->>'steam_id' FROM job").fetchall()
    assert jobs == [("refresh_team_access", str(MEMBER))]
    standin = people.call(
        OWNER, "PUT", f"/teams/team-one/roster/{MEMBER}", json={"role": "standin"}
    )
    assert standin.json()["roster"] == "standin"
    put_owner = people.call(
        OWNER, "PUT", f"/teams/team-one/roster/{OWNER}", json={"role": "starter"}
    )
    assert put_owner.status_code == 200
    members = team_of(people, OWNER)["members"]
    assert [(m["steam_id"], m["roster"]) for m in members] == [
        (str(OWNER), "starter"),
        (str(MEMBER), "standin"),
    ]
    assert people.call(OWNER, "DELETE", f"/teams/team-one/roster/{MEMBER}").status_code == 204
    rows = people.db.execute(
        "SELECT valid_to IS NOT NULL FROM roster_member WHERE steam_id = %s", (MEMBER,)
    ).fetchall()
    assert rows == [(True,)]  # an end date, the history stays
    back = people.call(OWNER, "PUT", f"/teams/team-one/roster/{MEMBER}", json={"role": "starter"})
    assert back.json()["roster"] == "starter"  # the same day: the same row opens again
    # Leaving the team ends the roster row and the sharing.
    people.call(MEMBER, "PUT", "/teams/team-one/share-solo", json={"share": True})
    assert (
        people.call(
            MEMBER, "DELETE", f"/teams/team-one/members/{people.user_id(MEMBER)}"
        ).status_code
        == 204
    )
    assert people.db.execute(
        "SELECT count(*) FROM roster_member WHERE steam_id = %s AND valid_to IS NULL", (MEMBER,)
    ).fetchone() == (0,)
    assert people.db.execute(
        "SELECT count(*) FROM workspace_player WHERE steam_id = %s", (MEMBER,)
    ).fetchone() == (0,)


# ===========================================================================================
# What a team does not read, and what stays personal
# ===========================================================================================


def test_a_teammate_reads_neither_sessions_nor_advice_nor_aggregates_of_a_followed_player(
    people: People,
) -> None:
    team = make_team(people)
    join(people, MEMBER, team, "viewer")
    people.call(OWNER, "PUT", f"/teams/team-one/roster/{OWNER}", json={"role": "starter"})
    people.call(OWNER, "PUT", "/teams/team-one/share-solo", json={"share": True})
    db = people.db
    db.execute(
        "INSERT INTO metric_definition (metric_id, version, name, unit, kind, params, doc) "
        "VALUES ('base.kills', '1.0.0', 'Kills', 'count', 'value', '{}', '')"
    )
    db.execute(
        "INSERT INTO play_session (steam_id, started_at, ended_at, matches, rounds, "
        "reference_from, reference_to, reference_matches, reference_rounds, enough, params) "
        "VALUES (%s, now(), now(), 1, 5, current_date, current_date, 0, 0, false, %s)",
        (OWNER, Jsonb({})),
    )
    db.execute(
        "INSERT INTO metric_aggregate (steam_id, selection_hash, selection, metric_id, version, "
        "params_hash, value, matches, rounds) "
        "VALUES (%s, 'h', '{}', 'base.kills', '1.0.0', 'default', 1, 1, 5)",
        (OWNER,),
    )
    db.execute(
        "INSERT INTO advice (steam_id, workspace_id, session_from, session_to, rule_id, "
        "rule_version, priority, message_key, evidence) "
        "SELECT %s, id, now(), now(), 'r', '1', 1, 'k', '{}' FROM workspace WHERE slug = %s",
        (OWNER, f"u-{OWNER}"),
    )
    counts = (
        "SELECT (SELECT count(*) FROM play_session), (SELECT count(*) FROM metric_aggregate), "
        "(SELECT count(*) FROM advice), (SELECT count(*) FROM player WHERE steam_id = %s)"
    )
    with as_api(people.user_id(MEMBER)) as conn:
        assert conn.execute(counts, (OWNER,)).fetchone() == (0, 0, 0, 1)  # followed, not coached
    with as_api(people.user_id(OWNER)) as conn:
        assert conn.execute(counts, (OWNER,)).fetchone() == (1, 1, 1, 1)
    sessions = people.call(MEMBER, "GET", "/sessions").json()
    assert sessions["items"] == []


def test_a_team_members_own_list_is_unchanged(people: People) -> None:
    team = make_team(people)
    join(people, MEMBER, team, "viewer")
    db = people.db
    row = db.execute(
        "INSERT INTO match (mode, status, played_at) VALUES ('premier', 'ready', now()) "
        "RETURNING id"
    ).fetchone()
    assert row is not None
    match_id = row[0]
    db.execute(
        "INSERT INTO player (steam_id, last_name) VALUES (%s, 'o') ON CONFLICT DO NOTHING", (OWNER,)
    )
    db.execute(
        "INSERT INTO match_player (match_id, steam_id, team, name, rounds_on_team) "
        "VALUES (%s, %s, 'A', 'o', 5)",
        (match_id, OWNER),
    )
    db.execute(
        "INSERT INTO workspace_match (workspace_id, match_id, reason) "
        "SELECT id, %s, 'own'::access_reason FROM workspace WHERE slug = %s "
        "UNION ALL SELECT %s, %s, 'roster'::access_reason",
        (match_id, f"u-{OWNER}", team["id"], match_id),
    )
    # The viewer opens the team's match in the team's space only: neither in their own list nor
    # on their own match page.
    assert people.call(MEMBER, "GET", f"/teams/team-one/matches/{match_id}").status_code == 200
    assert people.call(MEMBER, "GET", f"/matches/{match_id}").status_code == 404
    assert people.call(OWNER, "GET", f"/matches/{match_id}").status_code == 200
    assert people.call(MEMBER, "GET", "/matches").json()["items"] == []
    mine = people.call(OWNER, "GET", "/matches").json()["items"]
    assert [m["id"] for m in mine] == [str(match_id)]


def test_withdrawing_the_consent_leaves_every_team(people: People) -> None:
    team = make_team(people)
    join(people, MEMBER, team, "player")
    people.call(OWNER, "PUT", f"/teams/team-one/roster/{MEMBER}", json={"role": "starter"})
    people.call(MEMBER, "PUT", "/teams/team-one/share-solo", json={"share": True})
    people.db.execute("TRUNCATE job")
    withdraw = {"text_version": "3", "analysis": False, "research_corpus": False}

    refused = people.call(OWNER, "POST", "/me/consent", json=withdraw)
    assert (refused.status_code, refused.json()["detail"]) == (409, "owner_must_hand_over")
    assert people.db.execute(
        "SELECT analysis FROM consent_current c JOIN app_user u ON u.id = c.user_id "
        "WHERE u.steam_id = %s",
        (OWNER,),
    ).fetchone() == (True,)  # nothing recorded

    assert people.call(MEMBER, "POST", "/me/consent", json=withdraw).status_code == 204
    assert [m["steam_id"] for m in team_of(people, OWNER)["members"]] == [str(OWNER)]
    assert people.db.execute(
        "SELECT count(*) FROM roster_member WHERE steam_id = %s", (MEMBER,)
    ).fetchone() == (0,)  # its history included
    assert people.db.execute(
        "SELECT count(*) FROM workspace_player WHERE steam_id = %s", (MEMBER,)
    ).fetchone() == (0,)
    assert people.db.execute("SELECT kind, payload->>'steam_id' FROM job").fetchall() == [
        ("refresh_team_access", str(MEMBER))
    ]


def test_removing_a_member_revokes_the_teams_links(people: People) -> None:
    team = make_team(people)
    join(people, MEMBER, team, "player")
    token = invite(people, team, "player")
    assert people.client.get(f"/team-invitations/{token}").status_code == 200
    removed = people.call(OWNER, "DELETE", f"/teams/team-one/members/{people.user_id(MEMBER)}")
    assert removed.status_code == 204
    assert people.call(OWNER, "GET", "/teams/team-one/invitations").json() == []
    assert people.client.get(f"/team-invitations/{token}").status_code == 404


def test_a_removed_coachs_links_stop_working(people: People) -> None:
    team = make_team(people)
    join(people, MEMBER, team, "coach")
    made = people.call(
        MEMBER,
        "POST",
        "/teams/team-one/invitations",
        json={"role_id": role(team, "coach"), "max_uses": 5},
    )
    assert made.status_code == 201
    assert made.headers["cache-control"] == "no-store"
    token = made.json()["token"]
    assert people.client.get(f"/team-invitations/{token}").status_code == 200
    removed = people.call(OWNER, "DELETE", f"/teams/team-one/members/{people.user_id(MEMBER)}")
    assert removed.status_code == 204
    assert people.client.get(f"/team-invitations/{token}").status_code == 404
    again = people.call(MEMBER, "POST", f"/team-invitations/{token}/accept", json=AGREED)
    assert (again.status_code, again.json()["detail"]) == (404, "invitation_invalid")


def test_a_teams_links_open_twenty_accounts_at_most(people: People) -> None:
    team = make_team(people)
    tokens = [invite(people, team, "player", uses=20), invite(people, team, "player", uses=20)]
    opened = 0
    for n in range(25):
        row = people.db.execute(
            "SELECT open_auth_session(%s, %s, interval '1 day', %s, NULL)",
            (76561198000100000 + n, token_hash(f"s{n}"), token_hash(tokens[n % 2])),
        ).fetchone()
        opened += row is not None and row[0] is not None
    assert opened == 20


# ===========================================================================================
# Team mode closed (`UNTRADED_TEAMS=off`, the default)
# ===========================================================================================


def steam_says_yes(_: httpx.Request) -> httpx.Response:
    return httpx.Response(200, text="is_valid:true\n")


@pytest.fixture
def closed(people: People, tmp_path: Path) -> Iterator[People]:
    """The same people, signed in alike, on an instance whose team mode is off (the default),
    and whose Steam accepts every sign-in."""
    settings = Settings(
        database_url=URL,
        public_url="http://testserver",
        web_url="http://web",
        cookie_secure=False,
        admins=frozenset({ADMIN}),
        consent_version="3",
        backups_dir=str(tmp_path),
    )
    assert settings.teams is False
    steam = httpx.Client(transport=httpx.MockTransport(steam_says_yes))
    with TestClient(create_app(settings, steam_client=steam)) as test_client:
        found = People(people.db, test_client)
        found.tokens = people.tokens
        yield found


def test_team_mode_is_off_by_default_and_refuses_creating_and_joining(
    people: People, closed: People
) -> None:
    # A team made while team mode was on, and a link of it.
    team = make_team(people)
    join(people, MEMBER, team, "player")
    token = invite(people, team, "viewer")

    assert closed.call(OWNER, "GET", "/me").json()["teams_open"] is False
    assert people.call(OWNER, "GET", "/me").json()["teams_open"] is True
    body = {"name": "Two", "slug": "team-two", "owner_steam_id": str(OWNER)}
    created = closed.call(ADMIN, "POST", "/admin/teams", json=body)
    assert (created.status_code, created.json()["detail"]) == (403, "teams_closed")
    assert closed.db.execute("SELECT count(*) FROM workspace WHERE kind = 'team'").fetchone() == (
        1,
    )
    # Nobody joins, by an existing link or a new one, and the link's page says why.
    preview = closed.client.get(f"/team-invitations/{token}")
    assert (preview.status_code, preview.json()["detail"]) == (403, "teams_closed")
    unknown = closed.client.get(f"/team-invitations/{'b' * 43}")
    assert (unknown.status_code, unknown.json()["detail"]) == (403, "teams_closed")
    accepted = closed.call(OTHER, "POST", f"/team-invitations/{token}/accept", json=AGREED)
    assert (accepted.status_code, accepted.json()["detail"]) == (403, "teams_closed")
    made = closed.call(
        OWNER,
        "POST",
        "/teams/team-one/invitations",
        json={"role_id": role(team, "viewer"), "max_uses": 1},
    )
    assert (made.status_code, made.json()["detail"]) == (403, "teams_closed")
    assert closed.db.execute(
        "SELECT count(*) FROM membership m JOIN workspace w "
        "ON w.id = m.workspace_id WHERE w.kind = 'team'"
    ).fetchone() == (2,)

    # The team stays readable, and its members keep managing it.
    assert closed.call(MEMBER, "GET", "/teams/team-one").status_code == 200
    assert closed.call(MEMBER, "GET", "/teams/team-one/matches").status_code == 200
    assert closed.call(OWNER, "GET", "/teams/team-one/invitations").status_code == 200
    renamed = closed.call(OWNER, "PATCH", "/teams/team-one", json={"name": "Team Uno"})
    assert (renamed.status_code, renamed.json()["name"]) == (200, "Team Uno")
    assert [t["slug"] for t in closed.call(ADMIN, "GET", "/admin/teams").json()] == ["team-one"]


def test_a_team_link_comes_before_the_faceit_steps(
    people: People, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(steam_signin, "verify", lambda *_: NEWCOMER)
    team = make_team(people)
    token = invite(people, team, "player")
    people.client.cookies.clear()
    people.client.cookies.set("untraded_signin", f"{STATE}.{token}")
    people.client.cookies.set("untraded_go", "faceit")
    back = people.client.get(
        "/auth/steam/callback", params=steam_answer(NEWCOMER), follow_redirects=False
    )
    assert back.status_code == 303
    assert back.headers["location"] == f"http://web/join/{token}"


def test_with_team_mode_off_a_link_lets_nobody_sign_in(people: People, closed: People) -> None:
    team = make_team(people)
    token = invite(people, team, "player")
    # The sign-in does not carry the link.
    sent = closed.client.get(f"/auth/steam?team_invite={token}", follow_redirects=False)
    assert sent.status_code == 303
    assert "." not in (sent.cookies.get("untraded_signin") or "")
    # A sign-in started with the link before team mode closed: back from Steam, the link is
    # ignored, and the newcomer, invited by nothing else, is not let in.
    closed.client.cookies.clear()
    closed.client.cookies.set("untraded_signin", f"{STATE}.{token}")
    back = closed.client.get(
        "/auth/steam/callback", params=steam_answer(NEWCOMER), follow_redirects=False
    )
    assert back.status_code == 303
    assert back.headers["location"] == "http://web/?signin=not_invited"
    assert closed.db.execute(
        "SELECT count(*) FROM app_user WHERE steam_id = %s", (NEWCOMER,)
    ).fetchone() == (0,)
    assert closed.db.execute("SELECT signups FROM team_invitation").fetchone() == (0,)


# ===========================================================================================
# The admin deletes a team; an owner renames it and steps down
# ===========================================================================================


def test_the_admin_deletes_a_team_whatever_team_mode(people: People, closed: People) -> None:
    team = make_team(people)
    join(people, MEMBER, team, "coach")
    listed = closed.call(ADMIN, "GET", "/admin/teams").json()
    assert [(t["slug"], t["members"], t["sent_matches"], t["demo"]) for t in listed] == [
        ("team-one", 2, 0, False)
    ]
    assert closed.call(OWNER, "DELETE", "/admin/teams/team-one").status_code == 403
    missing = closed.call(ADMIN, "DELETE", "/admin/teams/nope")
    assert (missing.status_code, missing.json()["detail"]) == (404, "team_not_found")
    assert closed.call(ADMIN, "DELETE", "/admin/teams/team-one").status_code == 202
    assert closed.db.execute("SELECT count(*) FROM workspace WHERE kind = 'team'").fetchone() == (
        0,
    )
    # The members' accounts stay; the team is gone for them.
    assert closed.call(MEMBER, "GET", "/teams/team-one").status_code == 404
    assert [w["kind"] for w in closed.call(MEMBER, "GET", "/me").json()["workspaces"]] == [
        "personal"
    ]
    # Only through the API's admin check: the API role, as which every user's request runs,
    # cannot call it.
    assert outcome(people.user_id(OWNER), "SELECT admin_delete_team(gen_random_uuid())") == (
        "denied"
    )
    assert outcome(people.user_id(OWNER), "SELECT drop_team(gen_random_uuid())") == "denied"


def test_an_owner_renames_and_steps_down_once_another_owner_remains(people: People) -> None:
    team = make_team(people)
    join(people, MEMBER, team, "coach")
    owner, member = people.user_id(OWNER), people.user_id(MEMBER)
    refused = people.call(MEMBER, "PATCH", "/teams/team-one", json={"name": "Mine"})
    assert (refused.status_code, refused.json()["detail"]) == (403, "forbidden")
    renamed = people.call(OWNER, "PATCH", "/teams/team-one", json={"name": "  Team   Uno "})
    assert (renamed.status_code, renamed.json()["name"]) == (200, "Team Uno")
    # A second owner (as configurable roles will allow; the default roles hand over instead).
    people.db.execute(
        "UPDATE membership SET role_id = %s WHERE user_id = %s AND workspace_id = %s",
        (role(team, "owner"), member, team["id"]),
    )
    stepped = people.call(
        OWNER, "PATCH", f"/teams/team-one/members/{owner}", json={"role_id": role(team, "coach")}
    )
    assert stepped.status_code == 200, stepped.text
    assert stepped.json()["role"]["name"] == "coach"
    # The other owner is now the last: they cannot step down, and the coach cannot touch them.
    last = people.call(
        MEMBER, "PATCH", f"/teams/team-one/members/{member}", json={"role_id": role(team, "coach")}
    )
    assert (last.status_code, last.json()["detail"]) == (409, "last_owner")
    back = people.call(
        OWNER, "PATCH", f"/teams/team-one/members/{member}", json={"role_id": role(team, "coach")}
    )
    assert back.status_code == 403


# ===========================================================================================
# A team's own roles (migration 0028)
# ===========================================================================================

WRITES = ("matches.upload", "review.comment", "review.manage", "stratbook.edit")
"""The permissions that take `matches.read`."""


def refusal(response: httpx.Response) -> tuple[int, Any]:
    return response.status_code, response.json()["detail"]


def add_role(people: People, steam_id: int, name: str, permissions: list[str]) -> httpx.Response:
    return people.call(
        steam_id, "POST", "/teams/team-one/roles", json={"name": name, "permissions": permissions}
    )


def change_role(people: People, steam_id: int, role_id: str, **changes: Any) -> httpx.Response:
    return people.call(steam_id, "PATCH", f"/teams/team-one/roles/{role_id}", json=changes)


def drop_role(people: People, steam_id: int, role_id: str) -> httpx.Response:
    return people.call(steam_id, "DELETE", f"/teams/team-one/roles/{role_id}")


def permissions_of(team: dict[str, Any]) -> dict[str, list[str]]:
    return {r["name"]: r["permissions"] for r in team["roles"]}


def test_the_owner_creates_changes_and_deletes_a_role(people: People) -> None:
    team = make_team(people)
    made = add_role(people, OWNER, "  Analyst   One ", ["review.manage", "matches.read"])
    assert made.status_code == 201, made.text
    # The answer is the team; the name is cleaned, the permissions in the list's order.
    assert permissions_of(made.json())["Analyst One"] == ["matches.read", "review.manage"]
    analyst = role(made.json(), "Analyst One")
    join(people, MEMBER, made.json(), "Analyst One")
    assert team_of(people, MEMBER)["my_role"]["permissions"] == ["matches.read", "review.manage"]

    # A change applies to its members at once: nothing is recomputed.
    changed = change_role(
        people, OWNER, analyst, name="analyst", permissions=["matches.read", "roster.edit"]
    )
    assert changed.status_code == 200, changed.text
    assert permissions_of(changed.json())["analyst"] == ["matches.read", "roster.edit"]
    mine = team_of(people, MEMBER)["my_role"]
    assert (mine["id"], mine["name"], mine["permissions"]) == (
        analyst,
        "analyst",
        ["matches.read", "roster.edit"],
    )
    put = people.call(MEMBER, "PUT", f"/teams/team-one/roster/{MEMBER}", json={"role": "starter"})
    assert put.status_code == 200, put.text
    # Each field alone, and a role may have no permission at all.
    assert (
        permissions_of(change_role(people, OWNER, analyst, permissions=[]).json())["analyst"] == []
    )
    renamed = change_role(people, OWNER, analyst, name="Scout")
    assert permissions_of(renamed.json())["Scout"] == []
    assert change_role(people, OWNER, analyst).status_code == 422  # nothing to change
    put = people.call(MEMBER, "PUT", f"/teams/team-one/roster/{MEMBER}", json={"role": "standin"})
    assert refusal(put) == (403, "forbidden")

    # A role a member holds stays; so does one a link that still works carries.
    assert refusal(drop_role(people, OWNER, analyst)) == (409, "role_in_use")
    moved = people.call(
        OWNER,
        "PATCH",
        f"/teams/team-one/members/{people.user_id(MEMBER)}",
        json={"role_id": role(team, "viewer")},
    )
    assert moved.status_code == 200, moved.text
    invite(people, team_of(people, OWNER), "Scout")
    assert refusal(drop_role(people, OWNER, analyst)) == (409, "role_in_use")
    link = people.call(OWNER, "GET", "/teams/team-one/invitations").json()[0]["id"]
    assert people.call(OWNER, "DELETE", f"/teams/team-one/invitations/{link}").status_code == 204
    assert drop_role(people, OWNER, analyst).status_code == 204
    assert "Scout" not in permissions_of(team_of(people, OWNER))
    # Its links (the one MEMBER joined with, the revoked one) stay without a role: they work no
    # more, and what they opened still counts against the team's 20 accounts.
    left = people.db.execute(
        "SELECT count(*), count(role_id), count(revoked_at) FROM team_invitation"
    )
    assert left.fetchone() == (2, 0, 2)
    assert people.call(OWNER, "GET", "/teams/team-one/invitations").json() == []
    assert refusal(drop_role(people, OWNER, analyst)) == (404, "role_not_found")
    assert refusal(change_role(people, OWNER, analyst, name="x")) == (404, "role_not_found")


def test_a_coach_without_roles_manage_shapes_no_role(people: People) -> None:
    team = make_team(people)
    join(people, MEMBER, team, "coach")
    viewer = role(team, "viewer")
    assert "roles.manage" not in team_of(people, MEMBER)["my_role"]["permissions"]
    assert refusal(add_role(people, MEMBER, "scout", ["matches.read"])) == (403, "forbidden")
    assert refusal(change_role(people, MEMBER, viewer, name="guest")) == (403, "forbidden")
    assert refusal(change_role(people, MEMBER, viewer, permissions=[])) == (403, "forbidden")
    assert refusal(drop_role(people, MEMBER, viewer)) == (403, "forbidden")
    # A member of no team learns nothing, not even that the role exists.
    assert refusal(add_role(people, OTHER, "scout", [])) == (404, "team_not_found")
    assert refusal(drop_role(people, OTHER, viewer)) == (404, "team_not_found")

    # The database refuses the same, whatever a route would do.
    member, team_id = people.user_id(MEMBER), team["id"]
    for sql, params in (
        ("SELECT create_team_role(%s, 'scout', '{matches.read}')", (team_id,)),
        ("SELECT update_team_role(%s, %s, 'guest', NULL)", (team_id, viewer)),
        ("SELECT update_team_role(%s, %s, NULL, '{matches.read,roles.manage}')", (team_id, viewer)),
        ("SELECT delete_team_role(%s, %s)", (team_id, viewer)),
    ):
        assert outcome(member, sql, params) == "forbidden", sql
    for sql in (
        "INSERT INTO workspace_role (workspace_id, name, permissions) "
        "VALUES (%(t)s, 'scout', '{roles.manage}')",
        "UPDATE workspace_role SET permissions = permissions || '{roles.manage}'::text[] "
        "WHERE workspace_id = %(t)s",
        "DELETE FROM workspace_role WHERE workspace_id = %(t)s",
        # The helpers are the functions' own.
        "SELECT team_role_permissions('{matches.read}')",
        "SELECT team_role_name(%(t)s, 'scout', NULL)",
        "SELECT team_role_within_reach(%(t)s, gen_random_uuid(), gen_random_uuid())",
    ):
        with as_api(member) as conn, pytest.raises(psycopg.errors.InsufficientPrivilege):
            conn.execute(sql, {"t": team_id})
    assert permissions_of(team_of(people, OWNER)) == permissions_of(team)


def test_whoever_manages_roles_stays_within_their_own(people: People) -> None:
    team = make_team(people)
    made = add_role(people, OWNER, "manager", ["matches.read", "roster.edit", "roles.manage"])
    assert made.status_code == 201, made.text
    team = made.json()
    manager, owner_role, coach, viewer = (
        role(team, name) for name in ("manager", "owner", "coach", "viewer")
    )
    join(people, MEMBER, team, "manager")

    # Not their own role: no permission more, no other name, no deletion.
    for changes in (
        {"permissions": ["matches.read", "roster.edit", "roles.manage", "members.manage"]},
        {"permissions": ["matches.read"]},
        {"name": "boss"},
    ):
        assert refusal(change_role(people, MEMBER, manager, **changes)) == (403, "role_too_high")
    assert refusal(drop_role(people, MEMBER, manager)) == (403, "role_too_high")
    # No permission they do not have, in a new role or in one within their reach.
    assert refusal(add_role(people, MEMBER, "recruiter", ["members.manage"])) == (
        403,
        "role_too_high",
    )
    more = change_role(people, MEMBER, viewer, permissions=["matches.read", "settings.edit"])
    assert refusal(more) == (403, "role_too_high")
    # No role stronger than theirs, even to weaken or rename it.
    assert refusal(change_role(people, MEMBER, coach, permissions=["matches.read"])) == (
        403,
        "role_too_high",
    )
    assert refusal(change_role(people, MEMBER, coach, name="trainer")) == (403, "role_too_high")
    assert refusal(drop_role(people, MEMBER, coach)) == (403, "role_too_high")
    # The owner's role is nobody's to change, the owner's included, and no role gets `*` or the
    # deletion of the team.
    for who in (MEMBER, OWNER):
        assert refusal(change_role(people, who, owner_role, name="boss")) == (403, "role_too_high")
        assert refusal(change_role(people, who, owner_role, permissions=["matches.read"])) == (
            403,
            "role_too_high",
        )
        assert refusal(drop_role(people, who, owner_role)) == (403, "role_too_high")
        for permission in ("*", "team.delete"):
            assert refusal(add_role(people, who, "boss", [permission])) == (
                422,
                "unknown_permission",
            )
            assert refusal(change_role(people, who, viewer, permissions=[permission])) == (
                422,
                "unknown_permission",
            )
    # The database says the same without the route.
    member = people.user_id(MEMBER)
    for sql, params in (
        ("SELECT update_team_role(%s, %s, NULL, '{matches.read,members.manage}')", (manager,)),
        ("SELECT update_team_role(%s, %s, 'boss', NULL)", (manager,)),
        ("SELECT delete_team_role(%s, %s)", (manager,)),
        ("SELECT update_team_role(%s, %s, NULL, '{matches.read,settings.edit}')", (viewer,)),
        ("SELECT update_team_role(%s, %s, NULL, '{}')", (coach,)),
        ("SELECT delete_team_role(%s, %s)", (owner_role,)),
        ("SELECT create_team_role(%s, 'recruiter', '{members.manage}')", ()),
    ):
        assert outcome(member, sql, (team["id"], *params)) == "role_too_high", sql
    assert outcome(member, "SELECT create_team_role(%s, 'boss', '{*}')", (team["id"],)) == (
        "unknown_permission"
    )
    assert permissions_of(team_of(people, OWNER)) == permissions_of(team)

    # Within their own: a new role, a weaker role changed, `roles.manage` passed on.
    scout = add_role(people, MEMBER, "scout", ["roster.edit", "matches.read"])
    assert scout.status_code == 201, scout.text
    changed = change_role(people, MEMBER, viewer, permissions=["matches.read", "roster.edit"])
    assert changed.status_code == 200, changed.text
    deputy = add_role(people, MEMBER, "deputy", ["roles.manage"])
    assert deputy.status_code == 201, deputy.text
    assert drop_role(people, MEMBER, role(deputy.json(), "scout")).status_code == 204
    # Another role with their very permissions is within reach; theirs still is not.
    twin = add_role(people, MEMBER, "twin", ["matches.read", "roster.edit", "roles.manage"])
    assert twin.status_code == 201, twin.text
    assert change_role(people, MEMBER, role(twin.json(), "twin"), name="double").status_code == 200
    assert refusal(change_role(people, MEMBER, manager, name="boss")) == (403, "role_too_high")


def test_writing_takes_reading_in_the_function_and_in_the_table(people: People) -> None:
    team = make_team(people)
    viewer, player = role(team, "viewer"), role(team, "player")
    owner = people.user_id(OWNER)
    for permission in WRITES:
        assert refusal(add_role(people, OWNER, "writer", [permission])) == (
            422,
            "needs_matches_read",
        )
        assert refusal(change_role(people, OWNER, viewer, permissions=[permission])) == (
            422,
            "needs_matches_read",
        )
        assert outcome(
            owner, "SELECT create_team_role(%s, 'writer', %s::text[])", (team["id"], [permission])
        ) == ("needs_matches_read")
        # The table refuses the row whoever writes it (here the services' role).
        with pytest.raises(psycopg.errors.CheckViolation):
            people.db.execute(
                "INSERT INTO workspace_role (workspace_id, name, permissions) "
                "VALUES (%s, 'writer', %s::text[])",
                (team["id"], [permission]),
            )
        with pytest.raises(psycopg.errors.CheckViolation):
            people.db.execute(
                "UPDATE workspace_role SET permissions = %s::text[] WHERE id = %s",
                ([permission], viewer),
            )
    # Taking `matches.read` back from a role that writes is refused too.
    kept = change_role(people, OWNER, player, permissions=["matches.upload", "review.comment"])
    assert refusal(kept) == (422, "needs_matches_read")
    with pytest.raises(psycopg.errors.CheckViolation):
        people.db.execute(
            "UPDATE workspace_role SET permissions = array_remove(permissions, 'matches.read') "
            "WHERE id = %s",
            (player,),
        )
    # Unknown permissions and one given twice.
    for permissions in (
        ["matches.delete"],
        ["matches.read", "matches.read"],
        ["Matches.Read"],
        [""],
        ["matches.read\x00"],
        ["matches.read"] * 17,
    ):
        assert refusal(add_role(people, OWNER, "writer", permissions)) == (
            422,
            "unknown_permission",
        ), permissions
    assert outcome(owner, "SELECT create_team_role(%s, 'writer', NULL)", (team["id"],)) == (
        "unknown_permission"
    )
    assert outcome(
        owner, "SELECT create_team_role(%s, 'writer', ARRAY[NULL]::text[])", (team["id"],)
    ) == ("unknown_permission")
    assert permissions_of(team_of(people, OWNER)) == permissions_of(team)
    # With `matches.read`, every permission a role can have, kept in the list's order.
    everything = [
        "discord.manage",
        "roles.manage",
        "settings.edit",
        "members.manage",
        "roster.edit",
        *reversed(WRITES),
        "matches.read",
    ]
    full = add_role(people, OWNER, "full", everything)
    assert full.status_code == 201, full.text
    assert permissions_of(full.json())["full"] == [
        "matches.read",
        *WRITES,
        "roster.edit",
        "members.manage",
        "settings.edit",
        "roles.manage",
        "discord.manage",
    ]


def test_a_roles_name_is_clean_free_and_not_the_owners(people: People) -> None:
    team = make_team(people)
    viewer = role(team, "viewer")
    for name in ("", "   ", "x" * 33, "owner", " OWNER ", "a\x00b", "zero\u200bwidth"):
        assert refusal(add_role(people, OWNER, name, [])) == (422, "invalid_name"), name
        assert refusal(change_role(people, OWNER, viewer, name=name)) == (422, "invalid_name"), name
    for name in ("coach", "Coach", "  COACH "):
        assert refusal(add_role(people, OWNER, name, [])) == (409, "role_name_taken"), name
        assert refusal(change_role(people, OWNER, viewer, name=name)) == (409, "role_name_taken")
    # The database checks the name itself, and the table keeps one per team whatever the case.
    owner = people.user_id(OWNER)
    for name, code in (("x" * 33, "invalid_name"), ("Owner", "invalid_name"), ("", "invalid_name")):
        assert outcome(owner, "SELECT create_team_role(%s, %s, '{}')", (team["id"], name)) == code
    assert outcome(owner, "SELECT create_team_role(%s, 'PLAYER', '{}')", (team["id"],)) == (
        "role_name_taken"
    )
    with pytest.raises(psycopg.errors.UniqueViolation):
        people.db.execute(
            "INSERT INTO workspace_role (workspace_id, name, permissions) "
            "VALUES (%s, 'COACH', '{}')",
            (team["id"],),
        )
    # A role keeps its own name in another case, and takes the longest name allowed.
    assert permissions_of(change_role(people, OWNER, viewer, name="Viewer").json())["Viewer"] == [
        "matches.read"
    ]
    assert change_role(people, OWNER, viewer, name="x" * 32).status_code == 200
    # The same name in another team is free.
    other = people.call(
        ADMIN,
        "POST",
        "/admin/teams",
        json={"name": "Two", "slug": "team-two", "owner_steam_id": str(OWNER)},
    )
    assert other.status_code == 201, other.text
    agreed = people.call(OWNER, "POST", "/teams/team-two/agreement", json=AGREED)
    assert agreed.status_code == 204, agreed.text
    again = people.call(
        OWNER, "POST", "/teams/team-two/roles", json={"name": "x" * 32, "permissions": []}
    )
    assert again.status_code == 201, again.text
    # A role of one team is not found through another.
    assert refusal(people.call(OWNER, "DELETE", f"/teams/team-two/roles/{viewer}")) == (
        404,
        "role_not_found",
    )
    assert "x" * 32 in permissions_of(team_of(people, OWNER))


def test_a_team_has_twelve_roles_at_most(people: People) -> None:
    make_team(people)
    for n in range(8):  # with the owner's, the coach's, the player's and the viewer's
        assert add_role(people, OWNER, f"role {n}", []).status_code == 201
    assert refusal(add_role(people, OWNER, "one too many", [])) == (409, "too_many_roles")
    team = team_of(people, OWNER)
    assert len(team["roles"]) == 12
    assert drop_role(people, OWNER, role(team, "role 0")).status_code == 204
    assert add_role(people, OWNER, "the twelfth", []).status_code == 201


def test_a_link_stops_working_when_its_role_outgrows_its_creator(people: People) -> None:
    team = make_team(people)
    join(people, MEMBER, team, "coach")
    viewer = role(team, "viewer")
    made = people.call(
        MEMBER, "POST", "/teams/team-one/invitations", json={"role_id": viewer, "max_uses": 5}
    )
    assert made.status_code == 201, made.text
    token = made.json()["token"]
    assert people.client.get(f"/team-invitations/{token}").status_code == 200
    # The owner gives the role a permission the coach does not have.
    grown = change_role(people, OWNER, viewer, permissions=["matches.read", "settings.edit"])
    assert grown.status_code == 200, grown.text
    assert refusal(people.client.get(f"/team-invitations/{token}")) == (404, "invitation_invalid")
    assert refusal(
        people.call(OTHER, "POST", f"/team-invitations/{token}/accept", json=AGREED)
    ) == (
        404,
        "invitation_invalid",
    )
    # A link that no longer works holds no role back; it stays without one, and stays dead when
    # its creator becomes able to give any role.
    assert drop_role(people, OWNER, viewer).status_code == 204
    left = people.db.execute(
        "SELECT count(*), count(role_id), count(revoked_at) FROM team_invitation"
    )
    assert left.fetchone() == (2, 1, 1)  # with the link the coach joined by
    handed = people.call(
        OWNER, "POST", "/teams/team-one/owner", json={"user_id": people.user_id(MEMBER)}
    )
    assert handed.status_code == 200, handed.text
    assert refusal(people.client.get(f"/team-invitations/{token}")) == (404, "invitation_invalid")


def test_roles_are_managed_whatever_team_mode(people: People, closed: People) -> None:
    team = make_team(people)
    made = add_role(closed, OWNER, "scout", ["matches.read"])
    assert made.status_code == 201, made.text
    scout = role(made.json(), "scout")
    assert change_role(closed, OWNER, scout, name="analyst").status_code == 200
    assert drop_role(closed, OWNER, scout).status_code == 204
    assert permissions_of(team_of(closed, OWNER)) == permissions_of(team)
