// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import { Loading, Skeleton, SkeletonLine } from "@/components/skeleton";
import { ContextBar } from "@/components/ui/context-bar";
import { HABIT_FAMILIES } from "@/lib/habits";

/** The habits page while it loads: the context bar, the title and its lead, then one panel per
 * family with a habit's sentence, its comparison and its rounds. */
export default async function HabitsLoading() {
  const t = await getTranslations("habits");
  return (
    <>
      <ContextBar label={t("context")} wrap>
        <SkeletonLine className="text-[0.8125rem]" width="w-56" />
        <SkeletonLine className="text-[0.8125rem]" width="w-52" />
        <Skeleton className="h-8 w-56 max-w-full shrink-0 rounded-sm xl:h-7 xl:w-48" />
      </ContextBar>
      <Loading className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <h1 className="text-2xl font-semibold md:text-[1.75rem]">{t("title")}</h1>
          <p className="max-w-prose text-sm text-muted-foreground">{t("lead", { days: 30 })}</p>
        </div>
        {HABIT_FAMILIES.map((family) => (
          <div key={family} className="rounded-lg border border-border bg-card">
            <div className="flex min-h-10 items-center rounded-t-[3px] border-b border-border bg-panel-head px-3.5 py-1.5">
              <h2 className="text-[0.8125rem] font-semibold">{t(`families.${family}`)}</h2>
            </div>
            <div className="flex flex-col gap-3 px-4 py-4 sm:px-5">
              <SkeletonLine className="text-[1.0625rem]" width="w-full max-w-xl" />
              <SkeletonLine className="text-[0.8125rem]" width="w-40" />
              <Skeleton className="h-16 w-full rounded-md" />
            </div>
          </div>
        ))}
      </Loading>
    </>
  );
}
