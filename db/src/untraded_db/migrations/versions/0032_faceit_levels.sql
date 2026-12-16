-- SPDX-FileCopyrightText: 2026 The Untraded Authors
-- SPDX-License-Identifier: AGPL-3.0-only
--
-- FACEIT levels (lot G2): the FACEIT matches enter the level references and the habits, by
-- FACEIT ELO, once FACEIT's own statistics confirm what the demo says.

SET LOCAL lock_timeout = '5s';

-- Whether a FACEIT match's demo agrees with FACEIT's statistics of the match (map, final score,
-- each player's kills and deaths): only a verified match counts in the references, since a demo
-- someone sent can be edited. One row per FACEIT match checked; a match that does not agree
-- stays its players' (never deleted), it just counts for no reference. `faceit_id` is null when
-- the match's FACEIT id is not known (`no_faceit_id`): such a match is checked again once
-- another upload of the same demo brings it.
CREATE TABLE faceit_match_check (
    match_id   uuid PRIMARY KEY REFERENCES match (id) ON DELETE CASCADE,
    faceit_id  text CHECK (
        faceit_id ~ '^1-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
    verified   boolean NOT NULL,
    reason     text CHECK (reason IN (
        'no_faceit_id', 'conflicting_ids', 'not_found', 'no_map_stats', 'map', 'score',
        'players', 'kills', 'deaths')),
    checked_at timestamptz NOT NULL DEFAULT now(),
    CHECK (verified = (reason IS NULL)),
    CHECK (faceit_id IS NOT NULL OR reason = 'no_faceit_id')
);
CREATE INDEX faceit_match_check_unknown ON faceit_match_check (match_id)
    WHERE reason = 'no_faceit_id';
-- Whether a match the user sees is verified: nothing personal.
ALTER TABLE faceit_match_check ENABLE ROW LEVEL SECURITY;
CREATE POLICY visible ON faceit_match_check USING (visible_match(match_id));
GRANT SELECT ON faceit_match_check TO untraded_api;

-- Each player's FACEIT ELO in a verified match, read from FACEIT when the match was checked
-- (`faceit_elo_at`), close to the match: imports are less than 28 days old. Null for a player
-- without a FACEIT CS2 account, one who opted out of the references, or a match not verified.
-- Like the Premier rating a demo holds, it only feeds anonymous aggregates: the API cannot read
-- it (the table's other columns stay readable, under the same row-level security).
ALTER TABLE match_player
    ADD COLUMN faceit_elo integer CHECK (faceit_elo BETWEEN 1 AND 10000),
    ADD COLUMN faceit_elo_at timestamptz,
    ADD CHECK ((faceit_elo IS NULL) = (faceit_elo_at IS NULL));
REVOKE SELECT ON match_player FROM untraded_api;
GRANT SELECT (match_id, steam_id, team, name, rounds_on_team, rank) ON match_player
    TO untraded_api;

-- The worker's cache of FACEIT's answers, by Steam ID: a player's ELO now (null: no FACEIT CS2
-- account), asked again after a day. It also holds the users' current ELO, which places them in
-- a FACEIT band (`my_faceit_elo`). Erasing a player deletes their row.
CREATE TABLE faceit_elo (
    steam_id bigint PRIMARY KEY REFERENCES player (steam_id) ON DELETE CASCADE,
    elo      integer CHECK (elo BETWEEN 1 AND 10000),
    read_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE faceit_elo ENABLE ROW LEVEL SECURITY;  -- no policy: no direct access
REVOKE ALL ON faceit_elo FROM untraded_api;

-- The signed-in user's FACEIT ELO: their current one when the worker read it in the last 7 days,
-- else the one of their latest verified FACEIT match; null without either. Their own only.
CREATE FUNCTION my_faceit_elo() RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    SELECT coalesce(
        (SELECT e.elo FROM faceit_elo e JOIN app_user u ON u.steam_id = e.steam_id
         WHERE u.id = current_app_user() AND e.elo IS NOT NULL
           AND e.read_at >= now() - interval '7 days'),
        (SELECT mp.faceit_elo FROM match_player mp
         JOIN app_user u ON u.steam_id = mp.steam_id AND u.id = current_app_user()
         JOIN match m ON m.id = mp.match_id AND m.status = 'ready'
         JOIN faceit_match_check c ON c.match_id = m.id AND c.verified
         WHERE mp.faceit_elo IS NOT NULL
         ORDER BY m.played_at DESC NULLS LAST, mp.faceit_elo_at DESC
         LIMIT 1))
$$;
REVOKE ALL ON FUNCTION my_faceit_elo() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION my_faceit_elo() TO untraded_api;

-- The habits' comparison: with the Premier or the FACEIT players (`auto`: the mode where the
-- player has more matches to compare), and a FACEIT band chosen by hand (250 ELO wide).
ALTER TABLE habits_setting
    ADD COLUMN mode text NOT NULL DEFAULT 'auto' CHECK (mode IN ('auto', 'premier', 'faceit')),
    ADD COLUMN faceit_band integer
        CHECK (faceit_band IS NULL OR (faceit_band >= 0 AND faceit_band % 250 = 0));
