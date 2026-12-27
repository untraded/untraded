# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A team's clips in the worker: the checks of `probe`, the remux without metadata, the
thumbnail, and the jobs `ingest_clip` and `delete_clip_files` (PostgreSQL: marked `db`).

The videos are made by ffmpeg at test time (skipped without it; `UNTRADED_FFMPEG` names it)."""

from __future__ import annotations

import json
import os
import shutil
import struct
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
from untraded_worker.jobs import handlers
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


def streams(path: Path) -> list[str]:
    assert FFPROBE is not None
    done = subprocess.run(
        [FFPROBE, "-v", "error", "-show_entries", "stream=codec_type", "-of", "json", path],
        check=True,
        capture_output=True,
    )
    return [s["codec_type"] for s in json.loads(done.stdout)["streams"]]


def repeat_sample(source: Path, target: Path, times: int) -> None:
    """`source` (a one-frame MP4, its index after its data) with a sample table that points
    `times` samples at the same bytes: a copy would write them `times` times."""

    def parse(data: bytes) -> list[list[Any]]:
        boxes, i = [], 0
        while i < len(data):
            size, kind = struct.unpack(">I4s", data[i : i + 8])
            body = data[i + 8 : i + size]
            nested = kind in {b"moov", b"trak", b"mdia", b"minf", b"stbl"}
            boxes.append([kind, parse(body) if nested else body])
            i += size
        return boxes

    def write(boxes: list[list[Any]]) -> bytes:
        out = b""
        for kind, body in boxes:
            payload = write(body) if isinstance(body, list) else body
            out += struct.pack(">I4s", len(payload) + 8, kind) + payload
        return out

    def find(boxes: list[list[Any]], kind: bytes) -> Any:
        return next(body for k, body in boxes if k == kind)

    top = parse(source.read_bytes())
    trak = find(find(top, b"moov"), b"trak")
    mdia = find(trak, b"mdia")
    stbl = find(find(mdia, b"minf"), b"stbl")
    stsz, stco = find(stbl, b"stsz"), find(stbl, b"stco")
    fixed, _ = struct.unpack(">II", stsz[4:12])
    size = fixed or struct.unpack(">I", stsz[12:16])[0]
    offset = struct.unpack(">I", stco[8:12])[0]
    table = {
        b"stts": struct.pack(">IIII", 0, 1, times, 1),
        b"stsc": struct.pack(">IIIII", 0, 1, 1, 1, 1),
        b"stsz": struct.pack(">III", 0, size, times),
        b"stco": struct.pack(">II", 0, times) + struct.pack(">I", offset) * times,
    }
    stbl[:] = [[k, table.get(k, b)] for k, b in stbl if k not in {b"stss", b"ctts", b"sdtp"}]
    trak[:] = [box for box in trak if box[0] != b"edts"]
    for box in mdia:
        if box[0] == b"mdhd" and box[1][0] == 0:
            box[1] = box[1][:12] + struct.pack(">II", 2_000_000_000, times) + box[1][20:]
    target.write_bytes(write(top))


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
    assert (found.width, found.height) == (320, 240)
    assert 1.9 < found.duration < 2.2
    out = tmp_path / "out.mp4"
    remux(source, out, "mp4", found)
    kept = json.dumps(tags(out))
    assert "secret" not in kept
    assert "48.8566" not in kept
    assert "PhoneCam" not in kept
    assert "Lavf" not in kept  # no encoder tag either
    assert "audio" not in streams(out)  # no sound: it can carry voices
    again = probe(out, "mp4", 30)
    assert (again.width, again.height) == (320, 240)
    # The index first: a browser starts playing before the end has arrived.
    head = out.read_bytes()[:4096]
    assert head.find(b"moov") < head.find(b"mdat") or b"mdat" not in head
    thumb = tmp_path / "thumb.jpg"
    thumbnail(out, thumb, "mp4", again.duration)
    assert thumb.read_bytes().startswith(b"\xff\xd8\xff")
    assert 0 < thumb.stat().st_size < clips.THUMBNAIL_MAX_BYTES


@needs_ffmpeg
def test_a_crafted_sample_table_cannot_make_the_copy_grow(tmp_path: Path) -> None:
    """A review found it: every sample pointing at the same bytes, a copy writes them again and
    again (800 kB became 577 MB). The frame count refuses it, and the copy is capped anyway."""
    one = mp4(tmp_path / "one.mp4", seconds=0.04)
    crafted = tmp_path / "crafted.mp4"
    repeat_sample(one, crafted, 20_000)
    with pytest.raises(Rejected) as refused:
        probe(crafted, "mp4", 30)
    assert refused.value.reason == "corrupt"
    out = tmp_path / "out.mp4"
    forced = clips.Probe(duration=1.0, width=320, height=240, video=0)
    with pytest.raises(Rejected, match="corrupt"):
        remux(crafted, out, "mp4", forced)
    assert not out.exists() or out.stat().st_size < crafted.stat().st_size + 2 * clips.GROWTH_BYTES


@needs_ffmpeg
@pytest.mark.parametrize(
    "extra",
    [
        # MP3 sound, AAC sound beside the video: dropped, not refused.
        ["-f", "lavfi", "-i", "sine", "-c:a", "libmp3lame", "-shortest"],
        ["-f", "lavfi", "-i", "sine", "-map", "0", "-map", "1", "-c:a", "aac", "-shortest"],
    ],
)  # fmt: skip
def test_what_a_recording_carries_besides_is_dropped(tmp_path: Path, extra: list[str]) -> None:
    source = make(
        tmp_path / "in.mp4", *extra, "-c:v:0", "libx264", "-pix_fmt:v:0", "yuv420p",
        "-preset", "ultrafast",
    )  # fmt: skip
    found = probe(source, "mp4", 30)
    out = tmp_path / "out.mp4"
    remux(source, out, "mp4", found)
    assert streams(out) == ["video"]
    thumbnail(out, tmp_path / "t.jpg", "mp4", probe(out, "mp4", 30).duration)


@needs_ffmpeg
def test_a_cover_image_is_dropped(tmp_path: Path) -> None:
    assert FFMPEG is not None
    plain, cover = mp4(tmp_path / "plain.mp4"), tmp_path / "cover.jpg"
    subprocess.run(
        [FFMPEG, "-v", "error", "-f", "lavfi", "-i", "color=red:size=64x64", "-frames:v", "1",
         str(cover)],
        check=True,
    )  # fmt: skip
    source = tmp_path / "in.mp4"
    subprocess.run(
        [FFMPEG, "-v", "error", "-i", str(plain), "-i", str(cover), "-map", "0", "-map", "1",
         "-c", "copy", "-disposition:v:1", "attached_pic", str(source)],
        check=True,
    )  # fmt: skip
    found = probe(source, "mp4", 30)
    assert found.video == 0
    out = tmp_path / "out.mp4"
    remux(source, out, "mp4", found)
    assert streams(out) == ["video"]
    thumbnail(out, tmp_path / "t.jpg", "mp4", found.duration)


@needs_ffmpeg
def test_an_open_gop_clip_keeps_its_recovery_points(tmp_path: Path) -> None:
    """Its keyframes after the first are decodable through their SEI only: seeking (the
    thumbnail at one second) must still give a frame."""
    source = mp4(tmp_path / "in.mp4", seconds=3)
    open_gop = make(
        tmp_path / "open.mp4", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast",
        "-x264-params", "open-gop=1:keyint=20", seconds=3,
    )  # fmt: skip
    for clip in (source, open_gop):
        out = tmp_path / f"out-{clip.name}"
        remux(clip, out, "mp4", probe(clip, "mp4", 30))
        thumbnail(out, tmp_path / f"{clip.name}.jpg", "mp4", 3.0)
        # The stream's SEI messages stay (x264 writes its settings in one): never filtered.
        assert b"x264 - core" in out.read_bytes()


@needs_ffmpeg
def test_a_subtitle_track_is_dropped(tmp_path: Path) -> None:
    subtitles = tmp_path / "s.srt"
    subtitles.write_text("1\n00:00:00,000 --> 00:00:01,000\nhello\n", encoding="utf-8")
    source = make(
        tmp_path / "in.mp4", "-i", str(subtitles), "-map", "0", "-map", "1",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast",
        "-c:s", "mov_text", "-t", "2",
    )  # fmt: skip
    assert "subtitle" in streams(source)
    found = probe(source, "mp4", 30)
    out = tmp_path / "out.mp4"
    remux(source, out, "mp4", found)
    assert streams(out) == ["video"]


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
        "VALUES (%s, 'coach', ARRAY['matches.read', 'stratbook.edit']) RETURNING id",
        (team[0],),
    ).fetchone()
    assert role is not None
    db.execute(
        "INSERT INTO membership (workspace_id, user_id, role_id) VALUES (%s, %s, %s)",
        (team[0], user[0], role[0]),
    )
    db.execute("SELECT record_team_agreement(%s, %s, '1', 'test')", (team[0], user[0]))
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
    payload = {"clip_id": str(clip), "team_id": str(team), "file": f"{clip}.{kind}"}
    job = queue.Job(1, "ingest_clip", payload, 1, 8)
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
    assert db.execute("SELECT count(*) FROM job").fetchone() == (0,)  # nothing was stored


def deletions(db: psycopg.Connection[Any]) -> list[list[str]]:
    rows = db.execute("SELECT payload FROM job WHERE kind = 'delete_clip_files'").fetchall()
    return [sorted(r[0]["keys"]) for r in rows]


@needs_ffmpeg
@pytest.mark.db
def test_a_clip_deleted_while_checked_has_its_files_queued(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    uploads = tmp_path / "uploads"
    team, clip, job = pending(db, uploads, mp4(tmp_path / "in.mp4"))
    inner = LocalClipStore(tmp_path / "store")

    class DeletedMeanwhile:
        def put(self, key: str, source: Path) -> None:
            inner.put(key, source)
            db.execute("DELETE FROM team_clip WHERE id = %s", (clip,))

        def local_file(self, key: str) -> Path:
            return inner.local_file(key)

        def delete(self, key: str) -> None:
            inner.delete(key)

        def delete_many(self, keys: list[str]) -> None:
            inner.delete_many(keys)

    IngestClipJob(DeletedMeanwhile(), uploads)(db, job)
    assert deletions(db) == [sorted(store_clips.key(team, clip, e) for e in ("jpg", "mp4"))]
    assert list(uploads.iterdir()) == []


@pytest.mark.db
def test_a_retry_after_a_deletion_queues_what_an_attempt_stored(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    uploads = tmp_path / "uploads"
    team, clip, job = pending(db, uploads, _blank(tmp_path))
    db.execute("DELETE FROM team_clip WHERE id = %s", (clip,))
    again = queue.Job(job.id, job.kind, job.payload, 2, 8)
    IngestClipJob(LocalClipStore(tmp_path / "store"), uploads)(db, again)
    assert deletions(db) == [sorted(store_clips.key(team, clip, e) for e in ("jpg", "mp4"))]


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
    # What an attempt may have stored before failing goes too.
    team = db.execute("SELECT workspace_id FROM team_clip WHERE id = %s", (clip,)).fetchone()
    assert team is not None
    assert deletions(db) == [sorted(store_clips.key(team[0], clip, e) for e in ("jpg", "mp4"))]


@pytest.mark.db
def test_a_worker_without_a_clip_store_rejects_rather_than_waits(
    db: psycopg.Connection[Any], tmp_path: Path
) -> None:
    uploads = tmp_path / "uploads"
    _, _, job = pending(db, uploads, _blank(tmp_path))
    found = handlers(LocalStore(tmp_path / "s"), uploads, None)
    with pytest.raises(RuntimeError, match="no clip store"):
        found["ingest_clip"](db, job)
    assert "delete_clip_files" in found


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
