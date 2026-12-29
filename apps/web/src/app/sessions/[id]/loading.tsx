// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ClimateKept, FirstScreen } from "@/components/climate";
import { KeyFiguresSkeleton } from "@/components/key-figures";
import {
  ACTIONS,
  OPENING,
  OPENING_LEAD,
  OPENING_PICTURE,
  OPENING_TITLE,
  OPENING_WORDS,
} from "@/components/priorities";
import { Loading, Skeleton, SkeletonLine, slots } from "@/components/skeleton";
import { ContextBar } from "@/components/ui/context-bar";
import { Panel } from "@/components/ui/panel";
import { cn } from "@/lib/cn";
import { HIT } from "@/lib/hit";

const PAIR =
  "grid grid-cols-1 items-start gap-x-14 gap-y-7 sm:gap-y-9 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]";

/** A finding of the report, folded: its headline and its cost. */
function Folded() {
  return (
    <div className="border-t border-line-soft py-3 first:border-t-0">
      <SkeletonLine className="text-xl leading-snug" width="w-1/2" />
      <SkeletonLine className="text-sm sm:hidden" width="w-32" />
    </div>
  );
}

/**
 * A session report while it loads: the heading, the first priority with its rounds and the model's
 * place, what to do, the next priorities, then the key figures beside the matches, under the
 * context bar's place. Same columns as `SessionContext` and `Report`.
 */
export default async function SessionLoading() {
  const [t, advice] = await Promise.all([getTranslations("sessions"), getTranslations("advice")]);
  return (
    <>
      <ClimateKept />
      {/* The context bar's place, so that the report does not jump when it arrives. */}
      <ContextBar label={t("context.label")} className="max-sm:hidden">
        <div className="flex gap-2.5">
          {slots(3).map((i) => (
            <Skeleton key={i} className="h-5 w-24" />
          ))}
        </div>
      </ContextBar>
      <Loading className="flex flex-col gap-7 sm:gap-9">
        <FirstScreen map={null} className="-mt-6">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
            <Link
              href="/sessions"
              className={cn("text-sm text-muted-foreground hover:text-foreground", HIT)}
            >
              ← <span className="sm:hidden">{t("title")}</span>
              <span className="max-sm:hidden">{t("back")}</span>
            </Link>
            <Skeleton className="h-[34px] w-60 pointer-coarse:h-[50px]" />
          </div>
          <div className={OPENING}>
            <div className={OPENING_WORDS}>
              <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
                <SkeletonLine className="text-xl leading-tight" width="w-56" />
                <SkeletonLine className="text-sm sm:text-[0.9375rem]" width="w-80" />
              </div>
              <div>
                <SkeletonLine className={OPENING_TITLE} width="w-72" />
                <SkeletonLine className={OPENING_LEAD} width="w-full" />
                <SkeletonLine className="leading-snug sm:hidden" width="w-2/3" />
                <Skeleton className="mt-3 h-9 w-full sm:mt-4 sm:w-48 pointer-coarse:h-11" />
              </div>
              {/* Two matches: their name and their rounds (two rows of them on a phone). */}
              <div className="flex min-w-0 flex-col gap-3">
                <SkeletonLine className="text-sm" width="w-56" />
                {slots(2).map((key, i) => (
                  <div key={key} className="flex flex-col gap-2">
                    <SkeletonLine className="mb-2 text-sm" width="w-48" />
                    <Skeleton className="h-24 sm:h-16" />
                    {i === 0 && <Skeleton className="h-7 w-52 pointer-coarse:h-11" />}
                  </div>
                ))}
                <div className="flex flex-col gap-1.5 max-sm:hidden xl:flex-row xl:items-center xl:gap-x-3">
                  <SkeletonLine className="text-sm" width="w-80" />
                  <Skeleton className="h-8 w-48" />
                </div>
              </div>
            </div>
            <div className={cn(OPENING_PICTURE, "aspect-[4/3] sm:aspect-[16/9] lg:aspect-auto")} />
          </div>
        </FirstScreen>

        <Panel title={advice("actionsTitle")}>
          <div className={ACTIONS}>
            {slots(3).map((i) => (
              <div key={i}>
                <SkeletonLine width="w-48" />
                <SkeletonLine className="mt-0.5 text-sm" width="w-full" />
              </div>
            ))}
          </div>
        </Panel>

        <Panel title={advice("next")} flush>
          <Folded />
          <Folded />
        </Panel>

        <div className={PAIR}>
          <KeyFiguresSkeleton rows={4} />
          <Panel title={t("sessionMatches")}>
            {slots(2).map((i) => (
              <div
                key={i}
                className="border-t border-line-soft py-2 first:border-t-0 max-sm:hidden"
              >
                <SkeletonLine className="text-sm" width="w-32" />
                <SkeletonLine className="text-[0.8125rem]" width="w-40" />
              </div>
            ))}
          </Panel>
        </div>
      </Loading>
    </>
  );
}
