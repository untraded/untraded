# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A team's clips (`/teams/{slug}/clips`), against PostgreSQL (UNTRADED_TEST_DATABASE_URL;
skipped otherwise), as the API role under row-level security: sending, the limits, who may do
what, reading with range requests, deleting."""

from __future__ import annotations

import dataclasses
import os
import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import httpx
import psycopg
import pytest
from fastapi.testclient import TestClient
from helpers import add_user, agree

from untraded_api.app import COOKIE, create_app
from untraded_api.settings import Settings
from untraded_store import clips as store_clips
from untraded_store.clips import LocalClipStore

URL = os.environ.get("UNTRADED_TEST_DATABASE_URL", "").replace(
    "postgresql+psycopg://", "postgresql://", 1
)
pytestmark = [
    pytest.mark.db,
    pytest.mark.skipif(not URL, reason="UNTRADED_TEST_DATABASE_URL is not set"),
]
OWNER, COACH, PLAYER, VIEWER, OUTSIDER = (76561198000000300 + n for n in range(5))
DEMO = 1000
"""A fake Steam ID, as the demo account's (`UNTRADED_DEMO_STEAM_ID`)."""
MP4 = b"\x00\x00\x00\x18ftypisom" + bytes(988)
WEBM = b"\x1a\x45\xdf\xa3" + bytes(996)
VIDEO = bytes(range(256)) * 40
"""The bytes of a clip the worker made ready (10,240)."""


@pytest.fixture
def db() -> Iterator[psycopg.Connection[Any]]:
    with psycopg.connect(URL, autocommit=True) as conn:
        conn.execute("TRUNCATE match, app_user, player, job, workspace CASCADE")
        yield conn


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    return Settings(
        database_url=URL,
        public_url="http://testserver",
        web_url="http://web",
        cookie_secure=False,
        uploads_dir=str(tmp_path / "uploads"),
        upload_min_free_bytes=0,
        clip_store=LocalClipStore(tmp_path / "store"),
        clips_in_flight=0,
        demo_steam_id=DEMO,
    )


class Team:
    """A team with its owner, a coach, a player and a viewer, plus someone who is not a member;
    and the demo account, owner of a team of its own."""

    def __init__(self, db: psycopg.Connection[Any]) -> None:
        self.db = db
        self.tokens = {s: add_user(db, s) for s in (OWNER, COACH, PLAYER, VIEWER, OUTSIDER, DEMO)}
        db.execute("UPDATE app_user SET display_name = 'Coach K' WHERE steam_id = %s", (COACH,))
        self.id = self.create("team-one", OWNER)
        for steam_id, role in [(COACH, "coach"), (PLAYER, "player"), (VIEWER, "viewer")]:
            db.execute(
                "INSERT INTO membership (workspace_id, user_id, role_id) "
                "SELECT %s, u.id, r.id FROM app_user u, workspace_role r "
                "WHERE u.steam_id = %s AND r.workspace_id = %s AND r.name = %s",
                (self.id, steam_id, self.id, role),
            )
        agree(db, self.id, COACH, PLAYER, VIEWER)
        self.other = self.create("team-two", OUTSIDER)
        self.demo = self.create("demo-team", DEMO)

    def create(self, slug: str, owner: int) -> uuid.UUID:
        row = self.db.execute("SELECT create_team('T', %s, %s)", (slug, owner)).fetchone()
        assert row is not None
        agree(self.db, row[0], owner)
        return uuid.UUID(str(row[0]))

    def ready_clip(self, store: LocalClipStore, team: uuid.UUID | None = None) -> uuid.UUID:
        """A clip as the worker leaves it: ready, its video and thumbnail in the store."""
        team = team or self.id
        clip = uuid.uuid4()
        video, thumb = (store_clips.key(team, clip, e) for e in ("mp4", "jpg"))
        source = store.root.parent / f"{clip}.src"
        source.write_bytes(VIDEO)
        store.put(video, source)
        source.write_bytes(b"\xff\xd8\xff" + bytes(100))
        store.put(thumb, source)
        self.db.execute(
            "INSERT INTO team_clip (id, workspace_id, title, status, container, size_bytes, "
            "duration_ms, width, height, sha256, video_key, thumb_key, uploaded_by, "
            "uploader_name, ready_at) "
            "SELECT %s, %s, 'Smoke', 'ready', 'mp4', %s, 12000, 1920, 1080, %s, %s, %s, id, "
            "'Coach K', now() FROM app_user WHERE steam_id = %s",
            (clip, team, len(VIDEO), "ab" * 32, video, thumb, COACH),
        )
        return clip


