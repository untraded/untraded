# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""`untraded-api`: serves the API (UNTRADED_DATABASE_URL, UNTRADED_PUBLIC_URL, UNTRADED_WEB_URL).

`untraded-api habits-report`: prints anonymous aggregates of the users' habits as JSON (how many
players, habits per player, how often each habit fires, what could not be told), apart for
Premier and FACEIT, with how the FACEIT matches fared against FACEIT's statistics, to measure the
rules on an instance. Read only; no Steam ID, name or ELO in its output."""

from __future__ import annotations

import argparse
import json
from collections.abc import Sequence

import uvicorn

from untraded_api.app import create_app
from untraded_api.db import Database
from untraded_api.habits import report
from untraded_api.settings import Settings


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="untraded-api", description=__doc__)
    parser.add_argument("action", nargs="?", choices=["serve", "habits-report"], default="serve")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    args = parser.parse_args(argv)
    if args.action == "habits-report":
        settings = Settings.from_env()
        db = Database(settings.database_url, max_size=1)
        db.open()
        try:
            found = report(db, faceit_available=bool(settings.faceit_api_key))
            print(json.dumps(found, indent=2, sort_keys=True))
        finally:
            db.close()
        return 0
    # Behind a reverse proxy (Caddy): trust its X-Forwarded-* headers.
    uvicorn.run(
        create_app(Settings.from_env()),
        host=args.host,
        port=args.port,
        proxy_headers=True,
        forwarded_allow_ips="*",
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
