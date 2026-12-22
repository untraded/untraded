-- SPDX-FileCopyrightText: 2026 The Untraded Authors
-- SPDX-License-Identifier: AGPL-3.0-only
--
-- The report that comes to the player (lot N): once a play session is over and analysed, the
-- worker sends its summary and a link to it, by a notification of the installed app (Web Push)
-- and by a direct message of the instance's Discord bot. Off by default: the player turns each
-- channel on.
--
-- Nothing here is a secret the API could leak: a push subscription's keys only encrypt what is
-- sent to that browser (the API never reads them back), and the Discord link keeps the player's
-- Discord user id only (no token: the OAuth2 token is dropped once the id is read).

SET LOCAL lock_timeout = '5s';

-- The player's switches, one row per user who touched them: no row is everything off. `locale`
-- is the language of the messages (the site sends its own). `discord_user_id` is the Discord
-- account linked through OAuth2 (`identify`), null when none; `discord_unreachable` says the bot
-- could not write to it (no server in common, or direct messages closed: Discord's code 50007),
-- until the player links again or a message passes.
CREATE TABLE notification_setting (
    user_id             uuid PRIMARY KEY REFERENCES app_user (id) ON DELETE CASCADE,
    push                boolean NOT NULL DEFAULT false,
    discord             boolean NOT NULL DEFAULT false,
    locale              text NOT NULL DEFAULT 'en' CHECK (locale IN ('fr', 'en')),
    discord_user_id     text CHECK (discord_user_id ~ '^[0-9]{15,22}$'),
    discord_linked_at   timestamptz,
    discord_unreachable boolean NOT NULL DEFAULT false,
    updated_at          timestamptz NOT NULL DEFAULT now(),
    CHECK ((discord_user_id IS NULL) = (discord_linked_at IS NULL)),
    CHECK (discord_user_id IS NOT NULL OR NOT discord),
    CHECK (discord_user_id IS NOT NULL OR NOT discord_unreachable)
);
-- One's own switches only.
ALTER TABLE notification_setting ENABLE ROW LEVEL SECURITY;
CREATE POLICY self ON notification_setting
    USING (user_id = current_app_user()) WITH CHECK (user_id = current_app_user());
GRANT SELECT, INSERT, UPDATE ON notification_setting TO untraded_api;

-- A browser where the player accepted the notifications (the `PushSubscription` it gives): its
-- push service's address (`endpoint`) and the keys the message is encrypted with. Several
-- devices per player. An address belongs to one account at a time: the last one that subscribed
-- it on that browser (`save_push_subscription`). `label` is a short name of the browser and its
-- system ("Firefox on Windows"), never the whole user agent. A push service that no longer knows
-- the address (404, 410) makes the worker delete it.
CREATE TABLE push_subscription (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    uuid NOT NULL REFERENCES app_user (id) ON DELETE CASCADE,
    endpoint   text NOT NULL UNIQUE CHECK (endpoint ~ '^https://' AND length(endpoint) <= 1024),
    p256dh     text NOT NULL CHECK (p256dh ~ '^[A-Za-z0-9_-]{86,88}$'),
    auth       text NOT NULL CHECK (auth ~ '^[A-Za-z0-9_-]{22,24}$'),
    label      text NOT NULL CHECK (length(label) <= 64),
    created_at timestamptz NOT NULL DEFAULT now(),
    last_ok_at timestamptz
);
CREATE INDEX push_subscription_user ON push_subscription (user_id, created_at);
-- The player sees and removes their own devices; the keys and the address stay out of the API's
-- reads (only the worker sends), and a device is added through the function below.
ALTER TABLE push_subscription ENABLE ROW LEVEL SECURITY;
CREATE POLICY self ON push_subscription
    USING (user_id = current_app_user()) WITH CHECK (user_id = current_app_user());
GRANT SELECT (id, user_id, label, created_at, last_ok_at) ON push_subscription TO untraded_api;
GRANT DELETE ON push_subscription TO untraded_api;

-- Adds the signed-in user's device, or renews it: the address is taken from any other account
-- that had it (the same browser, signed in to another account before), so a shared computer
-- never shows one player's report to the next. Past `most` devices, the oldest go. Returns the
-- device's id.
CREATE FUNCTION save_push_subscription(
    new_endpoint text, new_p256dh text, new_auth text, new_label text, most integer
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
    me  uuid := current_app_user();
    got uuid;
BEGIN
    IF me IS NULL THEN
        RAISE EXCEPTION 'not signed in';
    END IF;
    INSERT INTO push_subscription AS p (user_id, endpoint, p256dh, auth, label)
    VALUES (me, new_endpoint, new_p256dh, new_auth, new_label)
    ON CONFLICT (endpoint) DO UPDATE
    SET user_id = me, p256dh = excluded.p256dh, auth = excluded.auth, label = excluded.label,
        created_at = CASE WHEN p.user_id = me THEN p.created_at ELSE now() END,
        last_ok_at = CASE WHEN p.user_id = me THEN p.last_ok_at END
    RETURNING id INTO got;
    DELETE FROM push_subscription
    WHERE user_id = me AND id IN (
        SELECT id FROM push_subscription WHERE user_id = me
        ORDER BY created_at DESC, id OFFSET greatest(most, 1));
    RETURN got;
END
$$;
REVOKE ALL ON FUNCTION save_push_subscription(text, text, text, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION save_push_subscription(text, text, text, text, integer)
    TO untraded_api;

-- What the worker sent, per session and channel: one message per session and channel, ever. A
-- session recomputed gets a new id (`play_session` is written again), so there is no foreign key,
-- and the worker also compares the matches (`match_ids`): a session that holds a match already
-- reported is not reported again. `outcome`: `sent`, or why nothing reached the player
-- (`unreachable`: Discord refused the direct message; `no_device`: every device was gone;
-- `failed`: the tries ran out). Erasing the player deletes their rows; the worker forgets the
-- rows older than 30 days.
CREATE TABLE notification_sent (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    session_id uuid NOT NULL,
    steam_id   bigint NOT NULL,
    channel    text NOT NULL CHECK (channel IN ('push', 'discord')),
    match_ids  uuid[] NOT NULL,
    outcome    text NOT NULL CHECK (outcome IN ('sent', 'unreachable', 'no_device', 'failed')),
    sent_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (session_id, channel)
);
CREATE INDEX notification_sent_player ON notification_sent (steam_id, channel);
ALTER TABLE notification_sent ENABLE ROW LEVEL SECURITY;  -- no policy: the worker's only
REVOKE ALL ON notification_sent FROM untraded_api;
