-- SPDX-FileCopyrightText: 2026 The Untraded Authors
-- SPDX-License-Identifier: AGPL-3.0-only
--
-- Checks the tenant isolation (ADR 0011), run in CI once the migrations are applied:
--   uv run untraded-db upgrade && psql -v ON_ERROR_STOP=1 -f docs/db/rls-check.sql
-- It runs in one transaction, rolled back at the end: it leaves the database as it found it.
--
-- Two users, each with a personal workspace; one match played by both, one by Alice only.
-- Bob must see the shared match and its other player (Alice, as a player of that match), but
-- not Alice's own match, nor its opponent.

-- The API role and its rights come from migration 0002.
BEGIN;

INSERT INTO app_user (id, steam_id, display_name) VALUES
    ('00000000-0000-0000-0000-00000000000a', 101, 'alice'),
    ('00000000-0000-0000-0000-00000000000b', 102, 'bob');
INSERT INTO player (steam_id, last_name) VALUES (101, 'alice'), (102, 'bob'), (999, 'opponent');
INSERT INTO workspace (id, kind, name, slug, created_by) VALUES
    ('00000000-0000-0000-0000-0000000000a1', 'personal', 'alice', 'alice', '00000000-0000-0000-0000-00000000000a'),
    ('00000000-0000-0000-0000-0000000000b1', 'personal', 'bob', 'bob', '00000000-0000-0000-0000-00000000000b');
INSERT INTO workspace_role (id, workspace_id, name, permissions) VALUES
    ('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000a1', 'owner', '{matches.read}'),
    ('00000000-0000-0000-0000-0000000000b2', '00000000-0000-0000-0000-0000000000b1', 'owner', '{matches.read}');
INSERT INTO membership (workspace_id, user_id, role_id) VALUES
    ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a2'),
    ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000b2');
INSERT INTO workspace_player (workspace_id, steam_id) VALUES
    ('00000000-0000-0000-0000-0000000000a1', 101),
    ('00000000-0000-0000-0000-0000000000b1', 102);
INSERT INTO match (id, mode, status) VALUES
    ('00000000-0000-0000-0000-000000000001', 'premier', 'ready'),   -- Alice and Bob
    ('00000000-0000-0000-0000-000000000002', 'premier', 'ready');   -- Alice and the opponent
INSERT INTO match_player (match_id, steam_id, team, name, rounds_on_team) VALUES
    ('00000000-0000-0000-0000-000000000001', 101, 'A', 'alice', 24),
    ('00000000-0000-0000-0000-000000000001', 102, 'B', 'bob', 24),
    ('00000000-0000-0000-0000-000000000002', 101, 'A', 'alice', 24),
    ('00000000-0000-0000-0000-000000000002', 999, 'B', 'opponent', 24);
INSERT INTO workspace_match (workspace_id, match_id, reason) VALUES
    ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-000000000001', 'own'),
    ('00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-000000000002', 'own'),
    ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-000000000001', 'own');

-- Metrics, read through the wide view (which must not bypass row-level security).
INSERT INTO metric_definition (metric_id, version, name, unit, kind, params, doc) VALUES
    ('base.kills', '1.0.0', 'Kills', 'count', 'value', '{}', '');
INSERT INTO metric_current (metric_id, version) VALUES ('base.kills', '1.0.0');
INSERT INTO metric_value (match_id, steam_id, scope, metric_id, version, params_hash, value) VALUES
    ('00000000-0000-0000-0000-000000000001', 101, 'match', 'base.kills', '1.0.0', 'default', 20),
    ('00000000-0000-0000-0000-000000000001', 102, 'match', 'base.kills', '1.0.0', 'default', 15),
    ('00000000-0000-0000-0000-000000000002', 101, 'match', 'base.kills', '1.0.0', 'default', 25),
    ('00000000-0000-0000-0000-000000000002', 999, 'match', 'base.kills', '1.0.0', 'default', 10);

-- Team metrics: one side of each match (migration 0020).
INSERT INTO metric_definition (metric_id, version, name, unit, kind, params, doc) VALUES
    ('team.buy', '1.0.0', 'Rounds by buy type', 'table', 'team', '{}', '');
INSERT INTO team_metric_value (match_id, team, metric_id, version, params_hash, key, sub_key,
                               cases, hits) VALUES
    ('00000000-0000-0000-0000-000000000001', 'A', 'team.buy', '1.0.0', 'default', 'full', 'full', 3, 2),
    ('00000000-0000-0000-0000-000000000002', 'A', 'team.buy', '1.0.0', 'default', 'full', 'full', 4, 1);

-- A play session of Alice's (both matches).
INSERT INTO play_session (id, steam_id, started_at, ended_at, matches, rounds, reference_from,
                          reference_to, reference_matches, reference_rounds, enough, params) VALUES
    ('00000000-0000-0000-0000-0000000000c1', 101, now() - interval '3 hours', now(), 2, 48,
     current_date - 30, current_date - 1, 0, 0, false, '{}');
INSERT INTO play_session_match (session_id, match_id) VALUES
    ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000001'),
    ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000002');
INSERT INTO play_session_metric (session_id, metric_id, version, basis, session) VALUES
    ('00000000-0000-0000-0000-0000000000c1', 'base.kills', '1.0.0', 'per_round', 0.94);

CREATE FUNCTION expect(label text, actual bigint, expected bigint) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
    IF actual IS DISTINCT FROM expected THEN
        RAISE EXCEPTION 'RLS check failed: % = %, expected %', label, actual, expected;
    END IF;
END;
$$;
GRANT EXECUTE ON FUNCTION expect(text, bigint, bigint) TO untraded_api;

-- True when the statement is refused for lack of privilege.
CREATE FUNCTION denied(statement text) RETURNS bigint
LANGUAGE plpgsql AS $$
BEGIN
    EXECUTE statement;
    RETURN 0;
EXCEPTION WHEN insufficient_privilege THEN
    RETURN 1;
END;
$$;
GRANT EXECUTE ON FUNCTION denied(text) TO untraded_api;

-- The code a team function refuses the statement with (SQLSTATE UT001), `ok` when it runs.
CREATE FUNCTION refusal(statement text) RETURNS text
LANGUAGE plpgsql AS $$
BEGIN
    EXECUTE statement;
    RETURN 'ok';
EXCEPTION WHEN SQLSTATE 'UT001' THEN
    RETURN SQLERRM;
END;
$$;
GRANT EXECUTE ON FUNCTION refusal(text) TO untraded_api;

-- True when the statement breaks a check constraint.
CREATE FUNCTION unchecked(statement text) RETURNS bigint
LANGUAGE plpgsql AS $$
BEGIN
    EXECUTE statement;
    RETURN 0;
EXCEPTION WHEN check_violation THEN
    RETURN 1;
END;
$$;

-- Every SECURITY DEFINER function searches the caller's temporary tables last (0016).
SELECT expect('definer functions without pg_temp last', (
    SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prosecdef
      AND NOT coalesce('search_path=pg_catalog, public, pg_temp' = ANY (p.proconfig), false)), 0);

SET LOCAL ROLE untraded_api;

-- Sign-in: only invited Steam accounts (with a user) get a session.
SELECT expect('session for an unknown account',
    (SELECT count(*) FROM (SELECT open_auth_session(555, sha256('t0'), '1 day') AS u) s
     WHERE u IS NOT NULL), 0);
