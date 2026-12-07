-- SPDX-FileCopyrightText: 2026 The Untraded Authors
-- SPDX-License-Identifier: AGPL-3.0-only
--
-- FACEIT matches sent by the browser extension: the player opens a demo's link on FACEIT, the
-- extension sends that link, and the API downloads the demo at once (the link lives 5 minutes).
--
-- The link itself is a secret and never reaches the database. What does: the extension's token
-- (its hash), and which FACEIT match each of a player's uploads is, so that an imported match
-- leaves the list of those to import. Both are read and written through the functions below only.

SET LOCAL lock_timeout = '5s';

-- The extension's token: one per user, a new one replaces it. It opens the few routes of the
-- extension, never a session.
CREATE TABLE extension_token (
    user_id      uuid PRIMARY KEY REFERENCES app_user (id) ON DELETE CASCADE,
    token_hash   bytea NOT NULL UNIQUE CHECK (length(token_hash) = 32),
    created_at   timestamptz NOT NULL DEFAULT now(),
    last_used_at timestamptz
);
ALTER TABLE extension_token ENABLE ROW LEVEL SECURITY;  -- no policy: no direct access
REVOKE ALL ON extension_token FROM untraded_api;

-- The FACEIT match of a player's own upload (never a team's), from the demo's file name. `map` is
-- the demo's number in the match: a best-of-three has one FACEIT match and a demo per map.
-- `fetch_until`: the API is downloading it, until then at the latest; null once it is settled (and
-- for a file the player sent). Erasing the player erases it.
CREATE TABLE upload_faceit (
    kind        ingest_kind NOT NULL DEFAULT 'upload' CHECK (kind = 'upload'),
    external_id text NOT NULL,
    user_id     uuid NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
    faceit_id   text NOT NULL CHECK (
        faceit_id ~ '^1-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
    map         smallint NOT NULL DEFAULT 1,
    fetch_until timestamptz,
    PRIMARY KEY (kind, external_id),
    FOREIGN KEY (kind, external_id) REFERENCES match_source (kind, external_id) ON DELETE CASCADE
);
CREATE INDEX upload_faceit_user ON upload_faceit (user_id, faceit_id);
CREATE INDEX upload_faceit_fetching ON upload_faceit (fetch_until) WHERE fetch_until IS NOT NULL;
ALTER TABLE upload_faceit ENABLE ROW LEVEL SECURITY;  -- no policy: no direct access
REVOKE ALL ON upload_faceit FROM untraded_api;

-- ===========================================================================================
-- The token
-- ===========================================================================================

-- Gives the signed-in player a token (its hash), instead of the one they had. Returns 'consent'
-- when they do not consent to the analysis, else null.
CREATE FUNCTION set_my_extension_token(token bytea) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    me uuid := current_app_user();
BEGIN
    IF me IS NULL THEN
        RAISE EXCEPTION 'no signed-in user';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM consent_current WHERE user_id = me AND analysis) THEN
        RETURN 'consent';
    END IF;
    INSERT INTO extension_token (user_id, token_hash) VALUES (me, token)
    ON CONFLICT (user_id) DO UPDATE
    SET token_hash = excluded.token_hash, created_at = now(), last_used_at = NULL;
    RETURN NULL;
END;
$$;

