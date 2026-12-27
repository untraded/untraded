<!--
SPDX-FileCopyrightText: 2026 The Untraded Authors
SPDX-License-Identifier: AGPL-3.0-only
-->

# untraded-api

The HTTP API (FastAPI). AGPL-3.0-only. Steam sign-in, the signed-in player's matches, sessions
and their reports, habits, the 2D viewer's round replays, what a player gives on the site
(consent, codes), the demos players send, FACEIT links from the browser extension,
notifications, teams, erasure, and the admin's routes.

```bash
just db-up && just db-migrate
UNTRADED_PUBLIC_URL=http://localhost:8000 UNTRADED_WEB_URL=http://localhost:3000 uv run untraded-api
```

`untraded-api` listens on `127.0.0.1:8000` (`--host`, `--port`; the container uses `0.0.0.0`)
and trusts the reverse proxy's `X-Forwarded-*` headers.

| Variable | Default | Role |
|---|---|---|
| `UNTRADED_DATABASE_URL` | the `compose.dev.yaml` database | PostgreSQL |
| `UNTRADED_PUBLIC_URL` | `http://localhost:8000` | where browsers reach the API; Steam sends users back to `/auth/steam/callback` under it. `https` makes the cookie `Secure` |
| `UNTRADED_WEB_URL` | `http://localhost:3000` | where users land after signing in or out |
| `UNTRADED_SESSION_DAYS` | `30` | how long a sign-in lasts |
| `UNTRADED_ADMIN_STEAM_IDS` | unset (no admin) | SteamID64s of the admins, comma-separated: only they reach the `/admin` routes (403 otherwise) |
| `UNTRADED_SIGNUP` | `invite` | who may create an account: `invite` (an admin's invitation or a team's link) or `open` (any Steam account) |
| `UNTRADED_MAX_USERS` | unset (no cap) | in open sign-up, the most accounts; past it, a new account asks for a place |
| `UNTRADED_TEAMS` | `off` | `on` opens team mode: creating a team, joining one, invitation links |
| `UNTRADED_DEMO_STEAM_ID` | unset (no demo) | the demo account loaded by `untraded-worker import-demo` (`76561190000100001`): `/auth/demo` opens it to anyone, read-only. A real SteamID64 is refused at start |
| `FACEIT_API_KEY` | unset | a FACEIT Data API key (server side): a FACEIT demo sent takes the date of its match, read from its file name (`1-<uuid>…`), and the extension gets the list of matches to import; unset, the date the player gives stays and the list is empty |
| `UNTRADED_FACEIT_LINKS` | `off` | `on`: the browser extension may send the links of FACEIT demos, which the API downloads (`faceit_fetch.py`) |
| `UNTRADED_FACEIT_DEMO_HOSTS` | unset | hosts of FACEIT demos to accept besides the known ones, comma-separated, whole names; anything else is refused at start |
| `UNTRADED_EXTENSION_FIREFOX_URL`, `UNTRADED_EXTENSION_CHROME_URL` | unset | where the extension is installed from (https) |
| `UNTRADED_VAPID_PUBLIC_KEY` | unset | the key browsers subscribe to the app notifications with; unset, that channel is off |
| `UNTRADED_DISCORD_CLIENT_ID`, `UNTRADED_DISCORD_CLIENT_SECRET` | unset | the Discord application a player links their account with; unset, that channel is off |
| `UNTRADED_DISCORD_URL` | unset | the instance's Discord server, which a player joins so that the bot may write to them |
| `UNTRADED_SIGNUP_COUNTS` | `on` | the visits that reach each step before an account are counted, as totals per day (`signup_steps.py`); `off` counts nothing |
| `UNTRADED_CONSENT_VERSION` | `3` | the version of the consent text the site shows: a player agrees to this one, and again when it changes |
| `UNTRADED_SECRET_KEY` | unset | the collector's key (32 bytes, base64): encrypts the authentication code a player gives on the site, and the address of a team's Discord webhook. Unset, players cannot give their codes (503), and teams cannot link a channel |
| `UNTRADED_TEAM_CONSENT_VERSION` | `1` | the version of the team agreement the site shows: a member agrees to this one before their team opens, and again when it changes |
| `STEAM_WEB_API_KEY` | unset | checks a player's codes with Steam before keeping them; unset, they are kept unchecked |
| `UNTRADED_BACKUPS_DIR` | unset | the `backup` service's dumps, read only, for `/admin/health` |
| `UNTRADED_STORE_DIR` | unset | the worker's store, read only, for the round replays and the team's rounds laid over each other; unset, every replay is a 404 and every round of an overlay is `unavailable` |
| `UNTRADED_UPLOADS_DIR` | unset | where the demos players send are written, for the worker (`ingest_upload`); unset, uploads are off (503) |
| `UNTRADED_UPLOAD_MAX_MB` | `400` | the largest file a player may send |
| `UNTRADED_UPLOADS_PER_DAY` | `20` | uploads per player in 24 hours, those that failed counted apart (migration 0035); `0` for no limit |
| `UNTRADED_UPLOADS_IN_FLIGHT` | `3` | a player's uploads not analysed yet; `0` for no limit |
| `UNTRADED_UPLOAD_MIN_FREE_GB` | `5` | uploads are refused when they, with those being received, would leave the uploads disk less free space; one under way is cut below it |
| `UNTRADED_WORKER_MIN_FREE_GB` | `5` | the worker's threshold (downloads wait below it on the store's disk, and parses below 2.5 GB), shown by `/admin/health` (`store_disk`); give it the worker's value |
| `UNTRADED_CLIPS_*`, `UNTRADED_CLIP_MAX_MB`, `UNTRADED_CLIP_MAX_SECONDS` | see the guide | a team's clips: where they are kept, and their limits ([Team clips](../../docs/self-hosting.md#team-clips)) |

