-- SPDX-FileCopyrightText: 2026 The Untraded Authors
-- SPDX-License-Identifier: AGPL-3.0-only
--
-- The steps a visitor takes before having an account, counted as totals: a number per day (UTC) and
-- per step, and nothing else. No row stands for a visit: nothing here says who came, from where,
-- with what, or at what time of the day. What happens once the account exists is not counted here:
-- the account's own rows say it (`untraded_api.funnel`), and go with it.

SET LOCAL lock_timeout = '5s';

-- `landing`: the landing page shown. `demo`: the public demo opened. `steam`: sent to Steam.
-- `back_new`: back from Steam with an account it just created, or without one (not let in).
-- `back_known`: back from Steam to an account that existed.
--
-- A day holds five rows at most, and a total stops at 10,000: whatever is thrown at the site, the
-- table grows by five rows a day, and a total that reached the limit says it is worth nothing.
CREATE TABLE signup_count (
    day   date NOT NULL,
    step  text NOT NULL CHECK (step IN ('landing', 'demo', 'steam', 'back_new', 'back_known')),
    total integer NOT NULL CHECK (total BETWEEN 1 AND 10000),
    PRIMARY KEY (day, step)
);
ALTER TABLE signup_count ENABLE ROW LEVEL SECURITY;  -- no policy: no direct access
REVOKE ALL ON signup_count FROM untraded_api;

-- Adds one to today's total of a step: `landing`, `demo`, `steam`, or `back`, a return from Steam.
-- For `back`, `token` is the hash of the session it opened, null when it opened none. The session
-- and the account it created carry the same instant (`open_auth_session` writes both in one
-- transaction): that tells a new account from one that existed, and nothing of either is kept.
CREATE FUNCTION count_signup_step(step text, token bytea DEFAULT NULL) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
    INSERT INTO signup_count AS c (day, step, total)
    SELECT (now() AT TIME ZONE 'UTC')::date,
           CASE WHEN count_signup_step.step <> 'back' THEN count_signup_step.step
                WHEN EXISTS (SELECT 1 FROM auth_session s JOIN app_user u ON u.id = s.user_id
                             WHERE s.token_hash = token AND s.created_at > u.created_at)
                THEN 'back_known'
                ELSE 'back_new' END,
           1
    ON CONFLICT (day, step) DO UPDATE SET total = c.total + 1 WHERE c.total < 10000
$$;
REVOKE ALL ON FUNCTION count_signup_step(text, bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION count_signup_step(text, bytea) TO untraded_api;
