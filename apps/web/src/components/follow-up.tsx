// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTimeZone, getTranslations } from "next-intl/server";
import { JudgedMark } from "@/components/judged";
import { Skeleton, SkeletonLine, slots } from "@/components/skeleton";
import { Sparkline } from "@/components/sparkline";
import { MetricLink } from "@/components/term";
import type { Locale } from "@/i18n/locale";
import type { FollowUp, SessionReport } from "@/lib/api";
import { cn } from "@/lib/cn";
import { metric, shortDay, type Trend, trend } from "@/lib/format";
import { HIT } from "@/lib/hit";
import { comparedWith, type Judgement, standingOf } from "@/lib/judge";
import { type Who, whoOf } from "@/lib/reference";

/** Has the indicator of a previous priority moved the right way since that session? */
export const followTrend = (item: FollowUp): Trend => trend(comparedWith(item, item.then));

/**
 * The mark of a previous priority. A check asks for both: better than before and not behind the
 * reference (`standing`, `standingOf()`). A cross too: worse, and behind. Anything between gets a
 * neutral one, since the words say two things: a check beside "still behind" read as a contradiction
 * of the report's own cross. So does what is not judged against the reference.
 */
export function followMark(item: FollowUp, standing: Judgement | null): Trend {
  return markOf(item.then === null ? null : followTrend(item), standing);
}

/** The same, of any figure that `moved` and stands somewhere. */
export function markOf(moved: Trend | null, standing: Judgement | null): Trend {
  if (moved === null || !standing || unplaced(standing)) return "same";
  if (moved === "better" && standing.trend !== "worse") return "better";
  return moved === "worse" && standing.trend === "worse" ? "worse" : "same";
}

/** Whether the figure rests on too little to be placed. */
const unplaced = ({ word }: Judgement): boolean => word === "few" || word === "rare";

/** Where a figure stands against the reference, which is named, after how it `moved`: "still behind
 * FACEIT players (0.16)". Without `who`, a plain "your reference". */
export function standingText(
  t: Awaited<ReturnType<typeof getTranslations<"advice">>>,
  standing: Judgement,
  moved: Trend | null,
  who: Who | null,
  reference: string,
): string {
  if (unplaced(standing)) return t("followStanding.few");
  return t(`followStanding.${standing.trend}`, {
    who: who ?? "unknown",
    link: moved === null ? "alone" : moved === standing.trend ? "and" : "still",
    reference,
  });
}

/** Where a previous priority stands, in one sentence: against the session before, then against the
 * reference, each named. `null` when it was not measured this time. */
function verdictOf(
  item: FollowUp,
  standing: Judgement | null,
  who: Who | null,
  locale: Locale,
  t: Awaited<ReturnType<typeof getTranslations<"advice">>>,
): string | null {
  if (item.now === null) return null;
  const moved = item.then === null ? null : followTrend(item);
  const said: string[] = moved ? [t(`followMoved.${moved}`)] : [];
  if (standing && (who || unplaced(standing))) {
    const reference = metric(item.reference, item.unit, item.basis, locale);
    said.push(standingText(t, standing, moved, who, reference));
  }
  return said.length > 0 ? said.join(", ") : null;
}

/** A verdict after its mark, which stays on its first line. */
export function Verdict({ mark, children }: { mark: Trend; children: string }) {
  return (
    <span className="flex items-start gap-1.5">
      <span aria-hidden="true" className="flex h-[1lh] shrink-0 items-center">
        {mark === "same" ? (
          <span className="mx-[3px] size-1.5 rounded-full bg-muted-foreground forced-colors:bg-[CanvasText]" />
        ) : (
          <JudgedMark trend={mark} />
        )}
      </span>
      <span>{children}</span>
    </span>
  );
}

/**
 * The previous priorities of a session's report: their name, a line, before → now, then what that is
 * worth against the session before and against the report's own reference. Under them, which sessions
 * the figures and the line cover. `compact` puts the line at the right of the words (the home page
 * and the report). A priority whose figure the page already draws (`above`: its metric, and the id
 * of its panel) gets the way to it, not a second curve.
 */
