// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import { MatchFilterBarSkeleton } from "@/components/match/match-filter-bar";
import { Loading, PanelSkeleton, SkeletonLine } from "@/components/skeleton";
import { TeamMatchHeads } from "@/components/teams/team-match-row";
import { TeamMatchRowsSkeleton } from "@/components/teams/team-skeletons";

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
      <section className="flex flex-col gap-5" aria-label={teams("matches")}>
        <div className="flex flex-wrap items-baseline gap-x-5 gap-y-2">
          <h1 className="text-2xl font-semibold break-words md:text-[1.75rem]">
            {teams("matches")}
          </h1>
          <SkeletonLine className="text-sm sm:text-[0.9375rem]" width="w-20" />
          <p className="max-w-prose basis-full text-muted-foreground">{tm("pageLead")}</p>
        </div>
        <Loading className="@container flex flex-col gap-6">
          {PERIODS.map((rows, i) => (
            <PanelSkeleton key={rows} aside="w-32" flush>
              {i === 0 && <TeamMatchHeads />}
              <TeamMatchRowsSkeleton rows={rows} />
            </PanelSkeleton>
          ))}
        </Loading>
      </section>
    </>
  );
}
