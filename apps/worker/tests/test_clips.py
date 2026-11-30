# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A team's clips in the worker: the checks of `probe`, the remux without metadata, the
thumbnail, and the jobs `ingest_clip` and `delete_clip_files` (PostgreSQL: marked `db`).

The videos are made by ffmpeg at test time (skipped without it; `UNTRADED_FFMPEG` names it)."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import uuid
from pathlib import Path
from typing import Any

import psycopg
import pytest

from untraded_store import clips as store_clips
from untraded_store.clips import LocalClipStore
from untraded_worker import clips, queue
from untraded_worker.clips import (
    ClipFailed,
    DeleteClipFilesJob,
    IngestClipJob,
    Rejected,
    probe,
    remux,
    thumbnail,
)
from untraded_worker.erase import erase_player
from untraded_worker.runner import Worker
from untraded_worker.store import LocalStore

FFMPEG = os.environ.get("UNTRADED_FFMPEG") or shutil.which("ffmpeg")
FFPROBE = os.environ.get("UNTRADED_FFPROBE") or shutil.which("ffprobe")
needs_ffmpeg = pytest.mark.skipif(
    FFMPEG is None or FFPROBE is None, reason="ffmpeg and ffprobe are not installed"
)
COACH = 76561198000000400


def make(path: Path, *args: str, seconds: float = 2, size: str = "320x240") -> Path:
    """A test video: `testsrc` (and a tone with `audio`) encoded with the given arguments."""
    assert FFMPEG is not None
    inputs = ["-f", "lavfi", "-i", f"testsrc=size={size}:rate=30"]
    subprocess.run(
        [FFMPEG, "-v", "error", "-y", *inputs, "-t", str(seconds), *args, str(path)],
        check=True,
    )
    return path


