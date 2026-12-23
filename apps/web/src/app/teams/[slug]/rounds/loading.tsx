// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import {
  Loading,
  PanelSkeleton,
  RowsSkeleton,
  Skeleton,
  SkeletonLine,
  slots,
} from "@/components/skeleton";
import { TeamTitle } from "@/components/teams/team-skeletons";

/** A team's rounds while they load: the title and its lead, the filters (a button on a phone),
 * the summary, then the list, as the page. */
export default async function TeamRoundsLoading() {
  const t = await getTranslations("teamRounds");
  return (
    <>
      <TeamTitle title={t("title")} />
      <section className="flex flex-col gap-4" aria-label={t("title")}>
        <p className="max-w-prose text-sm text-muted-foreground">{t("lead")}</p>
        <Loading className="flex flex-col gap-4">
          <Skeleton className="h-9 w-28 rounded-md md:hidden" />
          <div className="hidden gap-x-3 gap-y-2 md:grid md:grid-cols-[repeat(auto-fill,minmax(9rem,1fr))]">
            {slots(11).map((i) => (
              <div key={i} className="flex flex-col gap-1">
                <SkeletonLine className="text-xs" width="w-16" />
                <Skeleton className="h-8 rounded-md" />
              </div>
            ))}
          </div>
          <SkeletonLine className="text-sm" width="w-56" />
          <PanelSkeleton title={t("title")} aside="w-24" flush>
            <RowsSkeleton rows={12} />
          </PanelSkeleton>
        </Loading>
      </section>
    </>
  );
}