CREATE FUNCTION my_extension_token()
RETURNS TABLE (created_at timestamptz, last_used_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    SELECT t.created_at, t.last_used_at FROM extension_token t WHERE t.user_id = current_app_user()
$$;

CREATE FUNCTION drop_my_extension_token() RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    DELETE FROM extension_token WHERE user_id = current_app_user()
$$;

-- The user of a token (null if unknown, or their account is closed), and when it was last used.
CREATE FUNCTION extension_token_user(token bytea) RETURNS uuid
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    UPDATE extension_token t SET last_used_at = now()
    FROM app_user u
    WHERE t.token_hash = token AND u.id = t.user_id AND u.deleted_at IS NULL
    RETURNING t.user_id
$$;

-- ===========================================================================================
-- The matches
-- ===========================================================================================

-- The signed-in player's FACEIT matches that are here, or on their way. One whose download or
-- file failed may be sent again; one that was refused for what it is (not their match, a mode we
-- do not analyse, too large), or whose analysis failed, would end the same way.
CREATE FUNCTION my_faceit_imports() RETURNS TABLE (faceit_id text, map smallint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    SELECT f.faceit_id, f.map
    FROM upload_faceit f
    JOIN match_source ms ON ms.kind = f.kind AND ms.external_id = f.external_id
    JOIN match m ON m.id = ms.match_id
    WHERE f.user_id = current_app_user()
      AND coalesce(ms.rejected, '') NOT IN ('expired', 'download_failed', 'corrupt', 'not_a_demo')
      AND NOT (m.status = 'failed' AND m.demo_key IS NULL)
      AND (f.fetch_until IS NULL OR f.fetch_until > now())
$$;

-- Notes the FACEIT match of a file the signed-in player just sent (`add_my_upload`).
CREATE FUNCTION note_my_faceit_upload(upload uuid, faceit text, map_number smallint) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    INSERT INTO upload_faceit (external_id, user_id, faceit_id, map)
    SELECT ms.external_id, s.user_id, faceit, map_number
    FROM match_source ms JOIN ingest_source s ON s.id = ms.source_id
    WHERE ms.kind = 'upload' AND ms.external_id = upload::text
      AND s.user_id = current_app_user()
    ON CONFLICT DO NOTHING
$$;

-- A download nobody finished (the API was killed): it failed. For every player; called by the
-- functions below and the API's list, and by the worker when it is idle.
CREATE FUNCTION settle_faceit_links() RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    late text[];
BEGIN
    -- The matches first, as an erasure locks them; one being erased is skipped.
    SELECT array_agg(locked.id::text) INTO late FROM (
        SELECT m.id FROM match m
        WHERE m.id IN (SELECT f.external_id::uuid FROM upload_faceit f WHERE f.fetch_until < now())
        ORDER BY m.id
        FOR UPDATE SKIP LOCKED
    ) locked;
    IF late IS NULL THEN
        RETURN 0;
    END IF;
    WITH settled AS (
        UPDATE upload_faceit SET fetch_until = NULL
        WHERE kind = 'upload' AND external_id = ANY (late) AND fetch_until < now()
        RETURNING external_id
    )
    SELECT array_agg(external_id) INTO late FROM settled;
    IF late IS NULL THEN
        RETURN 0;
    END IF;
    UPDATE match_source SET rejected = 'download_failed'
    WHERE kind = 'upload' AND external_id = ANY (late);
    UPDATE match SET status = 'unavailable', error = 'download_failed'
    WHERE id = ANY (late::uuid[]) AND status = 'downloading';
    RETURN cardinality(late);
END;
$$;

-- Records a link the signed-in player sent, whose download starts now and ends within `lasts`,
-- unless it is refused: 'already' (they have this match, or it is on its way), or what
-- `my_upload_refusal` says. The upload is a pending one for the limits, so a player cannot start
-- more downloads than uploads. The player's row is locked: two links at once cannot both pass.
CREATE FUNCTION begin_my_faceit_link(
    upload uuid, faceit text, map_number smallint, lasts interval, per_day integer,
    in_flight integer
) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    me uuid := current_app_user();
    source uuid;
    refusal text;
BEGIN
    IF me IS NULL THEN
        RAISE EXCEPTION 'no signed-in user';
    END IF;
    PERFORM 1 FROM app_user WHERE id = me AND deleted_at IS NULL FOR NO KEY UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'no signed-in user';
    END IF;
    PERFORM settle_faceit_links();
    IF EXISTS (
        SELECT 1 FROM my_faceit_imports() i WHERE i.faceit_id = faceit AND i.map = map_number
    ) THEN
        RETURN 'already';
    END IF;
    SELECT id INTO source FROM ingest_source WHERE user_id = me AND kind = 'upload' FOR UPDATE;
    refusal := my_upload_refusal(per_day, in_flight);
    IF refusal IS NOT NULL THEN
        RETURN refusal;
    END IF;
    IF source IS NULL THEN
        INSERT INTO ingest_source (user_id, kind) VALUES (me, 'upload') RETURNING id INTO source;
    END IF;
    INSERT INTO match (id, mode, status) VALUES (upload, 'faceit', 'downloading');
    INSERT INTO match_source (match_id, kind, external_id, source_id)
    VALUES (upload, 'upload', upload::text, source);
    INSERT INTO upload_faceit (external_id, user_id, faceit_id, map, fetch_until)
    VALUES (upload::text, me, faceit, map_number, now() + lasts);
    RETURN NULL;
END;
$$;

-- The download is over: the signed-in player's upload goes on as a file they sent (`file`: its
-- name in the uploads directory). False when it no longer should (the account was erased, the
-- consent withdrawn, the download given up meanwhile): the caller deletes the file.
CREATE FUNCTION finish_my_faceit_link(upload uuid, file text, played timestamptz) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    me uuid := current_app_user();
BEGIN
    -- The account first, as an erasure locks it.
    PERFORM 1 FROM app_user WHERE id = me AND deleted_at IS NULL FOR NO KEY UPDATE;
    IF NOT FOUND THEN
        RETURN false;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM consent_current WHERE user_id = me AND analysis) THEN
        RETURN false;
    END IF;
    PERFORM 1 FROM match WHERE id = upload FOR UPDATE;
    UPDATE upload_faceit SET fetch_until = NULL
    WHERE kind = 'upload' AND external_id = upload::text AND user_id = me
      AND fetch_until IS NOT NULL;
    IF NOT FOUND THEN
        RETURN false;
    END IF;
    UPDATE match SET status = 'pending', played_at = played WHERE id = upload;
    INSERT INTO job (kind, payload, max_attempts)
    VALUES ('ingest_upload', jsonb_build_object('match_id', upload::text, 'file', file), 3);
    RETURN true;
