// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import {
  MatchContextSkeleton,
  RoundsSkeleton,
  TeamSkeleton,
} from "@/components/match/match-skeletons";
import { Loading, PanelSkeleton, SkeletonLine, slots } from "@/components/skeleton";

/**
 * A team's match while it loads: the context bar's place (without the player's ratings, which a
 * team's match has not), the way back, the rounds, both teams side by side, then the review, a
 * fold per round. Laid out as the page for a ready match, the common case.
 */
export default async function TeamMatchLoading() {
  const [t, review] = await Promise.all([getTranslations("match"), getTranslations("teamReview")]);
  return (
    <>
      <MatchContextSkeleton label={t("context.label")} ratings={false} />
      <Loading className="flex flex-col gap-6">
        <div className="flex flex-wrap items-baseline gap-x-5 gap-y-2">
          <SkeletonLine className="text-[0.8125rem]" width="w-32" />
          <SkeletonLine className="text-[0.8125rem]" width="w-24" />
        </div>
        <RoundsSkeleton title={t("rounds")} />
        <div className="grid items-start gap-3.5 lg:grid-cols-2">
          <TeamSkeleton />
          <TeamSkeleton />
        </div>
        <PanelSkeleton title={review("title")} aside="w-36" flush>
          <p className="border-b border-line-soft px-3.5 py-2 text-xs text-muted-foreground">
            {review("lead")}
          </p>
          {slots(6).map((i) => (
            <div key={i} className="border-t border-line-soft px-3.5 py-2.5 first:border-t-0">
              <SkeletonLine className="text-sm" width="w-48" />
            </div>
          ))}
        </PanelSkeleton>
      </Loading>
    </>
  );
}
