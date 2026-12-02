-- SPDX-FileCopyrightText: 2026 The Untraded Authors
-- SPDX-License-Identifier: AGPL-3.0-only
--
-- Open sign-up: an instance may let any Steam account into the beta (`UNTRADED_SIGNUP=open`),
-- up to a number of accounts (`UNTRADED_MAX_USERS`). The API passes both to `open_auth_session`
-- at each sign-in; the database decides, under a lock, so two sign-ins cannot both take the
-- last place.
--
-- An admin's invitation and a team's invitation link still let an account in, cap or not:
-- they are checked first, as before. An account being erased is refused until the worker has
-- erased it; afterwards its Steam account may sign up again, as a new account that agrees to the
-- consent again (nothing of the old one is left to come back).

-- The accounts that hold a place under the cap: live users with a real SteamID (the demo's
-- invented accounts are below the first real one, as Admin → Players counts them), whatever
-- their consent: an account that has not consented yet, or withdrew, may consent at any time,
-- so leaving it out would let the count pass the cap. Only erasure frees a place (the admin
-- erases accounts that stay "joined" or "withdrawn" in Admin → Players).
CREATE FUNCTION signup_accounts() RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    SELECT count(*)::integer
    FROM app_user
    WHERE deleted_at IS NULL AND steam_id >= 76561197960265728
$$;

DROP FUNCTION open_auth_session(bigint, bytea, interval, bytea, text);
CREATE FUNCTION open_auth_session(
    steam bigint, token bytea, ttl interval, team_invite bytea DEFAULT NULL,
    persona text DEFAULT NULL, open_signup boolean DEFAULT false, max_users integer DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    found uuid;
    invited text;
    space uuid;
    owner uuid;
BEGIN
    SELECT id INTO found FROM app_user WHERE steam_id = steam AND deleted_at IS NULL;
    IF found IS NULL THEN
        IF EXISTS (SELECT 1 FROM app_user WHERE steam_id = steam) THEN
            RETURN NULL;  -- a deleted user
        END IF;
        SELECT display_name INTO invited FROM invitation
        WHERE steam_id = steam AND accepted_at IS NULL
        FOR UPDATE;
        IF invited IS NULL AND team_invite IS NOT NULL THEN
            -- The team first (the order of the team functions): its accounts are counted.
            SELECT workspace_id INTO space FROM team_invitation WHERE token_hash = team_invite;
            PERFORM 1 FROM workspace WHERE id = space FOR NO KEY UPDATE;
            UPDATE team_invitation SET signups = signups + 1
            WHERE token_hash = team_invite AND team_invitation_live(id) AND signups < max_uses
              AND (SELECT coalesce(sum(o.signups), 0) FROM team_invitation o
                   WHERE o.workspace_id = space) < 20
            RETURNING coalesce(nullif(btrim(left(persona, 64)), ''), 'Player') INTO invited;
        END IF;
        IF invited IS NULL AND open_signup AND steam >= 76561197960265728 THEN
            -- One open sign-in at a time: the count and the new account in one step.
            PERFORM pg_advisory_xact_lock(hashtext('untraded.open_signup'));
            IF max_users IS NULL OR signup_accounts() < max_users THEN
                invited := coalesce(nullif(btrim(left(persona, 64)), ''), 'Player');
            END IF;
        END IF;
        IF invited IS NULL THEN
            RETURN NULL;  -- not invited, or the beta is full
        END IF;
        INSERT INTO app_user (steam_id, display_name) VALUES (steam, invited)
        RETURNING id INTO found;
        INSERT INTO workspace (kind, name, slug, created_by)
        VALUES ('personal', invited, 'u-' || steam, found)
        RETURNING id INTO space;
        INSERT INTO workspace_role (workspace_id, name, permissions)
        VALUES (space, 'owner', ARRAY['*'])
        RETURNING id INTO owner;
        INSERT INTO membership (workspace_id, user_id, role_id) VALUES (space, found, owner);
        UPDATE invitation SET accepted_at = now() WHERE steam_id = steam AND accepted_at IS NULL;
        DELETE FROM invitation_request WHERE steam_id = steam;  -- in by another way
    END IF;
    INSERT INTO auth_session (token_hash, user_id, expires_at)
    VALUES (token, found, now() + ttl);
    RETURN found;
END;
$$;

REVOKE ALL ON FUNCTION
    signup_accounts(),
    open_auth_session(bigint, bytea, interval, bytea, text, boolean, integer)
    FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
    signup_accounts(),
    open_auth_session(bigint, bytea, interval, bytea, text, boolean, integer)
    TO untraded_api;
