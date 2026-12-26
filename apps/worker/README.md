<!--
SPDX-FileCopyrightText: 2026 The Untraded Authors
SPDX-License-Identifier: AGPL-3.0-only
-->

# untraded-worker

Consumes the PostgreSQL job queue (`job` table, ADR 0004) and runs the `untraded` library on the
demos it brings. AGPL-3.0-only.

```bash
just db-up && just db-migrate      # PostgreSQL 16 from compose.dev.yaml, with the migrations
uv run untraded-worker run         # until SIGINT or SIGTERM
uv run untraded-worker replays     # the 2D viewer's round replays of matches parsed before
uv run untraded-worker swings      # the swing table of matches parsed before
uv run untraded-worker reanalyze   # metrics added since: analyse the matches parsed before again
uv run untraded-worker backfill-spread  # the spread of the references of older sessions (changes nothing else; can be run again)
uv run untraded-worker backfill-team-stats  # the team metrics of older matches (changes nothing else; can be run again)
uv run untraded-worker retry-failed  # after a fix: the failed matches back in the queue
uv run untraded-worker refresh-access  # recompute which workspaces see every match (rosters, sharing)
uv run untraded-worker research-demos  # the demos the research corpus may keep (box 2), as CSV: Steam IDs included
uv run untraded-worker faceit-check  # check the FACEIT matches against FACEIT's statistics now (FACEIT_API_KEY)
uv run untraded-worker vapid-keys mailto:you@example.org  # a new pair of keys for the app notifications
uv run untraded-worker change-secret-key --dry-run  # move the secrets to a new UNTRADED_SECRET_KEY (docs/self-hosting.md)
uv run untraded-worker import-demo demo/ --team demo-team/  # the demo account and its team (`untraded demo build`, `untraded demo team`)
```

`run` takes `--once` (stop when no job is ready), `--kinds parse,session` (only those job kinds;
default all), `--skip-kinds download` (all but those), `--no-housekeeping` (no periodic tasks: for
a second worker) and `--name` (the worker name recorded on its jobs; default the host name).
`replays` and `swings` skip the matches that already have them; `--force` rewrites them all,
after a new replay format. A new win-probability model needs `reanalyze`, which also moves the
ratings. Both log and skip a match that fails.

| Variable | Default | Role |
|---|---|---|
| `UNTRADED_DATABASE_URL` | the `compose.dev.yaml` database | PostgreSQL |
| `UNTRADED_STORE_DIR` | `store` | object store: raw demos and Parquet tables (ADR 0009) |
| `UNTRADED_DEMO_RETENTION_DAYS` | unset (kept) | raw demo retention after the parse (ADR 0009) |
| `UNTRADED_UPLOAD_RETENTION_DAYS` | unset | the same for the demos players send, when shorter |
| `UNTRADED_UPLOADS_DIR` | `uploads` | where the API writes the demos players send (shared with the API) |
| `UNTRADED_UPLOAD_MAX_DEMO_GB` | `1.5` | the largest decompressed demo a player may send |
| `UNTRADED_PARSE_TIMEOUT_SECONDS` | `600` | a parse still running after this is stopped, and so is the analysis that follows it; the match then fails, at once when only players sent it, else after a second attempt. Each runs in a child process, without the environment of the worker |
| `UNTRADED_WORKER_MIN_FREE_GB` | `5` | `download` waits (postponed 5 minutes, no attempt used) while the store's disk has less free space, `parse` and `ingest_upload` below 2.5 GB; `0`: no guard |
| `UNTRADED_SECRET_KEY` | unset | the API's key: opens the address of a team's Discord webhook. Unset, the teams' Discord jobs wait in the queue |
| `UNTRADED_SITE_URL` | unset | the site's address, for the links of the messages sent |
| `FACEIT_API_KEY` | unset | checks FACEIT matches against FACEIT's statistics, and reads the players' ELO; a match confirmed counts for its other registered players whose consent covers it (`credit.py`); unset, a sent match is its senders' alone, and there are no FACEIT level references |
| `UNTRADED_VAPID_PUBLIC_KEY`, `UNTRADED_VAPID_PRIVATE_KEY`, `UNTRADED_VAPID_SUBJECT` | unset | the keys of the app notifications; unset, that channel is off |
| `UNTRADED_DISCORD_BOT_TOKEN` | unset | the bot that writes to players; unset, that channel is off |
| `UNTRADED_CLIPS_*`, `UNTRADED_CLIP_MAX_SECONDS` | see the guide | where a team's clips are kept, and the longest one ([Team clips](../../docs/self-hosting.md#team-clips)) |
| `UNTRADED_ALLOW_PRIVATE_DEMO_URLS` | unset | `1` lets `download` reach private addresses (a server on your own network); otherwise a demo URL never reaches a private, loopback, link-local (cloud metadata) or reserved address, redirects included |

