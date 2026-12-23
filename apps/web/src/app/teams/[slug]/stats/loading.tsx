// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import { Loading, PanelSkeleton, Skeleton, SkeletonLine, slots } from "@/components/skeleton";
import { TeamTitle } from "@/components/teams/team-skeletons";
import { MIN_ROUNDS } from "@/components/teams/team-stats-view";

/** The filters, their names known before the page, and how many choices each draws. */
const FILTERS = [
  { key: "period", chips: 5 },
  { key: "type", chips: 3 },
  { key: "map", chips: 5 },
] as const;

/** The four panels side by side on wide screens, whose names are known before the page. */
const PANELS = ["sites", "economy", "postPlant", "retakes"] as const;

/**
 * A team's stats while they load: the title and its lead, the filters (their choices on their
 * way), the summary, what stands out, then the four panels two by two and the trade network, as the page.
 */
export default async function TeamStatsLoading() {
  const [t, teams, f] = await Promise.all([
    getTranslations("teamStats"),
    getTranslations("teams"),
    getTranslations("teamFindings"),
  ]);
  return (
    <>
      <TeamTitle title={teams("stats")} />
      <section className="flex flex-col gap-4" aria-label={teams("stats")}>
        <p className="max-w-prose text-sm text-muted-foreground">
          {t("pageLead", { min: MIN_ROUNDS })}
        </p>
        <Loading className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            {FILTERS.map((filter) => (
              <div key={filter.key} className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-xs text-muted-foreground">{t(filter.key)}</span>
                <div className="flex flex-wrap gap-1">
                  {slots(filter.chips).map((i) => (
                    <Skeleton key={i} className="h-7 w-16 rounded-sm" />
                  ))}
                </div>
              </div>
            ))}
          </div>
          <SkeletonLine className="text-sm" width="w-56" />
          <PanelSkeleton title={f("standout")} aside="w-32">
            {slots(2).map((i) => (
              <SkeletonLine key={i} className="text-sm" width="w-72 max-w-full" />
            ))}
          </PanelSkeleton>
          <div className="grid gap-4 lg:grid-cols-2">
            {PANELS.map((panel) => (
              <PanelSkeleton key={panel} title={t(panel)} aside="w-20">
                <SkeletonLine className="mb-2 text-xs" width="w-64 max-w-full" />
                {slots(3).map((i) => (
                  <div
                    key={i}
                    className="flex items-center justify-between gap-3 border-t border-line-soft py-1.5 text-sm first:border-t-0"
                  >
                    <SkeletonLine width="w-24" />
                    <SkeletonLine width="w-16" />
                  </div>
                ))}
              </PanelSkeleton>
            ))}
          </div>
          <PanelSkeleton title={t("trades")} aside="w-20">
            <Skeleton className="h-40 rounded-md" />
          </PanelSkeleton>
        </Loading>
      </section>
    </>
  );
}