SELECT expect('session for Bob',
    (SELECT count(*) FROM (SELECT open_auth_session(102, sha256('t1'), '1 day') AS u) s
     WHERE u = '00000000-0000-0000-0000-00000000000b'), 1);
SELECT expect('Bob from his token',
    (SELECT count(*) FROM (SELECT auth_session_user(sha256('t1')) AS u) s
     WHERE u = '00000000-0000-0000-0000-00000000000b'), 1);
SELECT expect('unknown token',
    (SELECT count(*) FROM (SELECT auth_session_user(sha256('nope')) AS u) s
     WHERE u IS NOT NULL), 0);
SELECT close_auth_session(sha256('t1'));
SELECT expect('closed session',
    (SELECT count(*) FROM (SELECT auth_session_user(sha256('t1')) AS u) s
     WHERE u IS NOT NULL), 0);
SELECT expect('auth_session is not readable', denied('SELECT 1 FROM auth_session'), 1);
SELECT expect('ingest_source is not readable', denied('SELECT 1 FROM ingest_source'), 1);
SELECT expect('no writes', denied('UPDATE match SET status = ''failed'''), 1);

-- Nobody signed in: nothing.
SELECT expect('matches without a user', (SELECT count(*) FROM match), 0);
SELECT expect('team metric rows without a user', (SELECT count(*) FROM team_metric_value), 0);
SELECT expect('players without a user', (SELECT count(*) FROM player), 0);

SET LOCAL app.user_id = '00000000-0000-0000-0000-00000000000b';  -- Bob
SELECT expect('matches seen by Bob', (SELECT count(*) FROM match), 1);
SELECT expect('match players seen by Bob', (SELECT count(*) FROM match_player), 2);
SELECT expect('players seen by Bob', (SELECT count(*) FROM player), 2);           -- not 999
SELECT expect('opponent seen by Bob', (SELECT count(*) FROM player WHERE steam_id = 999), 0);
SELECT expect('workspaces seen by Bob', (SELECT count(*) FROM workspace), 1);
SELECT expect('users seen by Bob', (SELECT count(*) FROM app_user), 1);
SELECT expect('metric rows seen by Bob', (SELECT count(*) FROM metric_wide_current), 2);
SELECT expect('team metric rows seen by Bob', (SELECT count(*) FROM team_metric_value), 1);
SELECT expect('team metrics are read-only',
    denied('DELETE FROM team_metric_value'), 1);
SELECT expect('metric rows of 999 seen by Bob',
    (SELECT count(*) FROM metric_wide_current WHERE steam_id = 999), 0);
SELECT expect('sessions seen by Bob', (SELECT count(*) FROM play_session), 0);
SELECT expect('session matches seen by Bob', (SELECT count(*) FROM play_session_match), 0);
SELECT expect('session metrics seen by Bob', (SELECT count(*) FROM play_session_metric), 0);

SET LOCAL app.user_id = '00000000-0000-0000-0000-00000000000a';  -- Alice
SELECT expect('matches seen by Alice', (SELECT count(*) FROM match), 2);
SELECT expect('players seen by Alice', (SELECT count(*) FROM player), 3);
SELECT expect('metric rows seen by Alice', (SELECT count(*) FROM metric_wide_current), 4);
SELECT expect('sessions seen by Alice', (SELECT count(*) FROM play_session), 1);
SELECT expect('session matches seen by Alice', (SELECT count(*) FROM play_session_match), 2);
SELECT expect('session metrics seen by Alice', (SELECT count(*) FROM play_session_metric), 1);

-- Teams (migration 0016): Bob is a viewer in a team Alice owns, which follows her. He reads
-- none of her coaching rows (sessions, aggregates) and cannot raise his role.
RESET ROLE;
INSERT INTO workspace (id, kind, name, slug) VALUES
    ('00000000-0000-0000-0000-0000000000f1', 'team', 'team', 'team-ab');
INSERT INTO workspace_role (id, workspace_id, name, permissions) VALUES
    ('00000000-0000-0000-0000-0000000000f2', '00000000-0000-0000-0000-0000000000f1', 'owner', '{*}'),
    ('00000000-0000-0000-0000-0000000000f3', '00000000-0000-0000-0000-0000000000f1', 'viewer', '{matches.read}');
INSERT INTO membership (workspace_id, user_id, role_id) VALUES
    ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000f2'),
    ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000f3');
SELECT record_team_agreement('00000000-0000-0000-0000-0000000000f1', id, '1', 'test')
FROM app_user WHERE steam_id IN (101, 102);
INSERT INTO workspace_player (workspace_id, steam_id) VALUES
    ('00000000-0000-0000-0000-0000000000f1', 101);
INSERT INTO metric_aggregate (steam_id, selection_hash, selection, metric_id, version, params_hash,
                              value, matches, rounds) VALUES
    (101, 'h', '{}', 'base.kills', '1.0.0', 'default', 22, 2, 48);
SET LOCAL ROLE untraded_api;

SET LOCAL app.user_id = '00000000-0000-0000-0000-00000000000b';  -- Bob
SELECT expect('sessions of a followed player seen by Bob', (SELECT count(*) FROM play_session), 0);
SELECT expect('aggregates of a followed player seen by Bob',
    (SELECT count(*) FROM metric_aggregate), 0);
SELECT expect('Bob manages members',
    has_permission('00000000-0000-0000-0000-0000000000f1', 'members.manage')::int, 0);
SELECT expect('Bob reads matches',
    has_permission('00000000-0000-0000-0000-0000000000f1', 'matches.read')::int, 1);
SELECT expect('Bob raises his role', denied(
    $q$UPDATE membership SET role_id = '00000000-0000-0000-0000-0000000000f2'$q$), 1);
SELECT expect('Bob writes a sharing choice', denied(
    'UPDATE workspace_player SET share_solo = true'), 1);
SELECT expect('Bob creates a team', denied($q$SELECT create_team('x', 'xyz', 102)$q$), 1);
SELECT expect('Bob deletes a team as an admin', denied(
    $q$SELECT admin_delete_team('00000000-0000-0000-0000-0000000000f1')$q$), 1);
SELECT expect('Bob calls the team deletion itself', denied(
    $q$SELECT drop_team('00000000-0000-0000-0000-0000000000f1')$q$), 1);

SET LOCAL app.user_id = '00000000-0000-0000-0000-00000000000a';  -- Alice
SELECT expect('Alice manages members',
    has_permission('00000000-0000-0000-0000-0000000000f1', 'members.manage')::int, 1);
SELECT expect('aggregates seen by Alice', (SELECT count(*) FROM metric_aggregate), 1);
-- Review (migration 0019): Carol's team sees the shared match too. Each team reads its own review
-- of it only, and a team's review of a match the team does not see stays hidden, even from a
-- member who sees that match through their own space (Alice, match 2).
RESET ROLE;
INSERT INTO app_user (id, steam_id, display_name) VALUES
    ('00000000-0000-0000-0000-00000000000c', 103, 'carol');
INSERT INTO workspace (id, kind, name, slug) VALUES
    ('00000000-0000-0000-0000-0000000000e1', 'team', 'team c', 'team-c');
INSERT INTO workspace_role (id, workspace_id, name, permissions) VALUES
    ('00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000e1', 'owner', '{*}');
