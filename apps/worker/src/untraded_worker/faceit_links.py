# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""What nobody finishes in the uploads directory, when the worker is idle: the FACEIT downloads of
an API that was killed (`untraded_api.faceit_fetch`) are failed, and the demos that no job will
take are deleted: partial ones, and whole ones whose job was never queued, or went with its
player's erasure. So are the clips cut while the API received them."""

from __future__ import annotations

import contextlib
import logging
import re
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import psycopg

LEFTOVER_AFTER_S = 3600.0
"""A demo untouched for this long, which no job waits for, is nobody's: a transfer writes all the
time, and its job is queued as soon as it ends."""
DEMO = re.compile(
    r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:\.dem(?:\.\w+)?(?:\.part)?|\.clip\.part)"
)

log = logging.getLogger("untraded.worker")


@dataclass(frozen=True)
class Sweep:
    uploads: Path

    def __call__(self, conn: psycopg.Connection[Any]) -> None:
        conn.execute("SELECT settle_faceit_links()")
        if not self.uploads.is_dir():
            return
        limit = time.time() - LEFTOVER_AFTER_S
        old: list[Path] = []
        for entry in self.uploads.iterdir():
            with contextlib.suppress(FileNotFoundError):  # taken meanwhile
                if DEMO.fullmatch(entry.name) and entry.stat().st_mtime < limit:
                    old.append(entry)
        waited_for = {
            row[0]
            for row in conn.execute(
                "SELECT payload ->> 'file' FROM job WHERE kind = 'ingest_upload' "
                "AND status IN ('queued', 'running') AND payload ->> 'file' = ANY(%s)",
                ([entry.name for entry in old],),
            )
        }
        for entry in old:
            if entry.name not in waited_for:
                entry.unlink(missing_ok=True)
                log.info("upload %s, which no job takes, deleted", entry.name)