## Routes

| Route | |
|---|---|
| `GET /auth/steam` | redirects to Steam |
| `GET /auth/demo` | opens a 2-hour session on the demo account for anyone, without Steam, and redirects to the web (a visitor already signed in keeps their session); 404 without `UNTRADED_DEMO_STEAM_ID` or before the import. The demo account reads only: every request of it other than a read or `POST /auth/logout` gets 403 `demo` (one check on the whole app), and it is never an admin |
| `GET /auth/steam/callback` | checks that the sign-in started in this browser (the `state` of the `__Host-untraded_signin` cookie (`untraded_signin` over plain http), set by `/auth/steam` for 10 minutes: no login CSRF), checks Steam's answer with Steam (`check_authentication`), opens a session for a registered or invited account, or for any account with `UNTRADED_SIGNUP=open` (the account is created at its first sign-in), sets the cookie, redirects to the web: a team invitation's page, else `/faceit` when the web's `untraded_go` cookie says so, else the home page (`?signin=not_invited`, `?signin=full` or `?signin=failed` otherwise) |
| `GET /signup` | how a new account gets in here (`invite` or `open`), whether the cap is reached, and whether the landing page says it was shown (`counted`); public |
| `POST /auth/invitation-request` | a visitor whose sign-in was refused asks for an invitation (the web's form): the callback gave them a signed cookie, valid 30 minutes, naming the Steam account it proved; the request is recorded with the public Steam name when `STEAM_WEB_API_KEY` is set. Back to the web with `?signin=requested` (or `request_expired`) |
| `POST /auth/logout` | ends the session |
| `POST /signup/landing` | the landing page was shown: one more in the day's total, with nothing about the visitor. The answer does not say whether it counted (robots, a flood, counting turned off) |
| `GET /me` | the signed-in user: admin or not, their current consent and the current text's version, their source (followed, last success, last error), whether codes can be kept here, and their workspaces, teams included (401 otherwise) |
| `POST /me/consent` | records the player's consent (`text_version`, `analysis` for box 1, `research_corpus` for box 2); 409 unless it names the current text. `analysis: false` withdraws it and pauses their sources |
| `PUT /me/source` | keeps the player's two codes (`auth_code`, `share_code`, found in what was pasted, put back in place if swapped) once Steam accepted them; the authentication code is stored encrypted. 409 without consent, 422 names the refused field, 503 when Steam does not answer or no key is set |
| `GET /me/settings/references`, `PUT /me/settings/references` | whether the player is left out of the level references (`{"opt_out": true}`) |
| `GET /me/habits?reference=&mode=` | the player's habits over 30 days, against their level or the one above, in Premier or FACEIT (`docs/habits.md`) |
| `PUT /me/settings/habits` | what the habits compare with by default: the level, the mode, a band chosen by hand |
| `GET /me/notifications`, `PUT /me/notifications` | the channels of the session report (app, Discord), and their switches |
| `POST /me/notifications/push`, `DELETE /me/notifications/push/{device}` | adds or removes a device for the app notifications |
| `POST /me/notifications/test`, `GET /me/notifications/test/{id}` | `{"channel": "push"}` or `"discord"`: a test message on a channel that is on, sent by the worker, and how it went. 409 `channel_off`, `test_waiting`; 429 after three in an hour |
| `GET /me/notifications/discord/link`, `GET /me/notifications/discord/callback`, `DELETE /me/notifications/discord` | links the player's Discord account (`identify` only), and unlinks it |
| `POST /me/erase` | `{"confirm": true}`: the player's right to erasure. The account closes at once (signed out, no longer followed), then the worker deletes their data (`erase_player`) |
| `GET /matches?limit=&offset=&mode=&map=` | the user's own matches, most recent first, with their team, result and headline numbers (20 by default, at most 100), of one `mode` (`premier`, `faceit`, `esea`, `scrim`, `pro`) and one `map` (its id, such as `de_nuke`) when asked; `total` counts the matches that pass the filters, `modes` and `maps` are the choices worth offering (the maps are those of the mode asked). `GET /teams/{slug}/matches` takes and answers the same |
| `GET /matches/{id}` | a match: score, rounds, players and their headline numbers (404 when not visible) |
| `GET /matches/{id}/players/{steam_id}` | every value metric of a player in that match, on the scopes `match`, `ct` and `t` |
| `GET /matches/{id}/players/{steam_id}/rating` | the player's Untraded Rating in that match, its margin, the rounds, the player's level, and its parts (`shooting`, `utility`, `trade`, `objective`, `taken`, `team`, `balance`, `baseline`), which add up to it |
| `GET /matches/{id}/rounds/{n}/replay?v=` | a round as the 2D viewer replays it (`docs/replay-format.md`), gzipped JSON the browser keeps for a day. `v` is the format the viewer reads: a replay in another version is a 404 that is not cached |
| `GET /sessions?limit=&offset=` | the user's play sessions, most recent first, with their record, maps, headline comparisons and first priority |
| `GET /sessions/{id}` | a session's report: its reference (own days, level or none, and the modes it holds), the costliest habit, matches, up to three priorities with their evidence, the session's other findings (`other_findings`, same shape), the previous priorities' indicators since (follow-up), and every metric against the reference (`reference`, with `reference_p10` and `reference_p90`, the 10th and 90th percentiles of the reference's per-match values in the same unit and basis, `null` when the reference is not shown or too small; they are values of single matches, and a session is about two, so it is less spread) |
| `POST /advice/{id}/feedback` | useful (`{"vote": 1}`), not useful (`-1`) or take the vote back (`0`) on one of the user's priorities or other findings |
| `POST /uploads?name=&mode=&played_at=` | a demo the player sends, as the request body (`.dem`, `.dem.bz2`, `.dem.gz` or `.dem.zst`), streamed to the uploads directory and checked as it arrives. `mode` is `faceit`, `esea` or `scrim`; the worker recognises a demo from Valve's servers as Premier whatever the choice. 202 with its id, then the worker's `ingest_upload`. Refusals name their reason: `not_a_demo` (422), `too_large` (413), `disk_full` (507), `consent` (409), `quota` or `busy` (429, also past 16 files being received, 2 from one player); 503 when uploads are off. Run the API as one process: it counts the transfers in memory (`transfers.py`) |
| `POST /uploads?team={slug}`, `GET /teams/{slug}/uploads` | the same for a team (`matches.upload`): the match counts for the team alone, and needs 3 players of its roster, who agreed to the team, on one side |
| `GET /uploads/faceit/{match_id}` | when a FACEIT match started (`played_at`, null when FACEIT cannot say or no key is set), for the upload form |
| `GET /uploads` | the player's uploads of the last 30 days, newest first (`processing`, `ready`, `refused` or `failed`, with the reason), the largest file accepted, and why a new one would be refused, if it would |
| `GET /extension` | whether the browser extension may be used here, when it was linked and last used, a mark of that link (`link_mark`, which the page hands to the extension: an import starts only if both hold the same), and where to install it |
| `POST /extension/token`, `DELETE /extension/token` | a new token for the extension (`utx_…`, shown once, replaces the previous one), and unlinking it. 503 `off`, 409 `consent` |
| `GET /faceit/matches` | (session or token) all the FACEIT matches of the last 28 days left to import, newest first, and why a link would be refused now, if it would |
| `POST /faceit/links` | (token only) `{"url"}`, the signed link of a FACEIT demo: downloaded at once, then an upload like any other. 202 with its id; 503 `off`, 422 `bad_link`, 409 `already` or `consent`, 429 `quota` or `busy`, 507 `disk_full` |
| `GET /faceit/links/{upload_id}` | (session or token) what became of it: `fetching`, `processing`, `ready`, `refused` or `failed`, with the reason |
| `GET /teams/{slug}`, `PATCH`, `DELETE` | a team: its members, roster and roles; renaming and deleting it |
| `GET /teams/{slug}/agreement`, `POST` | the version of the team's text the user is asked, and the one they agreed to; agreeing (`text_version`). Until then every other route of the team answers 403 `team_consent_required`, but leaving it; the demo is asked nothing |
| `/teams/{slug}/members/{user_id}`, `/teams/{slug}/owner`, `/teams/{slug}/roles`, `/teams/{slug}/roster/{steam_id}`, `/teams/{slug}/share-solo` | members, ownership, the team's own roles, the roster, and the user's choice to share their solo matches |
| `/teams/{slug}/invitations`, `GET /team-invitations/{token}`, `POST /team-invitations/{token}/accept` | invitation links: making, listing and revoking them; reading one and joining, with the `text_version` of the team's text agreed to |
| `GET /teams/{slug}/overview`, `/teams/{slug}/matches`, `/teams/{slug}/matches/{id}`, `/teams/{slug}/stats`, `/teams/{slug}/findings`, `/teams/{slug}/rounds` | the team's matches read from its side, its tactical stats, what stands out in them ([team findings](../../docs/team-findings.md)), and its rounds filtered by situation |
| `GET /teams/{slug}/rounds/overlay?map=` | the rounds of `/teams/{slug}/rounds` on one `map` (required), with the same filters and rights and no `limit` nor `offset`: the first 100, each as the 2D radar draws it, in pixels: both sides' positions second by second, grenades, kills and the plant. Nobody is named, on either side: no name, SteamID, weapon or index of a player. `unavailable` counts the rounds without a replay to read (none in this version of the format, a damaged file, a map without a radar, no `UNTRADED_STORE_DIR`). Never cached by the browser (`no-store`); 503 `busy` when too many requests are reading replays ([memory](#round-summaries)) |
| `/teams/{slug}/matches/{id}/review`, `/teams/{slug}/matches/{id}/rounds/{n}/comments`, `/teams/{slug}/matches/{id}/rounds/{n}/tags`, `/teams/{slug}/comments/{id}`, `/teams/{slug}/review/tags`, `/teams/{slug}/playlists` | the review: comments and tags on a round, playlists of rounds |
| `/teams/{slug}/stratbook`, `/teams/{slug}/clips` | lineups, strats and execs, and their short clips |
| `/teams/{slug}/discord` | the team's report in its Discord channel: link a webhook, test it, remove it |
| `GET /admin/teams`, `POST /admin/teams`, `DELETE /admin/teams/{slug}` | the teams; creating one for its owner, deleting one |
| `GET /admin/players` | every player, newest first, with their state (`invited`, `joined`, `consented`, `followed`, `paused`, `withdrawn`), consent, source and matches |
| `POST /admin/invitations` | invites a Steam account (`steam_id`, `display_name`): its first sign-in creates the user |
| `GET /admin/invitation-requests`, `DELETE /admin/invitation-requests/{steam_id}` | the accounts that asked for an invitation, oldest first, and dismissing one; inviting an account (`POST /admin/invitations`) removes its request |
| `DELETE /admin/invitations/{steam_id}` | withdraws an invitation not used yet |
| `DELETE /admin/players/{steam_id}` | erases a player as `POST /me/erase` does, invitation included (409 for the admin themself) |
| `POST /admin/sources/{id}/pause`, `POST /admin/sources/{id}/resume` | stops or resumes following a player; resuming is refused (409 `no_consent`) while they do not consent, but for the admin's own source when they never answered |
| `DELETE /admin/sources/{id}` | stops following a player and deletes their encrypted code; their matches, account and access to the site stay |
| `GET /admin/funnel?days=` | where players stop, over the last 7, 30 (the default) or 90 days: the totals of the steps before an account, how far the accounts made in the period have come, and who came back among those old enough. Numbers only (`funnel.py`) |
| `GET /admin/health` | database size, jobs by status and the last failed ones, matches of the last 7 days by status, sources (total, paused, erroring), the newest dump and the off-site copy's `offsite.json` if any, free disk |
| `GET /health` | liveness |

