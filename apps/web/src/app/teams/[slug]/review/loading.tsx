// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import { Loading, PanelSkeleton, SkeletonLine, slots } from "@/components/skeleton";
import { TeamTitle } from "@/components/teams/team-skeletons";

/**
 * A team's review while it loads: the title and its lead, then the playlists beside the first
 * one's rounds, at the page's columns. What a member may change (the forms) comes with the page.
 */
export default async function TeamReviewLoading() {
  const t = await getTranslations("teamReview");
  return (
    <>
      <TeamTitle title={t("title")} />
      <div className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">{t("pageLead")}</p>
        <Loading className="grid items-start gap-4 lg:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
          <PanelSkeleton title={t("playlists")} aside="w-16" flush>
            <div className="py-1">
              {slots(3).map((i) => (
                <div
                  key={i}
                  className="flex items-baseline justify-between gap-3 px-3.5 py-2 text-sm"
                >
                  <SkeletonLine width="w-32" />
                  <SkeletonLine className="text-xs" width="w-14" />
                </div>
              ))}
            </div>
          </PanelSkeleton>
          <PanelSkeleton aside="w-16" flush>
            <div className="border-b border-line-soft px-3.5 py-2.5">
              <SkeletonLine className="text-sm" width="w-64 max-w-full" />
            </div>
            {slots(5).map((i) => (
              <div
                key={i}
                className="flex items-center gap-x-3 border-b border-line-soft px-3.5 py-2 last:border-b-0"
              >
                <SkeletonLine className="w-6 shrink-0 text-xs" width="w-3" />
                <div className="flex-1">
                  <SkeletonLine className="text-sm" width="w-40" />
                  <SkeletonLine className="text-xs" width="w-28" />
                </div>
              </div>
            ))}
          </PanelSkeleton>
        </Loading>
      </div>
    </>
  );
}
