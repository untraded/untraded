# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""A team's clips (stratbook): `ingest_clip` and `delete_clip_files`.

`ingest_clip` (payload `{"clip_id": "<uuid>", "team_id": "<uuid>", "file": "<name>"}`): a clip a
member sent (`POST /teams/{slug}/clips`), which the API wrote to the uploads directory after
checking its first bytes. The worker:

1. reads it with ffprobe, the demuxer forced to the container the API saw (`mov` for MP4,
   `matroska` for WebM, whose header must say `webm`), local files only, a few decoders allowed
   (`DECODERS`): one video track, H.264 in MP4 or VP9 in WebM, in a pixel format browsers
   decode (4:2:0, 8 bits); 16 to 3,840 pixels a side and 4K at most; 30 seconds at most
   (`UNTRADED_CLIP_MAX_SECONDS`); no more frames than 240 a second would give;
2. remuxes it **without re-encoding** (`-c copy`) into a new file of the same container: the
   first video track only (no sound: a recording's sound can carry the players' voices), no
   metadata (a phone's location, the software's name), no chapters or attachments (the H.264
   stream's own SEI messages stay: an open-GOP clip needs its recovery points); an MP4 gets its
   index first (`faststart`), so that it starts playing before it is all loaded. The new file
   may not be larger than the upload (plus 1 MB): a crafted sample table cannot make it grow;
3. checks the new file the same way, and makes a thumbnail from one frame (JPEG, 320 pixels wide
   at most);
4. stores both (`untraded_store.clips`, under `clips/{team}/{clip}`), then makes the clip
   `ready` with its sha256, size, duration and dimensions.

A file that fails a check makes the clip `rejected` with a code the site shows (`not_a_video`,
`corrupt`, `unsupported_codec`, `too_long`, `bad_dimensions`); the upload goes either way. Files
that could have been stored for a clip that is deleted meanwhile, or whose job gives up, are
queued for deletion (`delete_clip_files`): nothing outlives its row.

ffmpeg and ffprobe come with the worker's image (`apps/worker/Dockerfile`; `UNTRADED_FFMPEG`,
`UNTRADED_FFPROBE` name others). They read files from strangers, so each run has a deadline,
an empty environment (no database address), and on Linux limits on the size of the files it
writes, its memory and its CPU time.

`delete_clip_files` (payload `{"keys": [...]}`): the files of clip rows the database deleted (a
member, or the team's deletion), queued by migration 0022's trigger, and those above.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import subprocess
import sys
import tempfile
import uuid
from collections.abc import Callable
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
DECODERS = "h264,vp9,aac,mp3float,mp3,opus,vorbis,mjpeg,png,mov_text"
"""The only decoders ffprobe and ffmpeg may open on a clip (decoder names, not codecs): its video,
and what a recording often carries besides, which the remux drops: sound, a cover image, a
subtitle track. A track in another codec refuses the clip."""
PIXEL_FORMATS = {"h264": frozenset({"yuv420p", "yuvj420p"}), "vp9": frozenset({"yuv420p"})}
MIN_SIDE = 16
MAX_SIDE = 3840
MAX_PIXELS = 3840 * 2160
MAX_FPS = 240
TOLERANCE_SECONDS = 0.5
"""A 30-second recording often lasts a few frames more."""
THUMBNAIL_WIDTH = 320
THUMBNAIL_MAX_BYTES = 500_000
GROWTH_BYTES = 1_000_000
"""How much larger than the upload the remuxed file may be (its index moves, never grows much)."""
TIMEOUT_SECONDS = 60.0
CPU_SECONDS = 120
MEMORY_BYTES = 2_000_000_000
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


def _environment() -> dict[str, str]:
    """What the tools inherit: the path to run them, nothing else (no database address)."""
    kept = {"PATH": os.environ.get("PATH", ""), "LC_ALL": "C", "MALLOC_ARENA_MAX": "2"}
    if "SYSTEMROOT" in os.environ:  # Windows needs it to start a process
        kept["SYSTEMROOT"] = os.environ["SYSTEMROOT"]
    return kept


def _limits(file_bytes: int) -> Callable[[], None] | None:
    """Limits for the tool's process (Linux): files of `file_bytes` at most (it is killed beyond),
    memory and CPU time."""
    if sys.platform == "win32":
        return None
    import resource

    def apply() -> None:
        resource.setrlimit(resource.RLIMIT_FSIZE, (file_bytes, file_bytes))
        resource.setrlimit(resource.RLIMIT_AS, (MEMORY_BYTES, MEMORY_BYTES))
        resource.setrlimit(resource.RLIMIT_CPU, (CPU_SECONDS, CPU_SECONDS))

    return apply


def _run(command: list[str], file_bytes: int = 1_000_000) -> subprocess.CompletedProcess[bytes]:
    try:
        # `preexec_fn` is safe here: the worker runs its jobs on one thread.
        return subprocess.run(
            command,
            capture_output=True,
            timeout=TIMEOUT_SECONDS,
            check=False,
            stdin=subprocess.DEVNULL,
            env=_environment(),
            preexec_fn=_limits(file_bytes),
        )
    except subprocess.TimeoutExpired:
        raise Rejected("corrupt", f"{Path(command[0]).name} ran out of time") from None


def _input(kind: str, path: Path) -> list[str]:
    """The arguments that open a clip: local files only, its demuxer, two decoders."""
    return [
        "-protocol_whitelist",
        "file",
        "-codec_whitelist",
        DECODERS,
        "-f",
        DEMUXER[kind],
        "-i",
        str(path),
    ]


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
            "-threads",
            "1",
            "-count_packets",
            "-show_entries",
            "format=duration:stream=index,codec_type,codec_name,pix_fmt,width,height,duration,"
            "nb_read_packets:stream_disposition=attached_pic",
            "-of",
            "json",
            *_input(kind, path)[:-2],
            str(path),
        ]
    )
    if done.returncode != 0:
        said = done.stderr.decode(errors="replace")
        reason = "unsupported_codec" if "not on whitelist" in said else "corrupt"
        raise Rejected(reason, said[:500])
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
    duration = max(durations)
    if duration > longest + TOLERANCE_SECONDS:
        raise Rejected("too_long", f"{duration:.1f} s")
    frames = int(video.get("nb_read_packets") or 0)
    if frames <= 0 or frames > (max(duration, 1.0) + TOLERANCE_SECONDS) * MAX_FPS:
        raise Rejected("corrupt", f"{frames} frames in {duration:.3f} s")
    return Probe(duration=duration, width=width, height=height, video=int(video["index"]))


