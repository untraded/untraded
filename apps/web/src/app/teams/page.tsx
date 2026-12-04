// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { redirect } from "next/navigation";
import { getMe } from "@/lib/api";
import { teamHref, teamsOf } from "@/lib/teams";

/**
 * `/teams` alone is no page: the player's first team (as `/me` lists them, by name), or their
 * home when they have none or are signed out.
 */
export default async function Teams(): Promise<never> {
  const me = await getMe();
  const first = me ? teamsOf(me)[0] : undefined;
  redirect(first ? teamHref(first.slug) : "/");
}
