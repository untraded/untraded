// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import { MatchFilterBarSkeleton } from "@/components/match/match-filter-bar";
import { Loading, PanelSkeleton, SkeletonLine } from "@/components/skeleton";
import { TeamMatchHeads } from "@/components/teams/team-match-row";
import { TeamMatchRowsSkeleton, TeamTitle } from "@/components/teams/team-skeletons";

/** Rows of the two periods drawn while loading (a recent day, then the rest of the week). */
const PERIODS = [3, 5];

/**
 * A team's matches while they load: the filters, the title and its lead, the column names in a wide
 * list, then a panel per period (its band with the period and its record, then its rows), as the
 * page.
 */
export default async function TeamMatchesLoading() {
  const [teams, tm] = await Promise.all([getTranslations("teams"), getTranslations("teamMatches")]);
  return (
    <>
      <MatchFilterBarSkeleton />
      <TeamTitle title={teams("matches")} />
      <section className="flex flex-col gap-4" aria-label={teams("matches")}>
        <p className="max-w-prose text-sm text-muted-foreground">{tm("pageLead")}</p>
        <SkeletonLine className="-mt-2 text-[0.8125rem]" width="w-20" />
        <Loading className="@container flex flex-col gap-4">
          <TeamMatchHeads />
          {PERIODS.map((rows) => (
            <PanelSkeleton key={rows} aside="w-32" flush>
              <TeamMatchRowsSkeleton rows={rows} />
            </PanelSkeleton>
          ))}
        </Loading>
      </section>
    </>
  );
}
