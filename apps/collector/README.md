<!--
SPDX-FileCopyrightText: 2026 The Untraded Authors
SPDX-License-Identifier: AGPL-3.0-only
-->

# collector

Follows players' Valve matches (Premier) and queues their demos for the worker. AGPL-3.0-only.
The proper version of spike S0.1.

Each round, for each enabled `ingest_source` of kind `valve_bot` whose player's account is not
being erased:

1. collects the match of the code the player gave, when it is not known yet: the chain only
   gives the matches after a code, and a new player would otherwise wait for their next match.
   A code whose match the player did not play is set aside (`config.refused_share_code`) and
   only starts the chain. For a source that has never succeeded, the player's matches that other
   players already brought get their session too;
2. walks the player's share-code chain from the last known code (Steam Web API,
   `GetNextMatchSharingCode`), at most `MAX_MATCHES_PER_RUN` new codes, and no more than leaves
   `MAX_MATCHES_IN_FLIGHT` of the player's matches between recorded and parsed (a player at the
   limit is skipped until the worker catches up);
3. asks the Game Coordinator, through a bot account, for each new match's demo URL (the bot
   asks for the free CS2 license itself if it does not own it);
4. records the match (`match`, `match_source`) and its `download` job in one transaction, and
   moves the known code forward. The worker downloads, parses and analyses it: a match played
   less than 12 hours ago before the backfill of past matches (migration 0024). A match Valve gives
   no link for is recorded `pending`, without a job, and the chain goes on;
5. asks again for the matches whose demo is still awaited and due, in the same bot session (below).

