-- SPDX-FileCopyrightText: 2026 The Untraded Authors
-- SPDX-License-Identifier: AGPL-3.0-only
--
-- One FACEIT import for the whole lobby, and a fairer daily limit. Functions only, with the
-- signatures they had: the previous version of the services runs on this schema.
--
-- - A FACEIT match another player sent, once FACEIT confirmed it, counts for every registered
--   player of it whose consent covers the matches other players send: any version of the text but
--   '1' and '2' (the worker's `credit.py`, the only place that rule is written). The worker puts
--   it in their list (`workspace_match`), and `my_faceit_imports` reads it there: it leaves their
--   list of matches to import.
-- - An upload that failed through no fault of the player's (a FACEIT link expired, a download that
--   broke), or that a team had refused, no longer takes one of the day's uploads. A cap of its own,
--   three times higher, still bounds them.
-- - A consent withdrawn takes the matches others sent out of the player's account at once, whether
--   or not they are in a team (`queue_my_team_access`); one given leaves it to the worker's idle
--   task, a batch at a time.

SET LOCAL lock_timeout = '5s';

-- The uploads the source may still send today, `per_day` at most; null without a limit (`per_day`
-- zero or less). What failed is counted apart: for a player, a link that expired or a download that
-- failed; for a team, any refused upload. Past three times `per_day` of those, none is left. An
-- upload under way counts, until it fails. For the functions below only.
CREATE FUNCTION uploads_left(from_source uuid, per_day integer) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    SELECT CASE
        WHEN per_day <= 0 THEN NULL
        WHEN count(*) FILTER (WHERE sent.failed) >= 3 * per_day::bigint THEN 0
        ELSE greatest(per_day - count(*) FILTER (WHERE NOT sent.failed), 0)
    END::integer
    FROM (
        SELECT ms.rejected IS NOT NULL
               AND (s.workspace_id IS NOT NULL
                    OR ms.rejected IN ('expired', 'download_failed')) AS failed
        FROM match_source ms
        JOIN ingest_source s ON s.id = ms.source_id
        WHERE s.id = from_source AND ms.received_at > now() - interval '1 day'
    ) sent
$$;

-- As in 0010, but for what the daily limit counts (`uploads_left`).
CREATE OR REPLACE FUNCTION my_upload_refusal(per_day integer, in_flight integer) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    me uuid := current_app_user();
    agreed boolean;
BEGIN
    IF me IS NULL THEN
        RAISE EXCEPTION 'no signed-in user';
    END IF;
    SELECT analysis INTO agreed FROM consent_current WHERE user_id = me;
    IF agreed IS NOT TRUE THEN
        RETURN 'consent';
    END IF;
    IF uploads_left(
        (SELECT id FROM ingest_source WHERE user_id = me AND kind = 'upload'), per_day) = 0
    THEN
        RETURN 'quota';
    END IF;
    IF in_flight > 0 AND (
        SELECT count(*) FROM match_source ms
        JOIN ingest_source s ON s.id = ms.source_id
        JOIN match m ON m.id = ms.match_id
        WHERE s.user_id = me AND s.kind = 'upload' AND ms.rejected IS NULL
          AND m.status IN ('pending', 'downloading', 'parsing')
    ) >= in_flight THEN
        RETURN 'busy';
    END IF;
    RETURN NULL;
END;
$$;

-- As in 0018, but for what the daily limit counts (`uploads_left`).
CREATE OR REPLACE FUNCTION team_upload_refusal(w uuid, per_day integer, in_flight integer)
RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    me uuid := current_app_user();
    agreed boolean;
