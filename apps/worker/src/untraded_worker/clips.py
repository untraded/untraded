# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A team's clips (stratbook): `ingest_clip` and `delete_clip_files`.

`ingest_clip` (payload `{"clip_id": "<uuid>", "file": "<name>"}`): a clip a member sent
(`POST /teams/{slug}/clips`), which the API wrote to the uploads directory after checking its
first bytes. The worker:

1. reads it with ffprobe, the demuxer forced to the container the API saw (`mov` for MP4,
   `matroska` for WebM, whose header must say `webm`), local files only: one video track, H.264
   in MP4 or VP9 in WebM, in a pixel format browsers decode (4:2:0, 8 bits); 16 to 3,840 pixels a
   side and 4K at most; 30 seconds at most (`UNTRADED_CLIP_MAX_SECONDS`);
2. remuxes it **without re-encoding** (`-c copy`) into a new file of the same container: the
   first video track and the first audio track browsers play, nothing else, no metadata (a
   phone's location, the software's name), no chapters or attachments; an MP4 gets its index
   first (`faststart`), so that it starts playing before it is all loaded;
3. checks the new file the same way, and makes a thumbnail from one frame (JPEG, 320 pixels wide
   at most);
4. stores both (`untraded_store.clips`, under `clips/{team}/{clip}`), then makes the clip
   `ready` with its sha256, size, duration and dimensions.

A file that fails a check makes the clip `rejected` with a code the site shows (`not_a_video`,
`corrupt`, `unsupported_codec`, `too_long`, `bad_dimensions`); the upload goes either way. A clip
deleted meanwhile is dropped, its stored files with it.

ffmpeg and ffprobe come with the worker's image (`apps/worker/Dockerfile`; `UNTRADED_FFMPEG`,
`UNTRADED_FFPROBE` name others). They read files from strangers: each run has a deadline and
reads local files only; only the thumbnail decodes a frame.

