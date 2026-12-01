-- SPDX-FileCopyrightText: 2026 The Untraded Authors
-- SPDX-License-Identifier: AGPL-3.0-only
--
-- A team's video clips (stratbook, E11a): short MP4 (H.264) or WebM (VP9) videos of a lineup or
-- an execute, sent from the site. The API streams the file to the uploads directory and records
-- the clip here (`pending`); the worker checks it (ffprobe), strips its metadata without
-- re-encoding, makes a thumbnail, stores both under `clips/{team}/{clip}.{ext}` (the clip store:
-- a directory, or an SFTP server) and makes it `ready`, or `rejected` with a reason.
--
-- A member of the team who reads its matches reads its clips (`matches.read`: every read through a
-- workspace takes it since migration 0021, the review's included). Sending
-- and deleting one needs `stratbook.edit`, a new permission of the `coach` role (and of the
-- owner, through `*`). Refusals are raised as in migration 0016 (SQLSTATE 'UT001').
--
-- A clip keeps the name of its sender as it was when sent: it stays readable once they leave
-- the team. Erasing their account clears both the sender and the name ("former member"), as for a
-- review comment (migration 0019); the clip stays the team's.
--
-- Whatever deletes clip rows (a member, the team's deletion, a later stratbook element) queues
-- the deletion of their files (`delete_clip_files`): the database knows the keys, the worker
-- holds the store.

SET LOCAL lock_timeout = '5s';

CREATE TABLE team_clip (
    id            uuid PRIMARY KEY,
    workspace_id  uuid NOT NULL REFERENCES workspace (id) ON DELETE CASCADE,
    title         text NOT NULL DEFAULT '' CHECK (char_length(title) <= 80),
    status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'rejected')),
    reason        text CHECK (char_length(reason) <= 64),
    container     text NOT NULL CHECK (container IN ('mp4', 'webm')),
    size_bytes    bigint NOT NULL CHECK (size_bytes > 0),
    duration_ms   integer CHECK (duration_ms > 0),
    width         integer CHECK (width > 0),
    height        integer CHECK (height > 0),
    sha256        text CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    video_key     text,
    thumb_key     text,
    uploaded_by   uuid REFERENCES app_user (id) ON DELETE SET NULL,
    uploader_name text CHECK (char_length(uploader_name) BETWEEN 1 AND 64),
    created_at    timestamptz NOT NULL DEFAULT now(),
    ready_at      timestamptz,
    CONSTRAINT team_clip_uploader CHECK ((uploaded_by IS NULL) = (uploader_name IS NULL)),
    CONSTRAINT team_clip_ready CHECK (
        status <> 'ready' OR (video_key IS NOT NULL AND thumb_key IS NOT NULL
                              AND sha256 IS NOT NULL AND duration_ms IS NOT NULL)
    ),
    CONSTRAINT team_clip_rejected CHECK ((status = 'rejected') = (reason IS NOT NULL))
);
CREATE INDEX team_clip_workspace ON team_clip (workspace_id, created_at DESC);
CREATE INDEX team_clip_uploaded_by ON team_clip (uploaded_by);

