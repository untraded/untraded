-- SPDX-FileCopyrightText: 2026 The Untraded Authors
-- SPDX-License-Identifier: AGPL-3.0-only
--
-- A team's report in a Discord channel (E12, ADR 0012): a member with the new `discord.manage`
-- permission (the owner's `*`, and the coach by default) gives the address of a webhook of
-- their channel, and the worker publishes there a summary of each team match, or one message
-- per evening.
--
-- The webhook's address is a secret (whoever has it writes in the channel). It is kept sealed
-- with UNTRADED_SECRET_KEY, bound to the team (`webhook_sealed`), and no ordinary read reaches
-- it: the API role has no privilege on the four tables below. It reads a link's state through
-- `team_discord_state` (no secret in it), and the sealed address only through
-- `team_discord_secret`, which takes `discord.manage`: the people who could replace it anyway.
--
-- As every change to a team, each write is one SECURITY DEFINER function that checks the caller
-- in the database, under the team's row lock (`team_caller`), and raises a stable code
-- (SQLSTATE 'UT001').
--
-- Removing the link (`unlink_team_discord`, or deleting the team) deletes it at once and leaves
-- the worker what it needs to delete the published messages in Discord (`team_discord_removal`,
-- job `discord_remove`): the sealed address and the messages' ids, until that job is done.

SET LOCAL lock_timeout = '5s';

-- ===========================================================================================
-- The permission
-- ===========================================================================================

-- `discord.manage` publishes numbers of the team's matches: like every permission that reads
-- or writes them, it takes `matches.read` (migration 0028). No role has it yet, so every row
-- passes the constraint written again.
ALTER TABLE workspace_role DROP CONSTRAINT workspace_role_reads_matches;
ALTER TABLE workspace_role ADD CONSTRAINT workspace_role_reads_matches CHECK (
    NOT permissions && ARRAY['matches.upload', 'review.comment', 'review.manage',
                             'stratbook.edit', 'discord.manage']
    OR permissions && ARRAY['*', 'matches.read']
);

-- As migration 0028 wrote it, with `discord.manage`: last of the list, and one of those that
-- need `matches.read`.
CREATE OR REPLACE FUNCTION team_role_permissions(wanted text[]) RETURNS text[]
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    known CONSTANT text[] := ARRAY[
        'matches.read', 'matches.upload', 'review.comment', 'review.manage', 'stratbook.edit',
        'roster.edit', 'members.manage', 'settings.edit', 'roles.manage', 'discord.manage'
    ];
BEGIN
    -- A null entry is in no list: `<@` refuses it too.
    IF wanted IS NULL OR NOT wanted <@ known
       OR cardinality(wanted) <> (SELECT count(DISTINCT u.name) FROM unnest(wanted) u(name))
    THEN
        PERFORM team_refuse('unknown_permission');
    END IF;
    IF wanted && ARRAY['matches.upload', 'review.comment', 'review.manage', 'stratbook.edit',
                       'discord.manage']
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

-- For the coaches of the teams that exist, when their role still reads the matches (a team may
-- have changed it since migration 0028); `create_team` gives it to the new teams' coach
-- (replaced next to this script, by the migration's Python).
UPDATE workspace_role SET permissions = array_append(permissions, 'discord.manage')
WHERE name = 'coach' AND NOT ('discord.manage' = ANY (permissions))
  AND 'matches.read' = ANY (permissions)
  AND workspace_id IN (SELECT id FROM workspace WHERE kind = 'team');

-- ===========================================================================================
-- Tables
-- ===========================================================================================

-- A team's link to its channel: one per team.
CREATE TABLE team_discord (
    workspace_id   uuid PRIMARY KEY REFERENCES workspace (id) ON DELETE CASCADE,
    -- The webhook's address, sealed (version byte, nonce, AES-256-GCM): never read but by the
    -- worker, and by `team_discord_secret`.
    webhook_sealed bytea NOT NULL CHECK (length(webhook_sealed) BETWEEN 29 AND 1024),
    -- The numeric part of the address: no secret, and what tells one webhook from another.
    webhook_id     text NOT NULL CHECK (webhook_id ~ '^[0-9]{15,22}$'),
    mode           text NOT NULL CHECK (mode IN ('match', 'evening')),
    locale         text NOT NULL CHECK (locale IN ('fr', 'en')),
    -- Who gave the address; emptied when their account is erased.
    linked_by      uuid REFERENCES app_user (id) ON DELETE SET NULL,
    -- When the address was given: a match played before is never published.
    linked_at      timestamptz NOT NULL DEFAULT now(),
    last_posted_at timestamptz,
    -- `webhook_gone` (Discord no longer knows it) and `webhook_unusable` (Discord refuses what
    -- is sent to it) stop the publications until a new address is given, or a test passes.
    last_error     text CHECK (last_error IN ('webhook_gone', 'webhook_unusable',
                                              'discord_unreachable')),
    last_error_at  timestamptz,
    CHECK ((last_error IS NULL) = (last_error_at IS NULL))
);
CREATE INDEX team_discord_by_linker ON team_discord (linked_by) WHERE linked_by IS NOT NULL;

-- What was published: a match is in one message at most, and a message can be deleted. It
-- references the link, not the team: the worker writes it holding the link's row alone, so a
-- team's deletion and a publication never wait on each other in a circle.
CREATE TABLE team_discord_message (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    workspace_id uuid NOT NULL REFERENCES team_discord (workspace_id) ON DELETE CASCADE,
    -- The webhook that published it: only that one can delete it.
    webhook_id   text NOT NULL,
    -- Discord's id of the message.
    message_id   text NOT NULL CHECK (message_id ~ '^[0-9]{1,24}$'),
    -- The matches it reports; none for a test message. Ids only, without a foreign key: a match
    -- erased later leaves its id here, which names nobody.
    match_ids    uuid[] NOT NULL DEFAULT '{}',
    posted_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX team_discord_message_team ON team_discord_message (workspace_id);
CREATE INDEX team_discord_message_matches ON team_discord_message USING gin (match_ids);

-- A link that was removed, until the worker has deleted its messages in Discord. The team may
-- be gone already (no foreign key); its id stays, as the sealed address is bound to it.
CREATE TABLE team_discord_removal (
    id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    workspace_id   uuid NOT NULL,
    webhook_sealed bytea NOT NULL,
    message_ids    text[] NOT NULL,
    requested_at   timestamptz NOT NULL DEFAULT now()
);

-- The writes that made the API call Discord (a link, a test), for the hourly cap.
CREATE TABLE team_discord_call (
    workspace_id uuid NOT NULL REFERENCES workspace (id) ON DELETE CASCADE,
    called_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX team_discord_call_team ON team_discord_call (workspace_id, called_at);

-- No policy and no grant: the API role reads none of them (`team_discord_state` answers it).
ALTER TABLE team_discord ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_discord_message ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_discord_removal ENABLE ROW LEVEL SECURITY;
ALTER TABLE team_discord_call ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON team_discord, team_discord_message, team_discord_removal, team_discord_call
    FROM untraded_api;

-- ===========================================================================================
-- Reading
-- ===========================================================================================

-- The link of the team `w`, without its address, for a member who reads the team's matches:
-- no row when there is none, or for anyone else.
CREATE FUNCTION team_discord_state(w uuid) RETURNS TABLE (
    mode text, locale text, linked_at timestamptz, last_posted_at timestamptz, last_error text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    SELECT d.mode, d.locale, d.linked_at, d.last_posted_at, d.last_error
    FROM team_discord d
    WHERE d.workspace_id = w AND has_permission(w, 'matches.read')
$$;

-- ===========================================================================================
-- Writing
-- ===========================================================================================

-- The caller, a member of the team `w` who may manage its link, with the team's row locked.
CREATE FUNCTION team_discord_caller(w uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    me uuid := team_caller(w);
BEGIN
    IF NOT has_permission(w, 'discord.manage') THEN
        PERFORM team_refuse('forbidden');
    END IF;
    RETURN me;
END;
$$;

-- Counts one write that calls Discord, and refuses it (`rate_limited`) past `cap` in an hour.
-- The API commits it before the call, so a call that fails counts too.
CREATE FUNCTION count_team_discord_call(w uuid, cap integer) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
    PERFORM team_discord_caller(w);
    DELETE FROM team_discord_call c
    WHERE c.workspace_id = w AND c.called_at < now() - interval '1 day';
    IF (SELECT count(*) FROM team_discord_call c
        WHERE c.workspace_id = w AND c.called_at > now() - interval '1 hour') >= cap THEN
        PERFORM team_refuse('rate_limited');
    END IF;
    INSERT INTO team_discord_call (workspace_id) VALUES (w);
END;
$$;

-- The sealed address of the team's webhook and its id, for a test message: `not_linked` when
-- the team has none.
CREATE FUNCTION team_discord_secret(w uuid) RETURNS TABLE (sealed bytea, hook text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
    PERFORM team_discord_caller(w);
    RETURN QUERY SELECT d.webhook_sealed, d.webhook_id FROM team_discord d
                 WHERE d.workspace_id = w;
    IF NOT FOUND THEN
        PERFORM team_refuse('not_linked');
    END IF;
END;
$$;

-- Links the team to a webhook (`sealed` and its id `hook`), or changes the settings of the link
-- it has (`sealed` null). A new address starts a new link: its date is now, so nothing played
-- before is published, and the last error goes. When it is another webhook's, the former link
-- is removed first, as `unlink_team_discord` does: its messages are deleted in Discord while
-- its address is still known.
CREATE FUNCTION link_team_discord(
    w uuid, sealed bytea, hook text, new_mode text, new_locale text
) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    me uuid := team_discord_caller(w);
BEGIN
    IF new_mode IS NULL OR new_mode NOT IN ('match', 'evening') THEN
        PERFORM team_refuse('mode_invalid');
    END IF;
    IF new_locale IS NULL OR new_locale NOT IN ('fr', 'en') THEN
        PERFORM team_refuse('locale_invalid');
    END IF;
    IF sealed IS NULL THEN
        UPDATE team_discord d SET mode = new_mode, locale = new_locale WHERE d.workspace_id = w;
        IF NOT FOUND THEN
            -- A first link takes an address.
            PERFORM team_refuse('webhook_invalid');
        END IF;
        RETURN;
    END IF;
    IF hook IS NULL OR hook !~ '^[0-9]{15,22}$' OR length(sealed) NOT BETWEEN 29 AND 1024 THEN
        PERFORM team_refuse('webhook_invalid');
    END IF;
    IF EXISTS (SELECT 1 FROM team_discord d WHERE d.workspace_id = w AND d.webhook_id <> hook) THEN
        PERFORM team_discord_detach(w);
    END IF;
    INSERT INTO team_discord AS d (workspace_id, webhook_sealed, webhook_id, mode, locale, linked_by)
    VALUES (w, sealed, hook, new_mode, new_locale, me)
    ON CONFLICT (workspace_id) DO UPDATE
    SET webhook_sealed = EXCLUDED.webhook_sealed, webhook_id = EXCLUDED.webhook_id,
        mode = EXCLUDED.mode, locale = EXCLUDED.locale, linked_by = EXCLUDED.linked_by,
        linked_at = now(), last_error = NULL, last_error_at = NULL;
END;
$$;

-- What a test message did, for the webhook `hook` it was sent to, whose sealed address the
-- caller read (`sealed`): refused by Discord (`failure`: `webhook_gone` or `webhook_unusable`,
-- written on the link if it still has that webhook), or published as `message`. A published
-- message is kept, to be deleted with the link, and the last error goes: the webhook works.
-- If the team's link was removed or given another webhook meanwhile, the message is left to
-- the worker to delete at once, with the address it was sent to.
CREATE FUNCTION team_discord_tested(
    w uuid, hook text, sealed bytea, message text, failure text
) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    removal bigint;
BEGIN
    PERFORM team_discord_caller(w);
    IF failure IS NOT NULL THEN
        IF failure NOT IN ('webhook_gone', 'webhook_unusable') THEN
            RAISE EXCEPTION 'not a failure of a test';
        END IF;
        UPDATE team_discord d SET last_error = failure, last_error_at = now()
        WHERE d.workspace_id = w AND d.webhook_id = hook;
        RETURN;
    END IF;
    IF message IS NULL OR message !~ '^[0-9]{1,24}$' THEN
        RAISE EXCEPTION 'not a message id';
    END IF;
    UPDATE team_discord d SET last_error = NULL, last_error_at = NULL
    WHERE d.workspace_id = w AND d.webhook_id = hook;
    IF FOUND THEN
        INSERT INTO team_discord_message (workspace_id, webhook_id, message_id)
        VALUES (w, hook, message);
        RETURN;
    END IF;
    IF sealed IS NULL OR length(sealed) NOT BETWEEN 29 AND 1024 THEN
        RAISE EXCEPTION 'no sealed address';
    END IF;
    INSERT INTO team_discord_removal (workspace_id, webhook_sealed, message_ids)
    VALUES (w, sealed, ARRAY[message])
    RETURNING id INTO removal;
    INSERT INTO job (kind, payload, max_attempts)
    VALUES ('discord_remove', jsonb_build_object('removal_id', removal), 3);
END;
$$;

-- Takes the link of the team `w` away, if it has one, and leaves the worker its messages to
-- delete in Discord: those its webhook published. Not granted: `unlink_team_discord`,
-- `link_team_discord` and `drop_team` call it, the team's row locked.
CREATE FUNCTION team_discord_detach(w uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    link team_discord%ROWTYPE;
    messages text[];
    removal bigint;
BEGIN
    -- Waits for a publication under way (the worker holds the link's row while it sends).
    SELECT * INTO link FROM team_discord d WHERE d.workspace_id = w FOR UPDATE;
    IF NOT FOUND THEN
        RETURN false;
    END IF;
    SELECT array_agg(p.message_id ORDER BY p.id) INTO messages
    FROM team_discord_message p
    WHERE p.workspace_id = w AND p.webhook_id = link.webhook_id;
    IF messages IS NOT NULL THEN
        INSERT INTO team_discord_removal (workspace_id, webhook_sealed, message_ids)
        VALUES (w, link.webhook_sealed, messages)
        RETURNING id INTO removal;
        INSERT INTO job (kind, payload, max_attempts)
        VALUES ('discord_remove', jsonb_build_object('removal_id', removal), 3);
    END IF;
    DELETE FROM team_discord d WHERE d.workspace_id = w;
    RETURN true;
END;
$$;

CREATE FUNCTION unlink_team_discord(w uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
    PERFORM team_discord_caller(w);
    IF NOT team_discord_detach(w) THEN
        PERFORM team_refuse('not_linked');
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION
    team_discord_state(uuid), team_discord_caller(uuid), count_team_discord_call(uuid, integer),
    team_discord_secret(uuid), link_team_discord(uuid, bytea, text, text, text),
    team_discord_tested(uuid, text, bytea, text, text), team_discord_detach(uuid),
    unlink_team_discord(uuid)
    FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
    team_discord_state(uuid), count_team_discord_call(uuid, integer),
    team_discord_secret(uuid),
    link_team_discord(uuid, bytea, text, text, text),
    team_discord_tested(uuid, text, bytea, text, text), unlink_team_discord(uuid)
    TO untraded_api;
