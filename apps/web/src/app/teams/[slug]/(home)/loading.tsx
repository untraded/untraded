// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import { HeroSkeleton } from "@/components/hero";
import { Loading, PanelSkeleton, SkeletonLine, slots } from "@/components/skeleton";
import { TeamMatchRowsSkeleton } from "@/components/teams/team-skeletons";

/**
 * A team's home while it loads: its first screen (the team's name over the first thing to work on),
 * then the next ones beside what works, and its latest matches beside its roster, at the page's columns (a role that reads the matches,
 * the common case).
 */
export default async function TeamHomeLoading() {
  const [t, f] = await Promise.all([getTranslations("teams"), getTranslations("teamFindings")]);
  return (
    <Loading className="flex flex-col gap-9">
      <HeroSkeleton height="page" above />
      <div className="grid grid-cols-1 gap-x-14 gap-y-9 lg:grid-cols-2 lg:items-start">
        {(["next", "strengths"] as const).map((panel) => (
          <PanelSkeleton key={panel} title={f(panel)} aside="w-24" flush>
            {slots(2).map((i) => (
              <div key={i} className="border-t border-line-soft py-3 first:border-t-0">
                <SkeletonLine className="text-[0.9375rem]" width="w-40" />
                <SkeletonLine className="mt-0.5 text-sm" width="w-64 max-w-full" />
              </div>
            ))}
          </PanelSkeleton>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-x-14 gap-y-9 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)] lg:items-start">
        <PanelSkeleton title={t("recent")} aside="w-40" flush>
          <div className="@container">
            <TeamMatchRowsSkeleton rows={5} />
          </div>
          <div className="border-t border-line-soft py-2.5 text-sm">
            <SkeletonLine width="w-32" />
          </div>
        </PanelSkeleton>
        <PanelSkeleton title={t("roster")} note={t("members")}>
          <div className="flex flex-col gap-2.5">
            <div>
              <SkeletonLine className="text-xs" width="w-20" />
              <SkeletonLine className="mt-1 text-sm" width="w-56 max-w-full" />
            </div>
            <SkeletonLine className="text-xs" width="w-full" />
          </div>
        </PanelSkeleton>
      </div>
    </Loading>
  );
}
