-- SPDX-FileCopyrightText: 2026 The Untraded Authors
-- SPDX-License-Identifier: AGPL-3.0-only
--
-- A Valve match whose demo is not there yet is asked for again: the Game Coordinator sometimes
-- answers without a link soon after a match, or gives a link that answers 404 or 410. Until now
-- either answer was final.
--
-- While it waits, the match is `pending` (a status that already exists); it is `downloading` while
-- the worker tries a link, and becomes `unavailable` for good once the time is over. The matches
-- already `unavailable` are left as they are.

SET LOCAL lock_timeout = '5s';

-- What the collector needs to ask again for a match, from its discovery until its demo is
-- downloaded or given up: the row then goes. It also goes with the match, and with the player's
-- source (an erased player, a source removed).
--
-- `sealed_code` is the match's share code, encrypted by the collector like the players'
-- authentication codes (AES-256-GCM, UNTRADED_SECRET_KEY), with the match's id as associated data.
-- `next_ask_at` is null while a link is being tried by the worker. `check_player`: Valve's answer
-- did not say who played, and the code came from the player, not from their chain: the player must
-- be in the match once Valve says who is. `unanswered`: the Game Coordinator did not answer the
-- last request; the match then goes after the others.
CREATE TABLE demo_request (
    match_id     uuid PRIMARY KEY REFERENCES match (id) ON DELETE CASCADE,
    source_id    uuid NOT NULL REFERENCES ingest_source (id) ON DELETE CASCADE,
    sealed_code  bytea NOT NULL,
    check_player boolean NOT NULL DEFAULT false,
    unanswered   boolean NOT NULL DEFAULT false,
    asks         smallint NOT NULL DEFAULT 1 CHECK (asks > 0),
    found_at     timestamptz NOT NULL DEFAULT now(),
    next_ask_at  timestamptz
);
CREATE INDEX demo_request_source ON demo_request (source_id);
ALTER TABLE demo_request ENABLE ROW LEVEL SECURITY;  -- no policy: the services' only
REVOKE ALL ON demo_request FROM untraded_api;

-- When to ask again after `asks` requests, for a match found at `found`: 10 minutes after the
-- first, then twice as long each time (12 hours at most), and a last time 48 hours after the match
-- was found. Null once that time is past: the match is given up. The one place that holds the
-- schedule: the collector (no link) and the worker (a dead link) both call it. The clock, not
-- `now()`: a download's transaction can be 20 minutes old.
CREATE FUNCTION next_demo_ask(asks integer, found timestamptz) RETURNS timestamptz
LANGUAGE sql VOLATILE AS $$
    SELECT CASE WHEN clock_timestamp() < found + interval '48 hours' THEN
        least(clock_timestamp()
                  + least(interval '10 minutes' * power(2, least(greatest(asks, 1), 10) - 1),
                          interval '12 hours'),
              found + interval '48 hours')
    END
$$;
