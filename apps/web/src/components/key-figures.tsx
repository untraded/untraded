// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { FigureNote, gapText } from "@/components/gap-text";
import { Judged } from "@/components/judged";
import { PositionRuler, RulerKey } from "@/components/position-ruler";
import { SkeletonLine, slots } from "@/components/skeleton";
import { MetricLink } from "@/components/term";
import { Panel } from "@/components/ui/panel";
import type { Locale } from "@/i18n/locale";
import type { Comparison } from "@/lib/api";
import { cn } from "@/lib/cn";
import { deltaOf, metric } from "@/lib/format";
import { againstOf, judge } from "@/lib/judge";
import { metricName } from "@/lib/metric-docs-files";
import type { Who } from "@/lib/reference";
import { termOf } from "@/lib/terms";

/** A figure's row: four columns, the last one as wide as the longest verdict with its mark, over
 * what it compares with. On a phone
 * it stacks into two `LINE`s: the name and the value, then the ruler and the verdict. */
const ROW =
  "border-t border-line-soft py-1 first:border-t-0 sm:grid sm:grid-cols-[minmax(0,1.15fr)_5.5rem_minmax(7rem,1fr)_10.5rem] sm:items-center sm:gap-x-3 sm:py-2";
const LINE = "flex items-center gap-x-4 sm:contents";

/**
 * A session's key figures, one line each: its name, which opens its formula (and, beside a term a
 * new player may not know, what it means), its value over the
 * reference, where it stands among the reference's usual values, and the gap in words. The
 * reference is named with them (`reference`); the ruler's marks are told under them.
 */
export async function KeyFigures({
  figures,
  enough,
  rounds,
  locale,
  reference,
  who,
}: {
  figures: Comparison[];
  /** Whether there is a reference to compare with. */
  enough: boolean;
  /** The rounds of the session, which say whether a figure stands on enough cases. */
  rounds: number;
  locale: Locale;
  reference: ReactNode;
  /** Whom they are compared with, for each verdict to say it. */
  who: Who | null;
}) {
  const t = await getTranslations("sessions");
  const rows = figures.map((c) => {
    const compared = enough && c.reference !== null;
    const { where, trend, word } = judge(c, rounds);
    const name = metricName(c.metric_id, c.name, locale);
    const against = who && againstOf(word);
    return {
      c,
      name,
      compared,
      where: compared ? where : null,
      trend,
      word: t(word),
      against: against && t(`against.${against}`, { who }),
    };
  });
  return (
    <Panel title={t("keyFigures")}>
      <div className="mb-2">{reference}</div>
      <ul>
        {rows.map(({ c, name, compared, where, trend, word, against }) => {
          const value = metric(c.session, c.unit, c.basis, locale);
          const usual = metric(c.reference, c.unit, c.basis, locale);
          const gap = gapText(t, deltaOf(c, locale), c.better, trend);
          return (
            <li key={c.metric_id} className={ROW}>
              <div className={LINE}>
                <span className="min-w-0 flex-1 text-sm">
                  <span className="font-medium">
                    <MetricLink id={c.metric_id} name={name} term={termOf(c.metric_id)} />
                  </span>
                  <FigureNote
                    notes={[
                      c.basis === "per_round" && t("perRound"),
                      compared && c.better === "lower" && t("lowerBetter"),
                    ]}
                    className="block text-[0.8125rem] text-muted-foreground"
                  />
                </span>
                {/* On a phone, the value and its reference hold on one line. */}
                <span className="shrink-0 text-right max-sm:flex max-sm:flex-row-reverse max-sm:items-baseline max-sm:gap-2">
                  <span className="block font-heading text-xl leading-tight font-semibold tabular-nums">
                    {value}
                  </span>
                  <span className="block text-[0.8125rem] whitespace-nowrap text-muted-foreground tabular-nums">
                    {compared ? t("vsReference", { value: usual }) : t("noReference")}
                  </span>
                </span>
              </div>
              {compared && (
                <div className={LINE}>
                  <span className={cn("min-w-0 flex-1 max-sm:-ml-2", !where && "max-sm:hidden")}>
                    {where && (
                      <PositionRuler
                        position={where}
                        tone={trend}
                        label={t("rulerLabel", {
                          name,
                          value,
                          reference: usual,
                          zone: against ? `${word} ${against}` : word,
                          gap,
                        })}
                      />
                    )}
                  </span>
                  <span className="block shrink-0 text-right text-[0.8125rem] leading-snug tabular-nums max-sm:max-w-[62%]">
                    {/* The gap says which way the number went; the word and its mark judge it. */}
                    <Judged trend={trend} className="font-semibold">
                      {word}
                    </Judged>{" "}
                    <span className="block text-muted-foreground">
                      {against && `${against}, `}
                      <span className="whitespace-nowrap">{gap}</span>
                    </span>
                  </span>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {rows.some((row) => row.where) && (
        <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 border-t border-line-soft pt-2.5 text-sm text-muted-foreground">
          <RulerKey mark="value">{t("rulerDot")}</RulerKey>
          <RulerKey mark="median">{t("rulerMedian")}</RulerKey>
          <RulerKey mark="band">{t("rulerBand")}</RulerKey>
          <li>{t("rightBetter")}</li>
        </ul>
      )}
    </Panel>
  );
}

/** The key figures on their way, as `KeyFigures` lays them out. */
export async function KeyFiguresSkeleton({ rows }: { rows: number }) {
  const t = await getTranslations("sessions");
  return (
    <Panel title={t("keyFigures")}>
      <SkeletonLine className="mb-2 text-sm" width="w-64" />
      {slots(rows).map((i) => (
        <div key={i} className={ROW}>
          <div className={cn(LINE, "justify-between")}>
            <SkeletonLine className="text-sm" width="w-32" />
            <span className="flex flex-row-reverse items-baseline gap-2 sm:grid sm:justify-items-end sm:gap-0">
              <SkeletonLine className="text-xl leading-tight" width="w-12" />
              <SkeletonLine className="text-[0.8125rem]" width="w-14" />
            </span>
          </div>
          <div className={cn(LINE, "justify-between")}>
            <SkeletonLine className="h-7" width="w-full" />
            <span className="flex shrink-0 flex-col items-end text-[0.8125rem] leading-snug">
              <SkeletonLine width="w-24" />
              <SkeletonLine width="w-36" />
            </span>
          </div>
        </div>
      ))}
    </Panel>
  );
}
