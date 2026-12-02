// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import { AdminHeader } from "@/components/admin/admin-header";
import { Loading, PanelSkeleton, Skeleton, SkeletonLine, slots } from "@/components/skeleton";
import { getMe } from "@/lib/api";

/** The players' columns from 1024 px, as on the page. */
const COLUMNS =
  "lg:grid-cols-[minmax(0,1.3fr)_7rem_minmax(0,1fr)_minmax(0,1.2fr)_5rem_minmax(0,1.4fr)]";

/**
 * The admin's players while they load: the bar with its tabs (the count on its way), the
 * invitation form, then the players' list, its column names on wide screens and its rows (two
 * columns on a tablet, one on a phone, as on the page).
 */
export default async function AdminPlayersLoading() {
  // Nothing of the admin for anyone else: Next sends a loading file's output with the page
  // even when the layout answers 404 (`admin/layout.tsx`). `getMe` is the layout's own answer.
  if (!(await getMe())?.admin) return <Loading>{null}</Loading>;
  const t = await getTranslations("admin");
  return (
    <>
      <AdminHeader current="players">
        <SkeletonLine width="w-20" />
      </AdminHeader>
      <Loading className="flex flex-col gap-4">
        <PanelSkeleton title={t("inviteTitle")} aside={null}>
          <div className="grid gap-3 sm:grid-cols-[minmax(0,14rem)_minmax(0,14rem)_auto] sm:items-start">
            <div className="flex flex-col gap-1">
              <span className="text-sm font-medium">{t("steamId")}</span>
              <Skeleton className="h-9 rounded-md" />
              <span className="text-xs text-muted-foreground">{t("steamIdHelp")}</span>
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-sm font-medium">{t("displayName")}</span>
              <Skeleton className="h-9 rounded-md" />
            </div>
            <Skeleton className="h-9 w-24 rounded-md sm:mt-6" />
          </div>
        </PanelSkeleton>
        <PanelSkeleton title={t("players")} aside="w-20" flush>
          <div
            className={`hidden gap-4 border-b border-line-soft px-3.5 py-1.5 text-xs lg:grid ${COLUMNS}`}
          >
            <SkeletonLine width="w-full" />
          </div>
          {slots(5).map((i) => (
            <div
              key={i}
              className={`grid gap-x-4 gap-y-2 border-t border-line-soft px-3.5 py-3 text-sm first:border-t-0 sm:grid-cols-2 lg:items-start ${COLUMNS}`}
            >
              <div>
                <SkeletonLine width="w-32" />
                <SkeletonLine className="text-xs" width="w-36" />
              </div>
              <Skeleton className="h-5 w-16 rounded-sm" />
              <SkeletonLine className="text-[0.8125rem]" width="w-28" />
              <SkeletonLine className="text-[0.8125rem]" width="w-28" />
              <SkeletonLine className="text-[0.8125rem] lg:justify-self-end" width="w-8" />
              <Skeleton className="h-8 w-28 rounded-md" />
            </div>
          ))}
        </PanelSkeleton>
      </Loading>
    </>
  );
}