INSERT INTO membership (workspace_id, user_id, role_id) VALUES
    ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-00000000000c', '00000000-0000-0000-0000-0000000000e2');
SELECT record_team_agreement('00000000-0000-0000-0000-0000000000e1',
    '00000000-0000-0000-0000-00000000000c', '1', 'test');
INSERT INTO workspace_match (workspace_id, match_id, reason) VALUES
    ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-000000000001', 'roster'),
    ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-000000000001', 'roster');
INSERT INTO review_comment (workspace_id, match_id, round, body, author_id, author_name) VALUES
    ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-000000000001', 1, 'ab',
     '00000000-0000-0000-0000-00000000000a', 'alice'),
    ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-000000000001', 1, 'c',
     '00000000-0000-0000-0000-00000000000c', 'carol'),
    ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-000000000002', 1, 'hidden',
     '00000000-0000-0000-0000-00000000000a', 'alice');
INSERT INTO review_tag (workspace_id, match_id, round, label) VALUES
    ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-000000000001', 1, 'ab'),
    ('00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-000000000001', 1, 'c');
INSERT INTO review_playlist (id, workspace_id, name) VALUES
    ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000f1', 'ab'),
    ('00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000e1', 'c');
INSERT INTO review_playlist_round (playlist_id, workspace_id, match_id, round, seq) VALUES
    ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000f1',
     '00000000-0000-0000-0000-000000000001', 1, 0),
    ('00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000f1',
     '00000000-0000-0000-0000-000000000002', 1, 1),
    ('00000000-0000-0000-0000-0000000000d2', '00000000-0000-0000-0000-0000000000e1',
     '00000000-0000-0000-0000-000000000001', 1, 0);
SET LOCAL ROLE untraded_api;

SET LOCAL app.user_id = '00000000-0000-0000-0000-00000000000b';  -- Bob
SELECT expect('review comments seen by Bob',
    (SELECT count(*) FROM review_comment WHERE body = 'ab'), 1);
SELECT expect('other review comments seen by Bob',
    (SELECT count(*) FROM review_comment WHERE body <> 'ab'), 0);
