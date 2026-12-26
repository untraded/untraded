-- SPDX-FileCopyrightText: 2026 The Untraded Authors
-- SPDX-License-Identifier: AGPL-3.0-only
--
-- A mark of the extension's link (migration 0026), for the site to start an import only with the
-- extension linked to the account signed in on the page: the page hands the mark over, and the
-- extension compares it with the one of the token it holds, which it computes by itself.
--
-- The mark is the first 16 hex characters of SHA-256("untraded-link:" + the token's hash in hex).
-- It opens nothing, and tells nothing of the token or of its hash, which stays here. A new token
-- has another one. `apps/extension/src/mark.ts` computes the same.

SET LOCAL lock_timeout = '5s';

-- A column more in what it returns: PostgreSQL replaces such a function by dropping it.
DROP FUNCTION my_extension_token();
CREATE FUNCTION my_extension_token()
RETURNS TABLE (created_at timestamptz, last_used_at timestamptz, mark text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    SELECT t.created_at, t.last_used_at,
        left(encode(sha256(convert_to(
            'untraded-link:' || encode(t.token_hash, 'hex'), 'UTF8')), 'hex'), 16)
    FROM extension_token t WHERE t.user_id = current_app_user()
$$;
REVOKE ALL ON FUNCTION my_extension_token() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION my_extension_token() TO untraded_api;