END;
$$;

-- The download failed, for `reason`: 'expired', 'download_failed', 'too_large' or 'not_a_demo'.
CREATE FUNCTION fail_my_faceit_link(upload uuid, reason text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
    PERFORM 1 FROM match m JOIN upload_faceit f ON f.external_id = m.id::text
    WHERE m.id = upload AND f.user_id = current_app_user()
    FOR UPDATE OF m;
    UPDATE upload_faceit SET fetch_until = NULL
    WHERE kind = 'upload' AND external_id = upload::text AND user_id = current_app_user()
      AND fetch_until IS NOT NULL;
    IF NOT FOUND THEN
        RETURN;
    END IF;
    UPDATE match_source SET rejected = reason
    WHERE kind = 'upload' AND external_id = upload::text;
    UPDATE match SET status = 'unavailable', error = reason WHERE id = upload;
END;
$$;

-- What became of a link the signed-in player sent: no row when it is not theirs.
CREATE FUNCTION my_faceit_link(upload uuid)
RETURNS TABLE (fetching boolean, status text, rejected text, match_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
    PERFORM settle_faceit_links();
    RETURN QUERY
    SELECT f.fetch_until IS NOT NULL, m.status::text, ms.rejected, m.id
    FROM upload_faceit f
    JOIN match_source ms ON ms.kind = f.kind AND ms.external_id = f.external_id
    JOIN match m ON m.id = ms.match_id
    WHERE f.external_id = upload::text AND f.user_id = current_app_user();
END;
$$;

REVOKE ALL ON FUNCTION set_my_extension_token(bytea), my_extension_token(),
    drop_my_extension_token(), extension_token_user(bytea), my_faceit_imports(),
    note_my_faceit_upload(uuid, text, smallint), settle_faceit_links(),
    begin_my_faceit_link(uuid, text, smallint, interval, integer, integer),
    finish_my_faceit_link(uuid, text, timestamptz), fail_my_faceit_link(uuid, text),
    my_faceit_link(uuid)
    FROM PUBLIC;
GRANT EXECUTE ON FUNCTION set_my_extension_token(bytea), my_extension_token(),
    drop_my_extension_token(), extension_token_user(bytea), my_faceit_imports(),
    note_my_faceit_upload(uuid, text, smallint), settle_faceit_links(),
    begin_my_faceit_link(uuid, text, smallint, interval, integer, integer),
    finish_my_faceit_link(uuid, text, timestamptz), fail_my_faceit_link(uuid, text),
    my_faceit_link(uuid)
    TO untraded_api;
