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

### Matches already known, failures

A match another followed player already brought is not asked again. A failure on a match keeps
the known code before it, so the next round retries it. A broken chain (412: code older than a
month, 403: wrong authentication code) is recorded in `ingest_source.last_error`, with its reason
(`403: invalid auth code (steamidkey)`): the API gives the site the code alone.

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
pnpm start login        # once: logs the bot in (asks for Steam Guard) and keeps its refresh token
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
pnpm start consent --steam-id 7656119... --withdraw                  # then remove-source
```

Each record is a new row of `consent`, never changed, so the history stays; a player's consent
is their latest one (`consent_current`). `sources` shows it. The collector does not check it
when it walks the chain (only before it asks again for a demo): `consent --withdraw` does not stop following the player, so run
`remove-source` (or `pause-source`) after it. Withdrawing on the site pauses their source.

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
to the site stay. Admins can also pause, resume and remove a source from the site's admin page.

| Variable | Role |
|---|---|
| `UNTRADED_DATABASE_URL` | PostgreSQL (default: the `compose.dev.yaml` database) |
| `UNTRADED_SECRET_KEY` | 32 bytes, base64: encrypts the authentication codes in the database |
| `STEAM_WEB_API_KEY` | Steam Web API key (from the maintainer's main account, never the bot's) |
| `BOT_ACCOUNT_NAME`, `BOT_PASSWORD` | the bot account; the password is only needed by `login` |
| `BOT_REFRESH_TOKEN` | seeds the state when the data directory is empty (a container cannot prompt) |
| `COLLECTOR_DATA_DIR` | holds `.state.json` with the refresh token (mode 600; default `data`) |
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
