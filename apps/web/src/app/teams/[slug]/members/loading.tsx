// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import { Loading, PanelSkeleton, Skeleton, SkeletonLine, slots } from "@/components/skeleton";
import { TeamTitle } from "@/components/teams/team-skeletons";

/** The members' columns from 1280 px, as on the page. */
const COLUMNS = "xl:grid-cols-[minmax(10rem,1fr)_12rem_17rem_6rem]";

/** A control's name, above it below 1280 px where the list has no column names. */
const CAPTION = "mb-1 block text-xs text-muted-foreground xl:hidden";

/**
 * A team's members while they load: the title, then the members' list, its column names on wide
 * screens and its rows (name, role, roster, action; two columns on a tablet, one on a phone). The
 * invitations and the rest depend on the member's role: they come with the page.
 */
export default async function TeamMembersLoading() {
  const t = await getTranslations("teams");
  return (
    <>
      <TeamTitle title={t("members")} />
      <Loading className="flex flex-col gap-4">
        <PanelSkeleton title={t("members")} aside="w-20" flush>
          <div
            className={`hidden gap-4 border-b border-line-soft px-3.5 py-1.5 text-xs xl:grid ${COLUMNS}`}
          >
            <SkeletonLine width="w-full" />
          </div>
          {slots(5).map((i) => (
            <div
              key={i}
              className={`grid gap-x-4 gap-y-2.5 border-t border-line-soft px-3.5 py-3 text-sm first:border-t-0 sm:grid-cols-2 xl:items-center ${COLUMNS}`}
            >
              <div className="flex items-center gap-3">
                <Skeleton className="size-8 shrink-0 rounded-sm" />
                <div>
                  <SkeletonLine width="w-28" />
                  <SkeletonLine className="text-xs" width="w-20" />
                </div>
              </div>
              <div>
                <span className={CAPTION}>{t("role")}</span>
                <Skeleton className="h-8 w-40 rounded-md" />
              </div>
              <div>
                <span className={CAPTION}>{t("roster")}</span>
                <Skeleton className="h-8 w-56 max-w-full rounded-md" />
              </div>
              <Skeleton className="h-8 w-20 rounded-md" />
            </div>
          ))}
        </PanelSkeleton>
      </Loading>
    </>
  );
}
