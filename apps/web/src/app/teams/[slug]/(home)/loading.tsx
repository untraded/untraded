// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import { Loading, PanelSkeleton, Skeleton, SkeletonLine, slots } from "@/components/skeleton";
import { TeamMatchRowsSkeleton, TeamTitle } from "@/components/teams/team-skeletons";

/**
 * A team's home while it loads: the team's name on its way, then its latest matches beside its
 * roster, at the page's columns (a role that reads the matches, the common case).
 */
export default async function TeamHomeLoading() {
  const t = await getTranslations("teams");
  return (
    <>
      <TeamTitle />
      <Loading className="grid gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] lg:items-start">
        <PanelSkeleton title={t("recent")} aside="w-40" flush>
          <div className="@container">
            <TeamMatchRowsSkeleton rows={5} />
          </div>
          <div className="border-t border-line-soft px-4 py-2.5 text-[0.8125rem]">
            <SkeletonLine width="w-32" />
          </div>
        </PanelSkeleton>
        <PanelSkeleton title={t("roster")} note={t("members")} flush>
          <div className="border-b border-line-soft px-3.5 py-2 text-xs">
            <SkeletonLine width="w-full" />
            <SkeletonLine width="w-40" />
          </div>
          <div className="px-3.5 pt-3 pb-1">
            <SkeletonLine className="text-xs" width="w-20" />
          </div>
          <div className="pb-2">
            {slots(5).map((i) => (
              <div key={i} className="flex items-center gap-3 px-3.5 py-1.5 text-sm">
                <Skeleton className="size-7 shrink-0 rounded-sm" />
                <SkeletonLine width="w-28" />
                <SkeletonLine className="ml-auto text-xs" width="w-14" />
              </div>
            ))}
          </div>
        </PanelSkeleton>
      </Loading>
    </>
  );
}
