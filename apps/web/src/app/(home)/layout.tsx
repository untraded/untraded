// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { cookies } from "next/headers";
import type { ReactNode } from "react";
import { SPACE_COOKIE } from "@/i18n/locale";
import { findSession, findSessions, getMe, SESSION_COOKIE } from "@/lib/api";
import { firstPicture } from "@/lib/first-picture";
import { HERO, SAMPLE } from "@/lib/landing";
import { pictureMap } from "@/lib/report";
import { rememberedTeam } from "@/lib/space";
import { teamsOf } from "@/lib/teams";

/** The map of the first screen: the landing page's own, or that of the dashboard's latest session.
 * None for a player whose last space was a team: they are sent back to it. A layout is not given the
 * address, so `/?space=personal` opened from a team gets its picture later, with its tag. */
async function map(): Promise<string | null> {
  const store = await cookies();
  if (!store.has(SESSION_COOKIE)) return HERO.map;
  // Already asked by the root layout. None for a session that has ended: the landing page shows.
  const me = await getMe();
  if (!me) return HERO.map;
  const teams = teamsOf(me).map((w) => w.slug);
  if (!me.demo && rememberedTeam(store.get(SPACE_COOKIE)?.value, teams)) return null;
  const sessions = await findSessions(0);
  if (!sessions) return null;
  const latest = sessions.items[0];
  if (!latest) return SAMPLE.map;
  const report = await findSession(latest.id);
  return report && pictureMap(report);
}

/** Around the home page and its loading state, to ask for the first screen's picture early. */
export default async function HomeLayout({ children }: { children: ReactNode }) {
  await firstPicture(map);
  return children;
}