def mp4(path: Path, **kwargs: Any) -> Path:
    return make(path, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast", **kwargs)


def webm(path: Path, **kwargs: Any) -> Path:
    return make(
        path, "-c:v", "libvpx-vp9", "-pix_fmt", "yuv420p", "-deadline", "realtime", **kwargs
    )


def tags(path: Path) -> dict[str, Any]:
    assert FFPROBE is not None
    done = subprocess.run(
        [FFPROBE, "-v", "error", "-show_entries", "format_tags:stream_tags", "-of", "json", path],
        check=True,
        capture_output=True,
    )
    found: dict[str, Any] = json.loads(done.stdout)
    return found


@pytest.fixture(autouse=True)
def tools(monkeypatch: pytest.MonkeyPatch) -> None:
    if FFMPEG and FFPROBE:
        monkeypatch.setenv("UNTRADED_FFMPEG", FFMPEG)
        monkeypatch.setenv("UNTRADED_FFPROBE", FFPROBE)


@needs_ffmpeg
def test_a_good_mp4_is_remuxed_without_its_metadata(tmp_path: Path) -> None:
    source = make(
        tmp_path / "in.mp4",
        "-f", "lavfi", "-i", "sine=frequency=440",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast", "-c:a", "aac",
        "-metadata", "title=secret", "-metadata", "location=+48.8566+002.3522/",
        "-metadata:s:v", "handler_name=PhoneCam",
        "-shortest",
    )  # fmt: skip
    assert "location" in json.dumps(tags(source))
    found = probe(source, "mp4", 30)
    assert (found.width, found.height, found.audio) == (320, 240, 1)
    assert 1.9 < found.duration < 2.2
    out = tmp_path / "out.mp4"
    remux(source, out, "mp4", found)
    kept = json.dumps(tags(out))
    assert "secret" not in kept
    assert "48.8566" not in kept
    assert "PhoneCam" not in kept
    assert "Lavf" not in kept  # no encoder tag either
    again = probe(out, "mp4", 30)
    assert (again.width, again.height, again.audio) == (320, 240, 1)
    # The index first: a browser starts playing before the end has arrived.
    head = out.read_bytes()[:4096]
    assert head.find(b"moov") < head.find(b"mdat") or b"mdat" not in head
    thumb = tmp_path / "thumb.jpg"
    thumbnail(out, thumb, "mp4", again.duration)
    assert thumb.read_bytes().startswith(b"\xff\xd8\xff")
    assert 0 < thumb.stat().st_size < clips.THUMBNAIL_MAX_BYTES


@needs_ffmpeg
def test_a_good_webm_passes(tmp_path: Path) -> None:
    source = webm(tmp_path / "in.webm")
    found = probe(source, "webm", 30)
    out = tmp_path / "out.webm"
    remux(source, out, "webm", found)
    assert probe(out, "webm", 30).width == 320
    thumbnail(out, tmp_path / "t.jpg", "webm", found.duration)


@needs_ffmpeg
@pytest.mark.parametrize(
    ("name", "kind", "build", "reason"),
    [
        ("mpeg4.mp4", "mp4", ["-c:v", "mpeg4"], "unsupported_codec"),
        (
            "444.mp4",
            "mp4",
            ["-c:v", "libx264", "-pix_fmt", "yuv444p", "-preset", "ultrafast"],
            "unsupported_codec",
        ),
        ("vp8.webm", "webm", ["-c:v", "libvpx", "-deadline", "realtime"], "unsupported_codec"),
        # A Matroska file is not a WebM, whatever its codec.
        ("vp9.mkv", "webm", ["-c:v", "libvpx-vp9", "-deadline", "realtime"], "not_a_video"),
    ],
)
def test_other_videos_are_refused(
    tmp_path: Path, name: str, kind: str, build: list[str], reason: str
) -> None:
    source = make(tmp_path / name, *build)
    with pytest.raises(Rejected) as refused:
        probe(source, kind, 30)
    assert refused.value.reason == reason


@needs_ffmpeg
def test_a_clip_too_long_or_too_small_is_refused(tmp_path: Path) -> None:
    long = mp4(tmp_path / "long.mp4", seconds=31, size="32x32")
    with pytest.raises(Rejected) as refused:
        probe(long, "mp4", 30)
    assert refused.value.reason == "too_long"
    assert probe(long, "mp4", 40).duration > 30
    tiny = mp4(tmp_path / "tiny.mp4", size="8x16")
    with pytest.raises(Rejected) as refused:
        probe(tiny, "mp4", 30)
    assert refused.value.reason == "bad_dimensions"


@needs_ffmpeg
@pytest.mark.parametrize(
    "content",
    [
        b"\x00\x00\x00\x18ftypisom" + bytes(5000),  # a header, then nothing
        b"\x00\x00\x00\x18ftypisom" + os.urandom(5000),
        b"\x00\x00\x00\x18ftypisom" + b"<script>alert(1)</script>" * 100,
    ],
)
def test_a_fake_mp4_is_refused(tmp_path: Path, content: bytes) -> None:
    fake = tmp_path / "fake.mp4"
    fake.write_bytes(content)
    with pytest.raises(Rejected) as refused:
        probe(fake, "mp4", 30)
    assert refused.value.reason in {"corrupt", "not_a_video"}


@needs_ffmpeg
def test_a_playlist_named_mp4_reads_no_other_file(tmp_path: Path) -> None:
    """The demuxer is forced and only local files are read: a playlist or a concat list posing
    as a clip neither fetches a URL nor opens another file."""
    secret = mp4(tmp_path / "secret.mp4")
    for content in (
        f"ffconcat version 1.0\nfile '{secret}'\n",
        "#EXTM3U\n#EXTINF:1,\nhttp://127.0.0.1:9/x.ts\n",
    ):
        fake = tmp_path / "fake.mp4"
        fake.write_text(content)
        with pytest.raises(Rejected):
            probe(fake, "mp4", 30)


# ---------------------------------------------------------------------------------------------
# The jobs, against PostgreSQL
# ---------------------------------------------------------------------------------------------


@pytest.fixture
def db(conn: psycopg.Connection[Any]) -> psycopg.Connection[Any]:
    conn.execute("TRUNCATE match, app_user, player, job, workspace CASCADE")
    return conn


def team_with_coach(db: psycopg.Connection[Any]) -> tuple[uuid.UUID, uuid.UUID]:
    """A team, and its coach's account."""
    user = db.execute(
        "INSERT INTO app_user (steam_id, display_name) VALUES (%s, 'Coach K') RETURNING id",
        (COACH,),
    ).fetchone()
    assert user is not None
    team = db.execute(
        "INSERT INTO workspace (kind, name, slug) VALUES ('team', 'T', 'team-c') RETURNING id"
    ).fetchone()
    assert team is not None
    role = db.execute(
        "INSERT INTO workspace_role (workspace_id, name, permissions) "
        "VALUES (%s, 'coach', ARRAY['stratbook.edit']) RETURNING id",
        (team[0],),
    ).fetchone()
    assert role is not None
    db.execute(
        "INSERT INTO membership (workspace_id, user_id, role_id) VALUES (%s, %s, %s)",
        (team[0], user[0], role[0]),
    )
    return uuid.UUID(str(team[0])), uuid.UUID(str(user[0]))


def pending(
    db: psycopg.Connection[Any], uploads: Path, source: Path, kind: str = "mp4"
) -> tuple[uuid.UUID, uuid.UUID, queue.Job]:
    """A clip as the API leaves it: its upload in the folder, its row `pending`."""
    team, user = team_with_coach(db)
    clip = uuid.uuid4()
    uploads.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, uploads / f"{clip}.{kind}")
    db.execute(
        "INSERT INTO team_clip (id, workspace_id, container, size_bytes, uploaded_by, "
        "uploader_name) VALUES (%s, %s, %s, %s, %s, 'Coach K')",
        (clip, team, kind, source.stat().st_size, user),
    )
    job = queue.Job(1, "ingest_clip", {"clip_id": str(clip), "file": f"{clip}.{kind}"}, 1, 3)
    return team, clip, job


