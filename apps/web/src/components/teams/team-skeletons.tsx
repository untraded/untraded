// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getLocale } from "next-intl/server";
import { clockRoom } from "@/components/match/match-cells";
import { SkeletonLine, slots } from "@/components/skeleton";
import { TEAM_MATCH_COLUMNS } from "@/components/teams/team-match-row";
import type { Locale } from "@/i18n/locale";
import { cn } from "@/lib/cn";

/**
 * The parts of the team's pages while they load, at the real parts' paddings and text sizes, so
 * nothing moves when the page replaces them. A team's name is never known before its page: its
 * place is a placeholder.
 */

/** The title of a team's page: the team's name (on its way) or the page's own, `mb-5` above
 * the page as on every team page. */
export function TeamTitle({ title }: { title?: string }) {
  return title ? (
    <h1 className="mb-5 text-2xl font-semibold break-words md:text-[1.75rem]">{title}</h1>
  ) : (
    <SkeletonLine className="mb-5 text-2xl md:text-[1.75rem]" width="w-56" />
  );
}

/**
 * Rows of the team's matches, as `TeamMatchRow` lays them out: in a narrow list the map and the
 * score, then when and the mode, then the players; in a wide one (`@3xl` of the list) one line in the columns of the heads. The
 * parent is the size container (`@container`), as on the page.
 */
export async function TeamMatchRowsSkeleton({ rows }: { rows: number }) {
  const clock = clockRoom((await getLocale()) as Locale);
  return (
    <div>
      {slots(rows).map((i) => (
        <div
          key={i}
          className={cn(
            "grid min-h-[2.875rem] grid-cols-[3.75rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 border-t border-line-soft py-1.5 first:border-t-0",
            TEAM_MATCH_COLUMNS,
            clock,
          )}
        >
          <span className="col-start-1 row-span-2 row-start-1 h-10 @3xl:col-start-3 @3xl:row-span-1" />
          <SkeletonLine
            className="col-start-2 row-start-2 text-xs @3xl:col-span-2 @3xl:col-start-1 @3xl:row-start-1 @3xl:text-sm"
            width="w-24"
          />
          <SkeletonLine className="col-start-2 row-start-1 @3xl:col-start-4" width="w-24" />
          <SkeletonLine
            className="col-start-3 row-start-1 text-right @3xl:col-start-5 @3xl:text-left"
            width="w-16"
          />
          <SkeletonLine
            className="col-start-3 row-start-2 text-right text-xs @3xl:col-start-6 @3xl:row-start-1 @3xl:text-left @3xl:text-sm"
            width="w-12"
          />
          <SkeletonLine
            className="col-span-2 col-start-2 row-start-3 text-xs @3xl:col-span-1 @3xl:col-start-7 @3xl:row-start-1 @3xl:text-sm"
            width="w-48 max-w-full"
          />
        </div>
      ))}
    </div>
  );
}