@pytest.fixture
def team(db: psycopg.Connection[Any]) -> Team:
    return Team(db)


@pytest.fixture
def client(team: Team) -> Iterator[Any]:
    """Opens a client on the given settings, signed in as the given user."""
    opened: list[TestClient] = []

    def start(settings: Settings, steam_id: int) -> TestClient:
        steam = httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(500)))
        client = TestClient(create_app(settings, steam_client=steam)).__enter__()
        opened.append(client)
        client.cookies.set(COOKIE, team.tokens[steam_id])
        return client

    yield start
    for client in opened:
        client.__exit__(None, None, None)


def refused(response: httpx.Response) -> tuple[int, Any]:
    return response.status_code, response.json()["detail"]


def uploads(settings: Settings) -> list[str]:
    folder = Path(settings.uploads_dir or "")
    return sorted(p.name for p in folder.iterdir()) if folder.exists() else []


def test_a_coach_sends_a_clip(
    db: psycopg.Connection[Any], settings: Settings, client: Any, team: Team
) -> None:
    coach = client(settings, COACH)
    sent = coach.post("/teams/team-one/clips", params={"title": "  B   smoke "}, content=MP4)
    assert sent.status_code == 202, sent.text
    clip = uuid.UUID(sent.json()["clip_id"])
    row = db.execute(
        "SELECT workspace_id, title, status, container, size_bytes, uploader_name "
        "FROM team_clip WHERE id = %s",
        (clip,),
    ).fetchone()
    assert row == (team.id, "B smoke", "pending", "mp4", len(MP4), "Coach K")
    job = db.execute("SELECT kind, payload FROM job").fetchone()
    assert job == (
        "ingest_clip",
        {"clip_id": str(clip), "team_id": str(team.id), "file": f"{clip}.mp4"},
    )
    assert uploads(settings) == [f"{clip}.mp4"]
    assert (Path(settings.uploads_dir or "") / f"{clip}.mp4").read_bytes() == MP4

    listed = client(settings, VIEWER).get("/teams/team-one/clips").json()
    item = listed["items"][0]
    assert (item["id"], item["state"], item["uploader_name"], item["mine"]) == (
        str(clip),
        "pending",
        "Coach K",
        False,
    )
    assert listed["usage"] == {
        "clips": 1,
        "bytes": len(MP4),
        "max_clips": 200,
        "max_bytes": 5_000_000_000,
    }
    assert (listed["can_edit"], listed["refusal"]) == (False, "forbidden")
    mine = coach.get("/teams/team-one/clips").json()
    assert (mine["items"][0]["mine"], mine["can_edit"], mine["refusal"]) == (True, True, None)

    webm = coach.post("/teams/team-one/clips", content=WEBM)
    assert webm.status_code == 202
    assert uploads(settings) == sorted([f"{clip}.mp4", f"{webm.json()['clip_id']}.webm"])


def test_a_file_that_is_not_a_clip_is_refused(
    db: psycopg.Connection[Any], settings: Settings, client: Any, team: Team
) -> None:
    coach = client(settings, COACH)
    url = "/teams/team-one/clips"
    small = dataclasses.replace(settings, clip_max_bytes=500)
    assert refused(client(small, COACH).post(url, content=MP4)) == (413, {"reason": "too_large"})
    html = b"<html><script>alert(1)</script></html>" + bytes(100)
    assert refused(coach.post(url, content=html)) == (422, {"reason": "not_a_video"})
    assert refused(coach.post(url, content=b"GIF89a" + bytes(50))) == (
        422,
        {"reason": "not_a_video"},
    )
    assert refused(coach.post(url, content=b"\x00\x00")) == (422, {"reason": "not_a_video"})

    def chunked() -> Iterator[bytes]:
        yield MP4

    assert refused(coach.post(url, content=chunked())) == (411, {"reason": "length_required"})
    for absurd in ("x" * 81, "x" * 5000):
        assert refused(coach.post(url, params={"title": absurd}, content=MP4)) == (
            422,
            {"reason": "title_invalid"},
        )
    long_title = {"title": "x" * 81}
    assert refused(coach.post(url, params=long_title, content=MP4)) == (
        422,
        {"reason": "title_invalid"},
    )
    hidden = {"title": "smoke‮evil"}  # a direction override, refused by the database
    assert refused(coach.post(url, params=hidden, content=MP4)) == (
        422,
        {"reason": "title_invalid"},
    )
    assert db.execute("SELECT count(*) FROM team_clip").fetchone() == (0,)
    assert uploads(settings) == []