SELECT expect('review tags seen by Bob', (SELECT count(*) FROM review_tag WHERE label = 'ab'), 1);
SELECT expect('all review tags seen by Bob', (SELECT count(*) FROM review_tag), 1);
SELECT expect('playlists seen by Bob', (SELECT count(*) FROM review_playlist), 1);
SELECT expect('playlist rounds seen by Bob', (SELECT count(*) FROM review_playlist_round), 1);
SELECT expect('Bob writes a comment', denied(
    $q$INSERT INTO review_comment (workspace_id, match_id, round, body)
       VALUES ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-000000000001', 1, 'x')$q$), 1);
SELECT expect('Bob deletes a comment', denied('DELETE FROM review_comment'), 1);

SET LOCAL app.user_id = '00000000-0000-0000-0000-00000000000a';  -- Alice
SELECT expect('review comments seen by Alice', (SELECT count(*) FROM review_comment), 1);
SELECT expect('playlist rounds seen by Alice', (SELECT count(*) FROM review_playlist_round), 1);

SET LOCAL app.user_id = '00000000-0000-0000-0000-00000000000c';  -- Carol
SELECT expect('review comments seen by Carol',
    (SELECT count(*) FROM review_comment WHERE body = 'c'), 1);
SELECT expect('all review comments seen by Carol', (SELECT count(*) FROM review_comment), 1);
SELECT expect('review tags seen by Carol', (SELECT count(*) FROM review_tag), 1);
SELECT expect('playlists seen by Carol', (SELECT count(*) FROM review_playlist), 1);
SELECT expect('playlist rounds seen by Carol', (SELECT count(*) FROM review_playlist_round), 1);
SELECT expect('matches seen by Carol', (SELECT count(*) FROM match), 1);
SELECT expect('match players seen by Carol', (SELECT count(*) FROM match_player), 2);
-- Only her team's row of it (migration 0025): not the other workspaces' (who else sees it, their side).
SELECT expect('match access rows seen by Carol', (SELECT count(*) FROM workspace_match), 1);
SELECT expect('players of her team''s match seen by Carol',
    (SELECT count(*) FROM player WHERE steam_id IN (101, 102)), 2);

-- Reading a match takes `matches.read` (migration 0021): Carol sees the shared match through her
-- team only, and a role of the team without it reads none of it.
RESET ROLE;
INSERT INTO workspace_role (id, workspace_id, name, permissions) VALUES
    ('00000000-0000-0000-0000-0000000000e3', '00000000-0000-0000-0000-0000000000e1', 'scheduler', '{roster.edit}');
UPDATE membership SET role_id = '00000000-0000-0000-0000-0000000000e3'
WHERE workspace_id = '00000000-0000-0000-0000-0000000000e1';
SET LOCAL ROLE untraded_api;
SELECT expect('matches seen by Carol without matches.read', (SELECT count(*) FROM match), 0);
SELECT expect('match players seen by Carol without matches.read',
    (SELECT count(*) FROM match_player), 0);
SELECT expect('match access rows seen by Carol without matches.read',
    (SELECT count(*) FROM workspace_match), 0);
SELECT expect('players seen by Carol without matches.read',
    (SELECT count(*) FROM player WHERE steam_id IN (101, 102)), 0);

-- Clips (migration 0022): a team's members who read its matches (`matches.read`) read its clips;
-- nobody writes them directly, nor reads the day's count. Carol's role above lacks it.
RESET ROLE;
INSERT INTO team_clip (id, workspace_id, container, size_bytes) VALUES
    ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000f1', 'mp4', 1),
    ('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000000e1', 'webm', 1);
INSERT INTO team_clip_sent (workspace_id) VALUES ('00000000-0000-0000-0000-0000000000f1');
SET LOCAL ROLE untraded_api;
SELECT expect('clips seen by Carol without matches.read', (SELECT count(*) FROM team_clip), 0);
SET LOCAL app.user_id = '00000000-0000-0000-0000-00000000000b';  -- Bob
SELECT expect('clips seen by Bob', (SELECT count(*) FROM team_clip), 1);
SELECT expect('Bob reads his team''s clip',
    (SELECT count(*) FROM team_clip WHERE id = '00000000-0000-0000-0000-0000000000c1'), 1);
SELECT expect('Bob writes a clip', denied(
    $q$INSERT INTO team_clip (id, workspace_id, container, size_bytes)
       VALUES (gen_random_uuid(), '00000000-0000-0000-0000-0000000000f1', 'mp4', 1)$q$), 1);
SELECT expect('Bob deletes a clip', denied('DELETE FROM team_clip'), 1);
SELECT expect('Bob reads the day''s count', denied('SELECT count(*) FROM team_clip_sent'), 1);
SET LOCAL app.user_id = '00000000-0000-0000-0000-0000000000ff';  -- nobody
SELECT expect('clips seen by nobody', (SELECT count(*) FROM team_clip), 0);

-- The extension's token and the FACEIT ids (migration 0026): functions only, each player their own.
SET LOCAL app.user_id = '00000000-0000-0000-0000-00000000000b';  -- Bob
SELECT expect('a token without consent',
    (SELECT count(*) FROM (SELECT set_my_extension_token(sha256('x0')) AS r) s WHERE r = 'consent'), 1);
SELECT expect('a link without consent', (SELECT count(*) FROM (SELECT begin_my_faceit_link(
    '00000000-0000-0000-0000-0000000000b9', '1-00000000-0000-0000-0000-000000000001', 1::smallint,
    '1 minute', 0, 0) AS r) s WHERE r = 'consent'), 1);
INSERT INTO consent (user_id, text_version, analysis, research_corpus, recorded_by) VALUES
    ('00000000-0000-0000-0000-00000000000b', '2', true, false, 'site');
SELECT expect('Bob''s token', (SELECT count(*) FROM (SELECT set_my_extension_token(sha256('x1')) AS r) s
    WHERE r IS NULL), 1);
SELECT expect('Bob from his token', (SELECT count(*) FROM (SELECT extension_token_user(sha256('x1')) AS u) s
    WHERE u = '00000000-0000-0000-0000-00000000000b'), 1);
-- The mark of the link (migration 0040): 16 hex characters, and not the hash's.
SELECT expect('the mark of Bob''s link', (SELECT count(*) FROM my_extension_token()
    WHERE mark ~ '^[0-9a-f]{16}$' AND position(mark IN encode(sha256('x1'), 'hex')) = 0), 1);
SELECT expect('a token opens no session', (SELECT count(*) FROM (SELECT auth_session_user(sha256('x1')) AS u) s
    WHERE u IS NOT NULL), 0);
SELECT expect('Bob''s link', (SELECT count(*) FROM (SELECT begin_my_faceit_link(
    '00000000-0000-0000-0000-0000000000b9', '1-00000000-0000-0000-0000-000000000001', 1::smallint,
    '1 minute', 0, 0) AS r) s WHERE r IS NULL), 1);
SELECT expect('Bob''s FACEIT matches', (SELECT count(*) FROM my_faceit_imports()), 1);
SELECT expect('extension_token is not readable', denied('SELECT 1 FROM extension_token'), 1);
SELECT expect('upload_faceit is not readable', denied('SELECT 1 FROM upload_faceit'), 1);
SET LOCAL app.user_id = '00000000-0000-0000-0000-00000000000a';  -- Alice
SELECT expect('Alice''s token', (SELECT count(*) FROM my_extension_token()), 0);
SELECT expect('Alice''s FACEIT matches', (SELECT count(*) FROM my_faceit_imports()), 0);
SELECT expect('Bob''s link seen by Alice',
    (SELECT count(*) FROM my_faceit_link('00000000-0000-0000-0000-0000000000b9')), 0);
SELECT fail_my_faceit_link('00000000-0000-0000-0000-0000000000b9', 'expired');
SELECT expect('Alice finishes Bob''s link',
    finish_my_faceit_link('00000000-0000-0000-0000-0000000000b9', 'x', now())::int, 0);
SET LOCAL app.user_id = '00000000-0000-0000-0000-00000000000b';  -- Bob
SELECT expect('Bob''s link still under way', (SELECT count(*)
    FROM my_faceit_link('00000000-0000-0000-0000-0000000000b9') WHERE fetching), 1);

-- A team's own roles (migration 0028): Bob, a viewer of Alice's team, shapes none, by a function
-- or directly; Alice, its owner, gives no `*`, no writing without reading, and keeps her role.
SELECT expect('Bob creates a role', (refusal(
    $q$SELECT create_team_role('00000000-0000-0000-0000-0000000000f1', 'spy', ARRAY['matches.read'])$q$)
    = 'forbidden')::int, 1);
SELECT expect('Bob changes his own role', (refusal(
    $q$SELECT update_team_role('00000000-0000-0000-0000-0000000000f1',
        '00000000-0000-0000-0000-0000000000f3', NULL, ARRAY['matches.read', 'roles.manage'])$q$)
    = 'forbidden')::int, 1);
SELECT expect('Bob deletes the owner''s role', (refusal(
    $q$SELECT delete_team_role('00000000-0000-0000-0000-0000000000f1',
        '00000000-0000-0000-0000-0000000000f2')$q$) = 'forbidden')::int, 1);
SELECT expect('Bob shapes a role of a team he is not in', (refusal(
    $q$SELECT create_team_role('00000000-0000-0000-0000-0000000000e1', 'spy', ARRAY['matches.read'])$q$)
    = 'team_not_found')::int, 1);
SELECT expect('Bob writes a role', denied(
    $q$INSERT INTO workspace_role (workspace_id, name, permissions)
       VALUES ('00000000-0000-0000-0000-0000000000f1', 'spy', '{*}')$q$), 1);
SELECT expect('Bob raises his role''s permissions', denied(
    $q$UPDATE workspace_role SET permissions = '{*}'$q$), 1);
SELECT expect('Bob deletes a role', denied('DELETE FROM workspace_role'), 1);
SELECT expect('Bob calls a role helper', denied(
    $q$SELECT team_role_permissions(ARRAY['matches.read'])$q$), 1);
SELECT expect('Bob calls the reach helper', denied(
    $q$SELECT team_role_within_reach('00000000-0000-0000-0000-0000000000f1',
        '00000000-0000-0000-0000-0000000000f3', '00000000-0000-0000-0000-00000000000b')$q$), 1);

SET LOCAL app.user_id = '00000000-0000-0000-0000-00000000000a';  -- Alice
SELECT expect('Alice renames the owner''s role', (refusal(
    $q$SELECT update_team_role('00000000-0000-0000-0000-0000000000f1',
        '00000000-0000-0000-0000-0000000000f2', 'boss', NULL)$q$) = 'role_too_high')::int, 1);
SELECT expect('Alice makes a second owner role', (refusal(
    $q$SELECT create_team_role('00000000-0000-0000-0000-0000000000f1', 'boss', ARRAY['*'])$q$)
    = 'unknown_permission')::int, 1);
SELECT expect('Alice gives the deletion of the team', (refusal(
    $q$SELECT create_team_role('00000000-0000-0000-0000-0000000000f1', 'boss', ARRAY['team.delete'])$q$)
    = 'unknown_permission')::int, 1);
SELECT expect('Alice gives writing without reading', (refusal(
    $q$SELECT create_team_role('00000000-0000-0000-0000-0000000000f1', 'writer', ARRAY['stratbook.edit'])$q$)
    = 'needs_matches_read')::int, 1);
SELECT expect('Alice creates a role', (refusal(
    $q$SELECT create_team_role('00000000-0000-0000-0000-0000000000f1', 'analyst',
        ARRAY['review.manage', 'matches.read'])$q$) = 'ok')::int, 1);
SELECT expect('roles of Alice''s team', (SELECT count(*) FROM workspace_role
    WHERE workspace_id = '00000000-0000-0000-0000-0000000000f1'), 3);
SELECT expect('Alice deletes a role a member holds', (refusal(
    $q$SELECT delete_team_role('00000000-0000-0000-0000-0000000000f1',
        '00000000-0000-0000-0000-0000000000f3')$q$) = 'role_in_use')::int, 1);

-- A team's stratbook (migration 0029): read with `matches.read`, by the team's members only;
-- written by `stratbook.edit` through the functions, never directly. Alice owns team f1, where
-- Bob is a viewer; Carol is alone in team e1, under a role that does not read its matches.
RESET ROLE;
INSERT INTO roster (id, workspace_id, name) VALUES
    ('00000000-0000-0000-0000-0000000000f4', '00000000-0000-0000-0000-0000000000f1', 'main');
INSERT INTO roster_member (roster_id, steam_id) VALUES ('00000000-0000-0000-0000-0000000000f4', 101);
INSERT INTO team_lineup (id, workspace_id, map, side, site, grenade, throw, title) VALUES
    ('00000000-0000-0000-0000-0000000001f1', '00000000-0000-0000-0000-0000000000f1', 'de_mirage', 'T', 'A', 'smoke', 'stand', 'ab'),
    ('00000000-0000-0000-0000-0000000001e1', '00000000-0000-0000-0000-0000000000e1', 'de_mirage', 'T', 'A', 'smoke', 'stand', 'c');
INSERT INTO team_strat (id, workspace_id, map, side, kind, title) VALUES
    ('00000000-0000-0000-0000-0000000002f1', '00000000-0000-0000-0000-0000000000f1', 'de_mirage', 'T', 'eco', 'ab'),
    ('00000000-0000-0000-0000-0000000002e1', '00000000-0000-0000-0000-0000000000e1', 'de_mirage', 'T', 'eco', 'c');
INSERT INTO team_strat_step (strat_id, workspace_id, seq, body) VALUES
    ('00000000-0000-0000-0000-0000000002f1', '00000000-0000-0000-0000-0000000000f1', 1, 'ab'),
    ('00000000-0000-0000-0000-0000000002e1', '00000000-0000-0000-0000-0000000000e1', 1, 'c');
INSERT INTO team_exec (id, workspace_id, map, side, site, title) VALUES
    ('00000000-0000-0000-0000-0000000003f1', '00000000-0000-0000-0000-0000000000f1', 'de_mirage', 'T', 'A', 'ab'),
    ('00000000-0000-0000-0000-0000000003e1', '00000000-0000-0000-0000-0000000000e1', 'de_mirage', 'T', 'A', 'c');
INSERT INTO team_exec_task (exec_id, workspace_id, seq, body, lineup_id) VALUES
    ('00000000-0000-0000-0000-0000000003f1', '00000000-0000-0000-0000-0000000000f1', 1, 'ab',
     '00000000-0000-0000-0000-0000000001f1'),
    ('00000000-0000-0000-0000-0000000003e1', '00000000-0000-0000-0000-0000000000e1', 1, 'c',
     '00000000-0000-0000-0000-0000000001e1');
SET LOCAL ROLE untraded_api;

SET LOCAL app.user_id = '00000000-0000-0000-0000-00000000000b';  -- Bob
SELECT expect('lineups seen by Bob', (SELECT count(*) FROM team_lineup WHERE title = 'ab'), 1);
SELECT expect('all lineups seen by Bob', (SELECT count(*) FROM team_lineup), 1);
SELECT expect('strats seen by Bob', (SELECT count(*) FROM team_strat), 1);
SELECT expect('strat steps seen by Bob', (SELECT count(*) FROM team_strat_step), 1);
SELECT expect('execs seen by Bob', (SELECT count(*) FROM team_exec), 1);
SELECT expect('exec tasks seen by Bob', (SELECT count(*) FROM team_exec_task WHERE body = 'ab'), 1);
SELECT expect('all exec tasks seen by Bob', (SELECT count(*) FROM team_exec_task), 1);
SELECT expect('Bob writes a lineup', (refusal(
    $q$SELECT save_team_lineup('00000000-0000-0000-0000-0000000000f1', NULL, 'de_mirage', 'T',
        'A', 'smoke', 'stand', 'x', '', '', NULL, NULL, NULL)$q$) = 'forbidden')::int, 1);
SELECT expect('Bob replaces a strat', (refusal(
    $q$SELECT save_team_strat('00000000-0000-0000-0000-0000000000f1',
        '00000000-0000-0000-0000-0000000002f1', 'de_mirage', 'T', 'eco', 'x', '[]', '', '{}',
        NULL, NULL)$q$) = 'forbidden')::int, 1);
SELECT expect('Bob deletes an exec', (refusal(
    $q$SELECT delete_team_exec('00000000-0000-0000-0000-0000000000f1',
        '00000000-0000-0000-0000-0000000003f1')$q$) = 'forbidden')::int, 1);
SELECT expect('Bob writes in a team he is not in', (refusal(
    $q$SELECT save_team_lineup('00000000-0000-0000-0000-0000000000e1', NULL, 'de_mirage', 'T',
        'A', 'smoke', 'stand', 'x', '', '', NULL, NULL, NULL)$q$) = 'team_not_found')::int, 1);
SELECT expect('Bob inserts a lineup', denied(
    $q$INSERT INTO team_lineup (workspace_id, map, side, site, grenade, throw, title) VALUES
       ('00000000-0000-0000-0000-0000000000f1', 'de_mirage', 'T', 'A', 'smoke', 'stand', 'x')$q$), 1);
SELECT expect('Bob rewrites a step', denied($q$UPDATE team_strat_step SET body = 'x'$q$), 1);
SELECT expect('Bob deletes the tasks', denied('DELETE FROM team_exec_task'), 1);
SELECT expect('Bob calls the clip helper', denied(
    $q$SELECT team_stratbook_clip('00000000-0000-0000-0000-0000000000f1', NULL, NULL)$q$), 1);
SELECT expect('Bob calls the who helper', denied(
    $q$SELECT team_stratbook_who('00000000-0000-0000-0000-0000000000f1', NULL, '{}', '{}')$q$), 1);

SET LOCAL app.user_id = '00000000-0000-0000-0000-00000000000c';  -- Carol, without matches.read
SELECT expect('lineups seen by Carol without matches.read', (SELECT count(*) FROM team_lineup), 0);
SELECT expect('strat steps seen by Carol without matches.read',
    (SELECT count(*) FROM team_strat_step), 0);
SELECT expect('exec tasks seen by Carol without matches.read',
    (SELECT count(*) FROM team_exec_task), 0);
SELECT expect('Carol writes without stratbook.edit', (refusal(
    $q$SELECT save_team_lineup('00000000-0000-0000-0000-0000000000e1', NULL, 'de_mirage', 'T',
        'A', 'smoke', 'stand', 'x', '', '', NULL, NULL, NULL)$q$) = 'forbidden')::int, 1);
SET LOCAL app.user_id = '00000000-0000-0000-0000-0000000000ff';  -- nobody
SELECT expect('lineups seen by nobody', (SELECT count(*) FROM team_lineup), 0);
SELECT expect('strats seen by nobody', (SELECT count(*) FROM team_strat), 0);
SELECT expect('execs seen by nobody', (SELECT count(*) FROM team_exec), 0);

SET LOCAL app.user_id = '00000000-0000-0000-0000-00000000000a';  -- Alice, the owner of f1
SELECT expect('lineups seen by Alice', (SELECT count(*) FROM team_lineup), 1);
SELECT expect('Alice takes another team''s clip', (refusal(
    $q$SELECT save_team_lineup('00000000-0000-0000-0000-0000000000f1', NULL, 'de_mirage', 'T',
        'A', 'smoke', 'stand', 'x', '', '', NULL, '00000000-0000-0000-0000-0000000000c2', NULL)$q$)
    = 'clip_not_found')::int, 1);
SELECT expect('Alice replaces another team''s lineup', (refusal(
    $q$SELECT save_team_lineup('00000000-0000-0000-0000-0000000000f1',
        '00000000-0000-0000-0000-0000000001e1', 'de_mirage', 'T', 'A', 'smoke', 'stand', 'x', '',
        '', NULL, NULL, NULL)$q$) = 'lineup_not_found')::int, 1);
SELECT expect('Alice links another team''s lineup', (refusal(
    $q$SELECT save_team_exec('00000000-0000-0000-0000-0000000000f1', NULL, 'de_mirage', 'T', 'A',
        'x', '', '[{"text": "x", "lineup_id": "00000000-0000-0000-0000-0000000001e1"}]', '{}', '',
        NULL, NULL)$q$) = 'lineup_invalid')::int, 1);
SELECT expect('Alice gives a step to someone off the roster', (refusal(
    $q$SELECT save_team_strat('00000000-0000-0000-0000-0000000000f1', NULL, 'de_mirage', 'T',
        'eco', 'x', '[{"text": "x", "who": {"kind": "player",
        "user_id": "00000000-0000-0000-0000-00000000000b"}}]', '', '{}', NULL, NULL)$q$)
    = 'who_invalid')::int, 1);
SELECT expect('Alice pastes a console command', (refusal(
    $q$SELECT save_team_lineup('00000000-0000-0000-0000-0000000000f1', NULL, 'de_mirage', 'T',
        'A', 'smoke', 'stand', 'x', '', '', 'setpos 1 2 3; setang 4 5; quit', NULL, NULL)$q$)
    = 'setpos_invalid')::int, 1);
SELECT expect('Alice links a script', (refusal(
    $q$SELECT save_team_lineup('00000000-0000-0000-0000-0000000000f1', NULL, 'de_mirage', 'T',
        'A', 'smoke', 'stand', 'x', '', '', NULL, NULL, 'javascript:alert(1)')$q$)
    = 'url_invalid')::int, 1);
SELECT expect('Alice writes a strat for herself and a role', (refusal(
    $q$SELECT save_team_strat('00000000-0000-0000-0000-0000000000f1', NULL, 'de_mirage', 'T',
        'eco', 'x', '[{"text": "x", "who": {"kind": "player",
        "user_id": "00000000-0000-0000-0000-00000000000a"}},
        {"text": "y", "who": {"kind": "role", "role": "awp"}}, {"text": "z"}]', 'notes',
        '{one,two}', '00000000-0000-0000-0000-0000000000c1',
        'https://example.com/watch?v=1')$q$) = 'ok')::int, 1);
