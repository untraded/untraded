// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import { AdminHeader } from "@/components/admin/admin-header";
import { Loading, PanelSkeleton, Skeleton, SkeletonLine, slots } from "@/components/skeleton";
import { getMe } from "@/lib/api";

/** The form's fields: their labels and help, known before the page. */
const FIELDS = [
  { label: "teamName", help: null },
  { label: "teamSlug", help: "teamSlugHelp" },
  { label: "teamOwner", help: "teamOwnerHelp" },
] as const;

/**
 * The admin's teams while they load: the bar with its tabs, the form that creates a team (its
 * three fields and the button, in its grid), then the teams' table, its head and its rows.
 */
export default async function AdminTeamsLoading() {
  // Nothing of the admin for anyone else: Next sends a loading file's output with the page
  // even when the layout answers 404 (`admin/layout.tsx`). `getMe` is the layout's own answer.
  if (!(await getMe())?.admin) return <Loading>{null}</Loading>;
  const t = await getTranslations("admin");
  return (
    <>
      <AdminHeader current="teams">
        <SkeletonLine width="w-20" />
      </AdminHeader>
      <Loading className="flex flex-col gap-4">
        <PanelSkeleton title={t("createTeam")} aside={null}>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,14rem)_minmax(0,12rem)_minmax(0,14rem)_auto] lg:items-start">
            {FIELDS.map((field) => (
              <div key={field.label} className="flex flex-col gap-1">
                <span className="text-sm font-medium">{t(field.label)}</span>
                <Skeleton className="h-9 rounded-md" />
                {field.help && (
                  <span className="text-xs text-muted-foreground">{t(field.help)}</span>
                )}
              </div>
            ))}
            <Skeleton className="h-9 w-24 rounded-md lg:mt-6" />
          </div>
        </PanelSkeleton>
        <PanelSkeleton title={t("teams")} aside="w-20" flush>
          <div className="border-b border-line-soft px-3.5 py-1.5 text-xs">
            <SkeletonLine width="w-full" />
          </div>
          {slots(3).map((i) => (
            <div
              key={i}
              className="flex items-center justify-between gap-4 border-t border-line-soft px-3.5 py-2.5 text-sm first:border-t-0"
            >
              <SkeletonLine width="w-36" />
              <SkeletonLine className="text-[0.8125rem]" width="w-24" />
            </div>
          ))}
        </PanelSkeleton>
      </Loading>
    </>
  );
}