def test_who_may_send_and_delete(
    db: psycopg.Connection[Any], settings: Settings, client: Any, team: Team
) -> None:
    url = "/teams/team-one/clips"
    for steam_id in (PLAYER, VIEWER):
        assert refused(client(settings, steam_id).post(url, content=MP4)) == (
            403,
            {"reason": "forbidden"},
        )
    outsider = client(settings, OUTSIDER)
    assert refused(outsider.post(url, content=MP4)) == (404, {"reason": "team_not_found"})
    assert outsider.get(url).status_code == 404
    assert refused(outsider.post(f"/teams/u-{COACH}/clips", content=MP4))[0] == 404
    assert client(settings, OWNER).post(url, content=MP4).status_code == 202  # `*`

    clip = team.ready_clip(settings.clip_store)  # type: ignore[arg-type]
    for steam_id in (PLAYER, VIEWER):
        gone = client(settings, steam_id).delete(f"{url}/{clip}")
        assert (gone.status_code, gone.json()["detail"]) == (403, "forbidden")
    assert outsider.delete(f"{url}/{clip}").status_code == 404
    assert db.execute("SELECT count(*) FROM team_clip").fetchone() == (2,)


def test_the_team_quotas(
    db: psycopg.Connection[Any], settings: Settings, client: Any, team: Team
) -> None:
    url = "/teams/team-one/clips"
    two = dataclasses.replace(settings, clips_per_team=2)
    coach = client(two, COACH)
    assert coach.post(url, content=MP4).status_code == 202
    assert coach.post(url, content=MP4).status_code == 202
    assert refused(coach.post(url, content=MP4)) == (409, {"reason": "quota_count"})
    assert coach.get(url).json()["refusal"] == "quota_count"
    # A rejected clip does not count.
    db.execute("UPDATE team_clip SET status = 'rejected', reason = 'corrupt'")
    assert coach.post(url, content=MP4).status_code == 202

    db.execute("DELETE FROM team_clip")
    db.execute("DELETE FROM team_clip_sent")
    room = dataclasses.replace(settings, clips_team_bytes=len(MP4) * 2 - 1)
    coach = client(room, COACH)
    assert coach.post(url, content=MP4).status_code == 202
    assert refused(coach.post(url, content=MP4)) == (409, {"reason": "quota_bytes"})

    db.execute("DELETE FROM team_clip")
    db.execute("DELETE FROM team_clip_sent")
    daily = dataclasses.replace(settings, clips_per_day=2)
    coach = client(daily, COACH)
    first = coach.post(url, content=MP4).json()["clip_id"]
    assert coach.delete(f"{url}/{first}").status_code == 204
    assert coach.post(url, content=MP4).status_code == 202
    # Deleting a clip gives nothing back to the day's quota.
    assert refused(coach.post(url, content=MP4)) == (429, {"reason": "quota_day"})
    # Each team has its own.
    assert client(daily, OUTSIDER).post("/teams/team-two/clips", content=MP4).status_code == 202

    db.execute("DELETE FROM team_clip")
    db.execute("DELETE FROM team_clip_sent")
    busy = client(dataclasses.replace(settings, clips_in_flight=1), COACH)
    assert busy.post(url, content=MP4).status_code == 202
    assert refused(busy.post(url, content=MP4)) == (429, {"reason": "busy"})


def test_clips_are_off_without_a_store(settings: Settings, client: Any, team: Team) -> None:
    off = dataclasses.replace(settings, clip_store=None)
    coach = client(off, COACH)
    assert refused(coach.post("/teams/team-one/clips", content=MP4)) == (503, {"reason": "off"})
    assert coach.get("/teams/team-one/clips").json()["refusal"] == "off"