- `queue.py`: claim with `FOR UPDATE SKIP LOCKED`, exponential backoff, `dead` after
  `max_attempts`. A job cut by a restart counts as a failed attempt (with its backoff) when its
  worker starts again (same name); one left by a worker that is gone (a container replaced by a
  deployment), after 30 minutes (3 hours for `download`), by any worker, which looks every 5
  minutes. A job that kills its worker every time so ends `dead`, not in a restart loop.
  Priorities (migration 0024 holds the scale): a trigger gives each job the tier of its match,
  interactive (10: played less than 12 hours before Untraded learned of it, sent by a player, or
  a job about no match) or backfill (0: a new player's past matches), plus 1 for `parse` and 2
  for `session`, so a match is finished before the next one of its tier starts. The claim orders
  by `job_rank`, one tier higher after 24 hours in the queue, so the backfill never starves.
- `runner.py`: the loop. The claim commits first; the handler's writes and the completion then
  commit together, and a failure (Rust panics included) is rolled back and recorded. When the
  queue is empty, it runs the periodic tasks (level references, FACEIT checks and what they open (`lobby.py`), retention, the purge of expired sign-in sessions).
- `store.py`: the local object store; an S3-compatible one implements the same methods later.
- `jobs.py`: the handlers by kind. `parse` (`{"match_id": ...}`): demo from the store, canonical
  and derived tables (the `swing` table included), round model and metrics (scopes `match`, `ct`,
  `t`), Parquet under `matches/{id}/`, the round replays, SQL tables, `workspace_match`, status
  `ready` (`failed` once the job is dead), then a `session` job per registered player the
  match counts for (`credit.py`: those who consent when Valve served it, otherwise only those who sent
  it, and its registered players whose consent covers it once FACEIT confirmed it). A demo already known by its sha256 is merged into its match. A demo of a mode we do not
  analyse (Competitive or Wingman, from Valve's share-code chain) makes the match `unavailable`
  and its demo is deleted; so does a demo sent by a player who played no round of the match, when nothing
  else brought it (`not_a_player`). `download` (`{"match_id": ..., "url": ...}`): resumable HTTP
  download (Valve drops connections), stored as received under `demos/{sha256}{suffix}`, then a
  `parse` job; a demo gone from the server (404, 410) makes the match `unavailable`.
- `lobby.py`: when the worker is idle, puts the matches FACEIT confirmed in the lists of the
  players they count for, or takes them out (a withdrawn consent), 20 at a time; so with those Valve
  served that the bot found for someone else while a player did not consent, once they agree. Queues the
  `session` jobs that follow (`{"steam_id": ..., "gained": [...]}`: one report per recent session, all but the latest after every match just played).
- `download.py`: the resumable download, and the address check of
  `UNTRADED_ALLOW_PRIVATE_DEMO_URLS`.
- `uploads.py`: the `ingest_upload` job (`{"match_id": ..., "file": ...}`), for a demo a player
  sent (`POST /uploads`): checked (a CS2 demo, at most `UNTRADED_UPLOAD_MAX_DEMO_GB`
  decompressed), recognised as Premier when it comes from Valve's servers, copied to the store,
  then a `parse` job. A refused upload keeps its reason in `match_source.rejected` (`not_a_demo`,
  `corrupt`, `too_large`, then at the parse `unsupported_mode` or `not_a_player`); a dead job
  fails the match and deletes the file.
- `replays.py`: the 2D viewer's round replays (`untraded.replay`, `docs/replay-format.md`), one
  per round under `matches/{id}/replay/{round}.json.gz`, with the round's win-probability curve
  and swings. Written by the parse (a failure there leaves the analysis standing), and by
  `untraded-worker replays`.
- `research.py`: `untraded-worker research-demos`, the demos Valve served or a player sent
  (`credit.vouched`), for the players who agree to the research corpus now. It only reads.
- `retry.py`: `untraded-worker retry-failed`, the failed matches put back in the queue from their last dead download or parse, attempts reset. A parse needs its raw demo: once the retention deleted it, the match stays failed (logged).
- `secret_key.py`: `untraded-worker change-secret-key`, re-encrypts what the former
  `UNTRADED_SECRET_KEY` protects (`SEALED` lists it) with the new one, in one transaction read back
  before it is committed; can be run again. See "Changing the secret key" in
  [`docs/self-hosting.md`](../../docs/self-hosting.md#changing-the-secret-key).
- `spread.py`: `untraded-worker backfill-spread`, fills `play_session_metric.reference_p10` and `reference_p90` of the sessions written before migration 0015, from their stored reference window (the player's own matches, read from the Parquet tables) or their level band. It recomputes no session; it never overwrites a spread, marks each session it has visited (`params.min_spread_matches`) so that it ends by visiting nothing, and can be run again. It recomputes `level_reference` first; that recomputation holds an advisory lock, so it waits for the worker's own hourly one instead of failing on the primary key.
- `team_stats.py`: `untraded-worker backfill-team-stats`, writes `team_metric_value` (migration 0020) for the ready matches without the current version of `team.buy` (or, on a map with a zone table, of `team.take_t`), from their canonical Parquet tables derived again. Nothing else is recomputed (no session changes its id); a visited match's team rows are replaced whole, and it can be run again.
- `reanalyze.py`: `untraded-worker reanalyze [--force]`, the matches parsed before analysed again from their Parquet tables (derived tables, metrics, replays, SQL rows), and their players' sessions queued again; at the end, the references by level are computed again and the sessions compared with one queued once more: after an update that adds metrics or versions. Without `--force`, only the matches missing the current `rating.untraded`. Also how `credit.py` reaches the matches of an older version: run `--force` once after updating, and it withdraws the access and sessions they should no longer give.
- `demo.py`: `untraded-worker import-demo <dir> [--name] [--consent-version]`, the demo account (`76561190000100001`, out of the references by level): its user (created as an invited account signing in once, with a consent to analysis only and no source) and the anonymized matches of `untraded demo build`, loaded as the parse job would; again, it skips the loaded ones.
- `demo_team.py`: `import-demo ... --team <dir>`, the demo's team (`untraded demo team`): its invented members (fake ids, consent to analysis only, out of the references), the team the demo user owns (`create_team`), its roles and roster (starting before its first match), its matches (most sent for the team, a team upload that counts for nobody; the Premier ones sent by one of its players, seen through the roster; no sessions), and a review written through the database's own functions as its authors. Again, it skips what exists; it stops if a team of that slug belongs to someone else. `untraded-worker remove-demo-team` deletes the team as its owner and erases its invented members (run it before erasing the demo user: an owner's erasure is refused).
- `demo_dates.py`: when idle, at most every hour, moves every date of the demo (its matches, their sources, the demo accounts' sessions and findings, the demo teams' review) forward by the same whole number of days, so that its last match is always yesterday: the site's 30-day views never empty. Only the demo's matches move (the `demo:` import, a team of demo accounts only, an upload of a demo account), and nothing moves if one of them has another source, names a real player or is seen by a real member; it waits for a running demo import (advisory lock) and the demo accounts' pending sessions. An import adds the demo's current offset to the dates it brings.
- `swings.py`: `untraded-worker swings`, the `swing` table of matches parsed before it existed,
  or again after a new win-probability model.
- `sessions.py`: the `session` job (`{"steam_id": ..., "match_id": ...}`). Matches with at most
  one hour between the end of one and the start of the next form a session; a match that joins
  two sessions merges them. Its report (`play_session_metric`) compares it with the player's
  30 days before (`untraded.reference`), recomputed from the Parquet tables: those of the
  session's mode when they are enough, else of every mode, else its level in that mode
  (`docs/advice.md`, "References"). Computed again, even grown by a match, it keeps its id. A match
  is also in the reference of the sessions of the 30 days after it: when it arrives late (a demo
  sent days later), those sessions are recomputed too.
- `advice.py`: the session's findings, right after its report: the rules of `untraded.advice`
  against the same reference, every finding kept (the three priorities, numbered 1 to 3, then the
  others from 4), each event with its `demo_gototick`.
- `levels.py`: references by level (Premier rating bands of 2,500 points, FACEIT bands of 250
  ELO), pooled from every player of the collected Premier matches, and of the FACEIT matches
  that FACEIT's statistics confirm, as anonymous aggregates (opt-out respected, at least 20
  players), recomputed hourly; sessions without enough history of their own use them.
- `faceit_check.py`: when idle, compares each FACEIT match with FACEIT's own statistics and reads
  the players' ELO (`docs/habits.md`, ADR 0014).
- `notify.py`: the `notify_session` job, a summary of a player's report sent once their session is over, by app
  notification and Discord direct message, on the channels they turned on; the `notify_test` job, the
  test message they send themselves from the settings.
- `team_access.py`: the `refresh_team_access` job, which teams see a player's matches after a
  change of roster, membership, sharing or consent.
- `team_discord.py`: the `discord_post` and `discord_remove` jobs, a team's report in its Discord
  channel.
- `clips.py`: the `ingest_clip` and `delete_clip_files` jobs, a team's clips checked with ffprobe,
  stripped of sound and metadata, and stored.
- `retention.py`: deletes raw demos `UNTRADED_DEMO_RETENTION_DAYS` after the parse (unset: kept;
  0: at the next sweep), swept every 10 minutes when the worker is idle. A demo another match
  still needs stays.
- `disk.py`: the free space guard of `download`, `parse` and `ingest_upload` (`UNTRADED_WORKER_MIN_FREE_GB`): a
  job short of space raises `runner.Postponed`, goes back to the queue for 5 minutes without
  using an attempt, and its kind is not claimed meanwhile. Parses and the copies of uploads wait below 2.5 GB only: they
  empty what downloads and uploads fill. Every hour, the incoming files of
  downloads (`incoming/`, `.part` included) untouched for 24 hours, whose match has no `download`
  job queued or running, are deleted, and so are interrupted copies (`demos/*.part`).
- `erase.py`: the `drop_team_matches` job, the matches a deleted team had sent; and the
  `erase_player` job (`{"steam_id": ...}`), queued when a player asks for
  erasure or an admin erases them: their account with its sources, consents, sign-in sessions,
  votes, invitation and personal workspace; their play sessions, advice and aggregates; the
  matches no other user played in (rows, Parquet and raw demo); the jobs naming them or those
  matches. In the other matches they stay one of the ten players, left out of the level
  references. With no match left, only their Steam ID stays, as that refusal. A match loaded later
  does not put their name back in `player` (`load.load_match`; `load.forget_names`, every 10
  minutes when idle, empties those an older version put back).
- `analysis.py` and `load.py`: the analysis without a database, and its loading (idempotent:
  a reparse replaces the match's rows).

The tests marked `db` need `UNTRADED_TEST_DATABASE_URL` (they empty the `job` table); CI runs
them on PostgreSQL 16.
