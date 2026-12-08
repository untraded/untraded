// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import { Loading, PanelSkeleton, Skeleton, SkeletonLine, slots } from "@/components/skeleton";

/**
 * A team's roles while they load: the title and the way back, then the permissions' panel, a
 * line per permission (its name, its sentence, a mark per role). The other panels depend on the
 * roles themselves: they come with the page.
 */
export default async function TeamRolesLoading() {
  const t = await getTranslations("teams");
  return (
    <>
      <h1 className="mb-1 text-2xl font-semibold break-words md:text-[1.75rem]">
        {t("roleEditor.title")}
      </h1>
      <SkeletonLine className="mb-5 text-[0.8125rem]" width="w-40" />
      <Loading className="flex flex-col gap-4">
        <PanelSkeleton title={t("roleEditor.matrix")} aside="w-20" flush>
          {slots(9).map((i) => (
            <div
              key={i}
              className="flex items-center justify-between gap-4 border-t border-line-soft px-3.5 py-2 text-sm first:border-t-0"
            >
              <div className="min-w-0 flex-1">
                <SkeletonLine width="w-36" />
                <SkeletonLine className="text-xs" width="w-56 max-w-full" />
              </div>
              <Skeleton className="h-4 w-24 shrink-0 rounded-sm md:w-80" />
            </div>
          ))}
        </PanelSkeleton>
      </Loading>
    </>
  );
}
