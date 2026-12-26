-- SPDX-FileCopyrightText: 2026 The Untraded Authors
-- SPDX-License-Identifier: AGPL-3.0-only
--
-- What each member agreed to share with each team, apart from the consent to the analysis (0007):
-- refusing it leaves the player's own account as it is (ADR 0012, point 16).
--
-- - `team_agreement` is the journal, one row per agreement or departure, never updated.
-- - `membership.agreed_version` is the member's agreement in force: the version of the text, null
--   while they have not agreed. `membership.active`, which the trigger below derives from it, says
--   whether the membership opens anything. Every access function reads it from the row it already
--   read: `visible_match` runs once per row of match data, and reads no more pages than before.
-- - A member who has not agreed sees nothing of the team but its name and their role
--   (`my_workspaces`). They can agree (`agree_to_team`), leave (`remove_member`), stop sharing
--   their solo matches (`set_my_share_solo`) and, as its owner, delete it (`delete_team`): nothing
--   else. A personal workspace has nothing to agree to: its membership is always active.
-- - A match counts for a team only through roster players who agreed to it once
--   (`credit.agreed_to_team` in the worker, `team_upload_refusal` here): once, not still, so the
--   matches played together stay the team's when one of them leaves.
-- - Joining again takes an invitation link made since the departure. Removing a member revokes the
--   team's links, and so does the erasure of an account that is or was a member's.
-- - A roster, history included, holds only players who consent to the analysis: a team's numbers
--   name nobody else.
--
-- The database keeps the access of whoever agreed to an earlier version of the text; the API asks
-- them again (`UNTRADED_TEAM_CONSENT_VERSION`).
--
-- Locks are taken in one order, so that two transactions never wait on each other in a circle:
-- 0. the player's own (`deps.one_at_a_time`, an advisory lock), which the API takes before a
--    consent, codes or an agreement to a team change: one after the other, for each player;
-- 1. the teams (`workspace`, `FOR NO KEY UPDATE`), by id;
-- 2. the account (`app_user`);
-- 3. the invitation links;
-- 4. the matches, by id (the worker's jobs).
-- A transaction may skip a step, never go back to one. The functions below follow it, those of
-- 0016 to 0029 they call too, and so does the worker's erasure (`erase.erase_player`). An erasure
-- that still crosses a write of the stratbook is tried again, as any job.

SET LOCAL lock_timeout = '5s';

CREATE TABLE team_agreement (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id      uuid NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
    workspace_id uuid NOT NULL REFERENCES workspace (id) ON DELETE CASCADE,
    text_version text,                  -- on a departure, the one in force until then, if any
    accepted     boolean NOT NULL,      -- false: the member left, or was removed
    recorded_at  timestamptz NOT NULL DEFAULT now(),
    recorded_by  text NOT NULL,         -- 'site', 'left', 'removed', 'consent withdrawn', 'demo import'
    CHECK (text_version <> ''),
    CHECK (NOT accepted OR text_version IS NOT NULL)
);
CREATE INDEX team_agreement_member ON team_agreement (workspace_id, user_id);
CREATE INDEX team_agreement_user ON team_agreement (user_id);

ALTER TABLE team_agreement ENABLE ROW LEVEL SECURITY;
CREATE POLICY self ON team_agreement USING (user_id = current_app_user());
REVOKE ALL ON team_agreement FROM untraded_api;
GRANT SELECT ON team_agreement TO untraded_api;

ALTER TABLE membership ADD COLUMN agreed_version text CHECK (agreed_version <> '');
ALTER TABLE membership ADD COLUMN active boolean NOT NULL DEFAULT false;

-- Whoever writes a membership, one of a team opens nothing without an agreement.
CREATE FUNCTION membership_set_active() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
    NEW.active := NEW.agreed_version IS NOT NULL OR EXISTS (
        SELECT 1 FROM workspace WHERE id = NEW.workspace_id AND kind = 'personal');
    RETURN NEW;
END;
$$;
CREATE TRIGGER membership_set_active BEFORE INSERT OR UPDATE ON membership
    FOR EACH ROW EXECUTE FUNCTION membership_set_active();

-- The public demo's invented members, whose consents were all written by its import, and nobody
-- else: a player's agreement is never made up for them.
INSERT INTO team_agreement (user_id, workspace_id, text_version, accepted, recorded_by)
SELECT m.user_id, m.workspace_id, '1', true, 'demo import'
FROM membership m
JOIN workspace w ON w.id = m.workspace_id AND w.kind = 'team'
WHERE EXISTS (SELECT 1 FROM consent c WHERE c.user_id = m.user_id)
  AND NOT EXISTS (
      SELECT 1 FROM consent c WHERE c.user_id = m.user_id AND c.recorded_by <> 'demo import');

-- Every row once, so that the trigger sets `active`.
UPDATE membership m SET agreed_version = (
    SELECT a.text_version FROM team_agreement a
    WHERE a.workspace_id = m.workspace_id AND a.user_id = m.user_id);

-- A team sees a match through its players (the roster, the solo matches shared) only once they
-- agreed: those of a team where nobody has leave it here, all at once, rather than one by one as
-- each happens to be computed again. Each comes back when the rule holds (`agree_to_team` queues
-- the computation): a roster match once 3 of its players agreed.
-- The matches a team sent itself stay, with their side; the review of the others is kept, unseen.
DELETE FROM workspace_match wm USING workspace w
WHERE w.id = wm.workspace_id AND w.kind = 'team' AND wm.reason IN ('roster', 'shared')
  AND NOT EXISTS (SELECT 1 FROM team_agreement a WHERE a.workspace_id = w.id AND a.accepted);

-- Sharing solo matches is chosen after agreeing: off for every member who has yet to.
UPDATE workspace_player wp SET share_solo = false
FROM workspace w
WHERE w.id = wp.workspace_id AND w.kind = 'team' AND wp.share_solo
  AND NOT EXISTS (
      SELECT 1 FROM team_agreement a JOIN app_user u ON u.id = a.user_id
      WHERE a.workspace_id = w.id AND u.steam_id = wp.steam_id AND a.accepted);

-- A team's links are made under the agreement: each team makes its own again.
UPDATE team_invitation SET revoked_at = now() WHERE revoked_at IS NULL;

-- The rosters hold only players who consent to the analysis (`leave_my_teams`): neither one who
-- withdrew it nor one who never gave it. The public demo's members have theirs from its import.
WITH gone AS (
    DELETE FROM roster_member rm
    WHERE NOT EXISTS (
        SELECT 1 FROM app_user u JOIN consent_current c ON c.user_id = u.id AND c.analysis
        WHERE u.steam_id = rm.steam_id)
    RETURNING rm.steam_id
)
SELECT queue_team_access(steam_id) FROM (SELECT DISTINCT steam_id FROM gone) players;

-- ===========================================================================================
-- Access: an active membership
-- ===========================================================================================

CREATE OR REPLACE FUNCTION is_member(w uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    SELECT EXISTS (
        SELECT 1 FROM membership
        WHERE workspace_id = w AND user_id = current_app_user() AND active
    )
$$;

CREATE OR REPLACE FUNCTION visible_match(m uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    SELECT EXISTS (
        SELECT 1
        FROM workspace_match wm
        JOIN membership ms ON ms.workspace_id = wm.workspace_id
        JOIN workspace_role r ON r.id = ms.role_id
        WHERE wm.match_id = m AND ms.user_id = current_app_user() AND ms.active
          AND r.permissions && ARRAY['*', 'matches.read']
    )
$$;

CREATE OR REPLACE FUNCTION has_permission(w uuid, permission text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    SELECT EXISTS (
        SELECT 1 FROM membership m
        JOIN workspace_role r ON r.id = m.role_id
        WHERE m.workspace_id = w AND m.user_id = current_app_user() AND m.active
          AND r.permissions && ARRAY['*', permission]
    )
$$;

CREATE OR REPLACE FUNCTION my_permissions(w uuid) RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    SELECT r.permissions FROM membership m JOIN workspace_role r ON r.id = m.role_id
    WHERE m.workspace_id = w AND m.user_id = current_app_user() AND m.active
$$;

-- The signed-in user's workspaces, those where they have not agreed yet included (row-level
-- security hides those): the name, their role, and no permission until they agree.
CREATE FUNCTION my_workspaces() RETURNS TABLE (
    id uuid, kind workspace_kind, name text, slug citext, role text, permissions text[],
    agreed_version text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    SELECT w.id, w.kind, w.name, w.slug, r.name,
           CASE WHEN m.active THEN r.permissions ELSE '{}' END, m.agreed_version
    FROM membership m
    JOIN workspace w ON w.id = m.workspace_id
    JOIN workspace_role r ON r.id = m.role_id
    WHERE m.user_id = current_app_user()
$$;

-- The players who agreed to the team once and consent to the analysis, for its members: the only
-- ones its pages and numbers name.
CREATE FUNCTION agreed_players(w uuid) RETURNS SETOF bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    SELECT DISTINCT u.steam_id
    FROM team_agreement a
    JOIN app_user u ON u.id = a.user_id AND u.deleted_at IS NULL
    JOIN consent_current c ON c.user_id = u.id AND c.analysis
    WHERE a.workspace_id = w AND a.accepted AND is_member(w)
$$;

-- As `team_caller` in 0016, for a member who has agreed or not: agreeing, leaving, turning off the
-- sharing of one's solo matches and the owner's deletion of the team start here.
CREATE FUNCTION team_member_caller(w uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    me uuid := current_app_user();
BEGIN
    IF me IS NULL THEN
        RAISE EXCEPTION 'no signed-in user';
    END IF;
    PERFORM 1 FROM workspace WHERE id = w AND kind = 'team' FOR NO KEY UPDATE;
    IF NOT FOUND
       OR NOT EXISTS (SELECT 1 FROM membership WHERE workspace_id = w AND user_id = me) THEN
        PERFORM team_refuse('team_not_found');
    END IF;
    RETURN me;
END;
$$;

-- As in 0016, and the member has agreed: any other change to a team starts here.
CREATE OR REPLACE FUNCTION team_caller(w uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    me uuid := team_member_caller(w);
BEGIN
    IF NOT is_member(w) THEN
        PERFORM team_refuse('team_consent_required');
    END IF;
    RETURN me;
END;
$$;

-- ===========================================================================================
-- Agreeing and leaving
-- ===========================================================================================

-- Writes an agreement: the journal and the membership together, nothing when this version is
-- already the one in force. Not granted: `accept_team_invitation`, `agree_to_team` and the
-- worker's demo import call it.
CREATE FUNCTION record_team_agreement(w uuid, member uuid, version text, how text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
    IF version IS NULL OR version = '' THEN
        PERFORM team_refuse('team_consent_required');
    END IF;
    UPDATE membership SET agreed_version = version
    WHERE workspace_id = w AND user_id = member AND agreed_version IS DISTINCT FROM version;
    IF FOUND THEN
        INSERT INTO team_agreement (user_id, workspace_id, text_version, accepted, recorded_by)
        VALUES (member, w, version, true, how);
    END IF;
END;
$$;

-- The signed-in member agrees to the team's text (`version`): the owner `create_team` put there, a
-- member from before this migration, or anyone once the text changed. The consent to the analysis
-- (`consent_version`, the current text) comes first.
CREATE FUNCTION agree_to_team(w uuid, version text, consent_version text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    me uuid := team_member_caller(w);
    steam bigint;
BEGIN
    -- Locked against the account's erasure: one that is closing agrees to nothing.
    SELECT steam_id INTO steam FROM app_user WHERE id = me AND deleted_at IS NULL FOR SHARE;
    IF steam IS NULL THEN
        RAISE EXCEPTION 'no signed-in user';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM consent_current c
        WHERE c.user_id = me AND c.analysis AND c.text_version = consent_version
    ) THEN
        PERFORM team_refuse('consent_required');
    END IF;
    PERFORM record_team_agreement(w, me, version, 'site');
    PERFORM queue_team_access(steam);
END;
$$;

-- Ends a membership, agreed or not: the journal says so, the player leaves the roster (an end
-- date: the matches played together before stay the team's) and shares nothing any more. The
-- journal dates it by the clock, not by the transaction's start: the team is locked, so a link made
-- before it has an earlier date (`accept_team_invitation`).
CREATE FUNCTION end_team_membership(w uuid, member uuid, how text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    steam bigint;
    version text;
BEGIN
    SELECT steam_id INTO steam FROM app_user WHERE id = member;
    DELETE FROM membership WHERE workspace_id = w AND user_id = member
    RETURNING agreed_version INTO version;
    IF FOUND THEN
        INSERT INTO team_agreement (user_id, workspace_id, text_version, accepted, recorded_at,
                                    recorded_by)
        VALUES (member, w, version, false, clock_timestamp(), how);
    END IF;
    DELETE FROM workspace_player WHERE workspace_id = w AND steam_id = steam;
    UPDATE roster_member SET valid_to = current_date
    WHERE roster_id IN (SELECT id FROM roster WHERE workspace_id = w)
      AND steam_id = steam AND valid_to IS NULL;
    PERFORM queue_team_access(steam);
END;
$$;

-- As in 0016, plus: a member who has not agreed may leave, and do nothing to the others; removing
-- someone else revokes the team's links (the site says so).
CREATE OR REPLACE FUNCTION remove_member(w uuid, member uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    me uuid := team_member_caller(w);
    theirs text[];
BEGIN
    IF member IS NULL THEN
        PERFORM team_refuse('not_a_member');
    END IF;
    IF member <> me AND NOT is_member(w) THEN
        PERFORM team_refuse('team_consent_required');
    END IF;
    -- Locked against the account's erasure, after the team.
    PERFORM 1 FROM app_user WHERE id = member FOR SHARE;
    SELECT r.permissions INTO theirs FROM membership m JOIN workspace_role r ON r.id = m.role_id
    WHERE m.workspace_id = w AND m.user_id = member;
    IF member <> me THEN
        IF NOT has_permission(w, 'members.manage') THEN
            PERFORM team_refuse('forbidden');
        END IF;
        IF theirs IS NULL THEN
            PERFORM team_refuse('not_a_member');
        END IF;
        IF NOT role_within(theirs, my_permissions(w)) THEN
            PERFORM team_refuse('forbidden');
        END IF;
    END IF;
    IF '*' = ANY (theirs) AND owners_besides(w, member) = 0 THEN
        PERFORM team_refuse('last_owner');
    END IF;
    PERFORM end_team_membership(w, member, CASE WHEN member = me THEN 'left' ELSE 'removed' END);
    IF member <> me THEN
        UPDATE team_invitation SET revoked_at = now() WHERE workspace_id = w AND revoked_at IS NULL;
    END IF;
END;
$$;

-- Leaves every team, agreed to or not, and every roster, history included: a player counts for a
-- team only with the consent to the analysis. Consenting and joining again starts a new history.
CREATE OR REPLACE FUNCTION leave_my_teams() RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    me uuid := current_app_user();
    team uuid;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM app_user WHERE id = me) THEN
        RAISE EXCEPTION 'no signed-in user';
    END IF;
    PERFORM 1 FROM workspace w
    WHERE w.kind = 'team'
      AND EXISTS (SELECT 1 FROM membership m WHERE m.workspace_id = w.id AND m.user_id = me)
    ORDER BY w.id
    FOR NO KEY UPDATE;
    PERFORM 1 FROM app_user WHERE id = me FOR SHARE;  -- against the account's erasure
    IF EXISTS (
        SELECT 1 FROM membership m
        JOIN workspace w ON w.id = m.workspace_id AND w.kind = 'team'
        JOIN workspace_role r ON r.id = m.role_id
        WHERE m.user_id = me AND '*' = ANY (r.permissions)
          AND owners_besides(m.workspace_id, me) = 0
    ) THEN
        PERFORM team_refuse('owner_must_hand_over');
    END IF;
    FOR team IN
        SELECT m.workspace_id FROM membership m
        JOIN workspace w ON w.id = m.workspace_id AND w.kind = 'team'
        WHERE m.user_id = me
    LOOP
        PERFORM end_team_membership(team, me, 'consent withdrawn');
    END LOOP;
    DELETE FROM roster_member WHERE steam_id = (SELECT steam_id FROM app_user WHERE id = me);
    IF FOUND THEN
        PERFORM queue_team_access((SELECT steam_id FROM app_user WHERE id = me));
    END IF;
END;
$$;

-- As in 0016, plus `team_version`: the version of the team's text the user agreed to, which the
-- API passes only when it is the current one. Agreeing and joining are one transaction: refused
-- (`team_consent_required`), neither is written. Joining again takes a link made since the
-- departure (`invitation_invalid` otherwise).
DROP FUNCTION accept_team_invitation(bytea, text);
CREATE FUNCTION accept_team_invitation(token bytea, consent_version text, team_version text)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    me uuid := current_app_user();
    w uuid;
    invitation team_invitation;
    found_slug text;
BEGIN
    -- The team, the account (against its erasure), then the link.
    SELECT workspace_id INTO w FROM team_invitation WHERE token_hash = token;
    IF w IS NOT NULL THEN
        PERFORM 1 FROM workspace WHERE id = w FOR NO KEY UPDATE;
    END IF;
    PERFORM 1 FROM app_user WHERE id = me AND deleted_at IS NULL FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'no signed-in user';
    END IF;
    SELECT * INTO invitation FROM team_invitation WHERE token_hash = token FOR UPDATE;
    IF invitation.id IS NULL OR NOT team_invitation_live(invitation.id) THEN
        PERFORM team_refuse('invitation_invalid');
    END IF;
    IF EXISTS (SELECT 1 FROM membership WHERE workspace_id = w AND user_id = me) THEN
        PERFORM team_refuse('already_member');
    END IF;
    IF EXISTS (
        SELECT 1 FROM team_agreement a
        WHERE a.workspace_id = w AND a.user_id = me AND NOT a.accepted
          AND a.recorded_at >= invitation.created_at
    ) THEN
        PERFORM team_refuse('invitation_invalid');
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM consent_current c
        WHERE c.user_id = me AND c.analysis AND c.text_version = consent_version
    ) THEN
        PERFORM team_refuse('consent_required');
    END IF;
    INSERT INTO membership (workspace_id, user_id, role_id) VALUES (w, me, invitation.role_id);
    PERFORM record_team_agreement(w, me, team_version, 'site');
    PERFORM follow_member(w, me);
    UPDATE team_invitation SET uses = uses + 1 WHERE id = invitation.id;
    SELECT slug::text INTO found_slug FROM workspace WHERE id = w;
    RETURN found_slug;
END;
$$;

-- The signed-in member's own choice, as in 0016: sharing takes the agreement, stopping never does.
CREATE OR REPLACE FUNCTION set_my_share_solo(w uuid, share boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    me uuid := CASE WHEN share THEN team_caller(w) ELSE team_member_caller(w) END;
    steam bigint := follow_member(w, me);
BEGIN
    UPDATE workspace_player SET share_solo = share
    WHERE workspace_id = w AND steam_id = steam AND share_solo IS DISTINCT FROM share;
    IF FOUND THEN
        PERFORM queue_team_access(steam);
    END IF;
END;
$$;

-- As in 0025, and the owner needs no agreement: a team never holds back the account of someone who
-- refuses its text. Handing it over does take one (`transfer_team_ownership`).
CREATE OR REPLACE FUNCTION delete_team(w uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    me uuid := team_member_caller(w);
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM membership m JOIN workspace_role r ON r.id = m.role_id
        WHERE m.workspace_id = w AND m.user_id = me AND '*' = ANY (r.permissions)
    ) THEN
        PERFORM team_caller(w);
        IF NOT has_permission(w, 'team.delete') THEN
            PERFORM team_refuse('forbidden');
        END IF;
    END IF;
    PERFORM drop_team(w);
END;
$$;

-- ===========================================================================================
-- What the others may do about a member who has not agreed
-- ===========================================================================================

-- As in 0016: only an owner who has agreed counts as another owner, so that a team never rests on
-- one who has no access to it.
CREATE OR REPLACE FUNCTION owners_besides(w uuid, member uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    SELECT count(*) FROM membership m JOIN workspace_role r ON r.id = m.role_id
    WHERE m.workspace_id = w AND m.user_id <> member AND m.active AND '*' = ANY (r.permissions)
$$;

-- As in 0016, and the new owner has agreed (`member_must_agree`).
CREATE OR REPLACE FUNCTION transfer_team_ownership(w uuid, member uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    me uuid := team_caller(w);
    my_role uuid;
    their_role uuid;
    agreed boolean;
BEGIN
    IF NOT ('*' = ANY (my_permissions(w))) THEN
        PERFORM team_refuse('forbidden');
    END IF;
    -- Locked against the member's erasure request (request_erasure locks it too).
    SELECT m.role_id, m.active INTO their_role, agreed FROM membership m
    JOIN app_user u ON u.id = m.user_id AND u.deleted_at IS NULL
    WHERE m.workspace_id = w AND m.user_id = member
    FOR SHARE OF u;
    IF their_role IS NULL THEN
        PERFORM team_refuse('not_a_member');
    END IF;
    IF NOT agreed THEN
        PERFORM team_refuse('member_must_agree');
    END IF;
    IF member = me THEN
        RETURN;
    END IF;
    SELECT role_id INTO my_role FROM membership WHERE workspace_id = w AND user_id = me;
    UPDATE membership SET role_id = their_role WHERE workspace_id = w AND user_id = me;
    UPDATE membership SET role_id = my_role WHERE workspace_id = w AND user_id = member;
END;
$$;

-- As in 0016, and the link's maker has agreed.
CREATE OR REPLACE FUNCTION team_invitation_live(invitation_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    SELECT EXISTS (
        SELECT 1 FROM team_invitation i
        JOIN workspace_role link_role ON link_role.id = i.role_id
        JOIN membership m ON m.workspace_id = i.workspace_id AND m.user_id = i.created_by
            AND m.active
        JOIN workspace_role creator_role ON creator_role.id = m.role_id
        WHERE i.id = invitation_id AND i.revoked_at IS NULL AND i.expires_at > now()
          AND i.uses < i.max_uses
          AND creator_role.permissions && ARRAY['*', 'members.manage']
          AND role_within(link_role.permissions, creator_role.permissions)
    )
$$;

-- As in 0016, and the player has agreed (`member_must_agree`): put on the roster before, they
-- would count for nothing. One already on it stays, and may be taken off
-- (`remove_roster_member`).
CREATE OR REPLACE FUNCTION set_roster_member(w uuid, steam bigint, as_role roster_role)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    member uuid;
    agreed boolean;
    team_roster uuid;
BEGIN
    PERFORM team_caller(w);
    IF NOT has_permission(w, 'roster.edit') THEN
        PERFORM team_refuse('forbidden');
    END IF;
    SELECT m.user_id, m.active INTO member, agreed FROM membership m
    JOIN app_user u ON u.id = m.user_id AND u.deleted_at IS NULL
    WHERE m.workspace_id = w AND u.steam_id = steam
    FOR SHARE OF u;  -- against the member's erasure, which locks the account
    IF member IS NULL THEN
        PERFORM team_refuse('not_a_member');
    END IF;
    IF NOT agreed THEN
        PERFORM team_refuse('member_must_agree');
    END IF;
    PERFORM follow_member(w, member);
    SELECT id INTO team_roster FROM roster WHERE workspace_id = w;
    UPDATE roster_member SET role = as_role
    WHERE roster_id = team_roster AND steam_id = steam AND valid_to IS NULL;
    IF FOUND THEN
        RETURN;  -- already on it: the role changes, the matches it opens do not
    END IF;
    -- Taken off and put back the same day: the same row opens again.
    UPDATE roster_member SET role = as_role, valid_to = NULL
    WHERE roster_id = team_roster AND steam_id = steam AND valid_from = current_date;
    IF NOT FOUND THEN
        INSERT INTO roster_member (roster_id, steam_id, role) VALUES (team_roster, steam, as_role);
    END IF;
    PERFORM queue_team_access(steam);
END;
$$;

-- As in 0035, plus 'roster_not_agreed': 3 consenting players were on the roster, but fewer than 3
-- of them agreed to the team once, as the worker's rule asks.
CREATE OR REPLACE FUNCTION team_upload_refusal(w uuid, per_day integer, in_flight integer)
RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    me uuid := current_app_user();
    agreed boolean;
    on_roster bigint;
    who_agreed bigint;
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
    SELECT count(DISTINCT rm.steam_id),
           count(DISTINCT rm.steam_id) FILTER (WHERE EXISTS (
               SELECT 1 FROM team_agreement a
               WHERE a.workspace_id = w AND a.user_id = u.id AND a.accepted))
    INTO on_roster, who_agreed
    FROM roster r
    JOIN roster_member rm ON rm.roster_id = r.id
    JOIN app_user u ON u.steam_id = rm.steam_id AND u.deleted_at IS NULL
    JOIN consent_current c ON c.user_id = u.id AND c.analysis
    WHERE r.workspace_id = w AND r.active;
    IF on_roster < 3 THEN
        RETURN 'not_enough_roster';
    ELSIF who_agreed < 3 THEN
        RETURN 'roster_not_agreed';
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

-- As in 0018, and `sent_by` names only a sender who consents to the analysis.
CREATE OR REPLACE FUNCTION team_uploads(w uuid, days integer)
RETURNS TABLE (
    upload_id uuid, match_id uuid, received_at timestamptz, mode text, status text,
    rejected text, map text, played_at timestamptz, sent_by text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    SELECT ms.external_id::uuid, m.id, ms.received_at, m.mode::text, m.status::text,
           ms.rejected, m.map, m.played_at, u.display_name
    FROM ingest_source s
    JOIN match_source ms ON ms.source_id = s.id AND ms.kind = 'upload'
    JOIN match m ON m.id = ms.match_id
    LEFT JOIN upload_sender us ON us.kind = ms.kind AND us.external_id = ms.external_id
    LEFT JOIN app_user u ON u.id = us.user_id AND u.deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM consent_current c WHERE c.user_id = u.id AND c.analysis)
    WHERE s.workspace_id = w AND s.kind = 'upload' AND has_permission(w, 'matches.read')
      AND ms.received_at > now() - make_interval(days => days)
    ORDER BY ms.received_at DESC
$$;

-- As in 0029, and a player newly named has agreed to the team; one the element already names stays.
CREATE OR REPLACE FUNCTION team_stratbook_who(
    w uuid, given jsonb, kept uuid[], kept_names text[],
    OUT as_role text, OUT as_user uuid, OUT as_name text
)
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    wanted uuid;
    alive text;
    place integer;
    on_roster boolean;
BEGIN
    IF given IS NULL OR jsonb_typeof(given) = 'null' THEN
        RETURN;
    END IF;
    IF jsonb_typeof(given) <> 'object' THEN
        PERFORM team_refuse('who_invalid');
    END IF;
    IF given->>'kind' = 'role' THEN
        IF jsonb_typeof(given->'role') IS DISTINCT FROM 'string' OR (given->>'role') <> ALL (
            ARRAY['igl', 'entry', 'awp', 'support', 'lurker', 'anchor', 'rotator']) THEN
            PERFORM team_refuse('who_invalid');
        END IF;
        as_role := given->>'role';
        RETURN;
    END IF;
    IF given->>'kind' IS DISTINCT FROM 'player'
       OR jsonb_typeof(given->'user_id') IS DISTINCT FROM 'string'
       OR (given->>'user_id')
           !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        PERFORM team_refuse('who_invalid');
    END IF;
    wanted := (given->>'user_id')::uuid;
    on_roster := EXISTS (
        SELECT 1 FROM roster ro
        JOIN roster_member rm ON rm.roster_id = ro.id AND rm.valid_to IS NULL
        JOIN app_user u ON u.steam_id = rm.steam_id
        JOIN membership m ON m.workspace_id = ro.workspace_id AND m.user_id = u.id AND m.active
        WHERE ro.workspace_id = w AND u.id = wanted
    );
    place := array_position(kept, wanted);
    -- Refused before any lock: only an account this team may name is ever waited for.
    IF NOT on_roster AND place IS NULL THEN
        PERFORM team_refuse('who_invalid');
    END IF;
    SELECT left(coalesce(nullif(btrim(u.display_name), ''), 'Player'), 64) INTO alive
    FROM app_user u WHERE u.id = wanted AND u.deleted_at IS NULL
    FOR KEY SHARE;
    IF alive IS NULL THEN
        -- The account is closing, or went while we waited for it.
        IF place IS NULL THEN
            PERFORM team_refuse('who_invalid');
        END IF;
        RETURN;
    END IF;
    as_user := wanted;
    as_name := CASE WHEN on_roster THEN alive ELSE kept_names[place] END;
END;
$$;

REVOKE ALL ON FUNCTION membership_set_active(), my_workspaces(), agreed_players(uuid),
    team_member_caller(uuid), record_team_agreement(uuid, uuid, text, text),
    agree_to_team(uuid, text, text), end_team_membership(uuid, uuid, text),
    accept_team_invitation(bytea, text, text)
    FROM PUBLIC;
GRANT EXECUTE ON FUNCTION my_workspaces(), agreed_players(uuid), agree_to_team(uuid, text, text),
    accept_team_invitation(bytea, text, text)
    TO untraded_api;
