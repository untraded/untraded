-- SPDX-FileCopyrightText: 2026 The Untraded Authors
-- SPDX-License-Identifier: AGPL-3.0-only
--
-- Our side in a team's match, kept, and a team deleted by an admin.
--
-- Our side (`workspace_match.our_team`) was computed when read, from the roster's history. Erasing
-- a player deletes their rows of every roster, history included, and a player who withdraws their
-- consent no longer counts for a roster: a match the team keeps (one it sent itself) then lost its
-- side, and left the team's numbers and record. The worker now writes the side when it computes
-- who sees the match (`load.refresh_access`), by the roster rule it admits matches with (3
-- consenting roster players on one side, on the match's date), and on a match the team sent itself
-- keeps the side it wrote before when the rule no longer finds one. The side is the team's, not a player's: no personal
-- link stays behind (the erased player's rows of the roster still go).
--
-- The rows written before are filled once here, by the rule the site read them with until now
-- (the roster on the match's date, without the consent): what a team sees does not change.
--
-- A team's side is read by its members only: the rows of `workspace_match` were readable by anyone
-- who sees the match, other workspaces' included (which teams have it, and now their side). The
-- policy now also asks to be a member of the row's workspace; every read of the API filters by a
-- workspace of the user's already.
--
-- An admin deletes a team (`admin_delete_team`): the same deletion as its owner's, without the
-- caller's permission. Like `create_team`, it is not granted to the API role: the `/admin` routes
-- run as the connection's own role, after the API checked the caller is an admin.

SET LOCAL lock_timeout = '5s';

ALTER TABLE workspace_match ADD COLUMN our_team char(1) CHECK (our_team IN ('A', 'B'));

UPDATE workspace_match wm
SET our_team = s.side
FROM (
    SELECT q.workspace_id, q.match_id, CASE WHEN count(*) = 1 THEN min(q.side) END AS side
    FROM (
        SELECT wm2.workspace_id, wm2.match_id, mp.team AS side
        FROM workspace_match wm2
        JOIN workspace w ON w.id = wm2.workspace_id AND w.kind = 'team'
        JOIN match m ON m.id = wm2.match_id
        JOIN match_player mp ON mp.match_id = wm2.match_id
        WHERE EXISTS (
            SELECT 1 FROM roster_member rm JOIN roster r ON r.id = rm.roster_id AND r.active
            WHERE r.workspace_id = wm2.workspace_id AND rm.steam_id = mp.steam_id
              AND rm.valid_from <= coalesce(m.played_at::date, current_date)
              AND (rm.valid_to IS NULL OR rm.valid_to >= coalesce(m.played_at::date, current_date)))
        GROUP BY wm2.workspace_id, wm2.match_id, mp.team
        HAVING count(*) >= 3
    ) q
    GROUP BY q.workspace_id, q.match_id
) s
WHERE wm.workspace_id = s.workspace_id AND wm.match_id = s.match_id AND s.side IS NOT NULL;

-- The deletion itself, as migration 0018 wrote it in `delete_team`, for both callers. Not granted:
-- only the two functions below call it.
CREATE FUNCTION drop_team(w uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    sent uuid[];
BEGIN
    -- The members' accounts first, in a stable order, as an erasure locks its account first.
    PERFORM 1 FROM app_user u
    WHERE u.id IN (SELECT user_id FROM membership WHERE workspace_id = w)
    ORDER BY u.id
    FOR SHARE;
    SELECT array_agg(DISTINCT ms.match_id ORDER BY ms.match_id) INTO sent
    FROM match_source ms JOIN ingest_source s ON s.id = ms.source_id
    WHERE s.workspace_id = w;
    -- Who sent them goes now: a match that stays (it counts for someone else) keeps no trace of a
    -- team that no longer exists.
    DELETE FROM upload_sender us USING match_source ms, ingest_source s
    WHERE us.kind = ms.kind AND us.external_id = ms.external_id AND ms.source_id = s.id
      AND s.workspace_id = w;
    DELETE FROM workspace WHERE id = w AND kind = 'team';
    IF sent IS NOT NULL THEN
        INSERT INTO job (kind, payload, max_attempts)
        VALUES ('drop_team_matches', jsonb_build_object('match_ids', to_jsonb(sent)), 10);
    END IF;
END;
$$;
REVOKE ALL ON FUNCTION drop_team(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION delete_team(w uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
    PERFORM team_caller(w);
    IF NOT has_permission(w, 'team.delete') THEN
        PERFORM team_refuse('forbidden');
    END IF;
    PERFORM drop_team(w);
END;
$$;

-- The admin's deletion: `team_not_found` for anything but a team.
CREATE FUNCTION admin_delete_team(w uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
    PERFORM 1 FROM workspace WHERE id = w AND kind = 'team' FOR NO KEY UPDATE;
    IF NOT FOUND THEN
        PERFORM team_refuse('team_not_found');
    END IF;
    PERFORM drop_team(w);
END;
$$;
REVOKE ALL ON FUNCTION admin_delete_team(uuid) FROM PUBLIC;

DROP POLICY visible ON workspace_match;
CREATE POLICY visible ON workspace_match USING (is_member(workspace_id) AND visible_match(match_id));
