<!--
SPDX-FileCopyrightText: 2026 The Untraded Authors
SPDX-License-Identifier: AGPL-3.0-only
-->

# Self-hosting

`compose.yaml` runs Untraded: the Valve matches of the players you follow, and the demos players
send from the site, are downloaded, parsed and analysed into PostgreSQL, and the site shows each
player their sessions, matches and rounds (2D viewer) after signing in with Steam. Phase 2 is
under way (see `docs/roadmap.md`).

```
collector ──(match + download job)──▶ PostgreSQL ◀──(jobs, tables, metrics)── worker
   │ Steam Web API, Game Coordinator       ▲                                    │ store: demos, Parquet, replays
                                           │ row-level security                 │
browser ──▶ reverse proxy ──▶ web ──/api──▶ api ──(demos players send: uploads)──┘
```

| Service | Image | Role |
|---|---|---|
| `db` | `postgres:16` | everything, including the job queue (ADR 0004, 0011) |
| `backup` | `postgres:16` | dumps the database every day into the `backups` volume (see [Backups](#backups)) |
| `migrate` | `apps/worker/Dockerfile` | applies the migrations, then exits (`untraded-db upgrade`) |
| `worker` | `apps/worker/Dockerfile` | the jobs `download`, `ingest_upload`, `parse` (with the round replays), `session` (reports and priorities) and `erase_player`; hourly level references and raw demo retention (`apps/worker`) |
| `collector` | `apps/collector/Dockerfile` | follows players' Valve matches (`apps/collector`) |
| `api` | `apps/api/Dockerfile` | Steam sign-in, matches, session reports and round replays under row-level security, consent and codes, uploads, erasure, admin (`apps/api`) |
| `web` | `apps/web/Dockerfile` | the site; it relays `/api/*` to `api` (`apps/web`) |

Only the web and the API are published, on the loopback by default, for the reverse proxy (see
[The site](#the-site)).

Every image builds on amd64 and arm64.

## What you need

- Docker with Compose.
- A **secondary Steam account** for the bot, never your main one. A free account works: the
  collector asks for the free CS2 license itself.
- A Steam Web API key, from your main account (<https://steamcommunity.com/dev/apikey>).
- For each player to follow, their **match history authentication code** and a **recent share
  code** (both in CS2's match history settings, or at
  <https://help.steampowered.com/en/wizard/HelpWithGameIssue/?appid=730&issueid=128>).

## Configuration

Put these in a `.env` next to `compose.yaml` (it is ignored by git), or in your orchestrator's
stack variables.

| Variable | Required | Role |
|---|---|---|
| `UNTRADED_DB_PASSWORD` | yes | PostgreSQL password (letters and digits: it goes into a URL) |
| `UNTRADED_SECRET_KEY` | yes | 32 random bytes, base64 (`openssl rand -base64 32`): encrypts the authentication codes in the database, those of `add-source` (collector) and those players give on the site (API). Losing it means adding the sources again |
| `STEAM_WEB_API_KEY` | yes | Steam Web API key: the collector walks the share-code chains with it, and the API checks the codes players give |
| `BOT_ACCOUNT_NAME` | yes | the bot's account name |
| `BOT_REFRESH_TOKEN` | first start | the bot's refresh token, if you have one (see below) |
| `UNTRADED_DEMO_RETENTION_DAYS` | no | days to keep raw demos after parsing; unset keeps them, `0` deletes them once parsed |
| `UNTRADED_ADMIN_STEAM_IDS` | for invitations | SteamID64s of the admins, comma-separated. From the site's admin pages (API: `/admin`) they invite players, pause, resume or remove a followed player, erase a player, and follow the jobs, the collector, the backups and the disk |
| `UNTRADED_DEMO_STEAM_ID` | no | the demo account's SteamID64 (`76561190000100001`), once loaded (`untraded-worker import-demo`, below): `/api/auth/demo` opens it to anyone, read-only, and the landing page offers it (give the web service the same value; `compose.yaml` does). Only a fake id (below `76561197960265728`) is accepted |
| `FACEIT_API_KEY` | no | a FACEIT Data API key (server side, from FACEIT's developer portal): FACEIT demos sent from the site take the date of their match instead of the file's (the download's) |
| `UNTRADED_CONSENT_VERSION` | no | the version of the consent text invited players agree to on the site (`2`, which covers the demos players send). Change it when the text changes: players then agree again |
| `UNTRADED_ALLOW_PRIVATE_DEMO_URLS` | no | `1` lets the worker download demos from private addresses (a server on your own network). Off by default: a demo URL never reaches a private, loopback or cloud metadata address |
| `UNTRADED_BACKUP_HOUR`, `UNTRADED_BACKUP_KEEP_DAYS`, `UNTRADED_BACKUP_KEEP_WEEKS` | no | when the daily database dump runs (3, UTC) and how many are kept: 7 daily, plus 4 weekly (Sunday's) |
| `COLLECTOR_INTERVAL_SECONDS` | no | time between collection rounds (3600) |
| `MAX_MATCHES_PER_RUN` | no | new matches collected per player and round (20) |
| `UNTRADED_SITE_URL` | for the site | the site's address as browsers see it, e.g. `https://untraded.example.com` (default `http://localhost:3000`). Steam sends users back there after signing in, `https` makes the session cookie `Secure`, and the share image of links is served from it |
| `UNTRADED_BIND`, `UNTRADED_WEB_PORT`, `UNTRADED_API_PORT` | no | where the web and the API are published for the reverse proxy (`127.0.0.1`, ports 3000 and 8000); `172.17.0.1` lets a reverse proxy running in Docker reach them |
| `UNTRADED_UPLOAD_MAX_MB`, `UNTRADED_UPLOAD_MAX_DEMO_GB` | no | the largest demo a player may send from the site (400 MB), and once decompressed (1.5 GB) |
| `UNTRADED_PARSE_TIMEOUT_SECONDS`, `UNTRADED_WORKER_MEMORY` | no | a parse still running after 600 s is stopped; the worker's memory limit (`6g`): a demo that eats all the memory kills its parse, not the database |
| `UNTRADED_UPLOADS_PER_DAY`, `UNTRADED_UPLOADS_IN_FLIGHT` | no | uploads per player in 24 hours (20) and still being analysed (3); `0` lifts a limit |
| `UNTRADED_UPLOAD_MIN_FREE_GB` | no | uploads are refused while the disk has less free space (5) |
| `UNTRADED_DISCORD_URL` | no | an invitation link to your Discord server (`https://discord.gg/...`), shown on the sign-in page, next to the invitation request |
| `UNTRADED_OPERATOR_NAME`, `UNTRADED_OPERATOR_EMAIL` | for invited players | who runs this instance and where players write to use their rights: the consent text names them as the data controller |
| `UNTRADED_HOSTING` | no | where the data lives, as the consent text states it, e.g. `Oracle Cloud, Frankfurt (EU); backups on Hetzner, Germany`. Unset, the text asks players to write to the operator |
| `UNTRADED_TIME_ZONE` | no | time zone of the dates on the site until each player's browser sends its own (`Europe/Paris`), as an IANA name such as `America/New_York`; an unknown name falls back to `Europe/Paris` |

## First start

```bash
docker compose up -d --build
```

Then, once:

1. **Log the bot in.** Steam Guard asks for a code, so this needs a terminal:

   ```bash
   docker compose run --rm -it -e BOT_PASSWORD collector ./node_modules/.bin/tsx src/main.ts login
   ```

   with `BOT_PASSWORD` set in your shell. The refresh token is kept in the `collector-data`
   volume, and later starts need neither the password nor a code. If you already have a
   refresh token, set `BOT_REFRESH_TOKEN` instead.

2. **Follow a player:**

   ```bash
   docker compose exec -it collector ./node_modules/.bin/tsx src/main.ts add-source \
     --steam-id 7656119XXXXXXXXXX --name me --share-code CSGO-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX
   ```

   It asks for the authentication code. The share code is where the chain starts: the
   matches after it are collected.

The next round (or `docker compose restart collector`) picks the player up. `add-source` also
**invites** the player to the site: signing in is open only to Steam accounts with a user or an
invitation.

If you follow other players, record their consent with `--text-version` (and `--corpus` for the
research corpus) on `add-source`, or later with the `consent` command.

**From the site** (admins only): invite a player by their SteamID64. Their first sign-in with
Steam creates their account; they then agree to the consent text and give their two codes, which
the API checks with Steam and stores encrypted. No command line, and the admin never sees the
codes. Players give new codes from their settings when the collector cannot follow them any more,
and send the demos the bot cannot bring (FACEIT, ESEA, scrims) from the upload page.

The collector also lists, fixes, pauses and removes the followed players (`sources`,
`update-source`, `pause-source`, `resume-source`, `remove-source`): see
[`apps/collector/README.md`](../apps/collector/README.md#commands). For example, after a
player changes their authentication code:

```bash
docker compose exec -it collector ./node_modules/.bin/tsx src/main.ts update-source   --steam-id 7656119XXXXXXXXXX --auth-code
```

## The site

Put a reverse proxy with HTTPS in front of the web, for example Caddy:

```caddyfile
untraded.example.com {
	# Pages and JSON compressed: a round replay is about 500 kB of JSON, 40 kB gzipped.
	encode zstd gzip
	# Demos players send go to the API directly (up to 400 MB; see below).
	handle /api/uploads {
		request_body {
			max_size 400MB
		}
		uri strip_prefix /api
		reverse_proxy 127.0.0.1:8000
	}
	reverse_proxy 127.0.0.1:3000
}
```

With Caddy itself in Docker, publish on the Docker bridge (`UNTRADED_BIND=172.17.0.1`) and use
`172.17.0.1` in both `reverse_proxy` lines. Set `UNTRADED_SITE_URL` to the same address. The web
(`UNTRADED_WEB_PORT`, 3000) and the API (`UNTRADED_API_PORT`, 8000) are published for the proxy
only; the worker and the database stay inside Compose.

The `/api/uploads` block matters for players on slow lines: the web relays it too, but Node
drops a request that takes more than 5 minutes to arrive (a 300 MB demo below about 8 Mbit/s).
Keep `max_size` in line with `UNTRADED_UPLOAD_MAX_MB`.

`encode` matters too: the web sends `/api/*` uncompressed (Next.js drops the `Content-Encoding`
of a route's response, so the relay cannot gzip it itself), and a round replay of the 2D viewer
is about ten times smaller compressed.

### Installing it as an app

Players can install the site on a phone's home screen or a computer: Chrome and Edge (Android,
desktop) offer it, and on an iPhone or iPad Safari's Share menu does ("Add to Home Screen"). It
needs nothing of its own: the manifest (`/manifest.webmanifest`) and the service worker (`/sw.js`)
come with the web, and every address in them is relative, so an instance installs the same
under any address. Browsers install only from a site served over **HTTPS** (or from
`http://localhost`). The service worker keeps one page, the offline page, the same for everyone;
it never stores a page nor an API answer. The web sends `/sw.js` with `Cache-Control: no-cache`:
do not let a proxy or a CDN cache it longer, or players would keep an old worker after an update.
A fork that drops the service worker must not just delete `/sw.js`: browsers keep the installed
worker while its script answers 404. Serve a worker that unregisters itself instead
(`self.registration.unregister()` in its `activate` handler), for a few weeks.

The app's icon is the Untraded logo, a trademark (`TRADEMARKS.md`): an **unmodified** instance
keeps it. A **fork** replaces the name and every icon:

- `apps/web/public/icons/`: `icon-192.png`, `icon-512.png` and `icon-maskable-512.png` (keep the
  sign inside the central 80 % circle: launchers crop the rest);
- `apps/web/src/app/`: `icon.svg`, `apple-icon.png` (iPhone home screen), `favicon.ico`,
  `opengraph-image.png`;
- `apps/web/src/components/brand/logo.tsx`: the logo in the pages, also drawn on the offline page
  and in the install offer;
- the name, in `apps/web/src/app/manifest.ts` and `apps/web/src/app/layout.tsx`.

## Checking it works

```bash
docker compose logs -f collector worker
docker compose exec db psql -U untraded -c \
  "SELECT status, count(*) FROM match GROUP BY status"
docker compose exec db psql -U untraded -c \
  "SELECT kind, status, attempts, last_error FROM job ORDER BY id DESC LIMIT 10"
```

A match goes `downloading`, then `parsing`, then `ready` (a demo a player sent starts
`pending`). Other outcomes:

- `unavailable`: Valve has no demo or no longer has it, or the match is not a Premier match. The
  share-code chain also holds Competitive and Wingman matches, and the worker sets them aside.
- `failed`: the job used up its attempts (it is then `dead` in `job`), and `match.error` tells
  why. A job that fails waits and retries (`queued` again, with its `last_error`) until then.
- For a demo a player sent: `unavailable` also when it was refused, with the reason in
  `match_source.rejected` (`not_a_demo`, `corrupt`, `too_large`, `unsupported_mode`,
  `not_a_player`).

Admins see the same from the site, on the admin's health page (`/admin/health`): jobs by status
and the last failed ones, the matches of the last 7 days, the sources in error, the last dump
and the free disk.

## Data

| Volume | Holds | Back it up |
|---|---|---|
| `db-data` | PostgreSQL | through `backups` |
| `backups` | the daily dumps of the database (`daily/`, `weekly/`) | yes, off the machine (below) |
| `store` | raw demos (`demos/`), and per match its Parquet tables and round replays (`matches/{id}/`) | the Parquet, at least: metrics are recomputed from it (ADR 0009), and replays rewritten |
| `collector-data` | the bot's refresh token (`.state.json`, mode 600) | no: log in again instead |
| `uploads` | demos players sent, until the worker moves them to `store` (minutes) | no |

## Erasing a player

A player erases their account from their settings (`POST /me/erase`), or an admin erases them
(`DELETE /admin/players/{steam_id}`). Their account closes at once: signed out, and no longer
followed by the collector. The worker's `erase_player` job then deletes:

- their account, with their sources and encrypted codes, consents, sign-in sessions, votes,
  invitation and personal workspace;
- their play sessions, advice and aggregates;
- the matches no other user played in: rows, Parquet and raw demo.

The matches other users played in stay, as those users' matches. The erased player is then one
of the players there like anyone not registered, and is left out of the level references.
With no match left, only their Steam ID stays, with no name or statistics, so that a match parsed
later for someone else does not bring them back into those references. The jobs naming them or
their deleted matches go too.
Copies outside the database follow their own rhythm: the daily dumps expire (4 weeks at most),
and an off-site copy you run keeps what you tell it to.

## Backups

The `backup` service dumps the database every day at 03:00 UTC (`pg_dump`, custom format) into
the `backups` volume, and keeps the last 7 daily dumps and 4 weekly ones. A dump on the same
machine does not survive the loss of that machine: copy the volume elsewhere (rsync over SSH, a
backup tool), together with the Parquet in `store` (`matches/`). Without the Parquet, the matches
cannot be recomputed.

```bash
docker compose logs backup                     # one "backup: untraded-YYYY-MM-DD.dump" per day
docker compose exec backup ls -l /backups/daily
```

To restore, into an empty database (a fresh `db-data` volume), before starting the services. The
API's role is not in the dump (roles belong to the server, not to the database): create it first.

```bash
docker compose up -d db
docker compose cp untraded-2026-10-21.dump db:/tmp/restore.dump
docker compose exec db psql -U untraded -c "CREATE ROLE untraded_api NOLOGIN"
docker compose exec db pg_restore -U untraded -d untraded --no-owner --exit-on-error /tmp/restore.dump
docker compose up -d
```

Keep `UNTRADED_SECRET_KEY` with your backups: without it, the authentication codes in the dump
cannot be decrypted, and every source has to be added again.

## Updating

```bash
git pull && docker compose up -d --build
```

`migrate` applies any new migration before the services start, and sessions are recomputed as
new matches arrive. The files derived from the Parquet are not rewritten by themselves: after an
update that changes them, write them for the matches parsed before. Each command skips the
matches that already have them; `--force` rewrites every match. Recomputing a session keeps
the votes on the findings that still fire, at the same rule version; a finding that no longer
fires, a new version of its rule, or a session withdrawn because one of its matches no longer
counts for the player, loses its votes.

```bash
docker compose exec worker untraded-worker reanalyze         # new metrics or versions (the Untraded Rating)
docker compose exec worker untraded-worker reanalyze --force # every match; once when updating past the rule on whom a sent demo counts for
docker compose exec worker untraded-worker backfill-spread   # once after migration 0015: the spread of older sessions' references (no session is recomputed)
docker compose exec worker untraded-worker backfill-team-stats   # once after migration 0020: the team metrics of older matches (nothing else is recomputed)
docker compose exec worker untraded-worker swings --force    # a new win-probability model
docker compose exec worker untraded-worker replays --force   # a new round replay format (2D viewer)
```

The replays carry the swings, read from the `swing` table: after a new model, run `swings
--force` first, then `replays --force`.

Without `--force`, `replays` only fills in the matches that have no replay (parsed before the
viewer existed, or whose replays failed), and `swings` those that have no `swing` table. A
viewer newer than the replays shows a round as missing until they are rewritten.

## A public demo

A demo account lets visitors see the site without an invitation, on real matches with every
player anonymized. From matches you parsed (`untraded parse`), all played by one player:

```bash
untraded demo build parsed/matches/* --protagonist <their SteamID64> --out demo/
```

Every steamid becomes a fake one (the same in every match), every name an invented one, and the
matches are dated in sessions ending yesterday. Copy `demo/` into the worker's store volume, then:

```bash
docker compose exec worker untraded-worker import-demo /data/store/demo
```

It creates the demo user (`76561190000100001`, "Demo"), loads the matches and queues their
sessions; running it again skips what is loaded (to rebuild the demo with other matches, erase
the demo user first). Set `UNTRADED_DEMO_STEAM_ID=76561190000100001` for the API: the demo then
opens at `/api/auth/demo`, read-only, for 2 hours (the worker purges expired sessions). Rate-limit
that path at your reverse proxy. The worker keeps the demo's age: every day it moves all its dates
forward together, so that its last match is always yesterday (ids, sessions and reports stay the
same).

The names, ids, server, game build and dates are changed, but the maps, scores and rounds are
real: someone who knows whose matches they are could find them in public match histories. Use
the matches of a player who agrees, and parse them with their dates (`--dates-from`) so the
order is kept.

The demo can also show the team mode. A player rarely plays enough with the same teammates, so
the team is made of the demo's own matches:

```bash
untraded demo team demo/ --out demo-team/
docker compose exec worker untraded-worker import-demo /data/store/demo --team /data/store/demo-team
```

In every match the protagonist's teammates become the same invented roster and the opponents new
invented players (the team view follows nobody further than the solo demo does); the rounds are
the real ones and the team's statistics are computed, not made up. Each match gets a new id and
the date and time of its solo match. The import creates the invented members (a coach, an analyst,
starters and stand-ins, who cannot sign in), the team "Demo Esports" owned by the demo user
(read-only, like the whole demo), its matches (scrims, FACEIT and ESEA matches sent for the
team, Premier matches one of its players sent) and a review (comments, tags, two playlists).
The review is written in English; the site shows the demo account its French when the page is
in French (`untraded demo texts` writes the site's copy, `apps/web/src/lib/demo-review-fr.json`).
No other account's review is ever translated, and nothing is needed for it on your server.
Running the import again skips what exists. `untraded-worker remove-demo-team` deletes the team
and queues the erasure of its invented members; run it before erasing the demo user, which owns
the team. To import a new build of the team, remove it, wait until the worker has run those
erasures (no `erase_player` or `drop_team_matches` job left), then import again.
