-- SPDX-FileCopyrightText: 2026 The Untraded Authors
-- SPDX-License-Identifier: AGPL-3.0-only
--
-- Habits (lot G): what a player always does over 30 days, against the players of a level.

SET LOCAL lock_timeout = '5s';

-- A random-effects model of the band's per-match values (totals per round), under the same
-- guards as `p10` and `p90` (null otherwise): their mean, the pooled within-player variance over
-- the players with at least two values (`variance_players` of them), and the between-player
-- variance (total less within, floored at 0). Below 10 such players the total variance stands in
-- for the within one; the between one is null below 30.
-- A player's mean over their window is placed among the band's players with them.
ALTER TABLE level_reference
    ADD COLUMN mean double precision,
    ADD COLUMN within_var double precision CHECK (within_var >= 0),
    ADD COLUMN between_var double precision CHECK (between_var >= 0),
    ADD COLUMN variance_players integer NOT NULL DEFAULT 0 CHECK (variance_players >= 0);

-- The player's habit settings: the level to compare with (their own band, or the one above), and
-- a band chosen by hand for a player without a recent Premier rating. No row: the defaults.
CREATE TABLE habits_setting (
    user_id    uuid PRIMARY KEY REFERENCES app_user (id) ON DELETE CASCADE,
    reference  text NOT NULL DEFAULT 'level' CHECK (reference IN ('level', 'above')),
    band       integer CHECK (band IS NULL OR (band >= 0 AND band % 2500 = 0)),
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- One's own settings only: never a teammate's, whatever the team.
ALTER TABLE habits_setting ENABLE ROW LEVEL SECURITY;
CREATE POLICY self ON habits_setting
    USING (user_id = current_app_user()) WITH CHECK (user_id = current_app_user());
GRANT SELECT, INSERT, UPDATE ON habits_setting TO untraded_api;
