# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Whom a match counts for. A player listed in `match_player` is only someone a demo names, and
anyone can edit a demo before sending it: adding a Steam ID must not put a match on that player's
account. So a match counts for a player when:

- it came from a source that vouches for everyone in it: a demo Valve served to the collector
  (`valve_bot`), if this player consents to the analysis; without their agreement, they keep the
  ones they have and get no other (`SERVED`); or the demo account's own import (an `upload` with
  a `demo:` id, which only `untraded-worker import-demo` writes: a sent demo's id is a UUID the
  API draws);
- or that player sent it themselves (whatever else it names, they answer for it);
- or FACEIT confirmed it (`faceit_check`: the map, the ten players, the score, each one's kills and
  deaths agree with FACEIT's own statistics), a player sent it for themselves, and this player
  played in it and consents to the analysis now, by a text that says so (`TEXTS_WITHOUT_LOBBY`):
  one import serves the whole lobby (`CONFIRMED`).

Any other kind of source (a future URL or browser extension) counts for its sender only, until it
is added here on purpose. A refused upload counts for nobody, and neither does the upload of an
account since erased: its `source_id` is null (a match FACEIT confirmed stays the other players').
Nor does a demo a team sent for itself: its source is the workspace's, with no user. The team sees
it (`workspace_match.reason = 'team'`), no player's account does.

What follows from it: their sessions, their reference, the match in their list (`workspace_match`,
which `load.refresh_access` keeps, and `lobby` once FACEIT confirmed a match). The site's functions
read the rule there (`my_faceit_imports`, migration 0035), and never write it a second time. Nobody
is told who sent a match, nor its sender whom else it counts for.

Until FACEIT confirms it, a sent demo is its sender's alone: the other players remain in the match,
as non-registered players are, and see it if they send the same file. The demo is known by its
hash, so it merges (`jobs.ParseJob`), and it then counts for them too. Two uploads of the same file
confirm nothing for a third player: they could be two accounts of one person. Without
`FACEIT_API_KEY`, nothing is ever confirmed: a sent demo is its senders' alone."""

from __future__ import annotations

TEXTS_WITHOUT_LOBBY = ("1", "2")
"""The versions of this repository's consent text (`consent.text_version`) that do not say a match
another player sent can count for the reader. Whoever agreed to one of them last gets no such
match: their own, and those Valve served, count as before. The version is the player's, not the
instance's of now, so nobody gets one before they agreed to the next text. An instance may name its
own versions: any other counts as saying it (docs/self-hosting.md asks for that)."""


def _consents(and_also: str = "") -> str:
    return f"""EXISTS (
    SELECT 1 FROM app_user consent_u
    JOIN consent_current consent_c ON consent_c.user_id = consent_u.id
    WHERE consent_u.steam_id = {{steam_id}} AND consent_u.deleted_at IS NULL
      AND consent_c.analysis{and_also})"""


CONSENTS = _consents()
"""A SQL condition: the player is a live user who consents to the analysis (`steam_id` is a SQL
expression of the enclosing query)."""

CONSENTS_TO_LOBBY = _consents(
    f" AND consent_c.text_version NOT IN ({', '.join(map(repr, TEXTS_WITHOUT_LOBBY))})"
)
"""A SQL condition: `CONSENTS`, by a text that covers the matches other players send."""


def agreed_to_team(team: str, steam_id: str) -> str:
    """A SQL condition: the player is a live user who consents to the analysis (`CONSENTS`) and
    agreed to share their matches with this team (`team_agreement`, migration 0037). Every rule
    that counts a team's players asks it. Agreed once, not still: the matches they played with the
    team before leaving it stay the team's. `team` (a workspace id) and `steam_id` are SQL
    expressions of the enclosing query (trusted constants, never input)."""
    return f"""{CONSENTS.format(steam_id=steam_id)}
      AND EXISTS (
        SELECT 1 FROM team_agreement agreed_a
        JOIN app_user agreed_u ON agreed_u.id = agreed_a.user_id
        WHERE agreed_a.workspace_id = {team} AND agreed_u.steam_id = {steam_id}
          AND agreed_a.accepted)"""


def _sent_alone(match: str) -> str:
    return f"""EXISTS (
        SELECT 1 FROM match_source alone_ms
        LEFT JOIN ingest_source alone_s ON alone_s.id = alone_ms.source_id
        WHERE alone_ms.match_id = {match} AND alone_ms.kind = 'upload'
          AND alone_ms.rejected IS NULL AND alone_s.workspace_id IS NULL)"""


CONFIRMED = f"""EXISTS (
    SELECT 1 FROM faceit_match_check lobby_c
    JOIN match lobby_m ON lobby_m.id = lobby_c.match_id
    JOIN match_player lobby_mp ON lobby_mp.match_id = lobby_c.match_id
      AND lobby_mp.steam_id = {{steam_id}} AND lobby_mp.rounds_on_team > 0
    WHERE lobby_c.match_id = {{match}} AND lobby_c.verified
      AND {_sent_alone("lobby_c.match_id")}
      AND (lobby_c.faceit_id NOT IN (
        SELECT many_c.faceit_id FROM faceit_match_check many_c
        WHERE many_c.faceit_id IS NOT NULL GROUP BY many_c.faceit_id HAVING count(*) > 1)
       OR NOT EXISTS (
        SELECT 1 FROM faceit_match_check copy_c
        JOIN match copy_m ON copy_m.id = copy_c.match_id AND copy_m.status = 'ready'
        WHERE copy_c.faceit_id = lobby_c.faceit_id AND copy_c.match_id <> lobby_c.match_id
          AND copy_m.map = lobby_m.map
          AND ((copy_c.verified AND {_sent_alone("copy_c.match_id")}
                AND (copy_c.checked_at, copy_c.match_id)
                    < (lobby_c.checked_at, lobby_c.match_id))
               OR EXISTS (
                SELECT 1 FROM match_source copy_ms
                JOIN ingest_source copy_s ON copy_s.id = copy_ms.source_id
                JOIN app_user copy_u ON copy_u.id = copy_s.user_id
                WHERE copy_ms.match_id = copy_c.match_id AND copy_ms.rejected IS NULL
                  AND copy_u.steam_id = {{steam_id}})))))
    AND {CONSENTS_TO_LOBBY}"""
"""A SQL condition (`match`, `steam_id`): FACEIT confirmed the match, and it counts for this player
of it without them sending it.
- They agreed to a text that says it (`TEXTS_WITHOUT_LOBBY`). Their agreement is what counts, not
  the sender's: what the sender agreed to covers the match they sent.
- They played at least a round: a name a demo adds without one is not checked against FACEIT.
- A player's own upload brought it (one whose account was erased since included), not only a
  team's: what a team sends stays the team's, and takes no other copy's place.
- One copy of a FACEIT match counts once. Two demos of it that differ (one was edited, or cut) are
  two matches here: the player's own copy counts, else the first FACEIT confirmed: one confirmed
  later never takes the place of the one the players have. A copy without its FACEIT id (a renamed
  file) is not known as one. The map tells the demos of a best-of-three apart: FACEIT never plays
  one twice in a match. Most have a single demo: `NOT IN` settles those from one list, read once per
  query, instead of looking for a copy of each (no index holds the FACEIT id)."""


SERVED = f"""credit_ms.kind = 'valve_bot' AND NOT EXISTS (
    SELECT 1 FROM app_user served_u
    JOIN consent served_w ON served_w.user_id = served_u.id
      AND NOT served_w.analysis AND served_w.recorded_at <= credit_ms.received_at
    WHERE served_u.steam_id = {{steam_id}} AND served_u.deleted_at IS NULL
      AND NOT EXISTS (
          SELECT 1 FROM consent served_a
          WHERE served_a.user_id = served_u.id AND served_a.analysis
            AND (served_a.recorded_at, served_a.id) > (served_w.recorded_at, served_w.id)))
    AND ({CONSENTS}
      OR EXISTS (
        SELECT 1 FROM workspace_match held_wm
        JOIN workspace held_w ON held_w.id = held_wm.workspace_id AND held_w.kind = 'personal'
        JOIN app_user held_u ON held_u.id = held_w.created_by
        WHERE held_wm.match_id = credit_ms.match_id AND held_wm.reason = 'own'
          AND held_u.steam_id = {{steam_id}})
      OR EXISTS (
        SELECT 1 FROM app_user own_u
        JOIN ingest_source own_s ON own_s.user_id = own_u.id AND own_s.kind = 'valve_bot'
          AND own_s.enabled
        WHERE own_u.steam_id = {{steam_id}} AND own_u.deleted_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM consent own_c WHERE own_c.user_id = own_u.id)))"""
"""A SQL condition on the source `credit_ms` (`steam_id`): Valve served the match, and it counts for
this player, whoever the bot found it for:
- they consent to the analysis;
- or they do not (they withdrew, refused, or never answered), and it is in their list already: what
  they had stays, as the rest of their data does, and nothing is added. Unless the bot found it
  after they withdrew (a list from before this was the rule): it leaves. A second withdrawal in a
  row changes nothing, the first one's date holds. All of them count once they agree again;
- or they never answered and the bot follows them, with a source of their own: a self-hosted
  instance's owner, added by the collector's command, for one. Not while that source is paused.
What the bot found with their own source is theirs in any case (`vouched`)."""


def vouched(match: str, steam_id: str) -> str:
    """A SQL condition: the match counts for the player by its source: Valve served it
    (`SERVED`), or they sent it."""
    return f"""EXISTS (
        SELECT 1 FROM match_source credit_ms
        LEFT JOIN ingest_source credit_s ON credit_s.id = credit_ms.source_id
        LEFT JOIN app_user credit_u ON credit_u.id = credit_s.user_id
        WHERE credit_ms.match_id = {match} AND credit_ms.rejected IS NULL
          AND (({SERVED.format(steam_id=steam_id)})
               OR (credit_ms.kind = 'upload' AND starts_with(credit_ms.external_id, 'demo:'))
               OR credit_u.steam_id = {steam_id}))"""


def credited(match: str, steam_id: str) -> str:
    """A SQL condition: the match counts for the player. `match` and `steam_id` are SQL expressions
    of the enclosing query (trusted constants, never input)."""
    confirmed = CONFIRMED.format(match=match, steam_id=steam_id)
    return f"({vouched(match, steam_id)}\n        OR ({confirmed}))"
