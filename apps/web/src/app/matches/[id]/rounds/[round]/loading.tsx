// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import { VIEWER_COLUMNS } from "@/components/replay/layout";
import { Loading, Skeleton, SkeletonLine, slots } from "@/components/skeleton";
import { ContextBar } from "@/components/ui/context-bar";

/**
 * A round's page while it loads: the context bar's place (the round's title and result, the
 * breadcrumb, the previous and next buttons), then the viewer as it is laid out (the square map
 * with its controls, the two sides beside it on a computer and below it on a narrower screen). Same columns
 * and paddings as `RoundView` and `ReplayViewer`.
 */
export default async function RoundLoading() {
  const t = await getTranslations("viewer");
  return (
    <>
      <ContextBar label={t("context")} wrap>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <SkeletonLine className="text-lg leading-tight" width="w-28" />
          <SkeletonLine className="text-sm" width="w-56" />
        </div>
        <SkeletonLine className="text-[0.8125rem]" width="w-52" />
        <div className="flex gap-1.5 lg:ml-auto">
          <Skeleton className="h-7 w-24 rounded-sm" />
          <Skeleton className="h-7 w-24 rounded-sm" />
        </div>
      </ContextBar>
      <Loading className={VIEWER_COLUMNS}>
        <div className="overflow-hidden rounded-lg border border-border bg-card">
          <Skeleton className="mx-auto aspect-square w-full rounded-none md:max-lg:max-w-(--map)" />
          <div className="flex flex-col gap-3 border-t border-border px-3 py-2.5">
            <div className="flex justify-between">
              <Skeleton className="h-7 w-24 rounded-sm" />
              <Skeleton className="h-7 w-36 rounded-sm" />
            </div>
            <Skeleton className="h-1 rounded-full" />
          </div>
        </div>
        <div className="@container flex min-w-0 flex-col gap-3">
          <div className="grid gap-3 @2xl:grid-cols-2">
            {[0, 1].map((side) => (
              <div key={side} className="rounded-lg border border-border bg-card">
                <div className="flex min-h-10 items-center rounded-t-[3px] border-b border-border bg-panel-head px-3.5 py-1.5">
                  <SkeletonLine className="text-[0.8125rem]" width="w-20" />
                </div>
                <div className="flex flex-col gap-2 px-3 py-2.5">
                  {slots(5).map((i) => (
                    <SkeletonLine key={i} className="text-[0.8125rem]" width="w-full" />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </Loading>
    </>
  );
}
