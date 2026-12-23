// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import { Loading, PanelSkeleton, Skeleton, SkeletonLine } from "@/components/skeleton";

/** The preferences, whose names are known before the page: tone, language, theme. */
const PREFERENCES = ["tone", "language", "theme"] as const;

/** A setting's row: its name and hint, its control at the right. Same as the page's `Row`. */
function RowSkeleton({ title, hint }: { title?: string; hint?: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 border-t border-line-soft px-3.5 py-3 first:border-t-0">
      <div className="min-w-0">
        {title ? (
          <h3 className="text-sm font-semibold">{title}</h3>
        ) : (
          <SkeletonLine className="text-sm" width="w-32" />
        )}
        {hint ? (
          <p className="text-[0.8125rem] text-muted-foreground">{hint}</p>
        ) : (
          <SkeletonLine className="text-[0.8125rem]" width="w-56" />
        )}
      </div>
      <Skeleton className="h-[34px] w-36 rounded-md" />
    </div>
  );
}

/**
 * The settings while they load: the title, the preferences (their names known, their choices on
 * their way), then the consent, the follow-up of the matches and the account, as for a player who
 * gave their consent (the common case). The install row, shown only where the browser can
 * install the app, the notifications, which an instance may not offer, and the erasure, at the end
 * of the page, wait for it.
 */
export default async function SettingsLoading() {
  const t = await getTranslations("settings");
  return (
    <section className="flex max-w-3xl flex-col gap-3.5">
      <h1 className="mb-2 text-2xl font-semibold md:text-[1.75rem]">{t("title")}</h1>
      <Loading className="flex flex-col gap-3.5">
        <PanelSkeleton title={t("preferences")} note={t("lead")} flush>
          {PREFERENCES.map((key) => (
            <RowSkeleton key={key} title={t(key)} hint={t(`${key}Hint`)} />
          ))}
        </PanelSkeleton>
        <PanelSkeleton title={t("consentTitle")} aside={null} flush>
          <div className="flex flex-col gap-3 px-3.5 py-3">
            <SkeletonLine className="text-sm" width="w-72 max-w-full" />
            <Skeleton className="h-[38px] rounded-md" />
          </div>
          <RowSkeleton />
          <div className="flex flex-col items-start gap-2.5 border-t border-line-soft px-3.5 py-3">
            <SkeletonLine className="text-[0.8125rem]" width="w-full max-w-prose" />
            <SkeletonLine className="text-[0.8125rem]" width="w-64" />
            <Skeleton className="h-9 w-40 rounded-md" />
          </div>
        </PanelSkeleton>
        <PanelSkeleton title={t("followTitle")} aside={null} flush>
          <div className="px-3.5 py-3">
            <SkeletonLine className="text-sm" width="w-80 max-w-full" />
          </div>
        </PanelSkeleton>
        <PanelSkeleton title={t("account")} aside={null}>
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
            <SkeletonLine className="text-sm" width="w-48" />
            <Skeleton className="h-9 w-36 rounded-md" />
          </div>
        </PanelSkeleton>
      </Loading>
    </section>
  );
}
