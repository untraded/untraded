// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// A team's report in a Discord channel (`docs/contrat-api-discord.md` in the HQ): what the API
// says of the link, the choices it takes, and its refusals. The channel's webhook address is a
// secret: the site sends it to the API once and never keeps, shows or logs it. Nothing here
// carries it past `checkedWebhook`.

import type { ApiResult } from "./api";

/** When the team's matches are published: after each one, or once for the evening. */
export const DISCORD_MODES = ["match", "evening"] as const;
export type DiscordMode = (typeof DISCORD_MODES)[number];

/** The language of the messages. */
export const DISCORD_LOCALES = ["fr", "en"] as const;
export type DiscordLocale = (typeof DISCORD_LOCALES)[number];

export function isDiscordMode(value: unknown): value is DiscordMode {
  return (DISCORD_MODES as readonly unknown[]).includes(value);
}

export function isDiscordLocale(value: unknown): value is DiscordLocale {
  return (DISCORD_LOCALES as readonly unknown[]).includes(value);
}

/** A linked channel, as `GET /teams/{slug}/discord` gives it: never its address. */
export interface DiscordLink {
  mode: DiscordMode;
  locale: DiscordLocale;
  linked_at: string;
  last_posted_at: string | null;
  /** Why the last message did not go (`webhook_gone`, `webhook_unusable`,
   * `discord_unreachable`), if it did not. */
  last_error: string | null;
}

