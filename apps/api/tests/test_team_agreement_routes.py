# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""The agreement to share one's matches with a team (migration 0037): every route of a team waits
for it (without a database), then what a member meets, against PostgreSQL
(UNTRADED_TEST_DATABASE_URL; skipped otherwise)."""

from __future__ import annotations

import time
import uuid
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from typing import Any
from unittest.mock import MagicMock

import httpx
import psycopg
import pytest
import test_team_routes as base
from fastapi.testclient import TestClient
from helpers import AGREED
from test_team_matches import VIEWER, add_match, setup_team
from test_team_routes import ADMIN, MEMBER, NEWCOMER, OTHER, OWNER, URL, People, invite, make_team

from untraded_api import deps, teams
from untraded_api.app import COOKIE, create_app
from untraded_api.settings import Settings, team_text

db, client, people = base.db, base.client, base.people
needs_db = [
    pytest.mark.db,
    pytest.mark.skipif(not URL, reason="UNTRADED_TEST_DATABASE_URL is not set"),
]

# ===========================================================================================
# Every route, without a database
# ===========================================================================================

TEAM = "/teams/{slug}"
OPEN = {("GET", f"{TEAM}/agreement"), ("POST", f"{TEAM}/agreement"), ("DELETE", TEAM)}
"""What takes no agreement, the owner's deletion of the team included (the database refuses the
others); leaving and turning off the sharing of solo matches are tested apart."""
ME = uuid.UUID(int=1)


def offline(tmp_path: Path) -> Settings:
    return Settings(
        database_url="postgresql://nowhere/none",
        public_url="http://testserver",
        web_url="http://web",
        cookie_secure=False,
        teams=True,
        store_dir=str(tmp_path),
        uploads_dir=str(tmp_path),
        clip_store=MagicMock(),
        secret_key=b"0" * 32,
        upload_min_free_bytes=0,
    )


def sample(schema: dict[str, Any], schemas: dict[str, Any]) -> Any:
    """The smallest value the schema takes: a body the route reads."""
    if "$ref" in schema:
        return sample(schemas[schema["$ref"].rsplit("/", 1)[1]], schemas)
    for choice in ("anyOf", "oneOf", "allOf"):
        if choice in schema:
            return sample(schema[choice][0], schemas)
    if "enum" in schema or "const" in schema:
        return schema.get("const", (schema.get("enum") or [None])[0])
    kind = schema.get("type")
    if kind == "object":
        return {
            key: sample(value, schemas)
            for key, value in schema.get("properties", {}).items()
            if key in schema.get("required", [])
        }
    if kind == "array":
        return [sample(schema["items"], schemas)] * int(schema.get("minItems", 0))
    if kind in ("integer", "number"):
        return max(1, int(schema.get("minimum", 1)))
    if kind == "boolean":
        return True
    if schema.get("format") == "uuid":
        return str(uuid.UUID(int=2))
    return "x" * max(1, int(schema.get("minLength", 1)))


BODIES: dict[tuple[str, str], dict[str, Any]] = {
    ("PATCH", f"{TEAM}/roles/{{role_id}}"): {"name": "helper"},
    ("PUT", f"{TEAM}/discord"): {"mode": "match", "locale": "fr"},
}
"""Bodies the schema alone does not tell."""


def test_every_route_of_a_team_waits_for_the_agreement(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Every `/teams/{slug}...` route of the API, new ones included, and the upload for a team."""
    waiting = teams.MyTeam(uuid.UUID(int=3), "Team", "owner", None, must_agree=True)
    monkeypatch.setattr(teams, "my_team", lambda _conn, _slug: waiting)
    app = create_app(offline(tmp_path), steam_client=MagicMock())

    @contextmanager
    def transaction(_user: uuid.UUID | None) -> Iterator[MagicMock]:
        yield MagicMock()

    fake = MagicMock()
    fake.transaction = transaction
    app.dependency_overrides[deps.database] = lambda: fake
    app.dependency_overrides[deps.current_user] = lambda: ME
    spec = app.openapi()
    schemas = spec.get("components", {}).get("schemas", {})
    asked, others = 0, []
    client = TestClient(app)  # not entered: its database is never opened
    for path, methods in spec["paths"].items():
        if not path.startswith(TEAM):
            continue
        for verb, route in methods.items():
            method = verb.upper()
            if (method, path) in OPEN:
                continue
            url, query = path.replace("{slug}", "team"), {}
            for parameter in route.get("parameters", []):
                name, schema = parameter["name"], parameter["schema"]
                value = "7" if "pattern" in schema else sample(schema, schemas)
                if parameter["in"] == "path":
                    url = url.replace(f"{{{name}}}", str(value))
                elif parameter.get("required"):
                    query[name] = str(value)
            sent: dict[str, Any] = {}
            if "requestBody" in route:
                schema = route["requestBody"]["content"]["application/json"]["schema"]
                sent["json"] = BODIES.get((method, path)) or sample(schema, schemas)
            elif method == "POST":
                sent["content"] = b"x" * 64  # a shorter one is no clip, whoever sends it
            answer = client.request(method, url, params=query, **sent)
            if (answer.status_code, code(answer)) != (403, "team_consent_required"):
                others.append(f"{method} {path}: {answer.status_code} {answer.text}")
            asked += 1
    assert others == []
    assert asked > 45
    demo = {"name": "a.dem", "mode": "scrim", "played_at": "2026-12-01T20:00:00Z", "team": "team"}
    upload = client.post("/uploads", params=demo, content=b"PBDEMS2\0")
    assert (upload.status_code, code(upload)) == (403, "team_consent_required")


