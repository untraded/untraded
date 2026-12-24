// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import { AdminHeader } from "@/components/admin/admin-header";
import { STEP_GRID } from "@/components/admin/funnel-steps";
import { Loading, PanelSkeleton, Skeleton, SkeletonLine, slots } from "@/components/skeleton";
import { getMe } from "@/lib/api";
import { cn } from "@/lib/cn";

/**
 * The sign-up page while it loads: the bar with its tabs (the periods on their way), the two groups
 * of steps, then who came back.
 */
export default async function AdminFunnelLoading() {
  // Nothing of the admin for anyone else: Next sends a loading file's output with the page
  // even when the layout answers 404 (`admin/layout.tsx`). `getMe` is the layout's own answer.
  if (!(await getMe())?.admin) return <Loading>{null}</Loading>;
  const t = await getTranslations("admin.funnel");
  return (
    <>
      <AdminHeader current="funnel">
        <Skeleton className="h-7 w-56 rounded-sm" />
      </AdminHeader>
      <Loading className="flex flex-col gap-4">
        <PanelSkeleton title={t("visitsTitle")} note={t("visitsNote")} flush>
          <Rows count={4} />
        </PanelSkeleton>
        <PanelSkeleton title={t("accountsTitle")} aside="w-40" flush>
          <Rows count={5} />
        </PanelSkeleton>
        <PanelSkeleton title={t("returnedTitle")} aside="w-40">
          <SkeletonLine className="text-xl" width="w-24" />
          <SkeletonLine className="mt-1 text-sm" width="w-72" />
        </PanelSkeleton>
      </Loading>
    </>
  );
}

function Rows({ count }: { count: number }) {
  return (
    <>
      <div className="border-b border-line-soft px-3.5 py-2">
        <SkeletonLine className="text-xs" width="w-80" />
        <SkeletonLine className="text-xs" width="w-64" />
      </div>
      {slots(count).map((i) => (
        <div key={i} className={cn(STEP_GRID, "border-t border-line-soft first:border-t-0")}>
          <div>
            <SkeletonLine className="text-sm" width="w-36" />
            <SkeletonLine className="text-xs" width="w-44" />
          </div>
          <SkeletonLine className="text-base lg:order-3 lg:justify-self-end" width="w-8" />
          <Skeleton className="col-span-2 h-2 self-center rounded-sm lg:order-2 lg:col-span-1" />
          <SkeletonLine
            className="col-span-2 text-xs lg:order-4 lg:col-span-1 lg:justify-self-end"
            width="w-20"
          />
        </div>
      ))}
    </>
  );
}
