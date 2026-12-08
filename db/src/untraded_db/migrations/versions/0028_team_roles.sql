-- SPDX-FileCopyrightText: 2026 The Untraded Authors
-- SPDX-License-Identifier: AGPL-3.0-only
--
-- A team's own roles (ADR 0012): whoever has the new `roles.manage` permission (the owner's `*`
-- by default) creates, renames, changes and deletes the team's roles, the owner's excepted.
--
-- As every change to a team, each is one SECURITY DEFINER function that checks the caller in the
-- database and raises a stable code (SQLSTATE 'UT001'): the API role still writes no table.
-- - No escalation: the caller gives only permissions they have, touches only a role no stronger
--   than theirs, never their own role, and never the owner's (`*`), which nobody changes.
-- - Only the permissions listed below can be given: never `*` nor `team.delete`.
-- - Writing takes reading: `matches.upload`, `review.comment`, `review.manage` and
--   `stratbook.edit` need `matches.read`. A constraint on the table says so for every row,
--   whoever writes it.
-- - A role's name is unique in its team whatever the case, `owner` is reserved, and a team has
--   12 roles at most.
-- - A role held by a member, or carried by an invitation link that still works, is not deleted.
--   Its links that no longer work stay, without a role: the accounts they opened still count
--   against the team's 20 (`open_auth_session`).
--
-- A changed role applies at once to its members: `has_permission` and `visible_match` read the
-- role at each call, so nothing is recomputed. A link whose role now exceeds its creator's stops
-- working (`team_invitation_live`, migration 0016).

SET LOCAL lock_timeout = '5s';

-- ===========================================================================================
-- Writing takes reading, for every row
-- ===========================================================================================

-- A role that would break the rule loses the permissions it could not use. Expected to change no
-- row: every role `create_team` makes reads the matches, and a personal space's role is `*`.
UPDATE workspace_role r SET permissions = ARRAY(
    SELECT p.name FROM unnest(r.permissions) WITH ORDINALITY p(name, n)
    WHERE p.name <> ALL (ARRAY['matches.upload', 'review.comment', 'review.manage',
                               'stratbook.edit'])
    ORDER BY p.n
)
WHERE r.permissions && ARRAY['matches.upload', 'review.comment', 'review.manage', 'stratbook.edit']
  AND NOT r.permissions && ARRAY['*', 'matches.read'];

ALTER TABLE workspace_role ADD CONSTRAINT workspace_role_reads_matches CHECK (
    NOT permissions && ARRAY['matches.upload', 'review.comment', 'review.manage', 'stratbook.edit']
    OR permissions && ARRAY['*', 'matches.read']
);

-- One name per team, whatever the case (the unique constraint of migration 0001 tells `Coach`
-- from `coach`).
CREATE UNIQUE INDEX workspace_role_name_lower ON workspace_role (workspace_id, lower(name));

