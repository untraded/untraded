-- SPDX-FileCopyrightText: 2026 The Untraded Authors
-- SPDX-License-Identifier: AGPL-3.0-only
--
-- A Valve match is found once, for the first followed player whose chain reaches it; the chains of
-- the others in it go past. When that player left before the demo came, the match was given up (or
-- deleted, for an erased account), and the others, who still wanted it, never got it. Those others
-- are now written down, and one of them takes the match over.

SET LOCAL lock_timeout = '5s';

-- The other followed players whose chain reached a match not analysed yet. A row goes once the
-- match is settled, with the match, and with the player's source.
--
-- `sealed_code` is the match's share code as this player's own chain gave it, encrypted like
-- `demo_request.sealed_code`, with the match's id as associated data too: it then serves as such.
-- `check_player`, as in `demo_request`: the code came from the player, not from their chain.
CREATE TABLE match_follower (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    match_id     uuid NOT NULL REFERENCES match (id) ON DELETE CASCADE,
    source_id    uuid NOT NULL REFERENCES ingest_source (id) ON DELETE CASCADE,
    sealed_code  bytea NOT NULL,
    check_player boolean NOT NULL DEFAULT false,
    found_at     timestamptz NOT NULL DEFAULT now(),
    UNIQUE (match_id, source_id)
);
CREATE INDEX match_follower_source ON match_follower (source_id);
ALTER TABLE match_follower ENABLE ROW LEVEL SECURITY;  -- no policy: the services' only
REVOKE ALL ON match_follower FROM untraded_api;

-- Gives a match to the first of its followers who is still followed and did not withdraw: it is
-- theirs from now on, and so is its demo request, if it still needs one. A player on pause follows
-- it in turn: they may come back. False when there is no one: nothing changed. The caller holds the
-- match's row. An account being erased is passed over.
CREATE FUNCTION hand_over_match(which uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE AS $$
DECLARE
    heir match_follower;
BEGIN
    SELECT f.* INTO heir
    FROM match_follower f
    JOIN ingest_source s ON s.id = f.source_id
    JOIN app_user u ON u.id = s.user_id
    WHERE f.match_id = which AND s.enabled AND u.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM consent_current c WHERE c.user_id = u.id AND NOT c.analysis)
    ORDER BY f.found_at, f.id
    LIMIT 1
    FOR KEY SHARE OF s, u SKIP LOCKED;
    IF NOT FOUND THEN
        RETURN false;
    END IF;
    INSERT INTO match_follower (match_id, source_id, sealed_code, check_player, found_at)
    SELECT r.match_id, r.source_id, r.sealed_code, r.check_player, r.found_at
    FROM demo_request r
    JOIN ingest_source s ON s.id = r.source_id
    JOIN app_user u ON u.id = s.user_id
    WHERE r.match_id = which AND NOT s.enabled AND u.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM consent_current c WHERE c.user_id = u.id AND NOT c.analysis)
    ON CONFLICT (match_id, source_id) DO NOTHING;
    UPDATE match_source SET source_id = heir.source_id
    WHERE match_id = which AND kind = 'valve_bot';
    -- A request there is keeps its dates.
    INSERT INTO demo_request (match_id, source_id, sealed_code, check_player, found_at, next_ask_at)
    SELECT m.id, heir.source_id, heir.sealed_code, heir.check_player, heir.found_at,
           CASE WHEN m.status = 'pending' THEN now() END
    FROM match m WHERE m.id = which AND m.status IN ('pending', 'downloading')
    ON CONFLICT (match_id) DO UPDATE
    SET source_id = excluded.source_id, sealed_code = excluded.sealed_code,
        check_player = excluded.check_player;
    DELETE FROM match_follower WHERE id = heir.id;
    RETURN true;
END
$$;
REVOKE ALL ON FUNCTION hand_over_match(uuid) FROM PUBLIC;
