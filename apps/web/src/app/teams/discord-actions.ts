// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use server";

import { revalidatePath } from "next/cache";
import { type ApiResult, removeTeamDiscord, saveTeamDiscord, testTeamDiscord } from "@/lib/api";
import {
  checkedWebhook,
  DISCORD_INTENTS,
  DISCORD_START,
  type DiscordDone,
  type DiscordError,
  type DiscordState,
  discordError,
  isDiscordLocale,
  isDiscordMode,
} from "@/lib/team-discord";
import { teamHref } from "@/lib/teams";

// The writes of a team's Discord channel, as `docs/contrat-api-discord.md` (HQ) names them. Every
// input is checked here before it reaches the API, which checks the permission and asks Discord.
//
// The webhook's address is a secret. It goes from the form to the API in the request's body and
// nowhere else: what comes back to the browser is a code (`DiscordState`), never the address,
// never the API's own words about it; nothing is written to an address of the site or a log.
// The action takes the form itself (`FormData`), which Next's development log of server functions
// prints empty: called with the address as a plain argument, it would print it.

const SLUG = /^[a-z0-9-]{3,32}$/i;

function field(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim() : "";
}

/**
 * One of the panel's four requests, named by the form's `intent`: `link` (an address, with the
 * moment and the language: the first link, or a new address), `settings` (the moment and the
 * language alone), `test` and `remove`.
 */
export async function discordAction(
  previous: DiscordState,
  formData: FormData,
): Promise<DiscordState> {
  const intent = DISCORD_INTENTS.find((i) => i === field(formData, "intent")) ?? null;
  const typedSlug = field(formData, "slug");
  const seq = (Number.isSafeInteger(previous?.seq) ? previous.seq : 0) + 1;
  const state: DiscordState = { ...DISCORD_START, intent, seq };
  const refuse = (error: DiscordError): DiscordState => ({ ...state, error });
  if (!intent || !SLUG.test(typedSlug)) return refuse("failed");
  const slug = typedSlug.toLowerCase();
  const done = (outcome: DiscordDone): DiscordState => {
    revalidatePath(teamHref(slug, "members"));
    return { ...DISCORD_START, intent, seq, done: outcome };
  };
  /** The API refused: the page reads the channel again, which may be why (removed by another
   * member, a webhook Discord no longer knows). */
  const refused = (result: ApiResult): DiscordState => {
    revalidatePath(teamHref(slug, "members"));
    const error = discordError(result);
    // Settings carry no address: an API that misses one has no channel to set.
    return refuse(intent === "settings" && error === "webhook_invalid" ? "not_linked" : error);
  };

  if (intent === "test") {
    const result = await testTeamDiscord(slug);
    return result.ok ? done("tested") : refused(result);
  }
  if (intent === "remove") {
    const result = await removeTeamDiscord(slug);
    return result.ok ? done("removed") : refused(result);
  }

  const mode = field(formData, "mode");
  const locale = field(formData, "locale");
  // A refused form keeps the choices made in it; the address is typed again.
  if (isDiscordMode(mode)) state.mode = mode;
  if (isDiscordLocale(locale)) state.locale = locale;
  if (!isDiscordMode(mode)) return refuse("mode_invalid");
  if (!isDiscordLocale(locale)) return refuse("locale_invalid");
  if (intent === "settings") {
    const result = await saveTeamDiscord(slug, { mode, locale });
    return result.ok ? done("saved") : refused(result);
  }
  const webhook = checkedWebhook(field(formData, "webhook_url"));
  if (!webhook) return refuse("webhook_invalid");
  const result = await saveTeamDiscord(slug, { webhook_url: webhook, mode, locale });
  if (!result.ok) return refused(result);
  return done(field(formData, "replace") === "1" ? "replaced" : "linked");
}
