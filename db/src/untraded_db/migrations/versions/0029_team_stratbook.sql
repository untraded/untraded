-- SPDX-FileCopyrightText: 2026 The Untraded Authors
-- SPDX-License-Identifier: AGPL-3.0-only
--
-- A team's stratbook (E11b): lineups (a grenade: where to stand, what to aim at, the `setpos`
-- command), strats (ordered steps, each for the whole team, a role in the game or a player) and
-- execs (tasks that may point to a lineup, then plain steps).
--
-- One rule per role, as for the clips (migration 0022): a member who reads the team's matches
-- (`matches.read`) reads the whole stratbook, through row-level security; `stratbook.edit` (with
-- `matches.read`: writing takes reading) writes all of it. No rights per element, no drafts.
--
-- Every write is one SECURITY DEFINER function that checks the caller in the database and raises a
-- stable code (SQLSTATE 'UT001', ADR 0012): the API role still writes no table. A write sends the
-- whole element; each function takes the team's row lock first (`review_caller`), so the caps
-- count and "one element per clip" holds without a race.
--
-- Steps and tasks are rows, not a JSON column: a task names a player (a foreign key the erasure of
-- an account follows) and may point to a lineup (a foreign key that empties itself when the lineup
-- goes); neither would be the database's to keep inside JSON. Tags and an exec's plain steps refer
-- to nothing: they are text arrays on their element.
--
-- An element keeps its author and the name they had, as a review comment does: it stays signed
-- once they leave the team. Erasing their account (the worker's `erase_player`) clears the author
-- and the name together, and makes a step or task given to them the whole team's; the texts stay.
--
-- A clip (`team_clip`) is carried by one element at most. Deleting the element, or giving it
-- another clip, deletes the clip row, whose files go by the trigger of migration 0022. Deleting
-- the team deletes its stratbook and its clips, by the cascade.

SET LOCAL lock_timeout = '5s';

-- ===========================================================================================
-- What a text may be
-- ===========================================================================================

-- The maps a stratbook covers: the ones the repository draws a radar for (`apps/web/public/radars`,
-- which a test compares this list with), under the names a match carries.
CREATE FUNCTION team_stratbook_maps() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
    SELECT ARRAY['de_ancient', 'de_anubis', 'de_cache', 'de_dust2', 'de_inferno', 'de_mirage',
                 'de_nuke', 'de_overpass', 'de_train', 'de_vertigo']
$$;

-- Whether `t` is the console command a lineup may keep, as stored: `setpos x y z; setang p y [r]`,
-- numbers only. Nothing else can be pasted into the game's console from the site.
CREATE FUNCTION team_stratbook_setpos_ok(t text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
    SELECT char_length(t) <= 120 AND t ~
        '^setpos( -?[0-9]{1,6}(\.[0-9]{1,6})?){3}; setang( -?[0-9]{1,6}(\.[0-9]{1,6})?){2,3}$'
$$;

-- Whether `t` is a link an element may keep: `https://`, a host name (no user, no address in
-- brackets), then only the characters a URL is written with. No space, quote, angle bracket,
-- backslash nor control character: nothing that could leave an attribute or start another scheme.
CREATE FUNCTION team_stratbook_url_ok(t text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
    SELECT char_length(t) <= 300 AND t ~
        '^https://[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:[0-9]{1,5})?([/?#][A-Za-z0-9._~:/?#@!$&()*+,;=%-]*)?$'
$$;

-- ===========================================================================================
-- Tables
-- ===========================================================================================

CREATE TABLE team_lineup (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES workspace (id) ON DELETE CASCADE,
    map          text NOT NULL CHECK (map ~ '^[a-z0-9_]{1,32}$'),
    side         text NOT NULL CHECK (side IN ('T', 'CT')),
    site         text NOT NULL CHECK (site IN ('A', 'B', 'mid')),
    grenade      text NOT NULL CHECK (grenade IN ('smoke', 'flash', 'molotov', 'he')),
    throw        text NOT NULL CHECK (throw IN ('stand', 'jump', 'run', 'walk', 'runjump')),
    title        text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 80),
    from_text    text NOT NULL DEFAULT '' CHECK (char_length(from_text) <= 200),
    aim_text     text NOT NULL DEFAULT '' CHECK (char_length(aim_text) <= 200),
    setpos       text CHECK (team_stratbook_setpos_ok(setpos)),
    clip_id      uuid REFERENCES team_clip (id) ON DELETE SET NULL,
    video_url    text CHECK (team_stratbook_url_ok(video_url)),
    author_id    uuid REFERENCES app_user (id) ON DELETE SET NULL,
    author_name  text CHECK (char_length(author_name) BETWEEN 1 AND 64),
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT team_lineup_author CHECK ((author_id IS NULL) = (author_name IS NULL))
);
CREATE INDEX team_lineup_map ON team_lineup (workspace_id, map, created_at DESC);
CREATE UNIQUE INDEX team_lineup_clip ON team_lineup (clip_id) WHERE clip_id IS NOT NULL;
CREATE INDEX team_lineup_by_author ON team_lineup (author_id) WHERE author_id IS NOT NULL;

CREATE TABLE team_strat (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES workspace (id) ON DELETE CASCADE,
    map          text NOT NULL CHECK (map ~ '^[a-z0-9_]{1,32}$'),
    side         text NOT NULL CHECK (side IN ('T', 'CT')),
    kind         text NOT NULL
                 CHECK (kind IN ('default', 'pistol', 'eco', 'antieco', 'force', 'retake')),
    title        text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 80),
    notes        text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 2000),
    tags         text[] NOT NULL DEFAULT '{}' CHECK (cardinality(tags) <= 8),
    clip_id      uuid REFERENCES team_clip (id) ON DELETE SET NULL,
    video_url    text CHECK (team_stratbook_url_ok(video_url)),
    author_id    uuid REFERENCES app_user (id) ON DELETE SET NULL,
    author_name  text CHECK (char_length(author_name) BETWEEN 1 AND 64),
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT team_strat_author CHECK ((author_id IS NULL) = (author_name IS NULL)),
    UNIQUE (id, workspace_id)
);
CREATE INDEX team_strat_map ON team_strat (workspace_id, map, created_at DESC);
CREATE UNIQUE INDEX team_strat_clip ON team_strat (clip_id) WHERE clip_id IS NOT NULL;
CREATE INDEX team_strat_by_author ON team_strat (author_id) WHERE author_id IS NOT NULL;