-- The team's clip uploads of the last day, kept apart from the clips: deleting a clip does not
-- give its upload back to the day's quota. Pruned as new uploads come.
CREATE TABLE team_clip_sent (
    workspace_id uuid NOT NULL REFERENCES workspace (id) ON DELETE CASCADE,
    sent_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX team_clip_sent_workspace ON team_clip_sent (workspace_id, sent_at);

ALTER TABLE team_clip ENABLE ROW LEVEL SECURITY;
CREATE POLICY team ON team_clip USING (has_permission(workspace_id, 'matches.read'));
GRANT SELECT ON team_clip TO untraded_api;
ALTER TABLE team_clip_sent ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON team_clip_sent FROM untraded_api;

-- `stratbook.edit` for the coaches of the teams that exist; `create_team` gives it to the new
-- ones (replaced next to this script, by the migration's Python).
UPDATE workspace_role SET permissions = array_append(permissions, 'stratbook.edit')
WHERE name = 'coach' AND NOT ('stratbook.edit' = ANY (permissions))
  AND workspace_id IN (SELECT id FROM workspace WHERE kind = 'team');

-- ===========================================================================================
-- Limits
-- ===========================================================================================

-- Why the signed-in member may not send a clip of `size` bytes (0: not known yet) for the team
-- `w` now: 'forbidden' (no `stratbook.edit`, or no `matches.read`), 'quota_count' (`max_count` clips, ready or being
-- checked), 'quota_bytes' (`max_bytes` with this one), 'quota_day' (`per_day` uploads in 24
-- hours, deleted clips included), 'busy' (`in_flight` clips still being checked); null when they
-- may. Zero or less lifts a limit. Raises `team_not_found` for someone who is not a member.
CREATE FUNCTION team_clip_refusal(
    w uuid, size bigint, per_day integer, in_flight integer, max_count integer, max_bytes bigint
) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    kept integer;
    used bigint;
BEGIN
    IF current_app_user() IS NULL THEN
        RAISE EXCEPTION 'no signed-in user';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM workspace WHERE id = w AND kind = 'team') OR NOT is_member(w) THEN
        PERFORM team_refuse('team_not_found');
    END IF;
    -- Writing takes reading too: a role that could not see the clips does not change them.
    IF NOT has_permission(w, 'stratbook.edit') OR NOT has_permission(w, 'matches.read') THEN
        RETURN 'forbidden';
    END IF;
    SELECT count(*), coalesce(sum(size_bytes), 0) INTO kept, used
    FROM team_clip WHERE workspace_id = w AND status <> 'rejected';
    IF max_count > 0 AND kept >= max_count THEN
        RETURN 'quota_count';
    END IF;
    IF max_bytes > 0 AND used + greatest(size, 0) > max_bytes THEN
        RETURN 'quota_bytes';
    END IF;
    IF per_day > 0 AND (
        SELECT count(*) FROM team_clip_sent
        WHERE workspace_id = w AND sent_at > now() - interval '1 day'
    ) >= per_day THEN
        RETURN 'quota_day';
    END IF;
    IF in_flight > 0 AND (
        SELECT count(*) FROM team_clip WHERE workspace_id = w AND status = 'pending'
    ) >= in_flight THEN
        RETURN 'busy';
    END IF;
    RETURN NULL;
END;
$$;

-- ===========================================================================================
-- Writes
-- ===========================================================================================

-- Records the clip `clip` the signed-in member sent for the team `w` (`file`: its name in the
-- uploads directory, `{clip}.{kind}`; `size` its bytes as received), unless `team_clip_refusal`
-- refuses it, which it returns; queues its check (`ingest_clip`, retried for about an hour while
-- the store is down). The team's row is locked first (`team_caller`): two uploads at once cannot
-- both pass the limits. `title` is cleaned as a review line ('title_invalid').
CREATE FUNCTION add_team_clip(
    w uuid, clip uuid, file text, kind text, size bigint, title text, per_day integer,
    in_flight integer, max_count integer, max_bytes bigint
) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    me uuid := team_caller(w);
    refusal text;
    cleaned text := review_line(coalesce(title, ''), 0, 80, 'title_invalid');
BEGIN
    IF size IS NULL OR size <= 0 OR kind NOT IN ('mp4', 'webm')
       OR file IS DISTINCT FROM clip::text || '.' || kind THEN
        RAISE EXCEPTION 'invalid clip';
    END IF;
    DELETE FROM team_clip_sent WHERE workspace_id = w AND sent_at <= now() - interval '1 day';
    refusal := team_clip_refusal(w, size, per_day, in_flight, max_count, max_bytes);
    IF refusal IS NOT NULL THEN
        RETURN refusal;
    END IF;
    INSERT INTO team_clip (id, workspace_id, title, container, size_bytes, uploaded_by,
                           uploader_name)
    VALUES (clip, w, cleaned, kind, size, me, review_author(me));
    INSERT INTO team_clip_sent (workspace_id) VALUES (w);
    INSERT INTO job (kind, payload, max_attempts)
    VALUES ('ingest_clip',
            jsonb_build_object('clip_id', clip::text, 'team_id', w::text, 'file', file), 8);
    RETURN NULL;
END;
$$;

-- A member with `stratbook.edit` (and `matches.read`) deletes the team's clip `c` ('clip_not_found' otherwise); its
-- files go with the row (the trigger below).
CREATE FUNCTION delete_team_clip(w uuid, c uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
    PERFORM team_caller(w);
    IF NOT has_permission(w, 'stratbook.edit') OR NOT has_permission(w, 'matches.read') THEN
        PERFORM team_refuse('forbidden');
    END IF;
    DELETE FROM team_clip WHERE id = c AND workspace_id = w;
    IF NOT FOUND THEN
        PERFORM team_refuse('clip_not_found');
    END IF;
END;
$$;

-- Whatever deleted clip rows (`delete_team_clip`, the team's deletion), their files go too: one
-- job per statement, with every key, retried for days while the store is down. A clip still being
-- checked has none yet: `ingest_clip` finds its row gone, deletes the upload and queues whatever
-- an earlier attempt stored.
CREATE FUNCTION team_clip_files_gone() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    keys text[];
BEGIN
    SELECT array_agg(k ORDER BY k) INTO keys FROM (
        SELECT video_key AS k FROM gone WHERE video_key IS NOT NULL
        UNION ALL
        SELECT thumb_key FROM gone WHERE thumb_key IS NOT NULL
    ) s;
    IF keys IS NOT NULL THEN
        INSERT INTO job (kind, payload, max_attempts)
        VALUES ('delete_clip_files', jsonb_build_object('keys', to_jsonb(keys)), 100);
    END IF;
    RETURN NULL;
END;
$$;
CREATE TRIGGER team_clip_files_gone AFTER DELETE ON team_clip
REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION team_clip_files_gone();

REVOKE ALL ON FUNCTION
    team_clip_refusal(uuid, bigint, integer, integer, integer, bigint),
    add_team_clip(uuid, uuid, text, text, bigint, text, integer, integer, integer, bigint),
    delete_team_clip(uuid, uuid), team_clip_files_gone()
    FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
    team_clip_refusal(uuid, bigint, integer, integer, integer, bigint),
    add_team_clip(uuid, uuid, text, text, bigint, text, integer, integer, integer, bigint),
    delete_team_clip(uuid, uuid)
    TO untraded_api;