def code(answer: httpx.Response) -> str:
    detail = answer.json()["detail"]
    return str(detail["reason"] if isinstance(detail, dict) and "reason" in detail else detail)


@pytest.mark.parametrize(
    ("value", "version"), [(None, "1"), ("", "1"), ("  ", "1"), ("2", "2"), (" fr-3 ", "fr-3")]
)
def test_an_empty_version_is_the_default(value: str | None, version: str) -> None:
    assert team_text(value) == version


# ===========================================================================================
# What a member meets, against PostgreSQL
# ===========================================================================================


@contextmanager
def with_text(people: People, tmp_path: Path, version: str, **changes: Any) -> Iterator[People]:
    """The same instance, its team text at another version."""
    settings = Settings(
        database_url=URL,
        public_url="http://testserver",
        web_url="http://web",
        cookie_secure=False,
        admins=frozenset({ADMIN}),
        backups_dir=str(tmp_path),
        team_consent_version=version,
        **changes,
    )
    steam = httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(500)))
    with TestClient(create_app(settings, steam_client=steam)) as client:
        found = People(people.db, client)
        found.tokens = people.tokens
        yield found


def waiting_team(people: People) -> None:
    created = people.call(
        ADMIN,
        "POST",
        "/admin/teams",
        json={"name": "Team One", "slug": "team-one", "owner_steam_id": str(OWNER)},
    )
    assert created.status_code == 201, created.text


WITHDRAW = {"text_version": "3", "analysis": False, "research_corpus": False}
CONSENT_LOCKS = (
    "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND granted = %s "
    "AND database = (SELECT oid FROM pg_database WHERE datname = current_database())"
)


def answer_url(people: People, route: str) -> str:
    """Where MEMBER agrees to the team: by a link to join it (`join`), or as a member who has yet to
    (`agree`). They are signed in on `people.client` from here."""
    team = make_team(people)
    if route == "join":
        url = f"/team-invitations/{invite(people, team, 'player')}/accept"
    else:
        base.join(people, MEMBER, team, "player")
        people.db.execute(
            "UPDATE membership SET agreed_version = NULL WHERE user_id = %s",
            (people.user_id(MEMBER),),
        )
        url = "/teams/team-one/agreement"
    assert people.call(MEMBER, "GET", "/me").status_code == 200
    return url


def wait_for(people: People, sql: str, *params: object) -> None:
    """Until the count is 1."""
    until = time.monotonic() + 10
    while people.db.execute(sql, params).fetchone() != (1,):
        assert time.monotonic() < until, sql
        time.sleep(0.05)


def spaces(people: People, steam_id: int) -> list[tuple[Any, ...]]:
    return [
        (w["slug"], w["role"], w["permissions"], w["agreement_required"])
        for w in people.call(steam_id, "GET", "/me").json()["workspaces"]
        if w["kind"] == "team"
    ]