SELECT expect('the steps of Alice''s strat', (SELECT count(*) FROM team_strat_step
    WHERE (who_name = 'alice' AND seq = 1) OR (who_role = 'awp' AND seq = 2)
       OR (who_role IS NULL AND who_user IS NULL AND seq = 3 AND body = 'z')), 3);
SELECT expect('Alice gives the same clip to a lineup', (refusal(
    $q$SELECT save_team_lineup('00000000-0000-0000-0000-0000000000f1', NULL, 'de_mirage', 'T',
        'A', 'smoke', 'stand', 'x', '', '', ' setpos 1 2.5 -3;setang 4 5 ',
        '00000000-0000-0000-0000-0000000000c1', NULL)$q$) = 'clip_in_use')::int, 1);
SELECT expect('Alice writes a lineup', (refusal(
    $q$SELECT save_team_lineup('00000000-0000-0000-0000-0000000000f1', NULL, 'de_mirage', 'T',
        'A', 'smoke', 'stand', 'clean', '', '', ' setpos 1 2.5 -3;setang 4 5 ', NULL, NULL)$q$)
    = 'ok')::int, 1);
SELECT expect('the command as stored', (SELECT count(*) FROM team_lineup
    WHERE title = 'clean' AND setpos = 'setpos 1 2.5 -3; setang 4 5'), 1);