## Round summaries

`/teams/{slug}/rounds/overlay` cuts each round's replay down to a summary (`team_overlay.py`, about
6 kB, where a replay is 0.6 MB of JSON), and keeps the 2,000 used last in memory: about 12 MB, 32 MB
at most. There is nothing to set. A summary is read again when its file changes (date or size) and
holds neither an identity nor a team; rights are checked in the database on every request, before
it is used. Reading 100 replays for the first time takes a second or two: one request does it at a
time, for 10 seconds at most, without a database connection, and four at most wait for their turn,
10 seconds each. Past that, 503 `busy`: what was read is kept, so asking again goes on from there.

## Security

- **Sign-in is by invitation by default**: the database opens a session only for a Steam
  account with a user, a pending invitation or a team's valid link (`open_auth_session`). With
  `UNTRADED_SIGNUP=open`, it also creates an account for any other, up to `UNTRADED_MAX_USERS`.
  Admins invite from the site; the collector's `add-source` also creates a user.
- The cookie (`untraded_session`, `HttpOnly`, `SameSite=Lax`, `Secure` over https) holds a
  random token; the database keeps its sha256 only.
- The browser extension's token (`Authorization: Bearer utx_…`, kept as its sha256) opens the
  routes marked (token) above and no other.
- Every request runs in one transaction as `untraded_api`, with `app.user_id` set: row-level
  security (ADR 0011) decides what it sees. The role reads; it writes only the player's own
  consent, votes, and habit and notification settings, and the rest (their codes, uploads,
  erasure, everything of a team) through database functions that check the caller.
- The `/admin` routes are the main exception: once the user is checked to be an admin, they run
  as the connection's own role, over every player. `/me/settings/references` runs as that role
  too, on the signed-in user's own row only.

## Tests

`uv run pytest apps/api`. The tests marked `db` need `UNTRADED_TEST_DATABASE_URL` (they empty
`app_user` and the match tables); CI runs them on PostgreSQL 16. Steam is replaced by a fake in
every test, and the match tests load the `premier-half` fixture as the worker would.

Steam ids are strings in JSON: they do not fit in a JavaScript number. Metric values are those
of the current version of each metric (`metric_current`), or, on the match routes, of its former
minor version while the match waits to be analysed again (`matches.READABLE`), with the default
parameters.