class TestWithDatabase:
    pytestmark = needs_db

    def test_the_owner_agrees_before_anything(self, people: People) -> None:
        waiting_team(people)
        assert spaces(people, OWNER) == [("team-one", "owner", [], True)]
        for method, url, body in (
            ("GET", "/teams/team-one", None),
            ("GET", "/teams/Team-One/matches", None),
            ("PATCH", "/teams/team-one", {"name": "x"}),
            ("GET", "/teams/team-one/uploads", None),
        ):
            refused = people.call(OWNER, method, url, json=body)
            assert (refused.status_code, code(refused)) == (403, "team_consent_required"), url
        asked = people.call(OWNER, "GET", "/teams/team-one/agreement")
        assert asked.json() == {
            "team_name": "Team One",
            "role": "owner",
            "text_version": "1",
            "agreed_version": None,
            "required": True,
            "share_solo": False,
        }
        for method in ("GET", "POST"):  # a team one is not a member of does not exist
            other = people.call(OTHER, method, "/teams/team-one/agreement", json=AGREED)
            assert (other.status_code, code(other)) == (404, "team_not_found")
        assert people.call(OTHER, "GET", "/teams/team-one").status_code == 404

        outdated = people.call(
            OWNER, "POST", "/teams/team-one/agreement", json={"text_version": "0"}
        )
        assert (outdated.status_code, code(outdated)) == (403, "team_consent_required")
        agreed = people.call(OWNER, "POST", "/teams/team-one/agreement", json=AGREED)
        assert agreed.status_code == 204
        assert spaces(people, OWNER) == [("team-one", "owner", ["*"], False)]
        assert people.call(OWNER, "GET", "/teams/team-one").status_code == 200

    def test_the_consent_to_the_analysis_comes_first(self, people: People) -> None:
        people.add(NEWCOMER, consents=False)
        people.call(
            ADMIN,
            "POST",
            "/admin/teams",
            json={"name": "T", "slug": "team-one", "owner_steam_id": str(NEWCOMER)},
        )
        refused = people.call(NEWCOMER, "POST", "/teams/team-one/agreement", json=AGREED)
        assert (refused.status_code, code(refused)) == (403, "consent_required")

    def test_an_owner_without_a_consent_deletes_the_team_then_their_account(
        self, people: People
    ) -> None:
        people.add(NEWCOMER, consents=False)
        created = people.call(
            ADMIN,
            "POST",
            "/admin/teams",
            json={"name": "T", "slug": "team-one", "owner_steam_id": str(NEWCOMER)},
        )
        assert created.status_code == 201, created.text
        erase = {"confirm": True}
        assert people.call(NEWCOMER, "POST", "/me/erase", json=erase).status_code == 409
        # What the agreement's page reads, then its button.
        asked = people.call(NEWCOMER, "GET", "/teams/team-one/agreement")
        assert (asked.status_code, asked.json()["role"]) == (200, "owner")
        assert people.call(NEWCOMER, "DELETE", "/teams/team-one").status_code == 202
        assert spaces(people, NEWCOMER) == []
        assert people.call(NEWCOMER, "POST", "/me/erase", json=erase).status_code == 202

    @pytest.mark.parametrize(
        ("route", "refusal"),
        [("join", (403, "consent_required")), ("agree", (404, "team_not_found"))],
    )
    def test_agreeing_waits_for_a_withdrawal_under_way(
        self, people: People, route: str, refusal: tuple[int, str]
    ) -> None:
        url = answer_url(people, route)
        user = uuid.UUID(people.user_id(MEMBER))
        app: Any = people.client.app
        with ThreadPoolExecutor(1) as other:
            with app.state.db.transaction(user) as conn:
                deps.one_at_a_time(conn, user)
                conn.execute(
                    "INSERT INTO consent (user_id, text_version, analysis, research_corpus, "
                    "recorded_by) VALUES (%s, '3', false, false, 'site')",
                    (user,),
                )
                agreed = other.submit(people.client.post, url, json=AGREED)
                with pytest.raises(TimeoutError):
                    agreed.result(timeout=1)
                conn.execute("SELECT leave_my_teams()")
            answer = agreed.result(timeout=10)
        assert (answer.status_code, code(answer)) == refusal
        assert spaces(people, MEMBER) == []

    @pytest.mark.parametrize(("route", "done"), [("join", 200), ("agree", 204)])
    def test_a_withdrawal_waits_for_an_agreement_under_way(
        self, people: People, route: str, done: int
    ) -> None:
        url = answer_url(people, route)
        with ThreadPoolExecutor(2) as others, psycopg.connect(URL) as busy:
            try:
                # The team's row is taken: the agreement stops there, holding the player's lock.
                busy.execute("SELECT 1 FROM workspace WHERE slug = 'team-one' FOR UPDATE")
                agreed = others.submit(people.client.post, url, json=AGREED)
                wait_for(people, CONSENT_LOCKS, True)
                left = others.submit(people.client.post, "/me/consent", json=WITHDRAW)
                wait_for(people, CONSENT_LOCKS, False)
            finally:
                busy.rollback()
            assert agreed.result(timeout=10).status_code == done
            assert left.result(timeout=10).status_code == 204
        assert spaces(people, MEMBER) == []

    def test_joining_takes_the_current_version_of_the_text(self, people: People) -> None:
        team = make_team(people)
        token = invite(people, team, "player")
        assert people.client.get(f"/team-invitations/{token}").json()["text_version"] == "1"
        url = f"/team-invitations/{token}/accept"
        for body in (None, {}, {"text_version": None}, {"text_version": "2"}):
            refused = people.call(MEMBER, "POST", url, json=body)
            assert (refused.status_code, code(refused)) == (403, "team_consent_required"), body
        assert spaces(people, MEMBER) == []
        assert people.call(MEMBER, "POST", url, json=AGREED).json() == {"slug": "team-one"}
        assert spaces(people, MEMBER)[0][3] is False

    def test_the_owner_deletes_the_team_without_agreeing_then_leaves_the_site(
        self, people: People
    ) -> None:
        waiting_team(people)
        for url, body in (("/me/consent", WITHDRAW), ("/me/erase", {"confirm": True})):
            held = people.call(OWNER, "POST", url, json=body)
            assert (held.status_code, code(held)) == (409, "owner_must_hand_over"), url
        assert people.call(OWNER, "DELETE", "/teams/team-one").status_code == 202
        assert spaces(people, OWNER) == []
        assert people.call(OWNER, "POST", "/me/consent", json=WITHDRAW).status_code == 204
        assert people.call(OWNER, "POST", "/me/erase", json={"confirm": True}).status_code == 202

    def test_a_waiting_member_deletes_nothing(self, people: People) -> None:
        team = make_team(people)
        base.join(people, MEMBER, team, "player")
        people.db.execute(
            "UPDATE membership SET agreed_version = NULL WHERE user_id = %s",
            (people.user_id(MEMBER),),
        )
        refused = people.call(MEMBER, "DELETE", "/teams/team-one")
        assert (refused.status_code, code(refused)) == (403, "team_consent_required")
        assert people.call(OWNER, "GET", "/teams/team-one").status_code == 200

    def test_sharing_solo_matches_takes_the_agreement_and_stopping_does_not(
        self, people: People, tmp_path: Path
    ) -> None:
        team = make_team(people)
        base.join(people, MEMBER, team, "player")
        url = "/teams/team-one/share-solo"

        def shares() -> tuple[Any, ...] | None:
            return people.db.execute(
                "SELECT share_solo FROM workspace_player WHERE steam_id = %s", (MEMBER,)
            ).fetchone()

        assert people.call(MEMBER, "PUT", url, json={"share": True}).status_code == 204
        # Once the text changed, for a member who agreed to the earlier one.
        with with_text(people, tmp_path, "2") as later:
            asked = later.call(MEMBER, "GET", "/teams/team-one/agreement").json()
            assert (asked["required"], asked["share_solo"]) == (True, True)
            refused = later.call(MEMBER, "PUT", url, json={"share": True})
            assert (refused.status_code, code(refused)) == (403, "team_consent_required")
            assert later.call(MEMBER, "PUT", url, json={"share": False}).status_code == 204
            assert shares() == (False,)
            again = later.call(MEMBER, "PUT", url, json={"share": True})
            assert again.status_code == 403
        # And for one who never agreed.
        people.db.execute("UPDATE workspace_player SET share_solo = true")
        people.db.execute(
            "UPDATE membership SET agreed_version = NULL WHERE user_id = %s",
            (people.user_id(MEMBER),),
        )
        assert people.call(MEMBER, "PUT", url, json={"share": True}).status_code == 403
        assert people.call(MEMBER, "PUT", url, json={"share": False}).status_code == 204
        assert shares() == (False,)

    def test_who_has_yet_to_agree_is_named_to_those_who_manage(self, people: People) -> None:
        team = make_team(people)
        base.join(people, MEMBER, team, "player")
        people.add(NEWCOMER)
        base.join(people, NEWCOMER, team, "player")
        people.db.execute(
            "UPDATE membership SET agreed_version = NULL WHERE user_id = %s",
            (people.user_id(NEWCOMER),),
        )

        def read(steam_id: int) -> tuple[dict[str, bool | None], int]:
            body = people.call(steam_id, "GET", "/teams/team-one").json()
            return {m["steam_id"]: m["agreed"] for m in body["members"]}, body["waiting"]

        who = (str(OWNER), str(MEMBER), str(NEWCOMER))
        assert read(OWNER) == (dict(zip(who, (True, True, False), strict=True)), 1)
        assert read(MEMBER) == (dict.fromkeys(who), 1)
        # One of the two permissions is enough.
        for permission in ("members.manage", "roster.edit"):
            people.db.execute(
                "UPDATE workspace_role SET permissions = ARRAY['matches.read', %s] "
                "WHERE workspace_id = %s AND name = 'player'",
                (permission, team["id"]),
            )
            assert read(MEMBER) == read(OWNER), permission

    def test_a_waiting_members_other_requests_are_refused(self, people: People) -> None:
        setup_team(people)
        people.db.execute(
            "UPDATE membership SET agreed_version = NULL WHERE user_id = %s",
            (people.user_id(MEMBER),),
        )
        # Their team sees who has not agreed; and names them in none of its matches.
        match = add_match(
            people.db, {"A": [OWNER, MEMBER, NEWCOMER], "B": []}, days_ago=1, score=(13, 5)
        )
        seen = people.call(OWNER, "GET", "/teams/team-one").json()["members"]
        assert {m["steam_id"]: m["agreed"] for m in seen} == {
            str(OWNER): True,
            str(MEMBER): False,
            str(NEWCOMER): True,
            str(VIEWER): True,
        }
        listed = people.call(OWNER, "GET", "/teams/team-one/matches").json()["items"]
        assert [m["id"] for m in listed] == [match]  # MEMBER agreed once: it still counts
        people.db.execute(
            "DELETE FROM team_agreement WHERE user_id = %s", (people.user_id(MEMBER),)
        )
        listed = people.call(OWNER, "GET", "/teams/team-one/matches").json()["items"]
        named = [p["steam_id"] for m in listed for p in m["team_players"]]
        assert sorted(named) == sorted([str(OWNER), str(NEWCOMER)])

        for steam_id, url, body in (
            (OWNER, "/teams/team-one/owner", {"user_id": people.user_id(MEMBER)}),
            (OWNER, f"/teams/team-one/roster/{MEMBER}", {"role": "standin"}),
        ):
            method = "POST" if url.endswith("owner") else "PUT"
            refused = people.call(steam_id, method, url, json=body)
            assert (refused.status_code, code(refused)) == (409, "member_must_agree"), url
        url = "/teams/team-one/members/"
        other = people.call(MEMBER, "DELETE", url + people.user_id(OWNER))
        assert (other.status_code, code(other)) == (403, "team_consent_required")
        assert people.call(MEMBER, "DELETE", url + people.user_id(MEMBER)).status_code == 204
        assert spaces(people, MEMBER) == []

    def test_a_new_version_is_asked_of_every_member_but_the_demo(
        self, people: People, tmp_path: Path
    ) -> None:
        make_team(people)
        with with_text(people, tmp_path, "2") as later:
            assert spaces(later, OWNER) == [("team-one", "owner", [], True)]
            refused = later.call(OWNER, "GET", "/teams/team-one")
            assert (refused.status_code, code(refused)) == (403, "team_consent_required")
            asked = later.call(OWNER, "GET", "/teams/team-one/agreement").json()
            assert (asked["text_version"], asked["agreed_version"]) == ("2", "1")
            # Team mode is closed there, and agreeing works all the same.
            again = later.call(
                OWNER, "POST", "/teams/team-one/agreement", json={"text_version": "2"}
            )
            assert again.status_code == 204
            assert later.call(OWNER, "GET", "/teams/team-one").status_code == 200
        with with_text(people, tmp_path, "3", demo_steam_id=OWNER) as demo:
            assert spaces(demo, OWNER) == [("team-one", "owner", ["*"], False)]
            assert demo.call(OWNER, "GET", "/teams/team-one").status_code == 200
            written = demo.call(OWNER, "POST", "/teams/team-one/agreement", json=AGREED)
            assert (written.status_code, code(written)) == (403, "demo")

    def test_a_signed_out_visitor_is_told_nothing(self, people: People) -> None:
        waiting_team(people)
        people.client.cookies.delete(COOKIE)
        assert people.client.get("/teams/team-one/agreement").status_code == 401
