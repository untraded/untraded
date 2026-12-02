// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { SkeletonLine, slots } from "@/components/skeleton";
import { TEAM_MATCH_COLUMNS } from "@/components/teams/team-match-row";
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
export function TeamMatchRowsSkeleton({ rows }: { rows: number }) {
  return (
    <div>
      {slots(rows).map((i) => (
        <div
          key={i}
          className={cn(
            "grid grid-cols-[minmax(0,1fr)_auto_1rem] gap-x-3 gap-y-1 border-t border-line-soft px-3.5 py-2.5 first:border-t-0 @3xl:px-4 @3xl:py-2",
            TEAM_MATCH_COLUMNS,
          )}
        >
          <SkeletonLine
            className="col-start-1 row-start-2 text-xs @3xl:row-start-1 @3xl:text-sm"
            width="w-24"
          />
          <SkeletonLine className="col-start-1 row-start-1 @3xl:col-start-2" width="w-24" />
          <SkeletonLine
            className="col-start-2 row-start-1 text-right @3xl:col-start-3 @3xl:text-left"
            width="w-16"
          />
          <SkeletonLine
            className="col-start-2 row-start-2 text-right text-xs @3xl:col-start-4 @3xl:row-start-1 @3xl:text-left @3xl:text-sm"
            width="w-12"
          />
          <SkeletonLine
            className="col-span-2 col-start-1 row-start-3 text-xs @3xl:col-span-1 @3xl:col-start-5 @3xl:row-start-1 @3xl:text-sm"
            width="w-48 max-w-full"
          />
        </div>
      ))}
    </div>
  );
}