-- A link outlives its role, without one (`delete_team_role`): it then works no more, as every
-- reader of a link joins its role (`team_invitation_live`, the API's list).
ALTER TABLE team_invitation ALTER COLUMN role_id DROP NOT NULL;

-- ===========================================================================================
-- What a role may be given, and how it may be named
-- ===========================================================================================

-- The permissions asked for a role, in the order of the list below; refuses one that is not in
-- it (`*` and `team.delete` are the owner's alone), one given twice, and writing without reading.
CREATE FUNCTION team_role_permissions(wanted text[]) RETURNS text[]
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    known CONSTANT text[] := ARRAY[
        'matches.read', 'matches.upload', 'review.comment', 'review.manage', 'stratbook.edit',
        'roster.edit', 'members.manage', 'settings.edit', 'roles.manage'
    ];
BEGIN
    -- A null entry is in no list: `<@` refuses it too.
    IF wanted IS NULL OR NOT wanted <@ known
       OR cardinality(wanted) <> (SELECT count(DISTINCT u.name) FROM unnest(wanted) u(name))
    THEN
        PERFORM team_refuse('unknown_permission');
    END IF;
    IF wanted && ARRAY['matches.upload', 'review.comment', 'review.manage', 'stratbook.edit']
       AND NOT ('matches.read' = ANY (wanted)) THEN
        PERFORM team_refuse('needs_matches_read');
    END IF;
    RETURN ARRAY(
        SELECT k.name FROM unnest(known) WITH ORDINALITY k(name, n)
        WHERE k.name = ANY (wanted)
        ORDER BY k.n
    );
END;
$$;

-- The name asked for a role of the team `w`, cleaned as a team's name is (no space around, one
-- between words): 1 to 32 characters, none a control character, never `owner`, and no other
-- role of the team has it, whatever the case (`keep` is the role being renamed).
CREATE FUNCTION team_role_name(w uuid, wanted text, keep uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    cleaned text := btrim(regexp_replace(coalesce(wanted, ''), '\s+', ' ', 'g'));
BEGIN
    IF char_length(cleaned) NOT BETWEEN 1 AND 32 OR cleaned ~ '[[:cntrl:]]'
       OR lower(cleaned) = 'owner' THEN
        PERFORM team_refuse('invalid_name');
    END IF;
    IF EXISTS (
        SELECT 1 FROM workspace_role r
        WHERE r.workspace_id = w AND lower(r.name) = lower(cleaned) AND r.id IS DISTINCT FROM keep
    ) THEN
        PERFORM team_refuse('role_name_taken');
    END IF;
    RETURN cleaned;
END;
$$;

-- Refuses the caller a role of the team `w` they may not touch: unknown (`role_not_found`), the
-- owner's, their own, or one with a permission they do not have (`role_too_high`).
CREATE FUNCTION team_role_within_reach(w uuid, target uuid, me uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    theirs text[];
BEGIN
    SELECT r.permissions INTO theirs FROM workspace_role r
    WHERE r.id = target AND r.workspace_id = w;
    IF NOT FOUND THEN
        PERFORM team_refuse('role_not_found');
    END IF;
    IF '*' = ANY (theirs)
       OR EXISTS (SELECT 1 FROM membership m
                  WHERE m.workspace_id = w AND m.user_id = me AND m.role_id = target)
       OR role_within(theirs, my_permissions(w)) IS NOT TRUE THEN
        PERFORM team_refuse('role_too_high');
    END IF;
END;
$$;

-- ===========================================================================================
-- Creating, changing and deleting a role
-- ===========================================================================================
-- Each takes the team's row lock first (`team_caller`), as the changes to its members do: a role
-- is not deleted while someone joins with it, and two roles are not created past the cap.

CREATE FUNCTION create_team_role(w uuid, role_name text, wanted text[]) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    granted text[];
    cleaned text;
    created uuid;
BEGIN
    PERFORM team_caller(w);
    IF NOT has_permission(w, 'roles.manage') THEN
        PERFORM team_refuse('forbidden');
    END IF;
    granted := team_role_permissions(wanted);
    IF role_within(granted, my_permissions(w)) IS NOT TRUE THEN
        PERFORM team_refuse('role_too_high');
    END IF;
    cleaned := team_role_name(w, role_name, NULL);
    IF (SELECT count(*) FROM workspace_role r WHERE r.workspace_id = w) >= 12 THEN
        PERFORM team_refuse('too_many_roles');
    END IF;
    INSERT INTO workspace_role (workspace_id, name, permissions) VALUES (w, cleaned, granted)
    RETURNING id INTO created;
    RETURN created;
END;
$$;

-- Renames a role, changes its permissions, or both: a null `role_name` or `wanted` keeps what
-- the role has.
CREATE FUNCTION update_team_role(w uuid, target uuid, role_name text, wanted text[]) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    me uuid;
    granted text[];
    cleaned text;
BEGIN
    me := team_caller(w);
    IF NOT has_permission(w, 'roles.manage') THEN
        PERFORM team_refuse('forbidden');
    END IF;
    PERFORM team_role_within_reach(w, target, me);
    IF wanted IS NOT NULL THEN
        granted := team_role_permissions(wanted);
        IF role_within(granted, my_permissions(w)) IS NOT TRUE THEN
            PERFORM team_refuse('role_too_high');
        END IF;
    END IF;
    IF role_name IS NOT NULL THEN
        cleaned := team_role_name(w, role_name, target);
    END IF;
    UPDATE workspace_role r
    SET name = coalesce(cleaned, r.name), permissions = coalesce(granted, r.permissions)
    WHERE r.id = target AND r.workspace_id = w;
END;
$$;

-- Deletes a role nobody holds. A link that still works carries its role: revoke it first. The
-- role's other links (expired, used up, revoked, or their creator no longer able to give the
-- role) lose it and are revoked, so none comes back to life; their rows stay, for the accounts
-- they opened still count against the team's 20 (a role made and deleted again would otherwise
-- open 20 more each time).
CREATE FUNCTION delete_team_role(w uuid, target uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    me uuid;
BEGIN
    me := team_caller(w);
    IF NOT has_permission(w, 'roles.manage') THEN
        PERFORM team_refuse('forbidden');
    END IF;
    PERFORM team_role_within_reach(w, target, me);
    IF EXISTS (SELECT 1 FROM membership m WHERE m.workspace_id = w AND m.role_id = target)
       OR EXISTS (SELECT 1 FROM team_invitation i
                  WHERE i.workspace_id = w AND i.role_id = target AND team_invitation_live(i.id))
    THEN
        PERFORM team_refuse('role_in_use');
    END IF;
    UPDATE team_invitation i SET role_id = NULL, revoked_at = coalesce(i.revoked_at, now())
    WHERE i.workspace_id = w AND i.role_id = target;
    BEGIN
        DELETE FROM workspace_role r WHERE r.id = target AND r.workspace_id = w;
    EXCEPTION WHEN foreign_key_violation THEN
        -- A membership written past the team's lock (the worker's demo import).
        PERFORM team_refuse('role_in_use');
    END;
END;
$$;

REVOKE ALL ON FUNCTION
    team_role_permissions(text[]), team_role_name(uuid, text, uuid),
    team_role_within_reach(uuid, uuid, uuid), create_team_role(uuid, text, text[]),
    update_team_role(uuid, uuid, text, text[]), delete_team_role(uuid, uuid)
    FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
    create_team_role(uuid, text, text[]), update_team_role(uuid, uuid, text, text[]),
    delete_team_role(uuid, uuid)
    TO untraded_api;