-- A strat's steps, in order. Each carries its team, so that its policy is the strat's own. A step
-- is for the whole team (no `who_*`), a role in the game, or a player, with the name they had.
CREATE TABLE team_strat_step (
    strat_id     uuid NOT NULL,
    workspace_id uuid NOT NULL,
    seq          smallint NOT NULL CHECK (seq BETWEEN 1 AND 12),
    who_role     text CHECK (who_role IN ('igl', 'entry', 'awp', 'support', 'lurker', 'anchor',
                                          'rotator')),
    who_user     uuid REFERENCES app_user (id) ON DELETE SET NULL,
    who_name     text CHECK (char_length(who_name) BETWEEN 1 AND 64),
    body         text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 200),
    PRIMARY KEY (strat_id, seq),
    FOREIGN KEY (strat_id, workspace_id) REFERENCES team_strat (id, workspace_id)
        ON DELETE CASCADE,
    CONSTRAINT team_strat_step_who CHECK (
        (who_user IS NULL) = (who_name IS NULL) AND (who_role IS NULL OR who_user IS NULL)
    )
);
CREATE INDEX team_strat_step_by_user ON team_strat_step (who_user) WHERE who_user IS NOT NULL;

CREATE TABLE team_exec (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id uuid NOT NULL REFERENCES workspace (id) ON DELETE CASCADE,
    map          text NOT NULL CHECK (map ~ '^[a-z0-9_]{1,32}$'),
    side         text NOT NULL CHECK (side IN ('T', 'CT')),
    site         text NOT NULL CHECK (site IN ('A', 'B', 'mid')),
    title        text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 80),
    timing       text NOT NULL DEFAULT '' CHECK (char_length(timing) <= 40),
    steps        text[] NOT NULL DEFAULT '{}' CHECK (cardinality(steps) <= 12),
    notes        text NOT NULL DEFAULT '' CHECK (char_length(notes) <= 2000),
    clip_id      uuid REFERENCES team_clip (id) ON DELETE SET NULL,
    video_url    text CHECK (team_stratbook_url_ok(video_url)),
    author_id    uuid REFERENCES app_user (id) ON DELETE SET NULL,
    author_name  text CHECK (char_length(author_name) BETWEEN 1 AND 64),
    created_at   timestamptz NOT NULL DEFAULT now(),
    updated_at   timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT team_exec_author CHECK ((author_id IS NULL) = (author_name IS NULL)),
    UNIQUE (id, workspace_id)
);
CREATE INDEX team_exec_map ON team_exec (workspace_id, map, created_at DESC);
CREATE UNIQUE INDEX team_exec_clip ON team_exec (clip_id) WHERE clip_id IS NOT NULL;
CREATE INDEX team_exec_by_author ON team_exec (author_id) WHERE author_id IS NOT NULL;

