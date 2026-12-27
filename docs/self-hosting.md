<!--
SPDX-FileCopyrightText: 2026 The Untraded Authors
SPDX-License-Identifier: AGPL-3.0-only
-->

# Self-hosting

`compose.yaml` runs Untraded: the Valve matches of the players you follow, and the demos players
send from the site, are downloaded, parsed and analysed into PostgreSQL, and the site shows each
player their sessions, matches and rounds (replayed on a model of the map) after signing in with Steam. Phase 2 is
under way (see `docs/roadmap.md`).

```
collector ──(match + download job)──▶ PostgreSQL ◀──(jobs, tables, metrics)── worker
   │ Steam Web API, Game Coordinator       ▲                                    │ store: demos, Parquet, replays
                                           │ row-level security                 │
browser ──▶ reverse proxy ──▶ web ──/api──▶ api ──(demos players send: uploads)──┘
```

| Service | Image (built from) | Role |
|---|---|---|
| `db` | `postgres:16` | everything, including the job queue (ADR 0004, 0011) |
| `backup` | `postgres:16` | dumps the database every day into the `backups` volume (see [Backups](#backups)) |
| `migrate` | `ghcr.io/untraded/worker` (`apps/worker/Dockerfile`) | applies the migrations, then exits (`untraded-db upgrade`) |
| `worker` | `ghcr.io/untraded/worker` (`apps/worker/Dockerfile`) | the jobs `download`, `ingest_upload`, `parse` (with the round replays), `session` (reports and priorities) and `erase_player`; hourly level references and raw demo retention (`apps/worker`) |
| `downloader` | `ghcr.io/untraded/worker` (`apps/worker/Dockerfile`) | optional, off by default (`downloads` profile): the `download` jobs only, so a slow Valve transfer never holds up the analyses ("The queue", below) |
| `collector` | `ghcr.io/untraded/collector` (`apps/collector/Dockerfile`) | follows players' Valve matches (`apps/collector`) |
| `api` | `ghcr.io/untraded/api` (`apps/api/Dockerfile`) | Steam sign-in, matches, session reports and round replays under row-level security, consent and codes, uploads, erasure, admin (`apps/api`) |
| `web` | `ghcr.io/untraded/web` (`apps/web/Dockerfile`) | the site; it relays `/api/*` to `api` (`apps/web`) |

Only the web and the API are published, on the loopback by default, for the reverse proxy (see
[The site](#the-site)).

Every image is published for amd64 and arm64, and builds on both.

## Images

The worker, collector, API and web images are built from this repository by GitHub Actions
(`.github/workflows/images.yml`) and published on GitHub's registry, public: pulling them needs
no account and no token. The latest push to `main` publishes them under two tags (a push
overtaken by a newer one while a build runs may get only the first, or none):

- `sha-<commit>` (the first 7 characters of the commit), as soon as they are built; later
  commits never move it;
- `main`, which `compose.yaml` pulls by default, once the stack has started from them (on
  arm64): a commit whose images fail to start keeps its `sha-` tag, but never becomes `main`.

Pin only the `sha-` tag of a commit whose `Images` run passed its `smoke` job
(<https://github.com/untraded/untraded/actions/workflows/images.yml>). Registry tags can be
rewritten: to be sure of the exact image, pin its digest too
(`ghcr.io/untraded/web:sha-1a2b3c4@sha256:…`, shown by `docker buildx imagetools inspect`), in
`compose.override.yaml`.

| Variable | Default | |
|---|---|---|
| `UNTRADED_IMAGE_TAG` | `main` | the version to run: `sha-1a2b3c4` keeps this one until you change it |
| `UNTRADED_IMAGE_REGISTRY` | `ghcr.io/untraded` | where the images come from: your own registry, if you publish a fork's |

A fixed version is the safer choice on a server you update by hand: read the changes, then
move `UNTRADED_IMAGE_TAG` to the new commit. Every image of a stack has the same tag; the
commits are at <https://github.com/untraded/untraded/commits/main>.

**Building them yourself.** `compose.build.yaml` builds the images on your machine from your
checkout (a fork, a change of your own, or no trust in images you did not build):

```bash
docker compose -f compose.yaml -f compose.build.yaml up -d --build
```

or, to keep it for every command, `COMPOSE_FILE=compose.yaml:compose.build.yaml` in `.env` (with
`;` instead of `:` on Windows). The images are then named `untraded/<service>:local`. A build
takes a few GB of Docker's build cache, which grows with each one: `docker builder prune` clears
it.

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
| `UNTRADED_SECRET_KEY` | yes | 32 random bytes, base64 (`openssl rand -base64 32`): encrypts the authentication codes in the database, those of `add-source` (collector) and those players give on the site (API), the share codes of the matches whose demo is still asked for or being analysed, and the address of a team's Discord webhook (API, worker). Losing it means players giving their codes, and teams linking their channels, again. To change it, one command re-encrypts them: see [Changing the secret key](#changing-the-secret-key) |
| `STEAM_WEB_API_KEY` | yes | Steam Web API key: the collector walks the share-code chains with it, and the API checks the codes players give |
| `BOT_ACCOUNT_NAME` | yes | the bot's account name |
| `BOT_REFRESH_TOKEN` | first start | the bot's refresh token, if you have one (see below). Used unless the collector keeps one issued later: a renewed token wins over it, and a newer one you put here wins over the kept one |
| `UNTRADED_DEMO_RETENTION_DAYS` | no | days to keep raw demos after parsing; unset keeps them, `0` deletes them once parsed |
| `UNTRADED_UPLOAD_RETENTION_DAYS` | no | the same for the demos players send, files and FACEIT links, which weigh about twice a Valve demo: the shorter of the two applies. Unset, they are kept like the others |
| `UNTRADED_ADMIN_STEAM_IDS` | for invitations | SteamID64s of the admins, comma-separated. From the site's admin pages (API: `/admin`) they invite players, pause, resume or remove a followed player, erase a player, and follow the jobs, the collector, the backups and the disk |
| `UNTRADED_SIGNUP` | no | who may create an account. `invite` (the default): only a player an admin invited, or who comes by a team's invitation link; anyone else may ask for an invitation, which admins see at `/admin`. `open`: anyone who signs in with Steam gets an account. Either way, every new player agrees to the consent text before anything else, and nothing of theirs is collected until they give their codes. Keep `invite` for a private instance: `open` lets the whole internet in |
| `UNTRADED_MAX_USERS` | no | with `UNTRADED_SIGNUP=open`, the most accounts open sign-up lets in; past it, a newcomer is told the beta is full and may ask for a place (admins' invitations and teams' links still work). Counted: real accounts not erased, whatever their consent (an account that has not consented yet, or withdrew, may consent at any time): only erasing an account frees its place (`/admin` shows the count). An erased player may sign up again once the erasure is done, as a new account. Unset or `0`: no cap. Mind the load: each new player's past month of Premier matches is downloaded and parsed, by a single worker |
| `UNTRADED_SIGNUP_COUNTS` | no | `off` stops counting the visits that reach each step before an account (`on` by default: totals per day, on your server only). Not in `compose.yaml`: see "Sign-ups" below |
| `UNTRADED_TEAMS` | no | team mode: `off` (the default) or `on`. Off, an admin creates no team, nobody joins one and no invitation link is made; the teams that exist (the demo's included) stay readable. Each member agrees to a text of the team's own before it opens to them: read it first (see "Teams") |
| `UNTRADED_TEAM_CONSENT_VERSION` | no | the version of the team agreement each member gives (`1`, the text the site has). Change it with the text: every member is asked again at their next visit, and the team's pages wait for their answer |
| `UNTRADED_DEMO_STEAM_ID` | no | the demo account's SteamID64 (`76561190000100001`), once loaded (`untraded-worker import-demo`, below): `/api/auth/demo` opens it to anyone, read-only, and the landing page offers it (give the web service the same value; `compose.yaml` does). Only a fake id (below `76561197960265728`) is accepted |
| `FACEIT_API_KEY` | no | a FACEIT Data API key (server side, from FACEIT's developer portal), for the API and the worker (`compose.yaml` gives both the same): FACEIT demos sent from the site take the date of their match instead of the file's (the download's), the browser extension lists the matches to import, and the worker checks the FACEIT matches against FACEIT's statistics so that they count in the FACEIT level references ("Habits") and for the other registered players of the match whose consent covers it ("One import for the lobby") |
| `UNTRADED_FACEIT_LINKS` | no | `on` lets players import FACEIT matches with the browser extension ("FACEIT matches", below); `off`, the default, refuses every link and new token at once |
| `UNTRADED_FACEIT_DEMO_HOSTS` | no | hosts of FACEIT demos to accept besides those the API knows, comma-separated, each by its whole name ("FACEIT matches", below). Empty by default |
| `UNTRADED_EXTENSION_FIREFOX_URL`, `UNTRADED_EXTENSION_CHROME_URL` | no | where players install the extension from (https), shown in their first steps, the upload page and settings. Each player is offered the one for their browser (`CHROME` serves Edge, Opera and Brave too); with one unset, the players of those browsers are told the extension is not there yet, and how to send the demo files instead |
| `UNTRADED_CONSENT_VERSION` | no | the version of the consent text invited players agree to on the site (`3`, which covers FACEIT and the notifications, not teams). Change it when the text changes: players then agree again. If your `.env` still sets `1` or `2`, remove it or set `3`: those texts describe neither the extension nor what is asked of FACEIT, so importing is off and FACEIT is not asked about the matches of those who agree to them |
| `UNTRADED_ALLOW_PRIVATE_DEMO_URLS` | no | `1` lets the worker download demos from private addresses (a server on your own network). Off by default: a demo URL never reaches a private, loopback or cloud metadata address |
| `UNTRADED_BACKUP_HOUR`, `UNTRADED_BACKUP_KEEP_DAYS`, `UNTRADED_BACKUP_KEEP_WEEKS` | no | when the daily database dump runs (3, UTC) and how many are kept: 7 daily, plus 4 weekly (Sunday's) |
| `COLLECTOR_INTERVAL_SECONDS` | no | time between collection rounds (3600) |
| `MAX_MATCHES_PER_RUN` | no | new matches collected per player and round (20) |
| `COLLECTOR_CATCH_UP_SECONDS` | no | time between the collector's rounds while a player's chain has more matches waiting behind the limits (300), instead of `COLLECTOR_INTERVAL_SECONDS` |
| `MAX_MATCHES_IN_FLIGHT` | no | a player's matches between collected and analysed (5): a new player's past month comes a few matches per round instead of filling the queue; see "The queue" below |
| `UNTRADED_WORKER_SKIP_KINDS` | no | job kinds the `worker` service leaves to another one: `download` when the optional `downloader` service runs (below); empty by default |
| `UNTRADED_SITE_URL` | for the site | the site's address as browsers see it, e.g. `https://untraded.example.com` (default `http://localhost:3000`). Steam sends users back there after signing in, `https` makes the session cookie `Secure`, the share image of links is served from it, and a team's Discord report links to it (unset, the report has no link) |
| `UNTRADED_BIND`, `UNTRADED_WEB_PORT`, `UNTRADED_API_PORT` | no | where the web and the API are published for the reverse proxy (`127.0.0.1`, ports 3000 and 8000); `172.17.0.1` lets a reverse proxy running in Docker reach them |
| `UNTRADED_UPLOAD_MAX_MB`, `UNTRADED_UPLOAD_MAX_DEMO_GB` | no | the largest demo a player may send from the site (400 MB), and once decompressed (1.5 GB) |
| `UNTRADED_PARSE_TIMEOUT_SECONDS`, `UNTRADED_WORKER_MEMORY` | no | a parse, or the analysis after it, still running after 600 s is stopped (keep it under 900 if a second worker also runs parses: a job is taken back after 30 minutes); the worker's memory limit (`6g`): a demo that eats all the memory kills its parse, not the database |
| `UNTRADED_UPLOADS_PER_DAY`, `UNTRADED_UPLOADS_IN_FLIGHT` | no | uploads per player in 24 hours (20) and still being analysed (3); `0` lifts a limit. What failed takes none of the day's uploads (a player's expired FACEIT link or broken download, a team's refused demo), up to three times as many failures as uploads. Admins (`UNTRADED_ADMIN_STEAM_IDS`) have neither for their own uploads (a team's limits still hold) |
| `UNTRADED_UPLOAD_MIN_FREE_GB` | no | uploads are refused when they would leave the disk less free space (5): see "Disk space" below |
| `UNTRADED_WORKER_MIN_FREE_GB` | no | Valve downloads wait while the `store` volume's disk has less free space (5), and parses below 2.5 GB: see "Disk space" below. `0` turns the guard off |
| `UNTRADED_CLIPS_STORE` | no | where a team's clips are kept: `local` (the default, the `store` volume) or `sftp` (below, "Team clips") |
| `UNTRADED_CLIP_MAX_MB`, `UNTRADED_CLIP_MAX_SECONDS` | no | the largest clip a member may send (30 MB) and the longest (30 s) |
| `UNTRADED_CLIPS_PER_TEAM`, `UNTRADED_CLIPS_TEAM_GB`, `UNTRADED_CLIPS_PER_DAY` | no | clips a team keeps (200) and their size (5 GB), clips it sends in 24 hours (20); `0` lifts a limit |
| `UNTRADED_DISCORD_URL` | no | an invitation link to your Discord server (`https://discord.gg/...`), shown on the sign-in page, next to the invitation request, and to a player whom your Discord bot cannot write to ("Notifications") |
| `UNTRADED_NOESIS_PAGE` | no | `on` serves `/from-noesis`, a public page for players who leave Noesis, a demo review tool that announced it would close on 31 December 2026; `off`, the default, answers 404 there. Leave it off: the page is about the project's own site, says that team spaces are not open and, with a demo account, sends players to its demo team (`import-demo --team`) |
| `UNTRADED_SEARCH_ENGINES` | no | `on` lets search engines list the pages anyone can read (the home page, the formulas, `/from-noesis` where it is served) and gives them a site map at `/sitemap.xml`, with addresses made from `UNTRADED_SITE_URL`: set that first. `off`, the default, marks every page `noindex`, which they obey once they read it. Neither hides the site from someone who has its address |
| `UNTRADED_VAPID_PUBLIC_KEY`, `UNTRADED_VAPID_PRIVATE_KEY`, `UNTRADED_VAPID_SUBJECT` | no | the instance's keys for the notifications of the installed app, and how push services reach you (`mailto:` or your site's address): see "Notifications". The API needs the public key only, the worker all three. Unset: the site does not offer app notifications |
| `UNTRADED_DISCORD_CLIENT_ID`, `UNTRADED_DISCORD_CLIENT_SECRET`, `UNTRADED_DISCORD_BOT_TOKEN` | no | your Discord application, for the direct messages of its bot: the API links a player's Discord account with the first two, the worker sends with the token. See "Notifications". Unset: the site does not offer Discord |
| `UNTRADED_OPERATOR_NAME`, `UNTRADED_OPERATOR_EMAIL` | for invited players | who runs this instance and where players write to use their rights: the consent text names them as the data controller |
| `UNTRADED_HOSTING` | no | where the data lives, as the consent text states it, e.g. `Oracle Cloud, Frankfurt (EU); backups on Hetzner, Germany`. Unset, the text asks players to write to the operator |
| `UNTRADED_TIME_ZONE` | no | time zone of the dates on the site until each player's browser sends its own (`Europe/Paris`), as an IANA name such as `America/New_York`; an unknown name falls back to `Europe/Paris` |

## First start

```bash
docker compose up -d
```

(add `-f compose.yaml -f compose.build.yaml` and `--build` to build the images here: see
[Images](#images)).

Then, once:

1. **Log the bot in.** Steam Guard asks for a code, so this needs a terminal:

   ```bash
   docker compose run --rm -it -e BOT_PASSWORD collector ./node_modules/.bin/tsx src/main.ts login
   ```

   with `BOT_PASSWORD` set in your shell. The refresh token is kept in the `collector-data`
   volume, and later starts need neither the password nor a code. If you already have a
   refresh token, set `BOT_REFRESH_TOKEN` instead.

   The token lasts about 200 days, and the collector has Steam renew it in the last 60: see
   [The bot's session](#the-bots-session).

2. **Follow a player:**

   ```bash
   docker compose exec -it collector ./node_modules/.bin/tsx src/main.ts add-source \
     --steam-id 7656119XXXXXXXXXX --name me --share-code CSGO-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX
   ```

   It asks for the authentication code. The share code is where the chain starts: the
   matches after it are collected.

The next round (or `docker compose restart collector`) picks the player up. `add-source` also
**invites** the player to the site: with `UNTRADED_SIGNUP=invite` (the default), signing in is
open only to Steam accounts with a user or an invitation.

If you follow other players, record their consent with `--text-version` (and `--corpus` for the
research corpus) on `add-source`, or later with the `consent` command: once paused, a player whose
consent is not recorded resumes from the command line only. `consent --withdraw` stops following
them and leaves their teams, as withdrawing on the site does.

**From the site** (admins only): invite a player by their SteamID64 (with
`UNTRADED_SIGNUP=open`, players need no invitation until `UNTRADED_MAX_USERS` is reached). Their first sign-in with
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

## The bot's session

The collector logs the bot on with a refresh token, kept in the `collector-data` volume. Steam makes
it valid for about 200 days. In the last 60, the collector asks for a new one when it logs on, once a
day at most, and keeps it in place of the former, **which Steam then refuses**. So:

- **The volume must survive your updates.** `docker compose pull && docker compose up -d` keeps it;
  `docker compose down -v` deletes it, and `BOT_REFRESH_TOKEN` then no longer works if the token was
  renewed since.
- **Do not restore an old copy of `.state.json`**: Steam refuses its token if it was renewed since.
  Log the bot in again instead.
- **Only one collector per token.** When one renews it, every other copy of the token stops working,
  wherever it is: a second instance, a test on your computer, a password manager. The reverse is
  true too: a collector started elsewhere with a copy of your server's token can renew it, and the
  server's bot is then refused. Log the bot in once for each.

`docker compose logs collector` gives the expiry date at each start and after each renewal. It warns:

- once a day from 30 days before the expiry (`THE BOT'S REFRESH TOKEN EXPIRES ON ...`);
- when the volume cannot be written, before a renewal, which is then not asked for (`... IS NOT
  RENEWED`), or after one, at each try (`... IS NOT SAVED`: make room before restarting the
  collector, or the token is lost);
- when no token is left (`NO PREMIER MATCH CAN BE COLLECTED`).

A token revoked at Steam, or renewed elsewhere, gives no such notice: the log only says `Steam refused
the bot's refresh token` when the bot next logs on.

To replace the token at any time, even a valid one, run the `login` command of
[First start](#first-start) again; the running collector uses the new token at its next logon
(`docker compose restart collector` to have it at once after a refusal). An instance that collects no
match for the last 60 days does not log on, so it does not renew its token either.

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

Team clips (`/api/teams/{slug}/clips`, 30 MB at most) go through the web's relay, range requests
included; a block like the one above can send them to the API directly too (`max_size 31MB`).
Keep `encode` from compressing them: Caddy's default types leave `video/*` out.

`encode` matters too: the web sends `/api/*` uncompressed (Next.js drops the `Content-Encoding`
of a route's response, so the relay cannot gzip it itself), and a round replay of the viewer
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
`pending`). A Valve match is also `pending` while Valve has no demo for it: the collector asks
again 10 minutes later, then less and less often, for 48 hours after it found the match. Each
answer is logged by the collector (`ask 3, link no, match age 1.5 h, ... present: ..., absent:
...`), without any share code or Steam ID. Other outcomes:

- `unavailable`: Valve still has no demo after those 48 hours or no longer has it, or the match is not a Premier match. The
  share-code chain also holds Competitive and Wingman matches, and the worker sets them aside.
- `failed`: the job used up its attempts, or its parse was stopped as too long (it is then `dead` in `job`), and `match.error` tells
  why. A job that fails waits and retries (`queued` again, with its `last_error`) until then.
- For a demo a player sent: `unavailable` also when it was refused, with the reason in
  `match_source.rejected` (`not_a_demo`, `corrupt`, `too_large`, `unsupported_mode`,
  `not_a_player`; `expired` or `download_failed` for a FACEIT link).
- A match that stays `downloading` or `parsing` with nothing failing may be waiting for disk space
  (below, "Disk space").

Admins see the same from the site, on the admin's health page (`/admin/health`): jobs by status
and the last failed ones, the matches of the last 7 days, the sources in error, the last dump
and the free disk.

## Sign-ups

Admins see where players stop between the landing page and coming back (`/admin/funnel`), over 7, 30
or 90 days.

- **Before the account**, the API counts visits: the landing page seen, the demo opened, sent to
  Steam, back from Steam. All it keeps is a total per day (UTC) and per step, in the table
  `signup_count`: no cookie, no identifier, no address, no browser, no referrer, nothing left with
  the visitor, and nothing sent to anyone else. So these are visits, not people. The browser's name
  is read in memory, only to leave out the robots that give theirs. Counting starts with the version
  that brings it: nothing is known from before. The request that says the landing page was shown appears in the
  access logs of the API and of your reverse proxy like any other; Untraded adds nothing else there.
- **From the account on**, nothing is recorded for this page: the numbers are read from the accounts
  themselves (consent, sources, matches, reports, sign-in sessions), and an erased account leaves
  them at once. The totals of visits stay: nothing in them points to anyone.
- **Coming back** counts only accounts made more than 7 days ago, and none older than a sign-in
  (30 days): past it, the session that tells is deleted.

Counting comes after the answer to the visitor, and a failure shows only in the API's logs. A step
counts at most 60 visits in a burst, then one a second, and 10,000 a day; two are written at a time,
so when several arrive at the same instant, above all on a slow database, some are not counted,
without a trace. A flood cannot fill the database, but it can spoil a day's numbers and crowd out
real visits. The page says when a day reached the limit; a flood below it does not show. If it
happens, rate-limit `/api/signup/landing`, `/api/auth/steam` and `/api/auth/demo` at your reverse
proxy.

To turn it off, set it on the API in a `compose.override.yaml` next to `compose.yaml`, then run
`docker compose up -d` (a `restart` keeps the old value). Docker Compose reads that file by itself,
but not when you name the files yourself. Add it to them then: one more `-f compose.override.yaml`
after the others, at every update too, or at the end of `COMPOSE_FILE` (`:compose.override.yaml`,
with `;` instead of `:` on Windows).

```yaml
services:
  api:
    environment:
      UNTRADED_SIGNUP_COUNTS: "off"
```

Nothing more is counted, and the landing page stops saying it was shown. The admin's page keeps the
accounts' steps, and the visits counted before until you delete them:
`docker compose exec db psql -U untraded -c 'DELETE FROM signup_count'`.

## The queue

The worker takes its jobs by priority (migration 0024), one at a time:

1. **interactive**: a match played less than 12 hours before the collector found it, a demo a
   player or a team sent, and what someone asked for (an erasure, a team's access, clips);
2. **backfill**: the matches the collector found later than that, mostly a new player's past
   month.

Within each, a match's `session` goes before its `parse`, and its `parse` before the next
match's `download`, so reports arrive one match at a time. A match just played waits for the
job the worker is on, then takes about 2 minutes (a 1-minute download, a 1-minute parse),
whatever the backfill. The collector finds it at its next round (`COLLECTOR_INTERVAL_SECONDS`).
A job waiting for more than 24 hours moves up to the interactive tier, so the backfill always
progresses even on an overloaded instance; with the limits below, the backfill never waits that
long (50 players catching up hold about 9 hours of work).

The collector keeps at most `MAX_MATCHES_IN_FLIGHT` (5) of a player's matches between collected
and analysed, so the queue holds about 5 backfill matches per new player. While a player's chain
has more matches waiting, the collector comes back every `COLLECTOR_CATCH_UP_SECONDS` (5
minutes) instead of every hour, so on an idle server a new player's past month takes about as
long as the worker needs for it (about 2 minutes a match).

```bash
docker compose exec db psql -U untraded -c   "SELECT priority, kind, count(*) FROM job WHERE status = 'queued' GROUP BY 1, 2 ORDER BY 1 DESC"
```

**A second worker for the downloads (optional).** A Valve download sometimes takes 20 minutes
or more (throttled servers), and the worker does nothing else meanwhile. The `downloader`
service takes the downloads alone, next to the `worker`, which then leaves them:

```bash
COMPOSE_PROFILES=downloads UNTRADED_WORKER_SKIP_KINDS=download docker compose up -d
```

(or both variables in your `.env`). It needs little memory (no parse), but downloads then run
ahead of the parses: the raw demos waiting for their parse take disk space, up to about 125 MB
per match on its way (`MAX_MATCHES_IN_FLIGHT` per player). Leave it off on a small server.

## Disk space

On one machine the database shares its disk with the demos: a full disk stops PostgreSQL, and the
whole site with it. So less and less starts as the disk fills:

| Free space below | What stops |
|---|---|
| `UNTRADED_UPLOAD_MIN_FREE_GB` (5) | players' demos (files and FACEIT links) and clips are refused, counting what those being received may still write; those under way are cut |
| `UNTRADED_WORKER_MIN_FREE_GB` (5) | the worker starts no Valve download |
| 2.5 GB (or the threshold above, if lower) | it starts no parse, which decompresses a demo to over 1 GB for a minute, and copies no upload to the store |

Parses stop last because they empty what the rest fills: with a retention set, the sweep only
deletes the demos already parsed. A job held back does not fail: it goes back to the queue for 5
minutes, without using one of its attempts, and the worker leaves the other jobs of that kind until
then (its log says `postponed ... low disk space`). The rest goes on: sessions, erasures and the
retention sweep.
The admin's health page (`/admin/health`, "Disk") shows the worker's thresholds, and fails while
jobs wait; give the API the same value (`compose.yaml` does).

The API receives 16 demos at once, 2 per player, besides a team's clips (3 at once) and 6 FACEIT
downloads (2 per player); more are refused until one ends. Each keeps its space on the disk before
it starts, so that together they never go below `UNTRADED_UPLOAD_MIN_FREE_GB`, and a file that stops
arriving (less than 2 MB in 2 minutes) is given up. A parse or a backup that takes the disk below
the threshold cuts them too: keep it well below what is usually free. Where the disk is large
enough, 10 or more leaves the database and the worker more room. What the API counts is in its memory: run it as one process, as `compose.yaml` does. A
Valve download or a parse already started does go on below the thresholds. Keep both variables well
above 2.5: once demos waiting for their parse fill the disk past that point, only you can free it.

To free space: lower `UNTRADED_DEMO_RETENTION_DAYS` or `UNTRADED_UPLOAD_RETENTION_DAYS`, delete old
dumps from `backups`, or grow the disk. The worker picks up again on its own within 5 minutes.

A download keeps its partial file (`store/incoming/*.part`) between attempts, to resume. Once its
match waits for no download any more (deleted, gone from Valve's servers, or its job `dead`), the
worker deletes the file after 24 hours untouched; it looks every hour. It does the same with the
copy of an upload it was stopped in the middle of (`store/demos/*.part`).

## Data

| Volume | Holds | Back it up |
|---|---|---|
| `db-data` | PostgreSQL | through `backups` |
| `backups` | the daily dumps of the database (`daily/`, `weekly/`) | yes, off the machine (below) |
| `store` | raw demos (`demos/`), and per match its Parquet tables and round replays (`matches/{id}/`) | the Parquet, at least: metrics are recomputed from it (ADR 0009), and replays rewritten |
| `collector-data` | the bot's refresh token (`.state.json`, mode 600) | no: log in again instead (a renewed token makes the former copies invalid) |
| `store` | also a team's clips and their thumbnails (`clips/{team}/`), with the default clip store | yes |
| `uploads` | demos and clips players sent, until the worker moves them to `store` (minutes) | no |
| `clips-cache` | with an SFTP clip store, the copies of the clips last watched (2 GB at most) | no |
| `clips-sftp` | empty, unless you keep the SFTP clip store's key in it (see "Team clips") | no: keep the key elsewhere too |

### The research corpus (box 2)

The second box of the consent text lets you keep a player's raw demos beyond their retention. With
no retention set they simply stay in `store`, and those of a player who takes the agreement back
stay too: they are yours to delete. With one, copy them elsewhere before it passes.
`docker compose exec -T worker untraded-worker research-demos` prints the demos you may keep, as CSV
(`demo_file`, under `demos/`): those Valve served and those the player sent. The rows whose
`on_server` is `t` still have their file. It holds Steam IDs. Run it before each copy, and delete from the copy what it
no longer lists: that is how a withdrawal reaches it. If it fails or lists nothing, delete nothing
and look at the database first.

## Habits

The habits page compares a player's last 30 days with the Premier or the FACEIT players of their level, from the level references the worker publishes (a band needs 20 players and 300 player-matches, see `docs/advice.md`): collected Premier matches by Premier rating, and FACEIT matches whose demo agrees with FACEIT's own statistics by FACEIT ELO. A small instance has no band published: the page then shows the player's own position habits alone, and says why the rest is missing (`docs/habits.md`). `untraded-api habits-report` (in the `api` container) prints anonymous aggregates of your users' habits, apart for each mode, to see how often each fires.

FACEIT needs `FACEIT_API_KEY` in the worker too (`compose.yaml` gives the `api` and the `worker` the same one). The worker's key verifies the matches and reads the ELOs; the API's only says whether FACEIT players can be compared (`faceit_available` in `GET /me/habits`), which it also takes as true once FACEIT bands are published. So a key in the worker alone works once the first FACEIT band is published (before that, the page says FACEIT cannot be compared); a key in the API alone verifies nothing, and FACEIT players get no band. The worker then checks each FACEIT match when it is idle, at most one call to FACEIT a second and 20 seconds of calls a minute, and waits as long as FACEIT asks after a refusal (429): about 12 calls a match, one a day per player for their ELO (one per match for a registered player who has not agreed to a consent text that says so). After the upgrade that brings it, `docker compose exec worker untraded-worker faceit-check` checks the FACEIT matches already parsed at once (it waits through FACEIT's limits; run it again if it stops). After an upgrade that changes the comparison, `--recheck kills,deaths` checks again the matches refused for those reasons. Without the key, nothing is asked of FACEIT: FACEIT matches still count in their players' own habits, and the page says FACEIT players cannot be compared on this instance (`faceit_unavailable`). FACEIT is asked about the players of the FACEIT matches your users send (their ELO, by Steam ID): mention it in your consent text. A match is checked only when one of the players who sent it with FACEIT's name for the file agrees now to a text that says so (not version `1` nor `2`); the ELO of its ten players follows, whatever each agreed to. Otherwise a match sent with that name waits, counts for its senders alone as before, and is checked in the minutes after one of them agrees to the next text. Between matches, only the ELO of the users who agreed to such a text is asked again. A text of your own, under another version, is taken as saying it.

## FACEIT matches

Players send FACEIT demos as files from the upload page. With `UNTRADED_FACEIT_LINKS=on`, the
browser extension spares them the file: the player links it to their account once (in their first
steps, or in Settings), opens a demo on FACEIT themselves ("Watch demo"), and the extension sends
the demo's link, which the API downloads. Check that FACEIT's terms suit you before turning it on; `off` stops it at once,
for the extensions already linked too. The extension only knows the public site beforehand: on
yours, a player opens its settings (the gear), then "Link by hand, or another site", and pastes the
site's address and a code, which the site gives them beside the install button. Once linked, "Import
my matches" on the upload page starts the import, from version 0.4.0 of the extension on, and only
if it is linked to the account signed in there; before, the extension's icon does.

- **The link** is signed by FACEIT and lives 5 minutes, so the download starts at once, in the API,
  whatever the worker is doing: 6 at a time, 2 per player. It is never stored or logged. The
  API only downloads from FACEIT's demo hosts over HTTPS, never from a private address, and
  follows no redirect. It needs outbound HTTPS, nothing inbound.
- **FACEIT's demo hosts** are an exact list: its own domain (`*.faceit-cdn.net`) and the storage
  buckets known so far, for Europe and the United States. A demo in another bucket is refused, for
  another region say: the extension says the link was not recognised, the browser goes on with the
  download, and the player can send the file from the upload page. The API's log then names the host
  (`docker compose logs api | grep "not on the list"`). Any player with the extension can have a
  name written there, and a likeness proves nothing: add only the exact host you see when you open a
  demo from a FACEIT match page yourself (the address of the download in your browser), to
  `UNTRADED_FACEIT_DEMO_HOSTS`, and run `docker compose up -d api`. Never add a host that serves
  several customers of a storage provider. The extension itself only knows FACEIT's domain and
  Backblaze buckets with `faceit` in their name: a demo kept anywhere else, or in an unknown bucket
  when the browser does not say it comes from FACEIT, never reaches the API: the browser downloads
  it, and the file is sent by hand.
- **Afterwards** it is an upload like any other: the same size limit, quotas and free disk
  (`UNTRADED_UPLOAD*`), then the worker. A download cut short (a restart of the API, a lost
  connection) fails, and the player opens the demo again; stop the API with it in mind.
- **The list of matches to import** needs `FACEIT_API_KEY`: FACEIT is asked for the recent matches
  of a player who agreed to a text that says so (not `1` nor `2`) and has linked the extension, at
  most every 5 minutes. Anyone else is asked to read the present text before they import, by the
  site and by the extension already in their browser. Without the key,
  the list is empty and sending a link still works, dated from the file. A best-of-three stays in
  the list until its last map is here, when FACEIT says how many demos it has; when it does not,
  the match leaves the list with its first map, and the others can still be sent.
- **One import for the lobby** also needs `FACEIT_API_KEY`, in the worker. Once FACEIT's statistics
  confirm a match a player sent, it counts for every registered player of it who consents to the
  analysis by a text that covers it: any version but `1` and `2`, which do not say that a match
  another player sent can count for the reader. It leaves their matches to import and joins their
  sessions. Nobody is told who sent it, nor who else it counts for. A match sent for a team stays
  the team's, and one FACEIT does not confirm stays its sender's. A player who signs up later gets the matches already
  confirmed 20 at a time, one batch a minute while the worker is idle (all at once if they join a
  team), with a report for those of the last 30 days, computed after every match just played.
  Withdrawing the consent takes them back at once. The first start after the upgrade does the same
  for the matches confirmed before it. When a sender's account is erased, a confirmed match stays
  for the others, without them. Such a match does not count for a player who agreed to
  version `1` or `2`, until they agree to a later one: they keep the matches they sent. If your
  instance has a text of its own under another `UNTRADED_CONSENT_VERSION`, it is taken as covering
  this: it must say that a match another player sent can count for the reader, and that it stays
  when its sender leaves. If it does not, see [Updating](#updating) **before** you update.
- **The token** the extension keeps opens the three `/faceit` routes alone. Linking again replaces
  it, unlinking deletes it, and so does erasing the account.
- **The disk**: a FACEIT demo weighs 200 to 300 MB, and 20 a day per player are allowed. On a small
  disk, set `UNTRADED_UPLOAD_RETENTION_DAYS` (2, for example: long enough for a nightly copy).

## Team clips

A team's stratbook holds short videos of a lineup or an execute. A member with `stratbook.edit`
(the coach and the owner, by default) sends one from the site: MP4 (H.264) or WebM (VP9), 30 MB
and 30 seconds at most. The API checks the first bytes and the team's quotas, then writes the
file to `uploads`. The worker reads it with ffprobe (in its image), copies its video into a new
file **without re-encoding**, without sound (a recording's sound can carry the players' voices)
and without its metadata (a phone's location, the software's name; the stream's own SEI messages stay), makes a thumbnail from one
frame, and stores both. ffprobe and ffmpeg run with a deadline, an empty environment and, on
Linux, limits on the files they write, their memory and their CPU time. The members who read the
team's matches (`matches.read`) watch the clips, through the API, which checks their rights at
each read and streams the file with range requests: the store is never exposed to browsers.

By default the clips are in the `store` volume, under `clips/`: nothing to set. To keep them on
another machine, an SFTP server (a Hetzner Storage Box, for example):

1. Make a key pair for Untraded alone (`ssh-keygen -t ed25519 -N "" -f key`), and allow its
   public half on the server. On a Storage Box, a sub-account limited to one directory keeps the
   key away from your backups.
2. Put the private key and the server's host key in a folder of the host, readable by the
   containers' user (uid 1000) only:

   ```bash
   mkdir -p /srv/untraded/clips-sftp && cd /srv/untraded/clips-sftp
   cp /path/to/key key
   ssh-keyscan -p 23 u12345-sub1.your-storagebox.de > known_hosts   # check its fingerprint
   chown -R 1000:1000 . && chmod 700 . && chmod 600 key known_hosts
   ```

   The host key is checked at every connection: an unknown or changed one is refused.
3. Set the variables, then `docker compose up -d`:

   | Variable | |
   |---|---|
   | `UNTRADED_CLIPS_STORE` | `sftp` |
   | `UNTRADED_CLIPS_SFTP_HOST`, `UNTRADED_CLIPS_SFTP_PORT`, `UNTRADED_CLIPS_SFTP_USER` | the server (a Storage Box listens on port 23) |
   | `UNTRADED_CLIPS_SFTP_DIR` | the directory under which `clips/` goes (`.`, its home) |
   | `UNTRADED_CLIPS_SFTP_SECRETS` | the folder of step 2 (`/srv/untraded/clips-sftp`), mounted read-only in the API and the worker |
   | `UNTRADED_CLIPS_CACHE_GB` | the local copies of the clips last watched (2) |

   The API only reads the clips. Better still, give it an account of its own that can only read
   the same directory (a read-only Storage Box sub-account), with its key in another folder:
   `UNTRADED_CLIPS_API_SFTP_HOST`, `UNTRADED_CLIPS_API_SFTP_PORT`, `UNTRADED_CLIPS_API_SFTP_USER`,
   `UNTRADED_CLIPS_API_SFTP_DIR` (a sub-account sees its directory as its root: usually `.`) and
   `UNTRADED_CLIPS_API_SFTP_SECRETS`. Unset, the API uses the worker's.

A clip is fetched from the server the first time it is watched, then served from the cache
(`clips-cache`) while it stays there; the least recently watched go first. The API and the
worker share that cache (Compose mounts it in both): the worker deletes a deleted clip's copy.
If the server is down, the clips in the cache still play, the others answer 503, and the new ones
wait: the worker retries for about an hour, then rejects them (`failed`). An incomplete `sftp`
setting turns the clips off with an error in the API's and the worker's logs; the rest of the
site keeps working.

Switching from one store to the other moves nothing: copy `clips/` from the old place to the new
one first (the keys are the same), then switch, then empty the old place. Until then, the clips
left behind are not served, and deleting one does not reach them.

A clip is deleted on request, or with its team; the files follow within a minute (the worker's
`delete_clip_files` job, which retries for days while the store is down). The clips of a member
who leaves stay the team's, signed with their name; erasing their account clears the name. With
the local store, your backups of the `store` volume keep deleted clips as long as you keep them.

## Teams

Team mode is **off** unless `UNTRADED_TEAMS=on`. Off, the API refuses to create a team, to make
an invitation link and to join a team (403 `teams_closed`), a team's link no longer lets anyone
sign in, and the site says so where those actions were (Admin → Teams, a link's page). The teams
that exist stay readable, and their members keep their roles, roster and review; an admin can
still delete one. The public demo's team is imported by the worker
(`untraded-worker import-demo --team`, under "A public demo"), which does not go through it.
Links made before team mode was turned off work again if it is turned back on before they expire
(7 days): revoke them from the team's members page if they should not.

**Each member agrees to the team's own text** (`teamAgreement` in `apps/web/messages`), apart from
the consent to the analysis: what the team sees of them, what stays after they leave. It is asked
when joining, with a box to tick, and at the first visit for the owner an admin gave the team to.
Until they agree, a member sees nothing of the team but its name and their role, counts for none of
its matches, and can only agree, leave, stop sharing their solo matches or, as its owner, delete the
team; their own account is unchanged. The members page tells how many have yet to agree, and names
them to those who manage the members or the roster. Read the text before you set `UNTRADED_TEAMS=on`: it must be true of
your instance (and leave `UNTRADED_NOESIS_PAGE` off: that page says teams are not open). If you
change the text, change `UNTRADED_TEAM_CONSENT_VERSION` with it: a new version `2` needs its text in the site (a `v2` block in `apps/web/messages/en.json` and `fr.json`, in an image
you build), or the site says that it has no text for it and nobody can agree. While a member has not
agreed to the new version, the pages of the team wait for them, and their earlier agreement still
counts for the team: they also still read a match of the team opened by its own address
(`/matches/...`).

With team mode on:

- **An admin creates each team** (Admin → Teams), with its name, its address (`[a-z0-9-]`, 3 to
  32 characters) and its owner, a player who has signed in already. The owner manages the team
  from its members page: roles (owner, coach, player, viewer), the roster, invitation links,
  renaming it, handing it over, deleting it. An owner may take a weaker role once another owner
  remains; the last owner hands the team over first.
- **Invitation links**: a member who manages members makes a link (7 days, 1 to 20 uses, a role no
  stronger than theirs). With `UNTRADED_SIGNUP=invite`, a team's link also lets a new Steam account
  in, past `UNTRADED_MAX_USERS` too: the newcomer signs in from the link, agrees to the consent
  text, then to the team's, and joins. A link stops working when revoked, used up, expired, or when
  its maker leaves. For someone who left the team, or was removed from it, only a link made since
  then works. Removing a member revokes all the team's links, and so does erasing the account of
  someone who is or was a member: make new ones for the players you still expect.
- **The roster rule**: a team sees a match when 3 players of its roster on the match's date
  (registered, consenting to the analysis, and who agreed to the team's text) played it on the
  same side, and one of them sent it or Valve served it (a match someone else sent, which FACEIT
  confirmed, opens nothing to a team by this rule); that side is the team's side ("our side") in its matches, statistics and record. A member
  may also share their solo matches with a team (off by default); the team then sees them without
  a side. A team never sees its members' sessions, advice or votes. A player who leaves keeps
  counting for the matches played while they were on the roster: those stay the team's. One who
  withdraws their consent to the analysis is taken off its players, past matches included: a match
  that no longer has 3 such players goes, one the team sent itself stays without counting them
  among its players (their name in the demo stays, as any player's). If they consent and join again, they count from the day they are back on the roster.
- **Team uploads**: a member with `matches.upload` sends a scrim or an official match for the team
  (Teams → Upload). It counts for the team only, never for a player's account or references, and
  only if 3 of its roster who agreed to the team played it on one side; otherwise it is refused.
  The history says which is missing, the players or their agreements: in the second case, send the
  demo again once they have agreed. The page checks the roster before the file is chosen. The same
  limits as a player's uploads apply, per team.
- **`untraded-worker refresh-access`** recomputes which workspaces see every match, one transaction
  each: after restoring a dump, or to apply a change of the roster rule at once. The worker already
  does it for the players concerned whenever a roster, a membership, a sharing choice, an
  agreement or a consent changes (`refresh_team_access` jobs), and as it starts, for the players of
  a team's matches who have not agreed to it. A team keeps the side it had in a match it sent itself when the
  rule no longer finds one (a player erased, or who withdrew their consent).

- **A report in the team's Discord channel**: a member with `discord.manage` (the owner, and the
  coach by default) creates a webhook in their channel (Discord: Edit channel → Integrations →
  Webhooks) and pastes its address in the team's space. The worker then publishes a summary of
  each team match there (3 of the roster on one side, or a demo sent for the team), or one
  message for the evening, 90 minutes after the last match: the map and the score, the team's
  strong and weak side, post-plants and retakes won, deaths traded, the rounds lost after the
  plant without being outnumbered, and a link to the match (with `UNTRADED_SITE_URL`). No
  player is named. Only matches played after the link was made and in the last 24 hours are
  published, once: `reanalyze` publishes nothing. Nothing else is needed: no Discord
  application, no bot token. The API and the worker call `https://discord.com` and nothing
  else for it, directly (the proxy variables of the environment are not used).
  - The webhook's address lets anyone write in the channel: it is stored sealed with
    `UNTRADED_SECRET_KEY`, never shown again, and never logged. Without that key (the API
    started outside Compose, for one), the panel says the feature is off and nothing is sent.
    To change the key without the teams giving their address again:
    [Changing the secret key](#changing-the-secret-key).
  - Removing the link, or deleting the team, makes the worker delete the messages it
    published (while the webhook still exists). So does giving another webhook's address,
    for the former channel's messages.
  - When Discord refuses what is sent to the webhook (a forum or media channel's webhook takes
    no plain message), the worker stops and the panel says the webhook cannot be used: give
    the address of a webhook of a text channel.
  - A worker started without `UNTRADED_SECRET_KEY` leaves the Discord jobs in the queue, for
    a worker that has the key.
  - When Discord no longer knows the webhook (deleted in Discord), the worker stops and the
    panel asks for a new address.

Deleting a team (its owner, from its members page, or an admin, from Admin → Teams) deletes its
roles, members, roster, invitation links, review, playlists, clips and Discord link. The matches it sent itself
go too, unless they count for a registered user or another source brought them (the worker's
`drop_team_matches` job); its members' own matches stay theirs. The public demo's team is removed
with `untraded-worker remove-demo-team` instead.

## Notifications

Once a player's play session is over and analysed, Untraded can send them a summary and a link to
its report ("Session of 3 matches analysed: 2 priorities, including Untraded deaths."), by a
notification of the installed app and by a direct message of your Discord bot. Nothing is sent
unless the player turns a channel on in their settings; each channel is off on the instance
until you give it its variables. A session is reported about two and a half hours after its
last match ended (the time a next match may start, be played and reach the instance), once per
session and channel. A match that arrives later joins the report, under the same address and
without a new message. A session that ended more than 24 hours ago is not reported, so analysing
old matches again (`untraded-worker reanalyze`) or importing past ones sends nothing; the one
exception is a match Valve gave no demo of at first, whose report leaves when the demo comes, up to
three days after the session.

Once a channel is on, its "Send a test" button in the settings sends a message at once and says how
it went: use it to check your keys. "This site cannot send on this channel" means that the worker
has none (the site offers a channel from the API's variables, the worker sends with its own). A
wrong key or token shows as a failed test: the reason is in the worker's log
(`docker compose logs worker`).

**App notifications** (Web Push, for the site installed as an app or open in a browser that
supports it): generate the instance's VAPID keys once,

```bash
docker compose run --rm --no-deps worker untraded-worker vapid-keys mailto:you@example.org
```

and set the three lines it prints (`UNTRADED_VAPID_PUBLIC_KEY`, `UNTRADED_VAPID_PRIVATE_KEY`,
`UNTRADED_VAPID_SUBJECT`); `compose.yaml` gives the worker all three and the API the public key.
Keep the private key with your other secrets, and keep the pair: browsers subscribe with the
public key, and a new pair makes every device subscribe again. Only the browsers' own push
services are called (Google's, Mozilla's, Apple's and Microsoft's): the worker needs to reach them
over HTTPS. The message is encrypted for the player's browser: the push service reads neither
the text nor who the player is.

The site must be reached over HTTPS: browsers refuse notifications without it (`localhost` aside).
A player turns them on in their settings, on each device; on an iPhone or iPad, only once the site is
installed on the home screen. While no channel is set up, the session report offers them too. Signing
out takes the browser off the player's devices: it shows nothing until they turn it on again.

**Discord direct messages**: in the [Discord developer portal](https://discord.com/developers/applications),
use the application of your server's bot, or create one:

1. *OAuth2*: add the redirect `https://<your site>/api/me/notifications/discord/callback`
   (`UNTRADED_SITE_URL` followed by that path), and copy the client id and secret into
   `UNTRADED_DISCORD_CLIENT_ID` and `UNTRADED_DISCORD_CLIENT_SECRET`;
2. *Bot*: copy its token into `UNTRADED_DISCORD_BOT_TOKEN`, and invite the bot to your server (no
   permission is needed: it writes to players directly, never in a channel);
3. set `UNTRADED_DISCORD_URL` to an invitation to your server.

A player links their Discord account from their settings: Discord asks them to share their
account's id only (the `identify` scope); the API reads it once, revokes the token Discord gave,
and keeps the id alone. Discord lets a bot write to someone only if they share a server and that
person accepts direct messages from its members: otherwise the site tells the player to join your
server (`UNTRADED_DISCORD_URL`) and open their direct messages. Discord is outside the EU: say so
in your consent text if you turn it on.

Erasing a player deletes their devices, their Discord link and the record of what was sent to
them; from the moment they ask, nothing more is sent.

## Erasing a player

A player erases their account from their settings (`POST /me/erase`), or an admin erases them
(`DELETE /admin/players/{steam_id}`). Their account closes at once: signed out, and no longer
followed by the collector. The worker's `erase_player` job then deletes:

- their account, with their sources and encrypted codes (those of the matches whose demo is
  still asked for included), consents, sign-in sessions, votes, invitation and personal workspace;
- the extension's token, and which FACEIT matches they imported;
- their habit settings;
- their notifications: switches, app devices, Discord link, test messages, and the record of what
  was sent;
- their play sessions, advice and aggregates;
- their FACEIT ELO, in the matches that stay and in the worker's cache of FACEIT's answers (FACEIT
  is not asked about them again);
- the matches no other user played in: rows, Parquet and raw demo;
- their memberships and their rows of every roster (history included).

A match a team sent for itself stays, whoever played it: it is the team's, and keeps its side,
its place in the team's statistics and record. The review comments and clips they left in a team
stay the team's, signed by nobody. The live invitation links of the teams they are or were a member
of are revoked. A player who owns a team hands it over, or deletes it, first: until then, the
erasure is refused (409 `owner_must_hand_over`, on their settings page as in Admin → Players).

The matches other users played in stay, as those users' matches. The erased player is then one
of the players there like anyone not registered, and is left out of the level references. Their name
stays in those matches, and a match parsed later for someone else holds it too, as any demo does;
the database keeps it nowhere else.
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

Keep `UNTRADED_SECRET_KEY` as long as your backups, but apart from them (a password manager, for
one): whoever has both can read the codes. Without it, the authentication codes in the dump
cannot be decrypted, and every player has to give their codes again (next section).

A dump made before a change of key needs the key of that time. Keep the current one in `.env`, and
before the last command above (`docker compose up -d`), bring the database up to date with
`docker compose run --rm migrate`, then re-encrypt it as in step 4 of the next section, with the
dump's key as the former one.

## Changing the secret key

There is one key at a time: what the former `UNTRADED_SECRET_KEY` encrypted cannot be read with the
new one. `untraded-worker change-secret-key` re-encrypts it, so that players and teams have nothing
to do:

- the players' authentication codes;
- the addresses of the teams' Discord webhooks, and those kept while a former channel's messages are
  being deleted;
- the share codes of the matches whose demo Valve did not give yet, or that another followed player waits for (until the match is analysed).

Nothing else depends on the key, except a Discord account being linked at that very moment (the
player starts again). **If the key leaked, re-encrypting is not enough**: see
[below](#if-the-key-leaked).

1. Keep the former key where you keep your secrets, apart from the backups: the dumps made until
   now need it. The new one of step 3 goes there too.
2. Stop the three services that use the key: `docker compose stop api collector worker`. One left
   running with the former key could store codes with it, or take a team's webhook for a dead one.
   If something updates or restarts the stack by itself, pause it too.
3. Generate a key (`openssl rand -base64 32`) and put it in `.env` as `UNTRADED_SECRET_KEY`, or in
   your orchestrator's stack variables. The three services must stay stopped until step 4 is done:
   an orchestrator may start them when the variables are saved. With the new key too early, the
   worker takes the teams' webhooks for dead ones, and forgets the messages it had left to delete
   ([what does not come back by itself](#the-wrong-key-by-mistake)).
4. Re-encrypt. The command reads the new key from `UNTRADED_SECRET_KEY`, as the services will, and
   the former one from `UNTRADED_SECRET_KEY_FORMER`, typed here so that neither the screen nor the
   shell's history keeps it:

   ```bash
   read -rs UNTRADED_SECRET_KEY_FORMER && export UNTRADED_SECRET_KEY_FORMER   # paste it, then Enter
   docker compose run --rm --no-deps -e UNTRADED_SECRET_KEY_FORMER worker untraded-worker change-secret-key --dry-run
   docker compose run --rm --no-deps -e UNTRADED_SECRET_KEY_FORMER worker untraded-worker change-secret-key
   ```

   `--dry-run` writes nothing. Both only show how many values of each kind are re-encrypted, are
   already with the new key, or are unreadable: opened by neither key, and left as they are. The
   first dry run should show values to re-encrypt; if everything is already with the new key, the key
   in `UNTRADED_SECRET_KEY` has not changed (step 3).
5. `docker compose up -d` recreates the three services with the new key (`restart` would keep the
   former one). Their order does not matter.
6. Run the command of step 4 once more, without `--dry-run`: it finds nothing to re-encrypt, unless
   a service was still running with the former key. Then `unset UNTRADED_SECRET_KEY_FORMER`.

The command writes everything or nothing: it reads each value back with the new key before it
commits, and an error leaves the database as it was. It can be run again at any time, as it skips
what the new key already opens. To go back to the former key (never one
that leaked), do the same with the two keys swapped.

When it says that:

- *neither key opens anything*: `UNTRADED_SECRET_KEY_FORMER` is not the key the values were stored
  with;
- *they are the same key*: step 3 is missing, or the orchestrator still gives the former key;
- *a service is writing in the database*: at step 4, one of step 2 is still running; at step 6, the
  services are up, so run the command again;
- *missing UNTRADED_SECRET_KEY_FORMER*: `sudo` drops the variable; use
  `sudo --preserve-env=UNTRADED_SECRET_KEY_FORMER docker compose run ...`.

### If the key leaked

Whoever has the former key and a dump, or another copy of the database, made before the change can
read what is in the list above, whatever you do to the database. Change the key as above, so that
the next dumps are safe, then have what it protected replaced. The site does not ask for it, as
nothing looks wrong to it: tell your players and teams yourself.

- Each player creates a new authentication code at Steam, which replaces the former one, those you
  no longer follow included. The collector is then refused at its next round (within the hour by
  default), and the player's settings ask for the new code and a share code. For a player you added
  yourself: `update-source --steam-id ... --auth-code`.
- Each team deletes its webhook in Discord, and the former ones it no longer uses, then pastes a new
  one's address in its space: a new webhook alone leaves the former address working.
- Share codes cannot be replaced: they only name matches.

If the key leaked with the whole `.env`, replace its other secrets too: the Steam Web API key, the
FACEIT, Discord and VAPID keys, and these two, for which editing `.env` is not enough:

- the database's password: change it in PostgreSQL first (`ALTER ROLE untraded PASSWORD ...`), as
  `UNTRADED_DB_PASSWORD` only sets it on an empty volume;
- the bot's session: sign the account out of its devices at Steam, empty `BOT_REFRESH_TOKEN`, and
  delete the token the collector keeps (`docker compose run --rm collector sh -c 'rm -f /data/.state.json*'`);
  then log the bot in again ([First start](#first-start)).

Delete the dumps you no longer need, their copies included.

### If the former key is lost

What it encrypted is lost with it. Put a new key in `.env`, then `docker compose up -d`. Accounts,
matches, reports, sign-ins and notification settings stay. These do not:

| Encrypted with the key | After the change | What to do |
|---|---|---|
| The players' authentication codes | nobody is followed until they give their codes again; the home page and the settings ask them to | each player gives their two codes in their settings. The authentication code may be the same. Following starts again at the share code: that of the oldest match missing from the site (less than a month old) leaves none out. For a player you added yourself, `update-source --steam-id ... --auth-code` goes on from where it stopped ([collector](../apps/collector/README.md#managing-the-followed-players)) |
| The address of a team's Discord webhook | nothing more is published; the team's page asks for the channel again, from the first match or test message that fails | a member with `discord.manage` pastes the webhook's address again (the same one works). Matches played before that are not published |
| The share codes of the matches whose demo Valve did not give yet | they are not asked for again, and become `unavailable` 72 hours after they were found | nothing, or send the demo from the upload page |
| The address of a channel removed or replaced, while its messages are being deleted | the messages left stay in the channel | delete them in Discord. To replace a channel after the change, paste its former address first, then the new one: its messages can then be deleted |

`docker compose logs collector` says that the key opens none of the codes: expected here. Each
player is followed again within minutes of giving their codes, or at the next round at the latest,
whatever the others do.

### The wrong key by mistake

The collector logs `NO PLAYER IS FOLLOWED: UNTRADED_SECRET_KEY opens none of the ... authentication
code(s)` at each round. The stored codes are left as they are. Either put the former key back (never one that
leaked) and run `docker compose up -d`, or keep the new one and re-encrypt (steps 2, 4, 5 and 6
above). The players are followed again at the first round, and the message asking for their codes goes by itself. What
does not come back by itself:

- with the former key back, codes and addresses given in between: they have to be given again, or
  moved back by the command (the key in between as the former one);
- a team's channel marked as broken: a member sends a test message from its page to resume;
- the messages of a channel removed in between: they stay in Discord;
- matches still waiting for their demo 72 hours after they were found: they are given up.

## Updating

```bash
git pull && docker compose pull && docker compose up -d
```

`git pull` brings the new `compose.yaml`, `docker compose pull` the new images (with
`UNTRADED_IMAGE_TAG` set, change it to the new commit first). Building them here instead:
`git pull && docker compose -f compose.yaml -f compose.build.yaml up -d --build`. Old images stay
on the disk until `docker image prune`.

`migrate` applies any new migration before the services start, and sessions are recomputed as
new matches arrive. The files derived from the Parquet are not rewritten by themselves: after an
update that changes them, write them for the matches parsed before. Each command skips the
matches that already have them; `--force` rewrites every match. Recomputing a session keeps
its address, even when a match joins it, and the votes on the findings that still fire,
at the same rule version; a finding that no longer fires, a new version of its rule, or a session
withdrawn because one of its matches no longer counts for the player, loses its votes.

```bash
docker compose exec worker untraded-worker reanalyze         # new metrics or versions, a new win-probability model (the Untraded Rating)
docker compose exec worker untraded-worker reanalyze --force # every match; once when updating past the rule on whom a sent demo counts for; optional after the references by mode (FACEIT sessions compared with FACEIT)
docker compose exec worker untraded-worker backfill-spread   # once after migration 0015: the spread of older sessions' references (no session is recomputed)
docker compose exec worker untraded-worker backfill-team-stats   # after migration 0020 and after a new team metric (the T takes): the team metrics of older matches (nothing else is recomputed)
docker compose exec worker untraded-worker swings --force    # the swing table alone (reanalyze writes it too, with the rating and the replays)
docker compose exec worker untraded-worker replays --force   # a new round replay format (round viewer)
```

**Before updating to a version with migration 0035** ("One import for the lobby"), if you use
`FACEIT_API_KEY` or may set it later, and your players agreed to a text of your own, under a version
other than `1` and `2` (one that opens teams, say): the consents already given count at once, so
confirmed matches that others sent reach those players. If that text does not say so, changing
`UNTRADED_CONSENT_VERSION` is not enough: a player keeps the version they agreed to until they agree
again. Build the worker with that version added to `TEXTS_WITHOUT_LOBBY`
(`apps/worker/src/untraded_worker/credit.py`), and keep that change in every later build as long as
a player's latest consent names that version: a published image does not have it. Then publish a
text that says it under a new version: each player gets these matches once they agree to it. Players
who agreed to `1` or `2` need nothing.

If a player withdrew their consent on your instance, the Valve matches found since then for other
players leave their account by themselves in the minutes after the update, when the worker is idle:
their list, and the reports that hold them, with their votes. A match nobody else has is deleted.
A player who never answered the consent question gets the Valve matches found for others only if the
collector follows them (`add-source`), or once they agree; they keep those they have. Those found
while their source was paused, or before they were added when all are more than 30 days old, come
with `untraded-worker refresh-access`. Before `remove-source`, let their matches on the way be
analysed, or have them agree on the site: one analysed afterwards would not reach their list.

**If you use FACEIT** (`FACEIT_API_KEY` or `UNTRADED_FACEIT_LINKS=on`), check
`UNTRADED_CONSENT_VERSION` in your `.env`. The texts `1` and `2` describe neither the extension nor
what is asked of FACEIT: with them, importing is off, with or without a FACEIT key, and the matches
of those who agree to them are not checked (the API says so at its start). Remove the line, and
players agree to version `3` at their next visit. Players whose last agreement is to `1` or `2` must
agree to the present text before they import; their files are still taken. A text of your own under
another version is taken as describing them: it must say that FACEIT is asked for the matches' date
and statistics, their players' ELO and the player's recent matches.

**Before updating to a version with migration 0037** ("Teams"), if your instance has teams: nobody
has agreed to the team's text yet, so every member, the owner included, is asked at their next
visit.

- **Stop the worker and the API while the migration runs**, as for any migration that changes the
  arguments of a function (here, joining a team), once the team uploads under way are done (Teams →
  Upload): a demo parsed after it is refused until 3 of its players have agreed, and has to be sent
  again. `docker compose stop worker api`, then the update.
- Until then their team is closed to them. If you cannot wait, tell your players to open the site.
- The matches a team saw through its players (3 of the roster on one side, or a solo match shared)
  leave it when the migration runs, and come back by themselves once 3 of the players who played
  them on one side have agreed (or once the one who shared it has agreed and turned sharing on
  again). Nothing is deleted: neither the
  matches, nor the comments, tags and playlists on them, which come back with them. The matches the
  team sent itself stay.
- A match that rests on someone who left the team before the update does not come back unless they
  join again: they have not agreed.
- Sharing solo matches is off for every member until they agree and turn it on (Settings).
- A member put on the roster who never agrees counts for nothing: the members page names them.
- **Create new links**: the migration revokes every invitation link.
- The rosters, history included, hold only players who consent to the analysis.
- The new worker checks the teams' access as it starts. If a worker of an earlier version ran after
  the migration, restart the new one, or run `untraded-worker refresh-access`.

The public demo's team needs nothing.

The replays carry the swings, read from the `swing` table: `reanalyze` writes both, so a new model
needs nothing more. While it runs, a match that waits for its turn keeps the rating it had on its
page and in the lists, unless the metric's major version changed; the figures over several matches
(references, habits, team statistics) only count the matches already done. It ends by computing the
references by level again, and the reports compared with a level after them; if it stops before,
run it again.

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
the demo user first: Admin → Players hides the demo's invented accounts, every fake SteamID below
`76561197960265728`, until you click "Show them"). Set `UNTRADED_DEMO_STEAM_ID=76561190000100001` for the API: the demo then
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
