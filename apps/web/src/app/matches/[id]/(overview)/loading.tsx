// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import {
  MatchContextSkeleton,
  RatingSkeleton,
  ReviewSkeleton,
  RoundsSkeleton,
  SelfNormSkeleton,
  SidesSkeleton,
  TeamSkeleton,
} from "@/components/match/match-skeletons";
import { Loading, SkeletonLine } from "@/components/skeleton";

/** The match page while it loads: the context bar's place, the back link, the match against the
 * player's previous matches beside what to review, the rounds, then the player's panels beside
 * both teams, laid out as the page (a ready match the player played, the common case). Same
 * columns and paddings as the page and `MatchContext`. */
export default async function MatchLoading() {
  const t = await getTranslations("match");
  return (
    <>
      <MatchContextSkeleton label={t("context.label")} />
      <Loading className="flex flex-col gap-6">
        <div className="flex flex-wrap items-baseline gap-x-5 gap-y-2">
          <Link href="/matches" className="text-[0.8125rem] text-link underline underline-offset-3">
            {t("back")}
          </Link>
          <SkeletonLine className="text-[0.8125rem]" width="w-24" />
        </div>
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
          <SelfNormSkeleton />
          <ReviewSkeleton title={t("review.title")} />
        </div>
        <RoundsSkeleton title={t("rounds")} />
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
          <div className="flex min-w-0 flex-col gap-6">
            <RatingSkeleton title={t("rating.title")} />
            <SidesSkeleton title={t("bySide")} />
          </div>
          <div className="flex min-w-0 flex-col gap-3.5">
            <TeamSkeleton />
            <TeamSkeleton />
          </div>
        </div>
      </Loading>
    </>
  );
}