-- Deleting the strat deletes the clip it carried.
SELECT expect('Alice deletes her strat', (refusal(format(
    $q$SELECT delete_team_strat('00000000-0000-0000-0000-0000000000f1', %L)$q$,
    (SELECT id FROM team_strat WHERE title = 'x'))) = 'ok')::int, 1);
SELECT expect('the clip the strat carried', (SELECT count(*) FROM team_clip
    WHERE id = '00000000-0000-0000-0000-0000000000c1'), 0);

-- A team's Discord link (migration 0030): the API role reads no table of it, the state without
-- the address through `team_discord_state` (with `matches.read`), and the sealed address only
-- with `discord.manage`. Alice owns team f1, where Bob is a viewer.
RESET ROLE;
INSERT INTO team_discord (workspace_id, webhook_sealed, webhook_id, mode, locale) VALUES
    ('00000000-0000-0000-0000-0000000000f1', decode(repeat('00', 40), 'hex'),
     '123456789012345678', 'match', 'en');
SET LOCAL ROLE untraded_api;

SET LOCAL app.user_id = '00000000-0000-0000-0000-00000000000b';  -- Bob
SELECT expect('Bob reads the link''s table', denied('SELECT count(*) FROM team_discord'), 1);
SELECT expect('Bob reads the messages', denied('SELECT count(*) FROM team_discord_message'), 1);
SELECT expect('Bob reads the removals', denied('SELECT count(*) FROM team_discord_removal'), 1);
SELECT expect('Bob reads the calls', denied('SELECT count(*) FROM team_discord_call'), 1);
SELECT expect('the link''s state seen by Bob', (SELECT count(*)
    FROM team_discord_state('00000000-0000-0000-0000-0000000000f1')), 1);
SELECT expect('Bob asks for the sealed address', (refusal(
    $q$SELECT * FROM team_discord_secret('00000000-0000-0000-0000-0000000000f1')$q$)
    = 'forbidden')::int, 1);
SELECT expect('Bob changes the link', (refusal(
    $q$SELECT link_team_discord('00000000-0000-0000-0000-0000000000f1', NULL, NULL, 'evening',
        'fr')$q$) = 'forbidden')::int, 1);
SELECT expect('Bob removes the link', (refusal(
    $q$SELECT unlink_team_discord('00000000-0000-0000-0000-0000000000f1')$q$)
    = 'forbidden')::int, 1);
SELECT expect('Bob counts a call', (refusal(
    $q$SELECT count_team_discord_call('00000000-0000-0000-0000-0000000000f1', 10)$q$)
    = 'forbidden')::int, 1);
SELECT expect('Bob calls the detach helper', denied(
    $q$SELECT team_discord_detach('00000000-0000-0000-0000-0000000000f1')$q$), 1);
SELECT expect('Bob calls the caller helper', denied(
    $q$SELECT team_discord_caller('00000000-0000-0000-0000-0000000000f1')$q$), 1);

SET LOCAL app.user_id = '00000000-0000-0000-0000-00000000000c';  -- Carol, not in team f1
SELECT expect('the link''s state seen by Carol', (SELECT count(*)
    FROM team_discord_state('00000000-0000-0000-0000-0000000000f1')), 0);
SELECT expect('Carol asks for the sealed address', (refusal(
    $q$SELECT * FROM team_discord_secret('00000000-0000-0000-0000-0000000000f1')$q$)
    = 'team_not_found')::int, 1);

