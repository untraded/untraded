// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The report that comes to the player: a notification of the app, a direct message of the
 * instance's Discord bot (`GET /me/notifications`, `apps/api/src/untraded_api/notifications.py`).
 * The settings turn the channels on; the session report offers them (the offer, below).
 */

/** A browser that receives the app notifications. */
export interface PushDevice {
  id: string;
  /** "Firefox · Windows"; empty when the API recognised neither. */
  label: string;
  created_at: string;
  last_ok_at: string | null;
}

export interface Notifications {
  /** The language the messages are written in. */
  locale: "fr" | "en";
  push: {
    /** False on an instance without VAPID keys: the channel is not offered. */
    available: boolean;
    enabled: boolean;
    public_key: string | null;
    devices: PushDevice[];
  };
  discord: {
    /** False on an instance without a Discord application. */
    available: boolean;
    enabled: boolean;
    linked: boolean;
    linked_at: string | null;
    /** The bot could not write to the player: no server in common, or closed messages. */
    unreachable: boolean;
    /** An invitation to the instance's Discord server, where the player meets the bot. */
    server_url: string | null;
  };
}

/** Where the link to Discord starts: a page load, never a `fetch` (it goes to Discord). */
export function discordLinkHref(locale: string): string {
  return `/api/me/notifications/discord/link?locale=${encodeURIComponent(locale)}`;
}

/** How linking Discord went (`/settings?discord=`). */
export const DISCORD_OUTCOMES = ["linked", "denied", "expired", "unavailable", "error"] as const;
export type DiscordOutcome = (typeof DISCORD_OUTCOMES)[number];

/** The outcome to show, if it still holds: a page reloaded after the player linked (or unlinked)
 * their account does not repeat the old one. */
export function discordOutcome(raw: unknown, linked: boolean): DiscordOutcome | null {
  const outcome = DISCORD_OUTCOMES.find((known) => known === raw);
  if (!outcome) return null;
  return outcome === "linked" && !linked ? null : outcome;
}

// --- The offer in the session report --------------------------------------------------------------

/**
 * Whether the report may offer the channels: one is available and none is set up, no device and no
 * Discord account. Someone who turned one off in the settings knows where it is. The app's switch
 * alone does not count: signing out takes the device off and leaves the switch on, and the report
 * then offers this browser again.
 */
export function offersNotifications({ push, discord }: Notifications): boolean {
  if (push.devices.length > 0 || discord.enabled || discord.linked) return false;
  return (push.available && push.public_key !== null) || discord.available;
}

/** "Later" hides the offer this long. */
export const LATER_DAYS = 30;

/** What the offer remembers in this browser: hidden until a time, or for good. */
export interface OfferMemory {
  until: number | null;
  never: boolean;
}

export const NO_OFFER_MEMORY: OfferMemory = { until: null, never: false };

export function laterFrom(now: number): OfferMemory {
  return { until: now + LATER_DAYS * 24 * 60 * 60 * 1000, never: false };
}

export function offerIsDue(memory: OfferMemory, now: number): boolean {
  return !memory.never && (memory.until === null || now >= memory.until);
}

/** The memory read back from storage: anything malformed counts as nothing. */
export function parseOfferMemory(raw: string | null): OfferMemory {
  if (!raw) return NO_OFFER_MEMORY;
  try {
    const value = JSON.parse(raw) as { until?: unknown; never?: unknown } | null;
    return {
      until: typeof value?.until === "number" && Number.isFinite(value.until) ? value.until : null,
      never: value?.never === true,
    };
  } catch {
    return NO_OFFER_MEMORY;
  }
}

const OFFER_KEY = "untraded_notify_offer";

export function readOfferMemory(): OfferMemory {
  try {
    return parseOfferMemory(window.localStorage.getItem(OFFER_KEY));
  } catch {
    return NO_OFFER_MEMORY;
  }
}

export function writeOfferMemory(memory: OfferMemory) {
  try {
    window.localStorage.setItem(OFFER_KEY, JSON.stringify(memory));
  } catch {
    // Storage blocked (a private window): the offer may come back, nothing worse.
  }
}
