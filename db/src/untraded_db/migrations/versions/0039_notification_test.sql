-- SPDX-FileCopyrightText: 2026 The Untraded Authors
-- SPDX-License-Identifier: AGPL-3.0-only
--
-- A test of the notifications (migration 0033): a player sends themselves a message on one of the
-- channels they turned on, and reads how it went. Only the worker holds the keys that send, so the
-- API leaves it a job and the worker writes the answer here.

SET LOCAL lock_timeout = '5s';

-- One row per test asked for, kept a day (the worker forgets it after). `outcome` is null while the
-- worker has not answered: `sent` (the push service or Discord took it), `no_device` (every device
-- was gone), `unreachable` (Discord refused the direct message), `unavailable` (this worker has no
-- key for the channel), `failed` (anything else), `expired` (the worker came to it after
-- `expires_at`, and sent nothing: the player is no longer looking). A row still null past
-- `expires_at` reads as expired: no worker may be running, or it stopped on the way.
CREATE TABLE notification_test (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    uuid NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
    channel    text NOT NULL CHECK (channel IN ('push', 'discord')),
    asked_at   timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    outcome    text CHECK (outcome IN (
        'sent', 'no_device', 'unreachable', 'unavailable', 'failed', 'expired')),
    CHECK (expires_at > asked_at)
);
CREATE INDEX notification_test_user ON notification_test (user_id, asked_at);
-- The player reads their own; one is added through the function below only.
ALTER TABLE notification_test ENABLE ROW LEVEL SECURITY;
CREATE POLICY self ON notification_test USING (user_id = current_app_user());
GRANT SELECT ON notification_test TO untraded_api;

-- Asks for a test message to the signed-in user on `on_channel`, to be sent within `seconds`:
-- returns its id, and queues the worker's job. Refused (SQLSTATE UT001, a stable code) when the
-- channel is off (`channel_off`), while another test waits (`test_waiting`), and past `per_hour`
-- tests in an hour, both channels together (`rate_limited`). The user's row is locked, so that two
-- requests at once do not both pass.
CREATE FUNCTION ask_notification_test(on_channel text, per_hour integer, seconds integer)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    me  uuid := current_app_user();
    got uuid;
BEGIN
    PERFORM 1 FROM app_user u WHERE u.id = me AND u.deleted_at IS NULL FOR NO KEY UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'no signed-in user';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM notification_setting s
        WHERE s.user_id = me
          AND CASE on_channel WHEN 'push' THEN s.push WHEN 'discord' THEN s.discord ELSE false END)
    THEN
        PERFORM team_refuse('channel_off');
    END IF;
    IF EXISTS (
        SELECT 1 FROM notification_test t
        WHERE t.user_id = me AND t.outcome IS NULL AND t.expires_at > now())
    THEN
        PERFORM team_refuse('test_waiting');
    END IF;
    IF (SELECT count(*) FROM notification_test t
        WHERE t.user_id = me AND t.asked_at > now() - interval '1 hour') >= per_hour THEN
        PERFORM team_refuse('rate_limited');
    END IF;
    INSERT INTO notification_test (user_id, channel, expires_at)
    VALUES (me, on_channel, now() + make_interval(secs => seconds))
    RETURNING id INTO got;
    -- One try: a test that fails says so, and the player asks again.
    INSERT INTO job (kind, payload, max_attempts)
    VALUES ('notify_test', jsonb_build_object('test_id', got), 1);
    RETURN got;
END
$$;
REVOKE ALL ON FUNCTION ask_notification_test(text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ask_notification_test(text, integer, integer) TO untraded_api;