@needs_ffmpeg
@pytest.mark.db
def test_a_clip_is_checked_stored_and_made_ready(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    store = LocalClipStore(tmp_path / "store")
    uploads = tmp_path / "uploads"
    team, clip, job = pending(db, uploads, mp4(tmp_path / "in.mp4"))
    IngestClipJob(store, uploads)(db, job)
    row = db.execute(
        "SELECT status, reason, video_key, thumb_key, width, height, duration_ms, sha256, "
        "size_bytes FROM team_clip WHERE id = %s",
        (clip,),
    ).fetchone()
    assert row is not None
    status, reason, video_key, thumb_key, width, height, duration, digest, size = row
    assert (status, reason, width, height) == ("ready", None, 320, 240)
    assert (video_key, thumb_key) == (
        store_clips.key(team, clip, "mp4"),
        store_clips.key(team, clip, "jpg"),
    )
    assert 1900 <= duration <= 2100
    video = store.local_file(video_key)
    assert video.stat().st_size == size
    assert clips.sha256(video) == digest
    assert store.local_file(thumb_key).read_bytes().startswith(b"\xff\xd8")
    assert list(uploads.iterdir()) == []


@needs_ffmpeg
@pytest.mark.db
def test_a_clip_that_fails_a_check_is_rejected(db: psycopg.Connection[Any], tmp_path: Path) -> None:
    store = LocalClipStore(tmp_path / "store")
    uploads = tmp_path / "uploads"
    _, clip, job = pending(db, uploads, make(tmp_path / "in.mp4", "-c:v", "mpeg4"))
    IngestClipJob(store, uploads)(db, job)
    assert db.execute("SELECT status, reason FROM team_clip WHERE id = %s", (clip,)).fetchone() == (
        "rejected",
        "unsupported_codec",
    )
    assert list(uploads.iterdir()) == []
    assert not (tmp_path / "store").exists()


@needs_ffmpeg
@pytest.mark.db
def test_a_clip_deleted_meanwhile_leaves_nothing(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    store = LocalClipStore(tmp_path / "store")
    uploads = tmp_path / "uploads"
    _, clip, job = pending(db, uploads, mp4(tmp_path / "in.mp4"))
    db.execute("DELETE FROM team_clip WHERE id = %s", (clip,))
    IngestClipJob(store, uploads)(db, job)
    assert list(uploads.iterdir()) == []
    assert not (tmp_path / "store").exists()


@pytest.mark.db
def test_a_clip_upload_name_cannot_leave_the_uploads(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    store = LocalClipStore(tmp_path / "store")
    _, clip, _ = pending(db, tmp_path / "uploads", _blank(tmp_path))
    for name in ("../store/x.mp4", f"{clip}.html", "x.mp4"):
        escape = queue.Job(1, "ingest_clip", {"clip_id": str(clip), "file": name}, 1, 3)
        with pytest.raises(ValueError, match="invalid clip file name"):
            IngestClipJob(store, tmp_path / "uploads")(db, escape)


def _blank(tmp_path: Path) -> Path:
    path = tmp_path / "blank.mp4"
    path.write_bytes(b"\x00\x00\x00\x18ftypisom")
    return path


@pytest.mark.db
def test_a_dead_clip_is_rejected_and_its_upload_goes(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    uploads = tmp_path / "uploads"
    _, clip, job = pending(db, uploads, _blank(tmp_path))

    def broken(conn: psycopg.Connection[Any], job: queue.Job) -> None:
        raise RuntimeError("ffprobe is missing")

    db.execute(
        "INSERT INTO job (kind, payload, max_attempts) VALUES ('ingest_clip', %s, 1)",
        (json.dumps(job.payload),),
    )
    worker = Worker("", {"ingest_clip": broken}, on_dead={"ingest_clip": ClipFailed(uploads)})
    assert worker.step(db)
    assert db.execute("SELECT status, reason FROM team_clip WHERE id = %s", (clip,)).fetchone() == (
        "rejected",
        "failed",
    )
    assert list(uploads.iterdir()) == []


@pytest.mark.db
def test_the_files_of_deleted_clips_go(db: psycopg.Connection[Any], tmp_path: Path) -> None:
    store = LocalClipStore(tmp_path / "store")
    team, clip = uuid.uuid4(), uuid.uuid4()
    keys = [store_clips.key(team, clip, e) for e in ("mp4", "jpg")]
    for key in keys:
        store.put(key, _blank(tmp_path))
    other = store_clips.key(team, uuid.uuid4(), "mp4")
    store.put(other, _blank(tmp_path))
    DeleteClipFilesJob(store)(db, queue.Job(1, "delete_clip_files", {"keys": keys}, 1, 10))
    for key in keys:
        with pytest.raises(store_clips.ClipMissingError):
            store.local_file(key)
    assert store.local_file(other).exists()
    bad = queue.Job(1, "delete_clip_files", {"keys": ["matches/x/rounds.parquet"]}, 1, 10)
    with pytest.raises(ValueError, match="invalid clip key"):
        DeleteClipFilesJob(store)(db, bad)


@pytest.mark.db
def test_an_erased_sender_leaves_the_clip_unsigned(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    _, clip, _ = pending(db, tmp_path / "uploads", _blank(tmp_path))
    erase_player(db, LocalStore(tmp_path / "s"), COACH)
    assert db.execute(
        "SELECT status, uploaded_by, uploader_name FROM team_clip WHERE id = %s", (clip,)
    ).fetchone() == ("pending", None, None)
