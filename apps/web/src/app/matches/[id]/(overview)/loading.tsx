// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import { MatchHeader, MatchHeaderSkeleton } from "@/components/match/match-header";
import {
  RatingSkeleton,
  ReviewSkeleton,
  RoundsSkeleton,
  SelfNormSkeleton,
  SidesSkeleton,
  TeamSkeleton,
} from "@/components/match/match-skeletons";
import { Loading } from "@/components/skeleton";
import type { Locale } from "@/i18n/locale";
import { knownMatch } from "@/lib/known-match";

/** The match page while it loads: the header with the way back, the real one when the layout already
 * has the match (a page opened as a document), then the match against the
 * player's previous matches beside what to review, the rounds, then the player's panels beside
 * both teams, laid out as the page (a ready match the player played, the common case). Same
 * columns and paddings as the page and `MatchHeader`. */
export default async function MatchLoading() {
  const t = await getTranslations("match");
  const match = knownMatch();
  const back = { href: "/matches", label: t("back") };
  return (
    <>
      {match ? (
        <MatchHeader
          match={match}
          back={back}
          locale={(await getLocale()) as Locale}
          timeZone={await getTimeZone()}
        />
      ) : (
        <MatchHeaderSkeleton back={back} />
      )}
      <Loading className="flex flex-col gap-7 sm:gap-9">
        <div className="grid grid-cols-1 items-start gap-x-14 gap-y-7 sm:gap-y-9 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
          <SelfNormSkeleton />
          <ReviewSkeleton title={t("review.title")} />
        </div>
        <RoundsSkeleton title={t("rounds")} />
        <div className="grid grid-cols-1 items-start gap-x-14 gap-y-7 sm:gap-y-9 lg:grid-cols-[minmax(0,1fr)_24rem]">
          <div className="flex min-w-0 flex-col gap-7 sm:gap-9">
            <RatingSkeleton title={t("rating.title")} />
            <SidesSkeleton title={t("bySide")} />
          </div>
          <div className="flex min-w-0 flex-col gap-7">
            <TeamSkeleton />
            <TeamSkeleton />
          </div>
        </div>
      </Loading>
    </>
  );
}