SET LOCAL app.user_id = '00000000-0000-0000-0000-00000000000a';  -- Alice
SELECT expect('Alice changes the link''s settings', (refusal(
    $q$SELECT link_team_discord('00000000-0000-0000-0000-0000000000f1', NULL, NULL, 'evening',
        'fr')$q$) = 'ok')::int, 1);
SELECT expect('Alice gives a mode that does not exist', (refusal(
    $q$SELECT link_team_discord('00000000-0000-0000-0000-0000000000f1', NULL, NULL, 'weekly',
        'fr')$q$) = 'mode_invalid')::int, 1);
SELECT expect('Alice removes the link', (refusal(
    $q$SELECT unlink_team_discord('00000000-0000-0000-0000-0000000000f1')$q$) = 'ok')::int, 1);
SELECT expect('Alice removes it twice', (refusal(
    $q$SELECT unlink_team_discord('00000000-0000-0000-0000-0000000000f1')$q$)
    = 'not_linked')::int, 1);

-- The table keeps the rule for every writer, the services' role included.
RESET ROLE;
SELECT expect('a role that writes without reading', unchecked(
    $q$UPDATE workspace_role SET permissions = '{stratbook.edit}'
       WHERE id = '00000000-0000-0000-0000-0000000000f3'$q$), 1);
SELECT expect('a new role that comments without reading', unchecked(
    $q$INSERT INTO workspace_role (workspace_id, name, permissions)
       VALUES ('00000000-0000-0000-0000-0000000000f1', 'commenter', '{review.comment}')$q$), 1);

-- FACEIT levels (migration 0032): a match's check is seen with the match; the ELOs, the
-- players' as the cache's, never: a user reads their own, through `my_faceit_elo` alone.
INSERT INTO faceit_match_check (match_id, faceit_id, verified) VALUES
    ('00000000-0000-0000-0000-000000000001', '1-00000000-0000-0000-0000-000000000001', true),
    ('00000000-0000-0000-0000-000000000002', '1-00000000-0000-0000-0000-000000000002', true);
UPDATE match_player SET faceit_elo = 2000, faceit_elo_at = now()
WHERE match_id = '00000000-0000-0000-0000-000000000001';
INSERT INTO faceit_elo (steam_id, elo) VALUES (102, 2600), (999, 1500);
SET LOCAL ROLE untraded_api;
SET LOCAL app.user_id = '00000000-0000-0000-0000-00000000000b';  -- Bob
SELECT expect('Bob sees the check of the shared match only',
    (SELECT count(*) FROM faceit_match_check), 1);
SELECT expect('faceit_elo is not readable', denied('SELECT 1 FROM faceit_elo'), 1);
SELECT expect('the ELOs of a match are not readable',
    denied('SELECT faceit_elo FROM match_player'), 1);
SELECT expect('nor when they were read', denied('SELECT faceit_elo_at FROM match_player'), 1);
SELECT expect('nor the whole row', denied('SELECT * FROM match_player'), 1);
SELECT expect('the rest of match_player is readable', (SELECT count(*) FROM match_player
    WHERE match_id = '00000000-0000-0000-0000-000000000001' AND name <> ''), 2);
SELECT expect('Bob''s own ELO, from the cache', (SELECT my_faceit_elo()), 2600);
SET LOCAL app.user_id = '00000000-0000-0000-0000-00000000000a';  -- Alice
SELECT expect('Alice''s own ELO, from her verified match', (SELECT my_faceit_elo()), 2000);
RESET ROLE;

-- Notifications (migration 0033): each user's switches and devices are their own; the devices'
-- address and keys, and what the worker sent, are not readable at all; a browser subscribed by
-- another account moves to the one that subscribes it now.
INSERT INTO notification_setting (user_id, push) VALUES
    ('00000000-0000-0000-0000-00000000000a', true);
INSERT INTO push_subscription (user_id, endpoint, p256dh, auth, label) VALUES
    ('00000000-0000-0000-0000-00000000000a', 'https://fcm.googleapis.com/fcm/send/alice',
     repeat('A', 87), repeat('A', 22), 'Firefox');
INSERT INTO notification_sent (session_id, steam_id, channel, match_ids, outcome) VALUES
    (gen_random_uuid(), 101, 'push', '{}', 'sent');
SET LOCAL ROLE untraded_api;
SET LOCAL app.user_id = '00000000-0000-0000-0000-00000000000b';  -- Bob
SELECT expect('Bob sees no one else''s switches', (SELECT count(*) FROM notification_setting), 0);
SELECT expect('nor their devices', (SELECT count(*) FROM push_subscription), 0);
SELECT expect('a device''s address is not readable', denied('SELECT endpoint FROM push_subscription'), 1);
SELECT expect('nor its keys', denied('SELECT p256dh, auth FROM push_subscription'), 1);
SELECT expect('what was sent is not readable', denied('SELECT 1 FROM notification_sent'), 1);
SELECT expect('Bob cannot turn Alice''s channels', denied(
    $q$INSERT INTO notification_setting (user_id, push)
       VALUES ('00000000-0000-0000-0000-00000000000a', false)$q$), 1);
DELETE FROM push_subscription;  -- Bob's own only: Alice's stays
SELECT save_push_subscription('https://fcm.googleapis.com/fcm/send/alice', repeat('B', 87),
                              repeat('B', 22), 'Chrome', 10);
SELECT expect('the shared browser is Bob''s now', (SELECT count(*) FROM push_subscription), 1);
SET LOCAL app.user_id = '00000000-0000-0000-0000-00000000000a';  -- Alice
SELECT expect('and no longer Alice''s', (SELECT count(*) FROM push_subscription), 0);
SELECT expect('Alice sees her switches', (SELECT count(*) FROM notification_setting), 1);
RESET ROLE;

-- The demos still asked for (migration 0034): they hold share codes, for the services only.
SET LOCAL ROLE untraded_api;
SELECT expect('the demo requests are not readable', denied('SELECT 1 FROM demo_request'), 1);
SELECT expect('nor removable', denied('DELETE FROM demo_request'), 1);
SELECT expect('nor are the followers of a match', denied('SELECT 1 FROM match_follower'), 1);
SELECT expect('and a match is not handed over',
    denied($q$SELECT hand_over_match('00000000-0000-0000-0000-000000000000')$q$), 1);
RESET ROLE;

-- The test messages (migration 0039): asked for through the function, on one's own channels that
-- are on, and read by the one who asked. Alice's app notifications are on, Bob has nothing.
SET LOCAL ROLE untraded_api;
SET LOCAL app.user_id = '00000000-0000-0000-0000-00000000000a';  -- Alice
SELECT expect('Alice tests her channel',
    (SELECT count(ask_notification_test('push', 3, 60))), 1);
SELECT expect('Alice reads her test', (SELECT count(*) FROM notification_test), 1);
SELECT expect('one at a time',
    (SELECT (refusal($q$SELECT ask_notification_test('push', 3, 60)$q$) = 'test_waiting')::int), 1);
SELECT expect('nor a channel that is off',
    (SELECT (refusal($q$SELECT ask_notification_test('discord', 3, 60)$q$) = 'channel_off')::int), 1);
SELECT expect('nobody writes a test, nor its answer', denied(
    $q$UPDATE notification_test SET outcome = 'sent'$q$), 1);
SELECT expect('nor adds one', denied(
    $q$INSERT INTO notification_test (user_id, channel, expires_at)
       VALUES ('00000000-0000-0000-0000-00000000000a', 'push', now() + interval '1 hour')$q$), 1);
