// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { TITLE, YourSessionSkeleton } from "@/components/formulas/context";
import { Loading, PanelSkeleton, SkeletonLine, slots } from "@/components/skeleton";
import { ContextBar } from "@/components/ui/context-bar";
import { getMe } from "@/lib/api";
import { cn } from "@/lib/cn";
import { HIT } from "@/lib/hit";

/** The facts of the context bar, whose names are known before the formula. */
const FACTS = ["family", "version", "unit", "better"] as const;

/** The definition's lines: a paragraph of four, the last shorter. */
const LINES = ["w-full", "w-full", "w-11/12", "w-2/3"];

/**
 * One formula while it loads: the context bar (the name and id on their way, the four facts'
 * names), the way back, then the definition and the parameters in the reading column beside the
 * implementation and the history, at the page's columns, and the place of the player's value.
 */
export default async function FormulaLoading() {
  const [t, c, me] = await Promise.all([
    getTranslations("formulas"),
    getTranslations("formulas.context"),
    // Already read by the layout for this request.
    getMe().catch(() => null),
  ]);
  return (
    <>
      <ContextBar label={t("context.label")}>
        <div className={TITLE}>
          <SkeletonLine className="text-lg leading-tight" width="w-40" />
          <SkeletonLine className="text-xs" width="w-24" />
        </div>
        <dl className="flex flex-wrap gap-x-5 gap-y-1.5 xl:shrink-0 xl:flex-nowrap">
          {FACTS.map((fact) => (
            <div key={fact} className="grid leading-tight">
              <dt className="text-[0.6875rem] text-muted-foreground">{c(fact)}</dt>
              <dd>
                <SkeletonLine className="text-[0.8125rem]" width="w-14" />
              </dd>
            </div>
          ))}
        </dl>
        {me && <YourSessionSkeleton />}
      </ContextBar>
      <Loading className="flex flex-col gap-4">
        <nav aria-label={t("context.trail")} className="text-[0.8125rem] text-muted-foreground">
          <Link href="/formulas" className={cn("hover:text-foreground", HIT)}>
            <span aria-hidden="true">←</span> {t("back")}
          </Link>
        </nav>
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,40rem)_18.75rem] lg:gap-6">
          <div className="flex min-w-0 flex-col gap-4">
            <PanelSkeleton
              title={t("definition")}
              aside={null}
              bodyClassName="flex flex-col gap-1.5 py-3.5"
            >
              {slots(LINES.length).map((key, i) => (
                <SkeletonLine
                  key={key}
                  className="text-[0.9375rem] leading-relaxed"
                  width={LINES[i]}
                />
              ))}
            </PanelSkeleton>
            <PanelSkeleton title={t("parameters")} note={t("default")} flush>
              {slots(2).map((i) => (
                <div
                  key={i}
                  className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 border-t border-line-soft py-2.5 text-sm first:border-t-0"
                >
                  <SkeletonLine className="text-[0.8125rem]" width="w-40" />
                  <SkeletonLine width="w-10" />
                  <SkeletonLine
                    className="col-span-2 leading-relaxed"
                    width="w-full max-w-[56ch]"
                  />
                </div>
              ))}
            </PanelSkeleton>
          </div>
          <aside className="flex min-w-0 flex-col gap-4">
            <PanelSkeleton
              title={t("implementation.title")}
              aside={null}
              bodyClassName="flex flex-col gap-2.5 text-sm"
            >
              <SkeletonLine className="text-xs" width="w-24" />
              <SkeletonLine width="w-40" />
            </PanelSkeleton>
            <PanelSkeleton title={t("history")} aside={null} flush>
              <div className="py-2 text-sm">
                <SkeletonLine className="leading-relaxed" width="w-48" />
              </div>
            </PanelSkeleton>
          </aside>
        </div>
      </Loading>
    </>
  );
}