-- An exec's tasks, in order: a step's columns, and the lineup the task throws, if any (of the same
-- team and map, which the functions check; emptied when the lineup goes).
CREATE TABLE team_exec_task (
    exec_id      uuid NOT NULL,
    workspace_id uuid NOT NULL,
    seq          smallint NOT NULL CHECK (seq BETWEEN 1 AND 12),
    who_role     text CHECK (who_role IN ('igl', 'entry', 'awp', 'support', 'lurker', 'anchor',
                                          'rotator')),
    who_user     uuid REFERENCES app_user (id) ON DELETE SET NULL,
    who_name     text CHECK (char_length(who_name) BETWEEN 1 AND 64),
    body         text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 200),
    lineup_id    uuid REFERENCES team_lineup (id) ON DELETE SET NULL,
    PRIMARY KEY (exec_id, seq),
    FOREIGN KEY (exec_id, workspace_id) REFERENCES team_exec (id, workspace_id)
        ON DELETE CASCADE,
    CONSTRAINT team_exec_task_who CHECK (
        (who_user IS NULL) = (who_name IS NULL) AND (who_role IS NULL OR who_user IS NULL)
    )
);
CREATE INDEX team_exec_task_by_user ON team_exec_task (who_user) WHERE who_user IS NOT NULL;
CREATE INDEX team_exec_task_lineup ON team_exec_task (lineup_id) WHERE lineup_id IS NOT NULL;

-- ===========================================================================================
-- Who reads
-- ===========================================================================================
-- A member who reads the team's matches reads its stratbook, and nothing of another team's: every
-- row carries its team, the steps and tasks included.

ALTER TABLE team_lineup ENABLE ROW LEVEL SECURITY;
CREATE POLICY team ON team_lineup USING (has_permission(workspace_id, 'matches.read'));
ALTER TABLE team_strat ENABLE ROW LEVEL SECURITY;
CREATE POLICY team ON team_strat USING (has_permission(workspace_id, 'matches.read'));
ALTER TABLE team_strat_step ENABLE ROW LEVEL SECURITY;
CREATE POLICY team ON team_strat_step USING (has_permission(workspace_id, 'matches.read'));
ALTER TABLE team_exec ENABLE ROW LEVEL SECURITY;
CREATE POLICY team ON team_exec USING (has_permission(workspace_id, 'matches.read'));
ALTER TABLE team_exec_task ENABLE ROW LEVEL SECURITY;
CREATE POLICY team ON team_exec_task USING (has_permission(workspace_id, 'matches.read'));
GRANT SELECT ON team_lineup, team_strat, team_strat_step, team_exec, team_exec_task
    TO untraded_api;

-- ===========================================================================================
-- Helpers
-- ===========================================================================================

-- Refuses a map without a radar, a side or (`with_site`) a site that does not exist
-- ('map_invalid').
CREATE FUNCTION team_stratbook_place(on_map text, on_side text, on_site text, with_site boolean)
RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
    -- `IS NOT TRUE`: a null is refused too.
    IF (on_map = ANY (team_stratbook_maps()) AND on_side IN ('T', 'CT')
        AND (NOT with_site OR on_site IN ('A', 'B', 'mid'))) IS NOT TRUE THEN
        PERFORM team_refuse('map_invalid');
    END IF;
END;
$$;

-- `chosen` when it is one of `allowed` ('text_invalid' otherwise, a null included).
CREATE FUNCTION team_stratbook_choice(chosen text, allowed text[]) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
    IF (chosen = ANY (allowed)) IS NOT TRUE THEN
        PERFORM team_refuse('text_invalid');
    END IF;
    RETURN chosen;
END;
$$;

