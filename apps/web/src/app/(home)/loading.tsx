// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { cookies } from "next/headers";
import { DashboardSkeleton } from "@/components/dashboard";
import { OwnSpace } from "@/components/own-space";
import { Loading } from "@/components/skeleton";
import { WithoutScript } from "@/components/without-script";
import { SPACE_COOKIE } from "@/i18n/locale";
import { SESSION_COOKIE } from "@/lib/api";
import { PERSONAL_SPACE } from "@/lib/space";

/**
 * The home page while it loads, decided from the cookies alone (read, not checked: no call to
 * the API). Signed in, in their own space, the dashboard's layout: its title, the latest session,
 * what to work on and the progress, the recent sessions. Signed out, only the hidden "Loading…":
 * the landing page looks nothing like the dashboard. A player whose last space was a team is sent
 * back to it, whose page has its own skeleton, unless they come to their own space: the address
 * says so, which only the browser's side can read here.
 */
export default async function HomeLoading() {
  const store = await cookies();
  const space = store.get(SPACE_COOKIE)?.value;
  const signedIn = store.has(SESSION_COOKIE);
  if (signedIn && (!space || space === PERSONAL_SPACE)) return <DashboardSkeleton />;
  const nothing = (
    <>
      <WithoutScript />
      <Loading>{null}</Loading>
    </>
  );
  if (!signedIn) return nothing;
  return (
    <OwnSpace otherwise={nothing}>
      <DashboardSkeleton />
    </OwnSpace>
  );
}
