// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { cookies } from "next/headers";
import { DashboardSkeleton } from "@/components/dashboard";
import { Loading } from "@/components/skeleton";
import { SPACE_COOKIE } from "@/i18n/locale";
import { SESSION_COOKIE } from "@/lib/api";
import { PERSONAL_SPACE } from "@/lib/space";

/**
 * The home page while it loads, decided from the cookies alone (read, not checked: no call to
 * the API). Signed in, in their own space, the dashboard's layout: its title, the latest session,
 * what to work on and the progress, the recent sessions. Otherwise only the hidden "Loading…":
 * signed out, the landing page looks nothing like the dashboard, and a player whose last space
 * was a team is sent back to it, whose page has its own skeleton.
 */
export default async function HomeLoading() {
  const store = await cookies();
  const space = store.get(SPACE_COOKIE)?.value;
  const dashboard = store.has(SESSION_COOKIE) && (!space || space === PERSONAL_SPACE);
  return dashboard ? <DashboardSkeleton /> : <Loading>{null}</Loading>;
}