`delete_clip_files` (payload `{"keys": [...]}`): the files of clip rows the database deleted (a
member, or the team's deletion), queued by migration 0021's trigger.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import subprocess
import tempfile
import uuid
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import psycopg

from untraded_store import clips
from untraded_store.clips import ClipStore
from untraded_worker.queue import Job

log = logging.getLogger("untraded.worker")

DEMUXER = {"mp4": "mov", "webm": "matroska"}
VIDEO_CODEC = {"mp4": "h264", "webm": "vp9"}
AUDIO_CODECS = {"mp4": frozenset({"aac", "mp3"}), "webm": frozenset({"opus", "vorbis"})}
PIXEL_FORMATS = {"h264": frozenset({"yuv420p", "yuvj420p"}), "vp9": frozenset({"yuv420p"})}
MIN_SIDE = 16
MAX_SIDE = 3840
MAX_PIXELS = 3840 * 2160
TOLERANCE_SECONDS = 0.5
"""A 30-second recording often lasts a few frames more."""
THUMBNAIL_WIDTH = 320
THUMBNAIL_MAX_BYTES = 500_000
TIMEOUT_SECONDS = 60.0
FILE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(mp4|webm)")


def max_seconds() -> float:
    """`UNTRADED_CLIP_MAX_SECONDS`: the longest clip accepted."""
    return float(os.environ.get("UNTRADED_CLIP_MAX_SECONDS", "30"))


def tool(name: str) -> str:
    return os.environ.get(f"UNTRADED_{name.upper()}") or name


class Rejected(Exception):  # noqa: N818 (a refusal, not an error: the job succeeds)
    def __init__(self, reason: str, detail: str = "") -> None:
        super().__init__(f"{reason}: {detail}" if detail else reason)
        self.reason = reason


@dataclass(frozen=True)
class Probe:
    duration: float
    width: int
    height: int
    video: int
    """The index of the video track."""
    audio: int | None
    """The index of the audio track kept, if any."""


def _run(command: list[str]) -> subprocess.CompletedProcess[bytes]:
    try:
        return subprocess.run(
            command, capture_output=True, timeout=TIMEOUT_SECONDS, check=False, stdin=None
        )
    except subprocess.TimeoutExpired:
        raise Rejected("corrupt", f"{Path(command[0]).name} ran out of time") from None


def _is_webm(path: Path) -> bool:
    """Whether the EBML header's DocType is `webm` (a Matroska `.mkv` says `matroska`)."""
    with path.open("rb") as file:
        head = file.read(64)
    return b"\x42\x82" in head and b"webm" in head and b"matroska" not in head


def probe(path: Path, kind: str, longest: float) -> Probe:
    """What ffprobe reads of the clip, checked (`Rejected` otherwise)."""
    if kind == "webm" and not _is_webm(path):
        raise Rejected("not_a_video", "not a WebM file")
    done = _run(
        [
            tool("ffprobe"),
            "-v",
            "error",
            "-protocol_whitelist",
            "file",
            "-f",
            DEMUXER[kind],
            "-show_entries",
            "format=duration:stream=index,codec_type,codec_name,pix_fmt,width,height,duration"
            ":stream_disposition=attached_pic",
            "-of",
            "json",
            str(path),
        ]
    )
    if done.returncode != 0:
        raise Rejected("corrupt", done.stderr.decode(errors="replace")[:500])
    try:
        found = json.loads(done.stdout)
    except ValueError:
        raise Rejected("corrupt", "unreadable probe") from None
    streams: list[dict[str, Any]] = found.get("streams") or []
    videos = [
        s
        for s in streams
        if s.get("codec_type") == "video"
        and not (s.get("disposition") or {}).get("attached_pic")  # an MP4's cover image
    ]
    if not videos:
        raise Rejected("not_a_video", "no video track")
    video = videos[0]
    codec = video.get("codec_name")
    if codec != VIDEO_CODEC[kind] or video.get("pix_fmt") not in PIXEL_FORMATS[codec]:
        raise Rejected("unsupported_codec", f"{codec} {video.get('pix_fmt')}")
    width, height = int(video.get("width") or 0), int(video.get("height") or 0)
    if (
        min(width, height) < MIN_SIDE
        or max(width, height) > MAX_SIDE
        or width * height > MAX_PIXELS
    ):
        raise Rejected("bad_dimensions", f"{width}x{height}")
    durations = [
        float(d)
        for d in ((found.get("format") or {}).get("duration"), video.get("duration"))
        if d not in (None, "N/A")
    ]
    if not durations or max(durations) <= 0:
        raise Rejected("corrupt", "no duration")
    if max(durations) > longest + TOLERANCE_SECONDS:
        raise Rejected("too_long", f"{max(durations):.1f} s")
    audio = next(
        (
            int(s["index"])
            for s in streams
            if s.get("codec_type") == "audio" and s.get("codec_name") in AUDIO_CODECS[kind]
        ),
        None,
    )
    return Probe(
        duration=max(durations), width=width, height=height, video=int(video["index"]), audio=audio
    )


def remux(source: Path, target: Path, kind: str, found: Probe) -> None:
    """Copies the kept tracks into a new file, without re-encoding them or keeping any
    metadata."""
    tracks = ["-map", f"0:{found.video}"]
    if found.audio is not None:
        tracks += ["-map", f"0:{found.audio}"]
    done = _run(
        [
            tool("ffmpeg"),
            "-nostdin",
            "-v",
            "error",
            "-protocol_whitelist",
            "file",
            "-f",
            DEMUXER[kind],
            "-i",
            str(source),
            *tracks,
            "-c",
            "copy",
            "-map_metadata",
            "-1",
            "-map_metadata:s",
            "-1",
            "-map_chapters",
            "-1",
            "-fflags",
            "+bitexact",
            *(["-movflags", "+faststart"] if kind == "mp4" else []),
            "-f",
            kind,
            "-y",
            str(target),
        ]
    )
    if done.returncode != 0 or not target.is_file():
        raise Rejected("corrupt", done.stderr.decode(errors="replace")[:500])


def thumbnail(source: Path, target: Path, kind: str, duration: float) -> None:
    """One frame, at one second (or the middle of a shorter clip), as a small JPEG."""
    done = _run(
        [
            tool("ffmpeg"),
            "-nostdin",
            "-v",
            "error",
            "-protocol_whitelist",
            "file",
            "-threads",
            "2",
            "-ss",
            f"{min(1.0, duration / 2):.3f}",
            "-f",
            DEMUXER[kind],
            "-i",
            str(source),
            "-frames:v",
            "1",
            "-vf",
            f"scale='min({THUMBNAIL_WIDTH},iw)':-2",
            "-q:v",
            "5",
            "-map_metadata",
            "-1",
            "-fflags",
            "+bitexact",
            "-f",
            "image2",
            "-c:v",
            "mjpeg",
            "-y",
            str(target),
        ]
    )
    if done.returncode != 0 or not target.is_file() or target.stat().st_size == 0:
        raise Rejected("corrupt", done.stderr.decode(errors="replace")[:500])
    if target.stat().st_size > THUMBNAIL_MAX_BYTES:
        raise Rejected("corrupt", "thumbnail too large")


def sha256(path: Path) -> str:
    found = hashlib.sha256()
    with path.open("rb") as file:
        while chunk := file.read(1 << 20):
            found.update(chunk)
    return found.hexdigest()


def reject(conn: psycopg.Connection[Any], clip: uuid.UUID, reason: str) -> None:
    conn.execute(
        "UPDATE team_clip SET status = 'rejected', reason = %s "
        "WHERE id = %s AND status = 'pending'",
        (reason, clip),
    )


def upload_file(uploads: Path, job: Job) -> Path:
    name = str(job.payload["file"])
    if FILE.fullmatch(name) is None:
        raise ValueError(f"invalid clip file name: {name!r}")
    return uploads / name


@dataclass(frozen=True)
class IngestClipJob:
    store: ClipStore
    uploads: Path
    longest: float = 30.0

    def __call__(self, conn: psycopg.Connection[Any], job: Job) -> None:
        clip = uuid.UUID(str(job.payload["clip_id"]))
        path = upload_file(self.uploads, job)
        row = conn.execute(
            "SELECT workspace_id, container, status FROM team_clip WHERE id = %s", (clip,)
        ).fetchone()
        if row is None or row[2] != "pending":
            path.unlink(missing_ok=True)  # deleted meanwhile, or already done
            return
        team, kind = uuid.UUID(str(row[0])), str(row[1])
        if path.suffix != f".{kind}":
            raise ValueError(f"clip {clip} is a {kind}, its file {path.name}")
        if not path.exists():
            raise FileNotFoundError(f"clip upload {path.name} is missing")
        with tempfile.TemporaryDirectory(prefix="untraded-clip-") as tmp:
            out, thumb = Path(tmp) / f"clip.{kind}", Path(tmp) / "thumb.jpg"
            try:
                found = probe(path, kind, self.longest)
                remux(path, out, kind, found)
                found = probe(out, kind, self.longest)
                thumbnail(out, thumb, kind, found.duration)
            except Rejected as refused:
                log.info("clip %s refused: %s", clip, refused)
                reject(conn, clip, refused.reason)
                path.unlink(missing_ok=True)
                return
            video_key = clips.key(team, clip, kind)
            thumb_key = clips.key(team, clip, "jpg")
            self.store.put(video_key, out)
            self.store.put(thumb_key, thumb)
            ready = conn.execute(
                "UPDATE team_clip SET status = 'ready', video_key = %s, thumb_key = %s, "
                "sha256 = %s, size_bytes = %s, duration_ms = %s, width = %s, height = %s, "
                "ready_at = now() WHERE id = %s AND status = 'pending' RETURNING id",
                (
                    video_key,
                    thumb_key,
                    sha256(out),
                    out.stat().st_size,
                    max(1, round(found.duration * 1000)),
                    found.width,
                    found.height,
                    clip,
                ),
            ).fetchone()
        if ready is None:  # deleted while it was checked: its files go too
            self.store.delete(video_key)
            self.store.delete(thumb_key)
        path.unlink(missing_ok=True)  # last: a file deletion is not transactional


@dataclass(frozen=True)
class ClipFailed:
    """When `ingest_clip` gives up: the clip is rejected (`failed`), and its upload goes."""

    uploads: Path

    def __call__(self, conn: psycopg.Connection[Any], job: Job, error: str) -> None:
        reject(conn, uuid.UUID(str(job.payload["clip_id"])), "failed")
        with suppress(ValueError):
            upload_file(self.uploads, job).unlink(missing_ok=True)


@dataclass(frozen=True)
class DeleteClipFilesJob:
    store: ClipStore

    def __call__(self, conn: psycopg.Connection[Any], job: Job) -> None:
        keys = [clips.check_key(str(k)) for k in job.payload.get("keys") or []]
        for key in keys:
            self.store.delete(key)
        log.info("%s clip file(s) deleted", len(keys))
