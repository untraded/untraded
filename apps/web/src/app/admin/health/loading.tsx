// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import { AdminHeader } from "@/components/admin/admin-header";
import { Loading, PanelSkeleton, Skeleton, SkeletonLine, slots } from "@/components/skeleton";
import { getMe } from "@/lib/api";

/** The four checks in their grid, whose names are known before the page. */
const CHECKS = ["backups", "offsite", "disk", "sources"] as const;

/** The counts at the end of the page: the jobs, the week's matches, the database. */
const COUNTS = ["jobs", "matches7", "database"] as const;

/**
 * The server's health while it loads: the bar with its tabs (the overall state on its way), the
 * four checks two by two on wide screens, each with its state's place, the failed jobs, then
 * the counts.
 */
export default async function AdminHealthLoading() {
  // Nothing of the admin for anyone else: Next sends a loading file's output with the page
  // even when the layout answers 404 (`admin/layout.tsx`). `getMe` is the layout's own answer.
  if (!(await getMe())?.admin) return <Loading>{null}</Loading>;
  const t = await getTranslations("admin");
  return (
    <>
      <AdminHeader current="health">
        <Skeleton className="h-6 w-28 rounded-sm" />
      </AdminHeader>
      <Loading className="flex flex-col gap-4">
        <div className="grid gap-4 lg:grid-cols-2">
          {CHECKS.map((check) => (
            <PanelSkeleton
              key={check}
              title={t(check)}
              aside="w-16"
              bodyClassName="flex flex-col gap-1 text-sm"
            >
              <SkeletonLine width="w-full max-w-sm" />
              <SkeletonLine width="w-48" />
            </PanelSkeleton>
          ))}
        </div>
        <PanelSkeleton title={t("failedJobs")} aside="w-16" flush>
          <div className="px-3.5 py-3">
            <SkeletonLine className="text-sm" width="w-56" />
          </div>
        </PanelSkeleton>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {COUNTS.map((count) => (
            <PanelSkeleton key={count} title={t(count)} aside={null}>
              <div className="flex flex-col gap-1 text-sm">
                {slots(4).map((i) => (
                  <div key={i} className="flex justify-between gap-4">
                    <SkeletonLine width="w-16" />
                    <SkeletonLine width="w-8" />
                  </div>
                ))}
              </div>
            </PanelSkeleton>
          ))}
        </div>
      </Loading>
    </>
  );
}
