// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import { Loading, PanelSkeleton, SkeletonLine, slots } from "@/components/skeleton";
import { TeamMatchRowsSkeleton, TeamTitle } from "@/components/teams/team-skeletons";

/**
 * A team's home while it loads: the team's name on its way, then what to work on beside what works,
 * and its latest matches beside its roster, at the page's columns (a role that reads the matches,
 * the common case).
 */
export default async function TeamHomeLoading() {
  const [t, f] = await Promise.all([getTranslations("teams"), getTranslations("teamFindings")]);
  return (
    <>
      <TeamTitle />
      <Loading className="grid gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] lg:items-start">
        {(["work", "strengths"] as const).map((panel) => (
          <PanelSkeleton key={panel} title={f(panel)} aside="w-24" flush>
            {slots(2).map((i) => (
              <div key={i} className="border-t border-line-soft px-3.5 py-3 first:border-t-0">
                <SkeletonLine className="text-[0.9375rem]" width="w-40" />
                <SkeletonLine className="mt-0.5 text-sm" width="w-64 max-w-full" />
              </div>
            ))}
          </PanelSkeleton>
        ))}
        <PanelSkeleton title={t("recent")} aside="w-40" flush>
          <div className="@container">
            <TeamMatchRowsSkeleton rows={5} />
          </div>
          <div className="border-t border-line-soft px-3.5 py-2.5 text-[0.8125rem]">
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
      </Loading>
    </>
  );
}