export async function FollowUpList({
  report,
  locale,
  compact = false,
  above = {},
}: {
  report: Pick<SessionReport, "follow_up" | "metrics" | "rounds" | "reference">;
  locale: Locale;
  compact?: boolean;
  above?: Record<string, string>;
}) {
  const [t, timeZone] = await Promise.all([getTranslations("advice"), getTimeZone()]);
  const items = report.follow_up;
  const who = whoOf(report.reference);
  const told = items.find(
    (item) => !above[item.indicator] && item.then !== null && item.now !== null,
  );
  const [before, latest] = told?.history.slice(-2) ?? [];
  const sessions = told?.history.length ?? 0;
  return (
    <>
      <ul className="flex flex-col">
        {items.map((item) => {
          const format = (value: number | null) => metric(value, item.unit, item.basis, locale);
          const standing = standingOf(item, report);
          const mark = followMark(item, standing);
          const verdict = verdictOf(item, standing, who, locale, t);
          // The rule's label is not a metric's name: its indicator's formula is behind it.
          const label = <MetricLink id={item.indicator} name={t(`rules.${item.rule_id}.label`)} />;
          const place = above[item.indicator];
          if (place) {
            return (
              <li
                key={item.rule_id}
                className="flex flex-wrap items-baseline justify-between gap-x-3 border-t border-line-soft py-2.5 text-sm first:border-t-0 first:pt-0"
              >
                <span>{label}</span>
                <a href={`#${place}`} className={cn("text-link underline underline-offset-3", HIT)}>
                  {t("followAbove")}
                </a>
              </li>
            );
          }
          const values = (
            <span className="text-muted-foreground tabular-nums">
              {format(item.then)} →{" "}
              <span className="font-semibold text-foreground">
                {item.now === null ? t("followMissing") : format(item.now)}
              </span>
            </span>
          );
          const history = item.history.map((point) => point.value);
          if (compact) {
            return (
              <li
                key={item.rule_id}
                className="grid grid-cols-[minmax(0,1fr)_3.5rem] items-center gap-x-3 border-t border-line-soft py-2 first:border-t-0 first:pt-0"
              >
                <div className="text-sm">
                  <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <span>{label}</span>
                    {values}
                  </span>
                  {verdict && <Verdict mark={mark}>{verdict}</Verdict>}
                </div>
                <Sparkline values={history} trend={mark} />
              </li>
            );
          }
          return (
            <li
              key={item.rule_id}
              className="flex flex-col gap-1 border-t border-line-soft py-2.5 text-sm first:border-t-0 first:pt-0"
            >
              <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span>{label}</span>
                {values}
              </span>
              <Sparkline values={history} trend={mark} className="h-8" />
              {verdict && <Verdict mark={mark}>{verdict}</Verdict>}
            </li>
          );
        })}
      </ul>
      {before && latest && (
        <p className="mt-1 text-sm text-muted-foreground">
          {t("followSpan", {
            from: shortDay(before.started_at, locale, timeZone),
            to: shortDay(latest.started_at, locale, timeZone),
          })}
          {sessions > 2 && ` ${t("followCurve", { count: sessions })}`}
        </p>
      )}
    </>
  );
}

/** `rows` previous priorities on their way, as `FollowUpList` lays them out. */
export function FollowUpSkeleton({ rows, compact = false }: { rows: number; compact?: boolean }) {
  return (
    <div className="flex flex-col">
      {slots(rows).map((i) =>
        compact ? (
          <div
            key={i}
            className="grid grid-cols-[minmax(0,1fr)_3.5rem] items-center gap-x-3 border-t border-line-soft py-2 first:border-t-0 first:pt-0"
          >
            <div className="text-sm">
              <div className="flex justify-between gap-x-3">
                <SkeletonLine width="w-32" />
                <SkeletonLine width="w-20" />
              </div>
              <SkeletonLine width="w-64 max-w-full" />
            </div>
            <Skeleton className="h-6" />
          </div>
        ) : (
          <div
            key={i}
            className="flex flex-col gap-1 border-t border-line-soft py-2.5 first:border-t-0 first:pt-0"
          >
            <div className="flex justify-between gap-2 text-sm">
              <SkeletonLine width="w-40" />
              <SkeletonLine width="w-20" />
            </div>
            <Skeleton className="h-8" />
            <SkeletonLine className="text-sm" width="w-72 max-w-full" />
          </div>
        ),
      )}
    </div>
  );
}