def test_a_member_watches_a_clip_with_range_requests(
    settings: Settings, client: Any, team: Team
) -> None:
    clip = team.ready_clip(settings.clip_store)  # type: ignore[arg-type]
    viewer = client(settings, VIEWER)
    url = f"/teams/team-one/clips/{clip}"
    whole = viewer.get(url)
    assert whole.status_code == 200
    assert whole.content == VIDEO
    headers = whole.headers
    assert headers["content-type"] == "video/mp4"
    assert headers["content-disposition"] == "inline"
    assert headers["x-content-type-options"] == "nosniff"
    assert headers["accept-ranges"] == "bytes"
    assert headers["cache-control"] == "private, no-cache"
    assert "default-src 'none'" in headers["content-security-policy"]
    assert headers["etag"] == f'"{"ab" * 16}-v"'

    part = viewer.get(url, headers={"Range": "bytes=100-199"})
    assert part.status_code == 206
    assert part.headers["content-range"] == f"bytes 100-199/{len(VIDEO)}"
    assert part.content == VIDEO[100:200]
    tail = viewer.get(url, headers={"Range": "bytes=-10"})
    assert (tail.status_code, tail.content) == (206, VIDEO[-10:])
    outside = viewer.get(url, headers={"Range": f"bytes={len(VIDEO)}-"})
    assert outside.status_code == 416
    many = viewer.get(url, headers={"Range": "bytes=0-1,5-6"})  # one range at most: the whole
    assert (many.status_code, len(many.content)) == (200, len(VIDEO))
    changed = viewer.get(url, headers={"Range": "bytes=0-9", "If-Range": '"other"'})
    assert (changed.status_code, len(changed.content)) == (200, len(VIDEO))
    same = viewer.get(url, headers={"Range": "bytes=0-9", "If-Range": headers["etag"]})
    assert (same.status_code, same.content) == (206, VIDEO[:10])

    # The browser's copy revalidates: rights checked, no file sent (the relay weakens the tag).
    for tag in (headers["etag"], f"W/{headers['etag']}"):
        again = viewer.get(url, headers={"If-None-Match": tag})
        assert (again.status_code, again.content) == (304, b"")
    assert client(settings, OUTSIDER).get(url, headers={"If-None-Match": "*"}).status_code == 404

    thumb = viewer.get(f"{url}/thumbnail")
    assert thumb.status_code == 200
    assert thumb.headers["content-type"] == "image/jpeg"
    assert thumb.headers["x-content-type-options"] == "nosniff"
    assert thumb.content.startswith(b"\xff\xd8\xff")


def test_a_clip_is_read_by_its_team_only(
    db: psycopg.Connection[Any], settings: Settings, client: Any, team: Team
) -> None:
    store: LocalClipStore = settings.clip_store  # type: ignore[assignment]
    clip = team.ready_clip(store)
    other = team.ready_clip(store, team.other)
    outsider = client(settings, OUTSIDER)  # owner of team-two
    for path in (f"/teams/team-one/clips/{clip}", f"/teams/team-one/clips/{clip}/thumbnail"):
        assert refused(outsider.get(path)) == (404, {"reason": "team_not_found"})
    # Another team's clip, asked through a team one is a member of.
    coach = client(settings, COACH)
    for path in (f"/teams/team-one/clips/{other}", f"/teams/team-one/clips/{other}/thumbnail"):
        assert refused(coach.get(path)) == (404, {"reason": "clip_not_found"})
    assert outsider.get(f"/teams/team-two/clips/{other}").status_code == 200
    assert [i["id"] for i in coach.get("/teams/team-one/clips").json()["items"]] == [str(clip)]
    # A clip not ready yet is not served.
    db.execute("UPDATE team_clip SET status = 'pending' WHERE id = %s", (clip,))
    assert refused(coach.get(f"/teams/team-one/clips/{clip}")) == (
        404,
        {"reason": "clip_not_found"},
    )
    # A member who leaves reads it no more.
    db.execute("UPDATE team_clip SET status = 'ready' WHERE id = %s", (clip,))
    db.execute(
        "DELETE FROM membership WHERE workspace_id = %s AND user_id = "
        "(SELECT id FROM app_user WHERE steam_id = %s)",
        (team.id, VIEWER),
    )
    assert client(settings, VIEWER).get(f"/teams/team-one/clips/{clip}").status_code == 404


def test_a_role_without_matches_read_reads_no_clip(
    db: psycopg.Connection[Any], settings: Settings, client: Any, team: Team
) -> None:
    """Reading through a team takes `matches.read` (migration 0021), its clips included."""
    clip = team.ready_clip(settings.clip_store)  # type: ignore[arg-type]
    db.execute(
        "INSERT INTO workspace_role (workspace_id, name, permissions) "
        "VALUES (%s, 'scheduler', '{roster.edit}')",
        (team.id,),
    )
    db.execute(
        "UPDATE membership SET role_id = (SELECT id FROM workspace_role "
        "WHERE workspace_id = %s AND name = 'scheduler') "
        "WHERE workspace_id = %s AND user_id = (SELECT id FROM app_user WHERE steam_id = %s)",
        (team.id, team.id, VIEWER),
    )
    member = client(settings, VIEWER)
    clip_url = f"/teams/team-one/clips/{clip}"
    listed = member.get("/teams/team-one/clips")
    assert (listed.status_code, listed.json()["detail"]) == (403, "forbidden")
    for path in (clip_url, f"{clip_url}/thumbnail"):
        assert refused(member.get(path)) == (404, {"reason": "clip_not_found"})
    # `stratbook.edit` alone is no role: writing takes reading (migration 0028).
    with pytest.raises(psycopg.errors.CheckViolation):
        db.execute(
            "UPDATE workspace_role SET permissions = '{stratbook.edit}' "
            "WHERE workspace_id = %s AND name = 'scheduler'",
            (team.id,),
        )
    sent = member.post("/teams/team-one/clips", content=MP4)
    assert refused(sent) == (403, {"reason": "forbidden"})
    gone = member.delete(clip_url)
    assert (gone.status_code, gone.json()["detail"]) == (403, "forbidden")
    assert uploads(settings) == []