/** `GET /teams/{slug}/discord`. */
export interface TeamDiscord {
  /** `false` on an instance without a secret key: the address could not be kept sealed. */
  available: boolean;
  can_manage: boolean;
  link: DiscordLink | null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

/** A moment the page can format, or `null`: a date that is not one would break the page. */
function moment(value: unknown): string | null {
  return typeof value === "string" && !Number.isNaN(Date.parse(value)) ? value : null;
}

/**
 * The API's answer, read field by field: only what the panel shows is kept, so that nothing else
 * an API might send (an address, a webhook's identifier) reaches the browser. `null` for an
 * answer that is not one.
 */
export function readTeamDiscord(raw: unknown): TeamDiscord | null {
  if (!raw || typeof raw !== "object") return null;
  const { available, can_manage, link } = raw as Record<string, unknown>;
  if (typeof available !== "boolean") return null;
  let read: DiscordLink | null = null;
  if (link && typeof link === "object") {
    const l = link as Record<string, unknown>;
    const linkedAt = moment(l.linked_at);
    if (!linkedAt) return null;
    read = {
      mode: isDiscordMode(l.mode) ? l.mode : "match",
      locale: isDiscordLocale(l.locale) ? l.locale : "en",
      linked_at: linkedAt,
      last_posted_at: moment(l.last_posted_at),
      last_error: text(l.last_error),
    };
  }
  return { available, can_manage: can_manage === true, link: read };
}

/** The longest address the site passes on: a webhook's is about 120 characters. */
export const WEBHOOK_MAX = 300;

/** The one form of a webhook's address, as a pattern a form field takes too (`pattern`, which
 * matches the whole value): the browser then stops anything else before it is sent at all. */
export const WEBHOOK_PATTERN =
  "https://(?:(?:ptb|canary)\\.)?discord(?:app)?\\.com/api/webhooks/[0-9]{1,25}/[A-Za-z0-9_\\-]{1,200}";

const WEBHOOK = new RegExp(`^${WEBHOOK_PATTERN}$`);

/**
 * A typed webhook address, trimmed, when it has the one form the contract allows
 * (`https://discord.com/api/webhooks/<numeric id>/<token>`, also on `discordapp.com`, `ptb.` and
 * `canary.`); `null` otherwise. Only a first check, to answer a slip at once: the API alone
 * decides, and asks Discord.
 */
export function checkedWebhook(typed: string): string | null {
  const address = typed.trim();
  return address.length <= WEBHOOK_MAX && WEBHOOK.test(address) ? address : null;
}

/** Why the last message did not go, as the panel knows how to say it (`teams.discord.lastError`). */
export const DISCORD_LAST_ERRORS = [
  "webhook_gone",
  "webhook_unusable",
  "discord_unreachable",
  "unknown",
] as const;
export type DiscordLastError = (typeof DISCORD_LAST_ERRORS)[number];

export function lastError(code: string | null): DiscordLastError | null {
  if (!code) return null;
  return DISCORD_LAST_ERRORS.find((e) => e === code) ?? "unknown";
}

/** Whether nothing is posted any more until the channel is linked again: Discord no longer knows
 * the webhook, or refuses for good what is sent to it (a forum or media channel's webhook). */
export function needsRelink(failure: DiscordLastError | null): boolean {
  return failure === "webhook_gone" || failure === "webhook_unusable";
}

/** The codes the Discord routes refuse with, each with its message (`teams.discord.errors`);
 * `read_only` is the public demo's refusal, `failed` anything else. */
export const DISCORD_ERRORS = [
  "discord_unavailable",
  "webhook_invalid",
  "webhook_not_found",
  "webhook_unusable",
  "discord_unreachable",
  "mode_invalid",
  "locale_invalid",
  "not_linked",
  "rate_limited",
  "forbidden",
  "team_not_found",
  "teams_closed",
  "read_only",
  "failed",
] as const;
/** Codes said under another's message: the demo's refusal, and a member who left the team. */
const ALIASES: Record<string, string> = { demo: "read_only", not_a_member: "team_not_found" };
export type DiscordError = (typeof DISCORD_ERRORS)[number];

const FIELD_ERRORS = new Map<string, DiscordError>([
  ["webhook_url", "webhook_invalid"],
  ["mode", "mode_invalid"],
  ["locale", "locale_invalid"],
]);

/** The field a 422 names: `{ field }`, or the first error of a validation list (`loc`). Only its
 * name is read: such a list also carries what was typed. */
function refusedField(detail: unknown): string | null {
  if (Array.isArray(detail)) {
    const loc = (detail[0] as { loc?: unknown } | null)?.loc;
    const last = Array.isArray(loc) ? loc[loc.length - 1] : null;
    return typeof last === "string" ? last : null;
  }
  const field = (detail as { field?: unknown } | null)?.field;
  return typeof field === "string" ? field : null;
}

/**
 * Why a write was refused, as a code the panel knows how to say. Only a known code comes out of
 * here, whatever the refusal held: its `detail` may repeat what was sent, the address included.
 */
export function discordError(result: Pick<ApiResult, "status" | "detail">): DiscordError {
  const { detail, status } = result;
  const raw = typeof detail === "string" ? detail : (detail as { reason?: unknown } | null)?.reason;
  const code = typeof raw === "string" && Object.hasOwn(ALIASES, raw) ? ALIASES[raw] : raw;
  const known = DISCORD_ERRORS.find((e) => e === code);
  if (known) return known;
  if (status === 422) return FIELD_ERRORS.get(refusedField(detail) ?? "") ?? "failed";
  if (status === 429) return "rate_limited";
  return status === 403 ? "forbidden" : "failed";
}

/** What a write did, each with its message (`teams.discord.done`). */
export const DISCORD_DONE = ["linked", "replaced", "saved", "tested", "removed"] as const;
export type DiscordDone = (typeof DISCORD_DONE)[number];

/** What the panel's forms ask for. */
export const DISCORD_INTENTS = ["link", "settings", "test", "remove"] as const;
export type DiscordIntent = (typeof DISCORD_INTENTS)[number];

/**
 * What a write answered, as the panel keeps it: an outcome or a refusal's code, and the choices
 * of a refused form so that they are not lost. Never the address: its field comes back empty.
 */
export interface DiscordState {
  done: DiscordDone | null;
  error: DiscordError | null;
  /** The form the answer belongs to. */
  intent: DiscordIntent | null;
  mode: DiscordMode | null;
  locale: DiscordLocale | null;
  /** How many answers came before this one: the same answer twice is still a new one to say. */
  seq: number;
}

export const DISCORD_START: DiscordState = {
  done: null,
  error: null,
  intent: null,
  mode: null,
  locale: null,
  seq: 0,
};
