// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import { Loading, PanelSkeleton, Skeleton, SkeletonLine, slots } from "@/components/skeleton";
import { ContextBar } from "@/components/ui/context-bar";

/**
 * A team's stratbook while it loads: the context bar with the title and the maps on their way,
 * then the lineups' panel, its filters and a few cards (a thumbnail, a title, its tags), and the
 * strats' and the execs' panels with theirs. What a member may change comes with the page.
 */
export default async function TeamStratbookLoading() {
  const t = await getTranslations("stratbook");
  return (
    <>
      <ContextBar label={t("context")} wrap>
        <h1 className="text-lg leading-tight font-semibold xl:shrink-0">{t("title")}</h1>
        <div aria-hidden="true" className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-xs text-muted-foreground">{t("maps")}</span>
          {slots(3).map((i) => (
            <Skeleton key={i} className="h-7 w-20 rounded-sm" />
          ))}
        </div>
      </ContextBar>
      <Loading>
        <PanelSkeleton title={t("lineups.title")} aside="w-16" flush>
          <div className="flex flex-col gap-2 border-b border-line-soft px-3.5 py-3">
            {slots(3).map((i) => (
              <Skeleton key={i} className="h-7 w-64 max-w-full rounded-sm" />
            ))}
          </div>
          <div className="grid gap-2 p-2.5 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {slots(6).map((i) => (
              <div
                key={i}
                className="flex items-start gap-3 rounded-md border border-border bg-card p-2.5"
              >
                <Skeleton className="aspect-video w-28 shrink-0 rounded-sm" />
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <SkeletonLine className="text-sm leading-snug" width="w-40 max-w-full" />
                  <Skeleton className="h-5 w-32 max-w-full rounded-sm" />
                  <SkeletonLine className="text-xs" width="w-24" />
                </div>
              </div>
            ))}
          </div>
        </PanelSkeleton>
        {(["strat", "exec"] as const).map((type) => (
          <PanelSkeleton key={type} title={t(`plans.${type}.title`)} aside="w-16" flush>
            <div className="grid gap-2 p-2.5 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
              {slots(3).map((i) => (
                <div
                  key={i}
                  className="flex flex-col gap-1.5 rounded-md border border-border bg-card p-2.5"
                >
                  <SkeletonLine className="text-sm leading-snug" width="w-40 max-w-full" />
                  <Skeleton className="h-5 w-24 max-w-full rounded-sm" />
                  <SkeletonLine className="text-xs" width="w-28" />
                </div>
              ))}
            </div>
          </PanelSkeleton>
        ))}
      </Loading>
    </>
  );
}
