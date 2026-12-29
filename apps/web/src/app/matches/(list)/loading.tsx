// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import { MATCH_HEADS } from "@/components/match/match-cells";
import { MatchFilterBarSkeleton } from "@/components/match/match-filter-bar";
import { Loading, PanelSkeleton, Skeleton, SkeletonLine, slots } from "@/components/skeleton";
import { cn } from "@/lib/cn";

/** Rows of the two periods drawn while loading (a recent day, then the rest of the week). */
const PERIODS = [3, 5];

/**
 * The match list while it loads: the filters, the title with the count and the upload button, then a
 * panel per period (its name and its record, then its rows; the column names over the first ones on
 * wide screens). A row is two lines beside the map's model on a phone, one line on wide screens, as
 * on the page.
 */
export default async function MatchesLoading() {
  const t = await getTranslations("matches");
  return (
    <>
      <MatchFilterBarSkeleton />
      <Loading className="flex flex-col gap-5">
        <div className="flex flex-wrap items-baseline gap-x-5 gap-y-2">
          <h1 className="text-2xl font-semibold md:text-[1.75rem]">{t("title")}</h1>
          <SkeletonLine className="text-sm sm:text-[0.9375rem]" width="w-20" />
          <Skeleton className="ml-auto h-9 w-40 self-center" />
        </div>
        <div className="@container flex flex-col gap-6">
          {PERIODS.map((rows, i) => (
            <PanelSkeleton key={rows} aside="w-32" flush>
              {i === 0 && (
                <div className={cn(MATCH_HEADS, "hidden border-b border-line-soft @4xl:block")}>
                  <SkeletonLine width="w-full" />
                </div>
              )}
              {slots(rows).map((row) => (
                <div
                  key={row}
                  className="grid min-h-[2.875rem] grid-cols-[3.75rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 border-t border-line-soft py-1.5 first:border-t-0"
                >
                  <Skeleton className="row-span-2 h-10 @4xl:row-span-1" />
                  <SkeletonLine className="font-semibold" width="w-28" />
                  <SkeletonLine width="w-20" />
                  <SkeletonLine className="text-[0.8125rem] @4xl:hidden" width="w-24" />
                  <SkeletonLine className="text-[0.8125rem] @4xl:hidden" width="w-20" />
                </div>
              ))}
            </PanelSkeleton>
          ))}
        </div>
      </Loading>
    </>
  );
}
