// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import { MatchHeaderSkeleton } from "@/components/match/match-header";
import { RoundsSkeleton, TeamSkeleton } from "@/components/match/match-skeletons";
import { Loading, PanelSkeleton, SkeletonLine, slots } from "@/components/skeleton";

/**
 * A team's match while it loads: the header with the way back, the rounds, both teams side by side, then the review, a
 * fold per round. Laid out as the page for a ready match, the common case.
 */
export default async function TeamMatchLoading() {
  const [t, tm, review] = await Promise.all([
    getTranslations("match"),
    getTranslations("teamMatches"),
    getTranslations("teamReview"),
  ]);
  return (
    <>
      <MatchHeaderSkeleton back={{ label: tm("back") }} />
      <Loading className="flex flex-col gap-9">
        <RoundsSkeleton title={t("rounds")} />
        <div className="grid grid-cols-1 items-start gap-x-14 gap-y-9 lg:grid-cols-2">
          <TeamSkeleton />
          <TeamSkeleton />
        </div>
        <PanelSkeleton title={review("title")} aside="w-36" flush>
          <p className="border-b border-line-soft py-2 text-xs text-muted-foreground">
            {review("lead")}
          </p>
          {slots(6).map((i) => (
            <div key={i} className="border-t border-line-soft py-2.5 first:border-t-0">
              <SkeletonLine className="text-sm" width="w-48" />
            </div>
          ))}
        </PanelSkeleton>
      </Loading>
    </>
  );
}
