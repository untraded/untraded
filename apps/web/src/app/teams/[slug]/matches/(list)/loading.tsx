// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import { Loading, PanelSkeleton } from "@/components/skeleton";
import { TeamMatchHeads } from "@/components/teams/team-match-row";
import { TeamMatchRowsSkeleton, TeamTitle } from "@/components/teams/team-skeletons";

/** Rows of the two periods drawn while loading (a recent day, then the rest of the week). */
const PERIODS = [3, 5];

/**
 * A team's matches while they load: the title and its lead, then a panel per period (its band
 * with the period and its record, the column names in a wide list, then its rows), as the page.
 */
export default async function TeamMatchesLoading() {
  const [teams, tm] = await Promise.all([getTranslations("teams"), getTranslations("teamMatches")]);
  return (
    <>
      <TeamTitle title={teams("matches")} />
      <section className="flex flex-col gap-4" aria-label={teams("matches")}>
        <p className="max-w-prose text-sm text-muted-foreground">{tm("pageLead")}</p>
        <Loading className="flex flex-col gap-4">
          {PERIODS.map((rows) => (
            <PanelSkeleton key={rows} aside="w-32" flush>
              <div className="@container">
                <TeamMatchHeads />
                <TeamMatchRowsSkeleton rows={rows} />
              </div>
            </PanelSkeleton>
          ))}
        </Loading>
      </section>
    </>
  );
}