-- An element's notes as stored: a comment's cleaning (`review_body`), but they may be empty
-- ('text_invalid' beyond 2,000 characters, or with a character `review_unsafe` refuses).
CREATE FUNCTION team_stratbook_notes(t text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    cleaned text := btrim(replace(replace(coalesce(t, ''), E'\r\n', E'\n'), E'\r', E'\n'),
                          E' \t\n');
BEGIN
    IF char_length(cleaned) > 2000 OR review_unsafe(cleaned) THEN
        PERFORM team_refuse('text_invalid');
    END IF;
    RETURN cleaned;
END;
$$;

-- A lineup's `setpos` as stored (one space between the numbers, `; ` between the two commands, no
-- `;` at the end), null when none is given; 'setpos_invalid' for anything but the command.
CREATE FUNCTION team_stratbook_setpos(t text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    cleaned text;
BEGIN
    IF t IS NULL OR t ~ '^\s*$' THEN
        RETURN NULL;
    END IF;
    IF char_length(t) > 240 THEN
        PERFORM team_refuse('setpos_invalid');
    END IF;
    cleaned := btrim(regexp_replace(t, '\s+', ' ', 'g'));
    cleaned := regexp_replace(cleaned, ' ?; ?', '; ', 'g');
    cleaned := regexp_replace(cleaned, '; $', '');
    IF team_stratbook_setpos_ok(cleaned) IS NOT TRUE THEN
        PERFORM team_refuse('setpos_invalid');
    END IF;
    RETURN cleaned;
END;
$$;

-- An element's link as stored, null when none is given; 'url_invalid' for anything but an
-- `https://` address of 300 characters at most.
CREATE FUNCTION team_stratbook_url(t text) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
    IF t IS NULL OR t ~ '^\s*$' THEN
        RETURN NULL;
    END IF;
    IF team_stratbook_url_ok(btrim(t, ' ')) IS NOT TRUE THEN
        PERFORM team_refuse('url_invalid');
    END IF;
    RETURN btrim(t, ' ');
END;
$$;

-- Refuses the clip `clip` for the element `element` of the team `w` (null: a new one): not a clip
-- of this team ('clip_not_found'), or carried by another element already ('clip_in_use'). Called
-- under the team's lock, which `delete_team_clip` takes too.
CREATE FUNCTION team_stratbook_clip(w uuid, clip uuid, element uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
    IF clip IS NULL THEN
        RETURN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM team_clip c WHERE c.id = clip AND c.workspace_id = w) THEN
        PERFORM team_refuse('clip_not_found');
    END IF;
    IF EXISTS (SELECT 1 FROM team_lineup l
               WHERE l.clip_id = clip AND l.id IS DISTINCT FROM element)
       OR EXISTS (SELECT 1 FROM team_strat s
                  WHERE s.clip_id = clip AND s.id IS DISTINCT FROM element)
       OR EXISTS (SELECT 1 FROM team_exec x
                  WHERE x.clip_id = clip AND x.id IS DISTINCT FROM element) THEN
        PERFORM team_refuse('clip_in_use');
    END IF;
END;
$$;

-- Locks the clip an element is about to let go (`old_clip`, when `clip` is another or none),
-- before the element's own rows are written. Whatever writes both takes the clip first: an
-- erasure unsigns its user's clips, then the elements, and `delete_team_clip` empties the element
-- through the foreign key. Taking the element first here could deadlock with either.
CREATE FUNCTION team_stratbook_leaving_clip(w uuid, old_clip uuid, clip uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
    IF old_clip IS NOT NULL AND old_clip IS DISTINCT FROM clip THEN
        PERFORM 1 FROM team_clip c WHERE c.id = old_clip AND c.workspace_id = w FOR UPDATE;
    END IF;
END;
$$;

-- Who a step or a task is for, from what the site sent (`given`):
-- - null: the whole team;
-- - {"kind": "role", "role": ...}: a role in the game;
-- - {"kind": "player", "user_id": ...}: a player on the team's roster now, with their name now.
--   A player the element already names (`kept`, with the names kept in `kept_names`) stays, under
--   the name kept, once they are off the roster; when their account is closing, nobody is named.
-- Anything else is 'who_invalid'. The player's account is locked against its erasure, as an
-- author's is (`review_author`), before the caller writes any row.
CREATE FUNCTION team_stratbook_who(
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

-- ===========================================================================================
-- Lineups
-- ===========================================================================================
-- In each function below: the caller and their name first (the team's lock, then their account's),
-- then every check, then the writes. An element is not locked while the players it names are
-- (`team_stratbook_who`): an erasure holds an account, then its clips, then writes the elements,
-- so the accounts come first here too, then the clip an element lets go, then the element. The
-- team's lock already keeps two writers apart.

-- Creates the team's lineup (`target` null; 300 at most, 'stratbook_full') or replaces the lineup
-- `target` whole ('lineup_not_found'); returns its id. A lineup stays signed by whoever created
-- it. One that moves to another map leaves the tasks that pointed to it.
CREATE FUNCTION save_team_lineup(
    w uuid, target uuid, on_map text, on_side text, on_site text, nade text, how text,
    named text, stand text, aim text, pos text, clip uuid, video text
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    me uuid := review_caller(w, 'stratbook.edit');
    signed text := review_author(me);
    old_map text;
    old_clip uuid;
    clean_title text;
    clean_from text;
    clean_aim text;
    clean_pos text;
    clean_url text;
    saved uuid := target;
BEGIN
    IF target IS NOT NULL THEN
        SELECT l.map, l.clip_id INTO old_map, old_clip
        FROM team_lineup l WHERE l.id = target AND l.workspace_id = w;
        IF NOT FOUND THEN
            PERFORM team_refuse('lineup_not_found');
        END IF;
    ELSIF (SELECT count(*) FROM team_lineup l WHERE l.workspace_id = w) >= 300 THEN
        PERFORM team_refuse('stratbook_full');
    END IF;
    PERFORM team_stratbook_place(on_map, on_side, on_site, true);
    PERFORM team_stratbook_choice(nade, ARRAY['smoke', 'flash', 'molotov', 'he']);
    PERFORM team_stratbook_choice(how, ARRAY['stand', 'jump', 'run', 'walk', 'runjump']);
    clean_title := review_line(named, 1, 80, 'title_invalid');
    clean_from := review_line(coalesce(stand, ''), 0, 200, 'text_invalid');
    clean_aim := review_line(coalesce(aim, ''), 0, 200, 'text_invalid');
    clean_pos := team_stratbook_setpos(pos);
    clean_url := team_stratbook_url(video);
    PERFORM team_stratbook_clip(w, clip, target);
    PERFORM team_stratbook_leaving_clip(w, old_clip, clip);
    IF target IS NULL THEN
        INSERT INTO team_lineup (workspace_id, map, side, site, grenade, throw, title, from_text,
                                 aim_text, setpos, clip_id, video_url, author_id, author_name)
        VALUES (w, on_map, on_side, on_site, nade, how, clean_title, clean_from, clean_aim,
                clean_pos, clip, clean_url, me, signed)
        RETURNING id INTO saved;
        RETURN saved;
    END IF;
    UPDATE team_lineup l
    SET map = on_map, side = on_side, site = on_site, grenade = nade, throw = how,
        title = clean_title, from_text = clean_from, aim_text = clean_aim, setpos = clean_pos,
        clip_id = clip, video_url = clean_url, updated_at = now(),
        author_name = CASE WHEN l.author_id = me THEN signed ELSE l.author_name END
    WHERE l.id = target AND l.workspace_id = w;
    IF old_map <> on_map THEN
        UPDATE team_exec_task t SET lineup_id = NULL WHERE t.lineup_id = target;
    END IF;
    IF old_clip IS NOT NULL AND old_clip IS DISTINCT FROM clip THEN
        DELETE FROM team_clip c WHERE c.id = old_clip AND c.workspace_id = w;
    END IF;
    RETURN saved;
END;
$$;

-- Deletes the team's lineup `target` ('lineup_not_found'), and the clip it carried; the tasks
-- that pointed to it point to nothing (the foreign key).
CREATE FUNCTION delete_team_lineup(w uuid, target uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    old_clip uuid;
BEGIN
    PERFORM review_caller(w, 'stratbook.edit');
    SELECT l.clip_id INTO old_clip
    FROM team_lineup l WHERE l.id = target AND l.workspace_id = w;
    IF NOT FOUND THEN
        PERFORM team_refuse('lineup_not_found');
    END IF;
    PERFORM team_stratbook_leaving_clip(w, old_clip, NULL);
    DELETE FROM team_lineup l WHERE l.id = target AND l.workspace_id = w;
    IF old_clip IS NOT NULL THEN
        DELETE FROM team_clip c WHERE c.id = old_clip AND c.workspace_id = w;
    END IF;
END;
$$;

-- ===========================================================================================
-- Strats
-- ===========================================================================================

-- Creates the team's strat (`target` null; 150 at most) or replaces the strat `target` whole
-- ('strat_not_found'); returns its id. `step_list` is a JSON array of 12 objects at most,
-- {"who": ..., "text": ...}, in order (`team_stratbook_who` reads "who"); `tag_list`, 8 tags at
-- most, none twice whatever the case.
CREATE FUNCTION save_team_strat(
    w uuid, target uuid, on_map text, on_side text, strat_kind text, named text,
    step_list jsonb, noted text, tag_list text[], clip uuid, video text
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    me uuid := review_caller(w, 'stratbook.edit');
    signed text := review_author(me);
    old_clip uuid;
    kept uuid[] := '{}';
    kept_names text[] := '{}';
    clean_title text;
    clean_notes text;
    clean_url text;
    clean_tags text[] := '{}';
    label text;
    cleaned text;
    item jsonb;
    assigned record;
    roles text[] := '{}';
    users uuid[] := '{}';
    names text[] := '{}';
    bodies text[] := '{}';
    saved uuid := target;
BEGIN
    IF target IS NOT NULL THEN
        SELECT s.clip_id INTO old_clip
        FROM team_strat s WHERE s.id = target AND s.workspace_id = w;
        IF NOT FOUND THEN
            PERFORM team_refuse('strat_not_found');
        END IF;
        SELECT coalesce(array_agg(st.who_user), '{}'), coalesce(array_agg(st.who_name), '{}')
        INTO kept, kept_names
        FROM team_strat_step st WHERE st.strat_id = target AND st.who_user IS NOT NULL;
    ELSIF (SELECT count(*) FROM team_strat s WHERE s.workspace_id = w) >= 150 THEN
        PERFORM team_refuse('stratbook_full');
    END IF;
    PERFORM team_stratbook_place(on_map, on_side, NULL, false);
    PERFORM team_stratbook_choice(strat_kind,
        ARRAY['default', 'pistol', 'eco', 'antieco', 'force', 'retake']);
    clean_title := review_line(named, 1, 80, 'title_invalid');
    clean_notes := team_stratbook_notes(noted);
    clean_url := team_stratbook_url(video);
    IF array_ndims(tag_list) > 1 OR cardinality(coalesce(tag_list, '{}')) > 8 THEN
        PERFORM team_refuse('text_invalid');
    END IF;
    FOREACH label IN ARRAY coalesce(tag_list, '{}') LOOP
        cleaned := review_line(label, 1, 24, 'text_invalid');
        IF lower(cleaned) = ANY (SELECT lower(x) FROM unnest(clean_tags) x) THEN
            PERFORM team_refuse('text_invalid');
        END IF;
        clean_tags := array_append(clean_tags, cleaned);
    END LOOP;
    IF step_list IS NULL OR jsonb_typeof(step_list) <> 'array' THEN
        PERFORM team_refuse('text_invalid');
    END IF;
    IF jsonb_array_length(step_list) > 12 THEN
        PERFORM team_refuse('text_invalid');
    END IF;
    FOR item IN
        SELECT e.value FROM jsonb_array_elements(step_list) WITH ORDINALITY e(value, n)
        ORDER BY e.n
    LOOP
        IF jsonb_typeof(item) <> 'object'
           OR jsonb_typeof(item->'text') IS DISTINCT FROM 'string' THEN
            PERFORM team_refuse('text_invalid');
        END IF;
        bodies := array_append(bodies, review_line(item->>'text', 1, 200, 'text_invalid'));
        SELECT * INTO assigned FROM team_stratbook_who(w, item->'who', kept, kept_names);
        roles := array_append(roles, assigned.as_role);
        users := array_append(users, assigned.as_user);
        names := array_append(names, assigned.as_name);
    END LOOP;
    PERFORM team_stratbook_clip(w, clip, target);
    PERFORM team_stratbook_leaving_clip(w, old_clip, clip);
    IF target IS NULL THEN
        INSERT INTO team_strat (workspace_id, map, side, kind, title, notes, tags, clip_id,
                                video_url, author_id, author_name)
        VALUES (w, on_map, on_side, strat_kind, clean_title, clean_notes, clean_tags, clip,
                clean_url, me, signed)
        RETURNING id INTO saved;
    ELSE
        UPDATE team_strat s
        SET map = on_map, side = on_side, kind = strat_kind, title = clean_title,
            notes = clean_notes, tags = clean_tags, clip_id = clip, video_url = clean_url,
            updated_at = now(),
            author_name = CASE WHEN s.author_id = me THEN signed ELSE s.author_name END
        WHERE s.id = target AND s.workspace_id = w;
        DELETE FROM team_strat_step st WHERE st.strat_id = target;
    END IF;
    INSERT INTO team_strat_step (strat_id, workspace_id, seq, who_role, who_user, who_name, body)
    SELECT saved, w, g.n, g.r, g.p, g.pn, g.b
    FROM unnest(roles, users, names, bodies) WITH ORDINALITY g(r, p, pn, b, n);
    IF old_clip IS NOT NULL AND old_clip IS DISTINCT FROM clip THEN
        DELETE FROM team_clip c WHERE c.id = old_clip AND c.workspace_id = w;
    END IF;
    RETURN saved;
END;
$$;

-- Deletes the team's strat `target` ('strat_not_found'), its steps and the clip it carried.
CREATE FUNCTION delete_team_strat(w uuid, target uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    old_clip uuid;
BEGIN
    PERFORM review_caller(w, 'stratbook.edit');
    SELECT s.clip_id INTO old_clip
    FROM team_strat s WHERE s.id = target AND s.workspace_id = w;
    IF NOT FOUND THEN
        PERFORM team_refuse('strat_not_found');
    END IF;
    PERFORM team_stratbook_leaving_clip(w, old_clip, NULL);
    DELETE FROM team_strat s WHERE s.id = target AND s.workspace_id = w;
    IF old_clip IS NOT NULL THEN
        DELETE FROM team_clip c WHERE c.id = old_clip AND c.workspace_id = w;
    END IF;
END;
$$;

-- ===========================================================================================
-- Execs
-- ===========================================================================================

-- Creates the team's exec (`target` null; 150 at most) or replaces the exec `target` whole
-- ('exec_not_found'); returns its id. `task_list` is a JSON array of 12 objects at most,
-- {"who": ..., "text": ..., "lineup_id": ...}, in order: the lineup, when given, is one of this
-- team on the exec's map ('lineup_invalid'). `step_list`: 12 one-line texts at most.
CREATE FUNCTION save_team_exec(
    w uuid, target uuid, on_map text, on_side text, on_site text, named text, timed text,
    task_list jsonb, step_list text[], noted text, clip uuid, video text
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    me uuid := review_caller(w, 'stratbook.edit');
    signed text := review_author(me);
    old_clip uuid;
    kept uuid[] := '{}';
    kept_names text[] := '{}';
    clean_title text;
    clean_timing text;
    clean_notes text;
    clean_url text;
    clean_steps text[] := '{}';
    line text;
    item jsonb;
    assigned record;
    thrown uuid;
    roles text[] := '{}';
    users uuid[] := '{}';
    names text[] := '{}';
    bodies text[] := '{}';
    lineups uuid[] := '{}';
    saved uuid := target;
BEGIN
    IF target IS NOT NULL THEN
        SELECT x.clip_id INTO old_clip
        FROM team_exec x WHERE x.id = target AND x.workspace_id = w;
        IF NOT FOUND THEN
            PERFORM team_refuse('exec_not_found');
        END IF;
        SELECT coalesce(array_agg(t.who_user), '{}'), coalesce(array_agg(t.who_name), '{}')
        INTO kept, kept_names
        FROM team_exec_task t WHERE t.exec_id = target AND t.who_user IS NOT NULL;
    ELSIF (SELECT count(*) FROM team_exec x WHERE x.workspace_id = w) >= 150 THEN
        PERFORM team_refuse('stratbook_full');
    END IF;
    PERFORM team_stratbook_place(on_map, on_side, on_site, true);
    clean_title := review_line(named, 1, 80, 'title_invalid');
    clean_timing := review_line(coalesce(timed, ''), 0, 40, 'text_invalid');
    clean_notes := team_stratbook_notes(noted);
    clean_url := team_stratbook_url(video);
    IF array_ndims(step_list) > 1 OR cardinality(coalesce(step_list, '{}')) > 12 THEN
        PERFORM team_refuse('text_invalid');
    END IF;
    FOREACH line IN ARRAY coalesce(step_list, '{}') LOOP
        clean_steps := array_append(clean_steps, review_line(line, 1, 200, 'text_invalid'));
    END LOOP;
    IF task_list IS NULL OR jsonb_typeof(task_list) <> 'array' THEN
        PERFORM team_refuse('text_invalid');
    END IF;
    IF jsonb_array_length(task_list) > 12 THEN
        PERFORM team_refuse('text_invalid');
    END IF;
    FOR item IN
        SELECT e.value FROM jsonb_array_elements(task_list) WITH ORDINALITY e(value, n)
        ORDER BY e.n
    LOOP
        IF jsonb_typeof(item) <> 'object'
           OR jsonb_typeof(item->'text') IS DISTINCT FROM 'string' THEN
            PERFORM team_refuse('text_invalid');
        END IF;
        bodies := array_append(bodies, review_line(item->>'text', 1, 200, 'text_invalid'));
        SELECT * INTO assigned FROM team_stratbook_who(w, item->'who', kept, kept_names);
        roles := array_append(roles, assigned.as_role);
        users := array_append(users, assigned.as_user);
        names := array_append(names, assigned.as_name);
        thrown := NULL;
        IF item->'lineup_id' IS NOT NULL AND jsonb_typeof(item->'lineup_id') <> 'null' THEN
            IF jsonb_typeof(item->'lineup_id') <> 'string' OR (item->>'lineup_id')
                   !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
                PERFORM team_refuse('lineup_invalid');
            END IF;
            thrown := (item->>'lineup_id')::uuid;
            IF NOT EXISTS (SELECT 1 FROM team_lineup l
                           WHERE l.id = thrown AND l.workspace_id = w AND l.map = on_map) THEN
                PERFORM team_refuse('lineup_invalid');
            END IF;
        END IF;
        lineups := array_append(lineups, thrown);
    END LOOP;
    PERFORM team_stratbook_clip(w, clip, target);
    PERFORM team_stratbook_leaving_clip(w, old_clip, clip);
    IF target IS NULL THEN
        INSERT INTO team_exec (workspace_id, map, side, site, title, timing, steps, notes,
                               clip_id, video_url, author_id, author_name)
        VALUES (w, on_map, on_side, on_site, clean_title, clean_timing, clean_steps, clean_notes,
                clip, clean_url, me, signed)
        RETURNING id INTO saved;
    ELSE
        UPDATE team_exec x
        SET map = on_map, side = on_side, site = on_site, title = clean_title,
            timing = clean_timing, steps = clean_steps, notes = clean_notes, clip_id = clip,
            video_url = clean_url, updated_at = now(),
            author_name = CASE WHEN x.author_id = me THEN signed ELSE x.author_name END
        WHERE x.id = target AND x.workspace_id = w;
        DELETE FROM team_exec_task t WHERE t.exec_id = target;
    END IF;
    INSERT INTO team_exec_task (exec_id, workspace_id, seq, who_role, who_user, who_name, body,
                                lineup_id)
    SELECT saved, w, g.n, g.r, g.p, g.pn, g.b, g.l
    FROM unnest(roles, users, names, bodies, lineups) WITH ORDINALITY g(r, p, pn, b, l, n);
    IF old_clip IS NOT NULL AND old_clip IS DISTINCT FROM clip THEN
        DELETE FROM team_clip c WHERE c.id = old_clip AND c.workspace_id = w;
    END IF;
    RETURN saved;
END;
$$;

-- Deletes the team's exec `target` ('exec_not_found'), its tasks and the clip it carried.
CREATE FUNCTION delete_team_exec(w uuid, target uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    old_clip uuid;
BEGIN
    PERFORM review_caller(w, 'stratbook.edit');
    SELECT x.clip_id INTO old_clip
    FROM team_exec x WHERE x.id = target AND x.workspace_id = w;
    IF NOT FOUND THEN
        PERFORM team_refuse('exec_not_found');
    END IF;
    PERFORM team_stratbook_leaving_clip(w, old_clip, NULL);
    DELETE FROM team_exec x WHERE x.id = target AND x.workspace_id = w;
    IF old_clip IS NOT NULL THEN
        DELETE FROM team_clip c WHERE c.id = old_clip AND c.workspace_id = w;
    END IF;
END;
$$;

-- ===========================================================================================
-- What the API may run
-- ===========================================================================================
-- The three pure functions above the tables stay everyone's to run: two are in the tables' checks,
-- which run as whoever writes a row, and the list of maps is read by the API.

REVOKE ALL ON FUNCTION
    team_stratbook_place(text, text, text, boolean), team_stratbook_choice(text, text[]),
    team_stratbook_notes(text), team_stratbook_setpos(text), team_stratbook_url(text),
    team_stratbook_clip(uuid, uuid, uuid), team_stratbook_who(uuid, jsonb, uuid[], text[]),
    team_stratbook_leaving_clip(uuid, uuid, uuid),
    save_team_lineup(uuid, uuid, text, text, text, text, text, text, text, text, text, uuid, text),
    delete_team_lineup(uuid, uuid),
    save_team_strat(uuid, uuid, text, text, text, text, jsonb, text, text[], uuid, text),
    delete_team_strat(uuid, uuid),
    save_team_exec(uuid, uuid, text, text, text, text, text, jsonb, text[], text, uuid, text),
    delete_team_exec(uuid, uuid)
    FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
    save_team_lineup(uuid, uuid, text, text, text, text, text, text, text, text, text, uuid, text),
    delete_team_lineup(uuid, uuid),
    save_team_strat(uuid, uuid, text, text, text, text, jsonb, text, text[], uuid, text),
    delete_team_strat(uuid, uuid),
    save_team_exec(uuid, uuid, text, text, text, text, text, jsonb, text[], text, uuid, text),
    delete_team_exec(uuid, uuid)
    TO untraded_api;
