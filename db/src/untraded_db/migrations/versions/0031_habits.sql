-- SPDX-FileCopyrightText: 2026 The Untraded Authors
-- SPDX-License-Identifier: AGPL-3.0-only
--
-- Habits (lot G): what a player always does over 30 days, against the players of a level.

SET LOCAL lock_timeout = '5s';

-- The 0th, 5th, ..., 100th percentiles of the per-match values of the band (totals per round),
-- linear interpolation, as `p10` and `p90`, and published under the same guards (null otherwise).
-- A player's typical match is placed among them. The ends are single matches: the API never
-- sends the array to a client, only a percentile.
ALTER TABLE level_reference
    ADD COLUMN quantiles double precision[]
        CHECK (quantiles IS NULL OR (cardinality(quantiles) = 21 AND array_ndims(quantiles) = 1));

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