Between two rounds, the collector looks every 30 seconds for players who just gave a code, and
collects them alone, at once, in at most 10 such rounds an hour (Steam limits the bot's logons).
When the Game Coordinator does not answer for that match, or says nothing about it, it is asked
again 5 minutes later, 3 times in all; then only the chain counts. In a round of everyone, these players go last.

### A demo Valve does not give yet

Valve sometimes answers without a link, or with a link that answers 404 or 410. The match then waits
as `pending` and is asked for again: 10 minutes later, then after twice as long each time (12 hours
at most), and a last time 48 hours after it was found. Then it is `unavailable`, for good. The
schedule is `next_demo_ask()` in the database (migration 0034). Asks are made at the end of the
rounds, so one that is due waits for the next round (`COLLECTOR_INTERVAL_SECONDS`, sooner while a
player catches up): at most 20 a round, the last match played first, and after them those whose last
ask had no answer.
Matches already `unavailable` before that migration are not asked for again.

- `demo_request` holds what it takes: the match's share code, encrypted like the authentication
  codes, the number of asks and the next date. The row goes as soon as the match is settled
  (downloaded, failed or given up), and with the player's source or account.
- `match_follower` holds the other followed players whose chain reached the match before it was
  analysed, each with their own copy of the code, encrypted too. When the player who brought it
  pauses, withdraws or leaves, the match goes to one of them, and is asked for in their name.
- Before anything is written, the source must still be followed and the player's consent not
  withdrawn. A withdrawal ends the requests at the next round; a pause suspends them, and they
  end 72 hours after the match was found.
- A request the Game Coordinator does not answer never gives a match up: it is tried again later,
  after the others, for one more day after the 48 hours.
- Every answer is logged by its shape, to learn when Valve has demos: `ask 2, link no, match age 1.5
  h, 24 round(s), present: ..., absent: ...`. Never a share code, a Steam ID or a link.

### Sparing Steam

A pause follows every request to the Steam Web API and the Game Coordinator. A 429 of the Web API
stops the round; the next one starts at the player it stopped at, 15 minutes later at least. After
a failed logon, the bot leaves Steam alone for 5 minutes, then twice as long after each failure in
a row (2 hours at most; a restart of the collector starts afresh). Asking again for a demo never
logs the bot in between two rounds, nor after a 429.

### The bot's refresh token

The bot logs on with a refresh token, which Steam makes valid for about 200 days. `login` gets the
first one, with the password and a Steam Guard code; then it renews itself (`src/bot-token.ts`):

- **Renewal.** From 60 days before the expiry, a logon also asks Steam for a new token, once a day at
  most, restarts included. Steam decides when it gives one, and does not document it. Once it has, it
  refuses the former token. So nothing is asked for while nothing can be written in
  `COLLECTOR_DATA_DIR`, nor when the new token would replace a kept one of another account that still
  works, or a file the system refuses to read (a damaged one is replaced). The bot only logs on when there is a match to ask for: an instance that collects nothing
  during those 60 days does not renew its token.
- **Stopping.** A collector told to stop while it waits for a new token, or writes it, finishes
  first, two minutes at most; otherwise it leaves at once. The `compose.yaml` of the repository gives
  it that time (`stop_grace_period`). With Docker's own 10 seconds, or `docker stop` with a shorter
  `-t`, an answer that takes longer is lost, and with it the token if Steam had renewed it.
- **Which token is used.** Of the kept one (`.state.json`) and `BOT_REFRESH_TOKEN`, the last one Steam
  issued, by the date inside the token; the kept one if they are equal. An expired or unreadable
  token is never used. So a renewed token wins over the one it came from, still in the environment;
  a newer one put in the environment by hand wins over a kept one; and `login` wins over both.
  When Steam refuses one, the next logon tries the other; when it refuses both, each in turn. A
  refusal is forgotten when the token works again, or after a day once another one has worked.
- **Changing the bot's account.** The same rule applies: run `login` with the new account, or delete
  `.state.json` and set `BOT_REFRESH_TOKEN`. The log says when the environment's token is for another
  account than the kept one, and which of them is used.
- **Keeping it.** The file is replaced in one step, so a crash or a full disk leaves the former one
  whole (`COLLECTOR_DATA_DIR` must be a directory the collector can write to: do not mount the file
  alone). If a new token cannot be written, the log says `THE BOT'S NEW REFRESH TOKEN IS NOT SAVED`:
  it is used from memory and written again at each logon and each round, but a restart before that
  loses it. `.state.json.history`, beside it, holds the date of the last renewal asked for and the
  refusals (a SHA-256 of the token): deleting it is harmless.
- **What the log says.** The expiry date at the start and after a renewal; from 30 days before the
  expiry, a warning a day. Never the token, the account or its SteamID. The date says nothing of a
  token revoked at Steam (its devices signed out, for one) or replaced: that only shows at the next
  logon, as `Steam refused the bot's refresh token` in the errors of the round.

When the token has expired or Steam refuses it, run `login` again: it always asks for a new token.
After a refusal, the running collector may wait up to 2 hours before its next logon ("Sparing
Steam", above): restart it to try the new token at once.

### Matches already known, failures

A match another followed player already brought is not asked again, unless it was given up and that
player is no longer followed. One another service holds at that moment waits for the next round. A
failure on a match keeps the known code before it, so the next round retries it. A broken chain
(412: code older than a month, 403: wrong authentication code) is recorded in
`ingest_source.last_error`, with its reason (`403: invalid auth code (steamidkey)`): the API gives
the site the code alone.

A player whose stored code `UNTRADED_SECRET_KEY` does not open (the key changed, or the row is
damaged) is skipped, and the others go on. `last_error` is then `unreadable`, and the site asks them
for their codes again. When the key opens no code at all, the round logs that it is probably the
wrong key. The codes are left as they are: with the former key back, the error goes at the next
round, and the players have nothing to do. `untraded-worker change-secret-key` moves them to a new
key. A match waiting for its demo whose share code cannot be
read is left out the same way. See "Changing the secret key" in
[`docs/self-hosting.md`](../../docs/self-hosting.md#changing-the-secret-key).

The chain also holds Competitive and Wingman matches: their mode is only known from the demo,
so the worker checks it and sets them aside.

## Commands

```bash
pnpm start login        # logs the bot in (password, Steam Guard) and replaces its refresh token
pnpm start add-source --steam-id 7656119... --name me --share-code CSGO-...
pnpm start run          # a round every COLLECTOR_INTERVAL_SECONDS; --once for a single round
```

`add-source` creates the player's user and personal workspace if needed, which also lets them
sign in to the site, and asks for the match history authentication code on the terminal (or
reads `PLAYER_AUTH_CODE`). Players invited from the site give their codes there instead: the
API creates the same source, encrypted with the same key.

### Consent

When you follow other players, record what they agreed to. The text is yours to write; a record
names its version. Box 1 (analysis) is required to follow a player, box 2 (research corpus) is
optional: only the demos of players who ticked it may be kept beyond the retention period. On
the site, players agree themselves (to the text `UNTRADED_CONSENT_VERSION` of the API names),
and cannot give their codes before box 1.

```bash
pnpm start add-source --steam-id 7656119... --name p1 --share-code CSGO-... --text-version 3 --corpus
pnpm start consent --steam-id 7656119... --text-version 3            # box 1 only
pnpm start consent --steam-id 7656119... --withdraw                  # pauses their source, leaves their teams
```

Each record is a new row of `consent`, never changed, so the history stays; a player's consent
is their latest one (`consent_current`). `sources` shows it. A player who withdrew is not followed:
`consent --withdraw` pauses their source and leaves their teams, as withdrawing on the site does (a
team's last owner hands it over, or deletes it, first), and `resume-source` and `add-source` are
refused until they agree again (`consent --text-version`, then `resume-source`). A player who never
answered is followed: you, on your own instance, for one.

### Managing the followed players

To manage the followed players (`--source <id>`, or `--steam-id` when the player has one source):

```bash
pnpm start sources                                       # id, player, state, known code, last round, error
pnpm start update-source --steam-id 7656119... --share-code CSGO-...  # restart the chain there, with that match first
pnpm start update-source --steam-id 7656119... --auth-code            # asks for a new authentication code
pnpm start pause-source --steam-id 7656119...            # resume-source to follow them again
pnpm start remove-source --steam-id 7656119... --yes
```

`sources` never prints authentication codes. A new share code or authentication code clears the
source's last error, so the next round tries it: that is the fix for a broken chain (412: the
known code is more than a month old; 403: the player changed their authentication code; `unreadable`: give `--auth-code` again).
`remove-source` deletes the source and its encrypted code; the player's matches, user and access
to the site stay. Admins can also pause, resume and remove a source from the site's admin page;
there, they can resume only the players who consent, and their own source when they never answered.

| Variable | Role |
|---|---|
| `UNTRADED_DATABASE_URL` | PostgreSQL (default: the `compose.dev.yaml` database) |
| `UNTRADED_SECRET_KEY` | 32 bytes, base64: encrypts the authentication codes in the database |
| `STEAM_WEB_API_KEY` | Steam Web API key (from the maintainer's main account, never the bot's) |
| `BOT_ACCOUNT_NAME`, `BOT_PASSWORD` | the bot account; the password is only needed by `login` |
| `BOT_REFRESH_TOKEN` | a refresh token to start from (a container cannot prompt); ignored once a later one is kept |
| `COLLECTOR_DATA_DIR` | holds `.state.json`, with the refresh token, and `.state.json.history` (mode 600; default `data`) |
| `PLAYER_AUTH_CODE` | the authentication code for `add-source` and `update-source --auth-code`, instead of the prompt |
| `COLLECTOR_INTERVAL_SECONDS` | time between rounds (3600 by default) |
| `MAX_MATCHES_PER_RUN` | new matches per player and round (20 by default) |
| `COLLECTOR_CATCH_UP_SECONDS` | time between rounds while a player's chain has more matches waiting behind the limits (300 by default) |
| `MAX_MATCHES_IN_FLIGHT` | matches of a player between recorded and parsed (5 by default): a round records only up to it, and skips a player who has that many on their way; the rest of a new player's past month waits in the chain for the next rounds |

Secrets never go into git. The spike's `.state.json` works as is: copy it into the data
directory.

## Secrets in the database

`ingest_source.secret`: version byte `1`, 12-byte nonce, AES-256-GCM ciphertext, 16-byte tag,
with the source id as additional authenticated data (`src/secrets.ts`). The API uses the same
format and key for the codes players give on the site (`untraded_api.secrets_box`).

## Tests

`pnpm test`. The database tests need `UNTRADED_TEST_DATABASE_URL` (they empty the tables they
use); CI runs them on PostgreSQL 16.