BEGIN
    IF me IS NULL THEN
        RAISE EXCEPTION 'no signed-in user';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM workspace WHERE id = w AND kind = 'team') OR NOT is_member(w) THEN
        PERFORM team_refuse('team_not_found');
    END IF;
    IF NOT has_permission(w, 'matches.upload') THEN
        RETURN 'forbidden';
    END IF;
    SELECT analysis INTO agreed FROM consent_current WHERE user_id = me;
    IF agreed IS NOT TRUE THEN
        RETURN 'consent';
    END IF;
    IF (
        SELECT count(DISTINCT rm.steam_id) FROM roster r
        JOIN roster_member rm ON rm.roster_id = r.id
        JOIN app_user u ON u.steam_id = rm.steam_id AND u.deleted_at IS NULL
        JOIN consent_current c ON c.user_id = u.id AND c.analysis
        WHERE r.workspace_id = w AND r.active
    ) < 3 THEN
        RETURN 'not_enough_roster';
    END IF;
    IF uploads_left(
        (SELECT id FROM ingest_source WHERE workspace_id = w AND kind = 'upload'), per_day) = 0
    THEN
        RETURN 'quota';
    END IF;
    IF in_flight > 0 AND (
        SELECT count(*) FROM match_source ms
        JOIN ingest_source s ON s.id = ms.source_id
        JOIN match m ON m.id = ms.match_id
        WHERE s.workspace_id = w AND s.kind = 'upload' AND ms.rejected IS NULL
          AND m.status IN ('pending', 'downloading', 'parsing')
    ) >= in_flight THEN
        RETURN 'busy';
    END IF;
    RETURN NULL;
END;
$$;

-- How many demos may still be sent today: by the signed-in player, and for a team by a member who
-- may send for it (null for anyone else, and without a limit).
CREATE FUNCTION my_uploads_left(per_day integer) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    SELECT uploads_left(
        (SELECT id FROM ingest_source WHERE user_id = current_app_user() AND kind = 'upload'),
        per_day)
$$;

CREATE FUNCTION team_uploads_left(w uuid, per_day integer) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    SELECT CASE WHEN has_permission(w, 'matches.upload') THEN uploads_left(
        (SELECT id FROM ingest_source WHERE workspace_id = w AND kind = 'upload'), per_day) END
$$;

-- As in 0026 (the player's own uploads, here or on their way), and the matches of their list that
-- FACEIT confirmed, whoever sent them. `map` is null when it is not known any more: the account
-- of the one who sent the match was erased.
CREATE OR REPLACE FUNCTION my_faceit_imports() RETURNS TABLE (faceit_id text, map smallint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    SELECT f.faceit_id, f.map
    FROM upload_faceit f
    JOIN match_source ms ON ms.kind = f.kind AND ms.external_id = f.external_id
    JOIN match m ON m.id = ms.match_id
    WHERE f.user_id = current_app_user()
      AND coalesce(ms.rejected, '') NOT IN ('expired', 'download_failed', 'corrupt', 'not_a_demo')
      AND NOT (m.status = 'failed' AND m.demo_key IS NULL)
      AND (f.fetch_until IS NULL OR f.fetch_until > now())
    UNION
    SELECT c.faceit_id, (
        SELECT min(f.map) FROM match_source ms
        JOIN upload_faceit f ON f.kind = ms.kind AND f.external_id = ms.external_id
        WHERE ms.match_id = c.match_id AND ms.rejected IS NULL AND f.faceit_id = c.faceit_id)
    FROM workspace w
    JOIN workspace_match wm ON wm.workspace_id = w.id AND wm.reason = 'own'
    JOIN faceit_match_check c ON c.match_id = wm.match_id AND c.verified
    WHERE w.kind = 'personal' AND w.created_by = current_app_user()
$$;

-- As in 0016 (a team's member), and for whoever does not consent to the analysis any more.
CREATE OR REPLACE FUNCTION queue_my_team_access() RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    steam bigint;
BEGIN
    SELECT u.steam_id INTO steam FROM app_user u WHERE u.id = current_app_user();
    IF steam IS NOT NULL AND (
        EXISTS (
            SELECT 1 FROM membership m
            JOIN workspace w ON w.id = m.workspace_id AND w.kind = 'team'
            WHERE m.user_id = current_app_user())
        OR NOT EXISTS (
            SELECT 1 FROM consent_current c WHERE c.user_id = current_app_user() AND c.analysis)
    ) THEN
        PERFORM queue_team_access(steam);
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION uploads_left(uuid, integer), my_uploads_left(integer),
    team_uploads_left(uuid, integer)
    FROM PUBLIC;
GRANT EXECUTE ON FUNCTION my_uploads_left(integer), team_uploads_left(uuid, integer)
    TO untraded_api;
