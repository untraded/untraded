# 0014. FACEIT levels: FACEIT matches confirmed by FACEIT's statistics, by ELO

- Status: Accepted
- Date: 2026-12-16
- Builds on: [0010](0010-reference-data-and-corpus.md), [0013](0013-habits-against-a-level.md)
- Implemented by: migration 0032 (`faceit_match_check`, `match_player.faceit_elo` and `faceit_elo_at`, `faceit_elo`, `my_faceit_elo()`, `habits_setting.mode` and `faceit_band`), `apps/worker/src/untraded_worker/faceit_data.py`, `faceit_check.py`, `levels.py`, `apps/api/src/untraded_api/habits.py`; details in `docs/habits.md`

## Context

The level references, and with them the habits' comparison, count only Premier matches served by Valve: a demo someone sent can be edited, ranks included (ADR 0010). Most players of the beta play FACEIT, whose demos always come from a player (a file, or the browser extension's link), and FACEIT demos hold no rank. Measured in production on 16/12: 65 FACEIT matches (555 players) against 53 Premier ones, and 3 players in both, too few to convert a FACEIT level into a Premier rating.

## Decision

- **References of their own, by FACEIT ELO**, in bands of 250 (about a FACEIT level), computed as the Premier ones under the same guards. No conversion to Premier.
- **A FACEIT match counts once FACEIT's own statistics agree with its demo**: the map, the ten players by Steam ID, each team's final score, and each player's kills and deaths, read from FACEIT's Data API (`/matches/{id}`, `/matches/{id}/stats`). Editing the demo where it matters for the references shows; a match that disagrees stays its players' and counts for no reference. Kills and deaths are compared as a scoreboard may count them (a team kill or a suicide taken off, or not), **within a tolerance**: 2 kills and 3 deaths a player, 10 of each summed over the match. The map, the players, their sides and the final score stay exact. Measured in production on 16/12 with an exact comparison: 28 matches verified, 22 refused for kills or deaths, 18 of them because one player (sometimes two or three) was one death apart, FACEIT counting a death the demo's kill table does not, or the reverse (a disconnection, a death between rounds); the others 2 to 11 apart for a player, 3 to 10 summed. An edit that matters for the references moves many counts, beyond the tolerance.
- **A verified match counts for its other registered players too** (sessions, references, their list), without them sending it, when a player sent it for themselves and they consent to the analysis (`credit.CONFIRMED`, applied by `lobby`). The check does not see everything: a demo edited where FACEIT keeps no count (positions, utility) passes, and would count for them. A player who sends the file themselves, from the site, replaces the shared copy with it (the extension answers that the match is here already). Of two copies FACEIT confirmed, the first confirmed stays. The match takes FACEIT's date when it is confirmed. Two dates stay the sender's: that of a later map of a best-of-three, when it is plausible (FACEIT gives the start of the first), and that of a match confirmed before this rule, if FACEIT did not answer when it was sent.
- **Each player's ELO is read from FACEIT when the match is checked** (`/players?game=cs2&game_player_id=`), within 28 days of the match: close to the ELO they played with, not exactly it (FACEIT's history of a player's ELO is not in its Data API). Kept a day per Steam ID. Erased players (opted out, no user any more) are not asked about; a user who opted out is, and the references leave them out.
- **The worker asks, not the API**, when it is idle: one call at a time, at most one a second and 20 seconds of calls a minute, waiting as long as FACEIT says after a 429. The worker has its own small client (`http.client`, as `untraded_store.discord`): the API's (`untraded_api.faceit`, httpx) is built to answer a waiting player and give up rather than queue, and the worker has no HTTP library; the calls share no logic beyond the key's header.
- **The habits compare in one mode**: the one where the player has more matches a reference counts, FACEIT on a tie, or the one they choose.
- **Privacy**: the ELO of a match's players is a personal datum read from a third party. It only feeds anonymous aggregates: the API cannot read it (column privileges on `match_player`, no grant on the cache), and reads the signed-in user's own through a function. It goes with an erased player.

## Consequences

- An instance without a FACEIT key verifies nothing: FACEIT players have no band, and the page says why (`faceit_unavailable`).
- A FACEIT match sent before its FACEIT id was noted (December 2026) cannot be verified, and the file name is not kept to recover it.
- The references move when the worker reads a newer ELO only for matches checked later; a player's level in an old match stays the one read then.
- Since 23/12, the session reports use these references too: a FACEIT session of a player without enough history is compared with the band of their ELO in its most recent verified match, never with Premier players. That is a second use of a user's **own** ELO, besides the averages: the report stores the bounds of the players pooled (visible to its player only, erased with the account), never the ELO.
- The consent text must say that FACEIT is asked about the players of the FACEIT matches sent, for anonymous averages by level.
