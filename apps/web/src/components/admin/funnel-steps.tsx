// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getLocale, getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import type { Locale } from "@/i18n/locale";
import { bars, share } from "@/lib/admin-funnel";
import type { FunnelStep } from "@/lib/api";
import { cn } from "@/lib/cn";
import { number, percent } from "@/lib/format";

/** The rows' columns from 1024 px: what the step is, its bar, its number, its share. */
export const STEP_GRID =
  "grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1.5 px-3.5 py-2.5 lg:grid-cols-[minmax(0,17rem)_minmax(0,1fr)_3.5rem_8.5rem] lg:items-center";

/**
 * One group of the way in: a row per step with its number, a bar out of the group's largest, and
 * its share of the step before, always beside the two numbers it comes from. A share on few is said
 * to be so, in words. On a phone, the bar and the share go under the step's name, each on
 * its own line: the bars keep one length to compare.
 */
export async function FunnelSteps({
  steps,
  notes,
}: {
  steps: FunnelStep[];
  /** What a step's row says under its name, when it has something to say. */
  notes: Partial<Record<FunnelStep["key"], ReactNode>>;
}) {
  const [t, locale] = await Promise.all([
    getTranslations("admin.funnel"),
    getLocale() as Promise<Locale>,
  ]);
  const lengths = bars(steps);
  return (
    <ol>
      {steps.map((step, i) => {
        const part = share(step.reached, step.of);
        return (
          <li
            key={step.key}
            className={cn(STEP_GRID, "border-t border-line-soft first:border-t-0")}
          >
            <div className="min-w-0">
              <p className="text-sm font-medium">{t(`steps.${step.key}`)}</p>
              {notes[step.key] && (
                <p className="text-xs text-muted-foreground">{notes[step.key]}</p>
              )}
            </div>
            <p className="text-right text-base font-semibold tabular-nums lg:order-3">
              {number(step.count, locale)}
            </p>
            <div
              aria-hidden="true"
              className="col-span-2 h-2 self-center overflow-hidden rounded-sm bg-muted lg:order-2 lg:col-span-1"
            >
              <div className="h-full bg-foreground/70" style={{ width: `${lengths[i]}%` }} />
            </div>
            <p className="col-span-2 text-xs text-muted-foreground tabular-nums empty:hidden lg:order-4 lg:col-span-1 lg:text-right lg:empty:block">
              {part && (
                <>
                  <span
                    className={cn("text-[0.8125rem]", !part.few && "font-semibold text-foreground")}
                  >
                    {percent(part.value, locale)}
                  </span>{" "}
                  <span className="whitespace-nowrap">
                    {t("share", {
                      reached: number(part.reached, locale),
                      of: number(part.of, locale),
                    })}
                  </span>{" "}
                  {part.few && (
                    <span className="lg:block">
                      <span aria-hidden="true" className="lg:hidden">
                        ·{" "}
                      </span>
                      {t("few")}
                    </span>
                  )}
                </>
              )}
            </p>
          </li>
        );
      })}
    </ol>
  );
}