def test_a_missing_file_is_a_404_not_a_crash(
    settings: Settings, client: Any, team: Team, tmp_path: Path
) -> None:
    store: LocalClipStore = settings.clip_store  # type: ignore[assignment]
    clip = team.ready_clip(store)
    for found in (tmp_path / "store" / "clips").rglob("*.mp4"):
        found.unlink()
    coach = client(settings, COACH)
    assert refused(coach.get(f"/teams/team-one/clips/{clip}")) == (
        404,
        {"reason": "clip_not_found"},
    )


def test_the_demo_reads_its_team_clips_and_changes_nothing(
    settings: Settings, client: Any, team: Team
) -> None:
    clip = team.ready_clip(settings.clip_store, team.demo)  # type: ignore[arg-type]
    demo = client(settings, DEMO)
    assert demo.get(f"/teams/demo-team/clips/{clip}").status_code == 200
    listed = demo.get("/teams/demo-team/clips").json()
    assert (listed["can_edit"], listed["refusal"]) == (False, "demo")
    sent = demo.post("/teams/demo-team/clips", content=MP4)
    assert (sent.status_code, sent.json()["detail"]) == (403, "demo")
    gone = demo.delete(f"/teams/demo-team/clips/{clip}")
    assert (gone.status_code, gone.json()["detail"]) == (403, "demo")
    assert uploads(settings) == []


def test_deleting_a_clip_queues_its_files(
    db: psycopg.Connection[Any], settings: Settings, client: Any, team: Team
) -> None:
    clip = team.ready_clip(settings.clip_store)  # type: ignore[arg-type]
    coach = client(settings, COACH)
    assert coach.delete(f"/teams/team-one/clips/{clip}").status_code == 204
    assert db.execute("SELECT count(*) FROM team_clip").fetchone() == (0,)
    job = db.execute("SELECT kind, payload FROM job").fetchone()
    assert job == (
        "delete_clip_files",
        {"keys": sorted(store_clips.key(team.id, clip, e) for e in ("jpg", "mp4"))},
    )
    again = coach.delete(f"/teams/team-one/clips/{clip}")
    assert (again.status_code, again.json()["detail"]) == (404, "clip_not_found")
    # A clip still being checked has no files yet: nothing to queue.
    pending = coach.post("/teams/team-one/clips", content=MP4).json()["clip_id"]
    db.execute("DELETE FROM job")
    assert coach.delete(f"/teams/team-one/clips/{pending}").status_code == 204
    assert db.execute("SELECT count(*) FROM job").fetchone() == (0,)


def test_a_team_deleted_takes_its_clips_and_their_files(
    db: psycopg.Connection[Any], settings: Settings, team: Team
) -> None:
    store: LocalClipStore = settings.clip_store  # type: ignore[assignment]
    clips = [team.ready_clip(store), team.ready_clip(store)]
    kept = team.ready_clip(store, team.other)
    db.execute(
        "SELECT set_config('app.user_id', id::text, false) FROM app_user WHERE steam_id = %s",
        (OWNER,),
    )
    db.execute("SELECT delete_team(%s)", (team.id,))
    db.execute("RESET app.user_id")
    assert db.execute("SELECT id FROM team_clip").fetchall() == [(kept,)]
    jobs = db.execute("SELECT payload FROM job WHERE kind = 'delete_clip_files'").fetchall()
    assert [sorted(j[0]["keys"]) for j in jobs] == [
        sorted(store_clips.key(team.id, c, e) for c in clips for e in ("jpg", "mp4"))
    ]


def test_the_coach_role_has_the_new_permission(db: psycopg.Connection[Any], team: Team) -> None:
    roles = dict(
        db.execute(
            "SELECT name, 'stratbook.edit' = ANY (permissions) FROM workspace_role "
            "WHERE workspace_id = %s",
            (team.id,),
        ).fetchall()
    )
    assert roles == {"owner": False, "coach": True, "player": False, "viewer": False}