def remux(source: Path, target: Path, kind: str, found: Probe) -> None:
    """Copies the video track into a new file, without re-encoding it or keeping any metadata,
    no larger than `source` (plus `GROWTH_BYTES`)."""
    limit = source.stat().st_size + GROWTH_BYTES
    done = _run(
        [
            tool("ffmpeg"),
            "-nostdin",
            "-v",
            "error",
            *_input(kind, source),
            "-map",
            f"0:{found.video}",
            "-c",
            "copy",
            "-an",
            "-sn",
            "-dn",
            "-map_metadata",
            "-1",
            "-map_metadata:s",
            "-1",
            "-map_chapters",
            "-1",
            "-fflags",
            "+bitexact",
            *(["-movflags", "+faststart"] if kind == "mp4" else []),
            "-fs",
            str(limit),
            "-f",
            kind,
            "-y",
            str(target),
        ],
        file_bytes=limit,
    )
    if done.returncode != 0 or not target.is_file():
        raise Rejected("corrupt", done.stderr.decode(errors="replace")[:500])
    if target.stat().st_size >= limit:  # `-fs` stopped it: the file wanted to grow
        raise Rejected("corrupt", "the remuxed file grew")


def thumbnail(source: Path, target: Path, kind: str, duration: float) -> None:
    """One frame, at one second (or the middle of a shorter clip), as a small JPEG."""
    done = _run(
        [
            tool("ffmpeg"),
            "-nostdin",
            "-v",
            "error",
            "-threads",
            "2",
            "-ss",
            f"{min(1.0, duration / 2):.3f}",
            *_input(kind, source),
            "-frames:v",
            "1",
            "-threads",
            "1",
            "-filter_threads",
            "1",
            "-vf",
            # Full-range 4:2:0, as JPEG wants it, whatever range the video says.
            f"scale='min({THUMBNAIL_WIDTH},iw)':-2:out_range=full,format=yuvj420p",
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
        ],
        file_bytes=THUMBNAIL_MAX_BYTES * 2,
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


def possible_keys(job: Job) -> list[str]:
    """The keys an attempt of this job may have stored (none if the job does not say its team)."""
    team = job.payload.get("team_id")
    if not team:
        return []
    clip, kind = uuid.UUID(str(job.payload["clip_id"])), Path(str(job.payload["file"])).suffix
    return [clips.key(uuid.UUID(str(team)), clip, e) for e in (kind.lstrip("."), "jpg")]


def queue_deletion(conn: psycopg.Connection[Any], keys: list[str]) -> None:
    """Queues the deletion of `keys` (`delete_clip_files`): it commits with the job, and retries
    on its own while the store is down."""
    if keys:
        conn.execute(
            "INSERT INTO job (kind, payload, max_attempts) VALUES ('delete_clip_files', %s, 100)",
            (json.dumps({"keys": sorted(keys)}),),
        )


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
            if row is None and job.attempts > 1:
                # Deleted after an earlier attempt stored something.
                queue_deletion(conn, possible_keys(job))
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
        if ready is None:
            still = conn.execute("SELECT 1 FROM team_clip WHERE id = %s", (clip,)).fetchone()
            if still is None:  # deleted while it was checked: its files go too
                queue_deletion(conn, [video_key, thumb_key])
        path.unlink(missing_ok=True)  # last: a file deletion is not transactional


@dataclass(frozen=True)
class ClipFailed:
    """When `ingest_clip` gives up: the clip is rejected (`failed`), what an attempt may have
    stored is queued for deletion, and its upload goes."""

    uploads: Path

    def __call__(self, conn: psycopg.Connection[Any], job: Job, error: str) -> None:
        reject(conn, uuid.UUID(str(job.payload["clip_id"])), "failed")
        with suppress(ValueError):
            queue_deletion(conn, possible_keys(job))
            upload_file(self.uploads, job).unlink(missing_ok=True)


@dataclass(frozen=True)
class NoClipStore:
    """`ingest_clip` and `delete_clip_files` when this worker has no clip store: they fail (and
    a clip is then rejected), rather than wait in the queue forever with their uploads."""

    def __call__(self, conn: psycopg.Connection[Any], job: Job) -> None:
        raise RuntimeError("no clip store here (UNTRADED_CLIPS_STORE): clips are off")


@dataclass(frozen=True)
class DeleteClipFilesJob:
    store: ClipStore

    def __call__(self, conn: psycopg.Connection[Any], job: Job) -> None:
        keys = [clips.check_key(str(k)) for k in job.payload.get("keys") or []]
        self.store.delete_many(keys)
        log.info("%s clip file(s) deleted", len(keys))
