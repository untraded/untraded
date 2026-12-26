# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""`untraded-worker run`: process the job queue (UNTRADED_DATABASE_URL, UNTRADED_STORE_DIR,
UNTRADED_UPLOADS_DIR, UNTRADED_UPLOAD_MAX_DEMO_GB, UNTRADED_DEMO_RETENTION_DAYS,
UNTRADED_WORKER_MIN_FREE_GB; UNTRADED_SECRET_KEY and UNTRADED_SITE_URL for the teams' Discord
reports; UNTRADED_VAPID_* and UNTRADED_DISCORD_BOT_TOKEN for the players' own reports;
FACEIT_API_KEY to check the FACEIT matches against FACEIT's statistics); `--kinds` and
`--skip-kinds` split the kinds between workers (an optional second one for the downloads).
`untraded-worker replays`: write the 2D viewer's round replays of the matches parsed before.
`untraded-worker swings`: write the `swing` table of the matches parsed before.
`untraded-worker reanalyze`: analyse the matches parsed before again (new metrics or versions).
`untraded-worker backfill-spread`: fill the spread of the references of the sessions written
before it existed, without recomputing any session (none changes its id).
`untraded-worker backfill-team-stats`: write the team metrics of the matches parsed before them,
without recomputing anything else.
`untraded-worker retry-failed`: put the failed matches back in the queue, after a fix.
`untraded-worker refresh-access`: recompute which workspaces see every match (teams).
`untraded-worker research-demos`: print the demos the research corpus may keep (box 2 of the
consent text), as CSV; it copies and deletes nothing.
`untraded-worker import-demo <dir> [--team <dir>]`: load the demo account (`untraded demo build`)
and its team (`untraded demo team`).
`untraded-worker remove-demo-team`: delete the demo's team and erase its invented members.
`untraded-worker faceit-check [--recheck kills,deaths]`: check every FACEIT match not checked yet
(and those refused for the reasons given) against FACEIT's statistics, and read the ELOs
(FACEIT_API_KEY), at once; the worker otherwise does it when idle.
`untraded-worker vapid-keys <subject>`: print a new pair of VAPID keys for the app notifications
(`UNTRADED_VAPID_*`); nothing is stored.
`untraded-worker change-secret-key [--dry-run]`: with the services stopped, re-encrypt what the
former key (UNTRADED_SECRET_KEY_FORMER) protects with the new one (UNTRADED_SECRET_KEY)."""

from __future__ import annotations

import argparse
import datetime as dt
import logging
import sys
from collections.abc import Sequence
from pathlib import Path

import psycopg

from untraded.demo import PROTAGONIST
from untraded.demo_team import TEAM_SLUG
from untraded_store import clips, webpush
from untraded_worker import (
    conninfo,
    demo,
    demo_dates,
    demo_team,
    disk,
    faceit_check,
    faceit_data,
    faceit_links,
    isolated,
    levels,
    load,
    lobby,
    notify,
    reanalyze,
    replays,
    research,
    retention,
    retry,
    secret_key,
    spread,
    store_dir,
    swings,
    team_access,
    team_stats,
    uploads_dir,
)
from untraded_worker.jobs import dead_handlers, handlers
from untraded_worker.runner import Periodic, Worker
from untraded_worker.store import LocalStore

RETENTION_EVERY = dt.timedelta(minutes=10)


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="untraded-worker", description=__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    run = actions.add_parser("run", help="process jobs until stopped")
    run.add_argument("--kinds", help="comma-separated job kinds (default: all)")
    run.add_argument(
        "--skip-kinds",
        default="",
        help="comma-separated job kinds left to another worker (e.g. `download`, when a second "
        "worker runs `--kinds download`); empty: none",
    )
    run.add_argument(
        "--no-housekeeping",
        action="store_true",
        help="no periodic tasks (levels, retention, the demo's dates) nor check of the teams' "
        "access at the start: for a second worker, the first one runs them",
    )
    run.add_argument("--once", action="store_true", help="stop when no job is ready")
    run.add_argument(
        "--name",
        help="worker name recorded on its jobs, unique per worker: a worker that starts takes back "
        "the jobs left running under its name (default: host name)",
    )
    again = actions.add_parser("replays", help="write the round replays of parsed matches")
    again.add_argument("--force", action="store_true", help="rewrite existing replays too")
    swing = actions.add_parser("swings", help="write the swing table of parsed matches")
    swing.add_argument("--force", action="store_true", help="rewrite existing swing tables too")
    again_all = actions.add_parser("reanalyze", help="analyse the matches parsed before again")
    again_all.add_argument("--force", action="store_true", help="every match, not only stale ones")
    actions.add_parser(
        "backfill-spread",
        help="fill reference_p10 and reference_p90 of existing sessions (nothing else changes)",
    )
    actions.add_parser(
        "backfill-team-stats",
        help="write the team metrics of matches parsed before them (nothing else changes)",
    )
    actions.add_parser("retry-failed", help="put the failed matches back in the queue")
    actions.add_parser(
        "refresh-access", help="recompute which workspaces see every match (rosters, sharing)"
    )
    actions.add_parser(
        "research-demos",
        help="print the demos the research corpus may keep (box 2), as CSV: Steam IDs included",
    )
    demo_parser = actions.add_parser("import-demo", help="load the demo account's matches")
    demo_parser.add_argument("directory", type=Path, help="written by `untraded demo build`")
    demo_parser.add_argument("--name", default="Demo")
    demo_parser.add_argument("--consent-version", default="3", help="the site's consent text")
    demo_parser.add_argument(
        "--team-consent-version", default="1", help="the site's team agreement text"
    )
    demo_parser.add_argument(
        "--team", type=Path, help="and the demo's team (written by `untraded demo team`)"
    )
    actions.add_parser(
        "remove-demo-team", help="delete the demo's team and erase its invented members"
    )
    faceit_parser = actions.add_parser(
        "faceit-check",
        help="check the FACEIT matches against FACEIT's statistics now (FACEIT_API_KEY)",
    )
    faceit_parser.add_argument(
        "--recheck",
        default="",
        help="comma-separated reasons whose refused matches are checked again first (after a "
        "change of the rules), e.g. `kills,deaths`",
    )
    vapid_parser = actions.add_parser(
        "vapid-keys", help="print a new pair of VAPID keys for the app notifications"
    )
    vapid_parser.add_argument(
        "subject",
        help="how push services reach you: mailto:you@example.org, or your site's origin "
        "(https://example.org, no path)",
    )
    key_parser = actions.add_parser(
        "change-secret-key",
        help=f"re-encrypt the database's secrets with a new key: {secret_key.NEW} (the former one "
        f"in {secret_key.FORMER}); stop the api, the collector and the worker first",
    )
    key_parser.add_argument(
        "--dry-run", action="store_true", help="only count what would change, write nothing"
    )
    args = parser.parse_args(argv)
    isolated.hide_environment()  # every command: a parse may run beside it, in the same container

    if args.action == "vapid-keys":
        try:
            keys = webpush.Vapid.generate(args.subject)
        except ValueError as error:
            parser.error(str(error))
        print(f"UNTRADED_VAPID_PUBLIC_KEY={keys.public_key}")
        print(f"UNTRADED_VAPID_PRIVATE_KEY={keys.private_key}")
        print(f"UNTRADED_VAPID_SUBJECT={keys.subject}")
        return 0
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    if args.action == "change-secret-key":
        return _change_secret_key(dry_run=args.dry_run)
    store = LocalStore(Path(store_dir()))
    if args.action == "replays":
        with psycopg.connect(conninfo(), autocommit=True) as conn:
            done = replays.backfill(conn, store, force=args.force)
        logging.info("replays written for %s match(es)", done)
        return 0
    if args.action == "reanalyze":
        with psycopg.connect(conninfo(), autocommit=True) as conn:
            done = reanalyze.backfill(conn, store, force=args.force)
        logging.info("%s match(es) analysed again", done)
        return 0
    if args.action == "backfill-spread":
        with psycopg.connect(conninfo(), autocommit=True) as conn:
            done = spread.backfill(conn, store)
        logging.info("spread filled for %s session(s)", done)
        return 0
    if args.action == "backfill-team-stats":
        with psycopg.connect(conninfo(), autocommit=True) as conn:
            done = team_stats.backfill(conn, store)
        logging.info("team metrics written for %s match(es)", done)
        return 0
    if args.action == "retry-failed":
        with psycopg.connect(conninfo(), autocommit=True) as conn:
            retried = retry.retry_failed(conn)
        logging.info("%s failed match(es) put back in the queue", retried.queued)
        return 0
    if args.action == "refresh-access":
        with psycopg.connect(conninfo(), autocommit=True) as conn:
            done = team_access.refresh_all(conn)
        logging.info("access to %s match(es) recomputed", done)
        return 0
    if args.action == "research-demos":
        with psycopg.connect(conninfo(), autocommit=True) as conn:
            found = research.demos(conn)
        research.write(found, sys.stdout)
        return 0
    if args.action == "import-demo":
        with psycopg.connect(conninfo(), autocommit=True) as conn:
            done = demo.import_demo(
                conn,
                store,
                args.directory,
                steam_id=PROTAGONIST,
                name=args.name,
                consent_version=args.consent_version,
            )
            logging.info("%s demo match(es) loaded", done)
            if args.team is not None:
                done = demo_team.import_demo_team(
                    conn,
                    store,
                    args.team,
                    owner_steam_id=PROTAGONIST,
                    consent_version=args.consent_version,
                    team_consent_version=args.team_consent_version,
                )
                logging.info("%s demo team match(es) loaded", done)
        return 0
    if args.action == "remove-demo-team":
        with psycopg.connect(conninfo(), autocommit=True) as conn:
            done = demo_team.remove_demo_team(conn, owner_steam_id=PROTAGONIST, slug=TEAM_SLUG)
        logging.info("demo team deleted, %s member(s) to erase", done)
        return 0
    if args.action == "faceit-check":
        client = faceit_data.from_env()
        if client is None:
            logging.error("no %s: the FACEIT matches cannot be checked", faceit_data.VARIABLE)
            return 1
        with psycopg.connect(conninfo(), autocommit=True) as conn:
            if _kinds(args.recheck):
                try:
                    reopened = faceit_check.recheck(conn, _kinds(args.recheck))
                except ValueError as error:
                    parser.error(str(error))
                logging.info("%s refused FACEIT match(es) to check again", reopened)
            try:
                checked = faceit_check.catch_up(conn, client)
            except faceit_data.UnavailableError as error:
                logging.error("FACEIT unavailable (%s): run it again later", error)
                return 1
        logging.info("FACEIT checks: %s (%s calls)", checked or "nothing to do", client.calls)
        return 0
    if args.action == "swings":
        with psycopg.connect(conninfo(), autocommit=True) as conn:
            done = swings.backfill(conn, store, force=args.force)
        logging.info("swing tables written for %s match(es)", done)
        return 0
    uploads = Path(uploads_dir())
    clip_store = clips.from_env()
    if clip_store is None:
        logging.warning("no clip store (UNTRADED_CLIPS_STORE): team clips are not processed")
    min_free = disk.min_free_bytes()
    known = handlers(store, uploads, clip_store, min_free=min_free)
    kinds = _kinds(args.kinds) or list(known)
    skipped = _kinds(args.skip_kinds)
    unknown = (set(kinds) | set(skipped)) - set(known)
    if unknown:
        parser.error(f"unknown job kinds: {sorted(unknown)} (known: {sorted(known)})")
    kinds = [k for k in kinds if k not in skipped]
    if not kinds:
        parser.error("no job kind left to run")
    keep = retention.configured()
    keep_uploads = retention.configured(retention.UPLOADS_VARIABLE)
    periodic = [
        Periodic(levels.EVERY, levels.compute_all),
        Periodic(RETENTION_EVERY, retention.purge_sessions),
        Periodic(RETENTION_EVERY, load.forget_names),
        Periodic(RETENTION_EVERY, notify.forget),
        Periodic(demo_dates.EVERY, demo_dates.shift),
        Periodic(disk.SWEEP_EVERY, disk.SweepIncoming(store)),
        Periodic(RETENTION_EVERY, faceit_links.Sweep(uploads)),
    ]
    faceit = faceit_data.from_env()
    if faceit is not None:
        periodic.append(Periodic(faceit_check.EVERY, faceit_check.Check(faceit)))
    else:
        logging.info("no %s: the FACEIT matches are not checked", faceit_data.VARIABLE)
    # After the check: a match just confirmed reaches its players in the same turn.
    periodic.append(Periodic(faceit_check.EVERY, lobby.Spread()))
    if keep is not None or keep_uploads is not None:
        periodic.append(Periodic(RETENTION_EVERY, retention.Sweep(store, keep, keep_uploads)))
    if args.no_housekeeping:
        periodic = []
    worker = Worker(
        conninfo(), {k: known[k] for k in kinds}, on_dead=dead_handlers(uploads), periodic=periodic
    )
    if args.name:
        worker.name = args.name
    if min_free <= 0:
        logging.warning("no free space guard (%s=0): a full disk stops the database", disk.VARIABLE)
    if isolated.sweep_leftovers():
        logging.info("temporary files of interrupted parses deleted")
    if not args.no_housekeeping:
        try:
            with psycopg.connect(conninfo(), autocommit=True) as conn:
                late = team_access.settle_unagreed(conn)
            if late:
                logging.info("access to the matches of %s player(s) to recompute", late)
        except Exception:  # the jobs run all the same; the next start looks again
            logging.exception("looking for the players who have not agreed to a team failed")
    processed = worker.run(once=args.once)
    logging.info("stopped after %s job(s)", processed)
    return 0


def _change_secret_key(*, dry_run: bool) -> int:
    try:
        former, new = secret_key.keys()
        with psycopg.connect(conninfo(), autocommit=True) as conn:
            found = secret_key.change(conn, former, new, dry_run=dry_run)
    except secret_key.ChangeError as error:
        logging.error("%s", error)
        return 1
    except psycopg.Error as error:
        # Only its type: a badly written address comes back in the message, password included.
        logging.error(
            "nothing was changed: no connection to the database (%s), check UNTRADED_DATABASE_URL",
            type(error).__name__,
        )
        return 1
    for what, n in found.items():
        logging.info(
            "%s: %s %s, %s already with the new key, %s unreadable",
            what,
            n.changed,
            "to re-encrypt" if dry_run else "re-encrypted",
            n.current,
            n.unreadable,
        )
    unreadable = sum(n.unreadable for n in found.values())
    if unreadable and not any(n.changed or n.current for n in found.values()):
        logging.error(
            "nothing was changed: neither key opens anything, %s is not the former key",
            secret_key.FORMER,
        )
        return 1
    if not any(n.changed for n in found.values()):
        logging.info(
            "nothing to re-encrypt: what can be read already opens with %s", secret_key.NEW
        )
    if unreadable:
        logging.warning(
            "%s value(s) that neither key opens are left as they are. More than expected? Check "
            "%s and run this again",
            unreadable,
            secret_key.FORMER,
        )
    logging.info("dry run: nothing was written" if dry_run else "done")
    return 0


def _kinds(value: str | None) -> list[str]:
    """The kinds of a comma-separated list; empty items (an unset variable in Compose) go."""
    return [k.strip() for k in (value or "").split(",") if k.strip()]


if __name__ == "__main__":
    raise SystemExit(main())
