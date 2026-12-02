// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { ChevronRight } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import { Loading, Skeleton, SkeletonLine } from "@/components/skeleton";
import type { Locale } from "@/i18n/locale";
import { metricCatalog } from "@/lib/metric-docs-files";

/**
 * The formulas while they load: the title and its lead, the search and the count, then each
 * family's band, folded as the page opens them (the families are read from the repository's
 * documents, kept in memory: no call to the API), then the conventions' band.
 */
export default async function FormulasLoading() {
  const [t, locale] = await Promise.all([
    getTranslations("formulas"),
    getLocale() as Promise<Locale>,
  ]);
  const { families } = metricCatalog(locale);
  return (
    <section className="flex flex-col gap-4">
      <header className="flex flex-col gap-1.5">
        <h1 className="text-2xl font-semibold md:text-[1.75rem]">{t("title")}</h1>
        <p className="max-w-[56ch] text-sm text-pretty text-muted-foreground">{t("lead")}</p>
      </header>
      <Loading className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <div className="flex w-full max-w-md items-center gap-2">
            <Skeleton className="h-9 flex-1 rounded-md" />
            <Skeleton className="h-9 w-24 rounded-md" />
          </div>
          <SkeletonLine className="text-[0.8125rem]" width="w-56" />
        </div>
        <div className="flex flex-col gap-2">
          {families.map((family) => (
            <Band key={family.prefix} title={family.title} count />
          ))}
        </div>
        <Band title={t("conventions")} />
        <p className="text-xs text-muted-foreground">{t("source")}</p>
      </Loading>
    </section>
  );
}

/** A family's folded band, as `FoldPanel` draws it closed: the chevron, the title, the count. */
function Band({ title, count = false }: { title: string; count?: boolean }) {
  return (
    <div className="rounded-lg border border-border bg-card">
      <div className="flex min-h-10 items-center gap-2.5 rounded-[3px] bg-panel-head px-3.5 py-1.5">
        <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <h2 className="text-[0.8125rem] font-semibold">{title}</h2>
        {count && <SkeletonLine className="ml-auto text-xs" width="w-16" />}
      </div>
    </div>
  );
}