SELECT expect('nor removes one', denied('DELETE FROM notification_test'), 1);
SET LOCAL app.user_id = '00000000-0000-0000-0000-00000000000b';  -- Bob
SELECT expect('Bob does not see it', (SELECT count(*) FROM notification_test), 0);
SELECT expect('Bob has no channel to test',
    (SELECT (refusal($q$SELECT ask_notification_test('push', 3, 60)$q$) = 'channel_off')::int), 1);
RESET ROLE;

-- One FACEIT import for the lobby (migration 0035): a confirmed match of the player's own list
-- leaves the ones to import, whoever sent it, and nobody reads who did. Both matches above are
-- confirmed; Bob's list has the first only, and Alice sent neither.
SET LOCAL ROLE untraded_api;
SET LOCAL app.user_id = '00000000-0000-0000-0000-00000000000a';  -- Alice
SELECT expect('Alice''s FACEIT matches, sent by others',
    (SELECT count(DISTINCT faceit_id) FROM my_faceit_imports()), 2);
SELECT expect('the sender of a confirmed match is not readable',
    denied('SELECT user_id FROM upload_faceit'), 1);
SELECT expect('Alice''s uploads left', (SELECT my_uploads_left(20)), 20);
SET LOCAL app.user_id = '00000000-0000-0000-0000-00000000000b';  -- Bob
SELECT expect('Bob''s FACEIT matches', (SELECT count(DISTINCT faceit_id) FROM my_faceit_imports()), 1);
SELECT expect('an upload under way counts', (SELECT my_uploads_left(20)), 19);
SELECT expect('no limit, no count', (SELECT count(my_uploads_left(0))), 0);
SELECT expect('Bob counts another''s uploads', denied(
    $q$SELECT uploads_left('00000000-0000-0000-0000-000000000001', 20)$q$), 1);
SELECT expect('a viewer has no team uploads',
    (SELECT count(team_uploads_left('00000000-0000-0000-0000-0000000000f1', 20))), 0);
SELECT expect('nor a stranger',
    (SELECT count(team_uploads_left('00000000-0000-0000-0000-0000000000e1', 20))), 0);
SELECT fail_my_faceit_link('00000000-0000-0000-0000-0000000000b9', 'expired');
SELECT expect('an expired link does not', (SELECT my_uploads_left(20)), 20);
SET LOCAL app.user_id = '00000000-0000-0000-0000-00000000000a';  -- Alice, the owner of f1
SELECT expect('the team''s uploads left',
    (SELECT team_uploads_left('00000000-0000-0000-0000-0000000000f1', 20)), 20);
SET LOCAL app.user_id = '00000000-0000-0000-0000-0000000000ff';  -- nobody
SELECT expect('FACEIT matches of nobody', (SELECT count(*) FROM my_faceit_imports()), 0);
RESET ROLE;

-- The totals of the steps before an account (migration 0036): the API adds to them, one at a time,
-- through the function only.
SET LOCAL ROLE untraded_api;
SELECT count_signup_step('landing');
SELECT expect('the totals are not readable', denied('SELECT 1 FROM signup_count'), 1);
SELECT expect('nor writable', denied('UPDATE signup_count SET total = 1'), 1);
RESET ROLE;

-- A team's own agreement (migration 0037): Dave holds the owner's role (`*`) in team f1 and has
-- not agreed to its text. He reads its name and his role through `my_workspaces`, and no row of it
-- by any other way; he writes nothing there, his agreement included, except by the functions.
INSERT INTO app_user (id, steam_id, display_name) VALUES
    ('00000000-0000-0000-0000-00000000000d', 104, 'dave');
INSERT INTO membership (workspace_id, user_id, role_id) VALUES
    ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-00000000000d',
     '00000000-0000-0000-0000-0000000000f2');
SET LOCAL ROLE untraded_api;
SET LOCAL app.user_id = '00000000-0000-0000-0000-00000000000d';  -- Dave
SELECT expect('the team Dave has yet to agree to', (SELECT count(*) FROM my_workspaces()
    WHERE name = 'team' AND permissions = '{}' AND agreed_version IS NULL), 1);
SELECT expect('is not a workspace he reads', (SELECT count(*) FROM workspace), 0);
SELECT expect('nor its members', (SELECT count(*) FROM membership), 0);
SELECT expect('nor its roles', (SELECT count(*) FROM workspace_role), 0);
SELECT expect('nor its matches', (SELECT count(*) FROM match), 0);
SELECT expect('nor their rows', (SELECT count(*) FROM workspace_match), 0);
SELECT expect('nor their players', (SELECT count(*) FROM match_player), 0);
SELECT expect('nor its comments', (SELECT count(*) FROM review_comment), 0);
SELECT expect('nor its clips', (SELECT count(*) FROM team_clip), 0);
SELECT expect('nor its strats', (SELECT count(*) FROM team_strat), 0);
SELECT expect('nor who agreed', (SELECT count(*) FROM team_agreement), 0);
SELECT expect('not by the function either',
    (SELECT count(*) FROM agreed_players('00000000-0000-0000-0000-0000000000f1')), 0);
SELECT expect('Dave has no permission',
    has_permission('00000000-0000-0000-0000-0000000000f1', 'matches.read')::int, 0);
SELECT expect('Dave renames the team', (refusal(
    $q$SELECT rename_team('00000000-0000-0000-0000-0000000000f1', 'x')$q$)
    = 'team_consent_required')::int, 1);
SELECT expect('Dave writes his agreement', denied(
    $q$INSERT INTO team_agreement (user_id, workspace_id, text_version, accepted, recorded_by)
       VALUES ('00000000-0000-0000-0000-00000000000d', '00000000-0000-0000-0000-0000000000f1',
               '1', true, 'x')$q$), 1);
SELECT expect('or his membership', denied($q$UPDATE membership SET agreed_version = '1'$q$), 1);
SELECT expect('or calls what records it', denied(
    $q$SELECT record_team_agreement('00000000-0000-0000-0000-0000000000f1',
        '00000000-0000-0000-0000-00000000000d', '1', 'x')$q$), 1);
SELECT expect('Dave ends a membership', denied(
    $q$SELECT end_team_membership('00000000-0000-0000-0000-0000000000f1',
        '00000000-0000-0000-0000-00000000000a', 'x')$q$), 1);
SET LOCAL app.user_id = '00000000-0000-0000-0000-00000000000b';  -- Bob, who agreed
SELECT expect('Bob reads his own agreements only', (SELECT count(*) FROM team_agreement), 1);
SELECT expect('Bob erases one', denied('DELETE FROM team_agreement'), 1);
-- Alice agreed too, and does not consent to the analysis: she is not named.
SELECT expect('who agreed and consents, for a member who did',
    (SELECT count(*) FROM agreed_players('00000000-0000-0000-0000-0000000000f1')), 1);
SELECT expect('nothing of a team Bob is not in',
    (SELECT count(*) FROM agreed_players('00000000-0000-0000-0000-0000000000e1')), 0);
SET LOCAL app.user_id = '00000000-0000-0000-0000-0000000000ff';  -- nobody
SELECT expect('workspaces of nobody', (SELECT count(*) FROM my_workspaces()), 0);
RESET ROLE;
ROLLBACK;

\echo 'RLS check passed'
