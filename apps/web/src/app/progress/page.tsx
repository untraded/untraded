// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { FollowUpList, FollowUpSkeleton } from "@/components/follow-up";
import { Legend } from "@/components/progress/legend";
import { type ChartPoint, ProgressChart } from "@/components/progress/progress-chart";
import { Loading } from "@/components/skeleton";
import { ContextBar } from "@/components/ui/context-bar";
import { Panel } from "@/components/ui/panel";
import type { Locale } from "@/i18n/locale";
import { findSession, sessionsBack } from "@/lib/api";
import { cn } from "@/lib/cn";
import {
  DIRECTION_ARROW,
  delta,
  direction,
  gapPercent,
  gapTrend,
  isShare,
  metric,
  relative,
  shortDay,
  shownDifference,
  style,
  trendClass,
} from "@/lib/format";
import {
  change,
  geometry,
  inPeriod,
  KEY_FIGURES,
  NARROW,
  PERIODS,
  periodDays,
  pickPeriod,
  type Series,
  series,
  WIDE,
} from "@/lib/progress";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("progress"))("title") };
}

/** The short names the lists use for the key figures (`matches`). */
const NAMES: Record<(typeof KEY_FIGURES)[number], string> = {
  "rating.untraded": "urating",
  "base.adr": "adr",
  "base.kast": "kast",
  "trade.untraded_deaths": "untraded",
};

/**
 * The player's key figures session after session against their reference, over a period (the
 * last 10 sessions, 30 days, 3 months or all), then the previous priorities and their indicator.
 * The period is the page's context: it sits in the context bar, with the sessions it holds and
 * the legend, since it governs all four panels at once (and stays in view on wide screens).
 */
export default async function Progress({
  searchParams,
}: {
  searchParams: Promise<{ period?: string }>;
}) {
  const period = pickPeriod((await searchParams).period);
  const now = Date.now();
  const days = periodDays(period);
  const all = await sessionsBack(
    days === null ? null : now - days * 86_400_000,
    period === "last10" ? 10 : null,
  );
  if (!all) redirect("/");
  const t = await getTranslations("progress");
  const m = await getTranslations("matches");
  const s = await getTranslations("sessions");
  const locale = (await getLocale()) as Locale;
  const timeZone = await getTimeZone();
  const sessions = inPeriod(all, period, now);
  const first = sessions[0];
  const last = sessions.at(-1);

  return (
    <>
      <ContextBar label={t("context")}>
        <nav
          aria-label={t("period")}
          className="inline-flex shrink-0 overflow-hidden rounded-sm border border-border"
        >
          {PERIODS.map((p) => (
            <Link
              key={p}
              href={p === "days30" ? "/progress" : `/progress?period=${p}`}
              aria-current={p === period ? "page" : undefined}
              className={cn(
                "flex h-8 items-center border-l border-border px-3 text-[0.8125rem] first:border-l-0 hover:bg-muted xl:h-7 xl:px-2.5 xl:text-xs",
                p === period && "bg-highlight-soft font-semibold hover:bg-highlight-soft",
              )}
            >
              {t(`periods.${p}`)}
            </Link>
          ))}
        </nav>
        {first && last && (
          <span className="text-[0.8125rem] text-muted-foreground tabular-nums xl:min-w-0 xl:truncate">
            {t("range", {
              count: sessions.length,
              from: shortDay(first.started_at, locale, timeZone),
              to: shortDay(last.started_at, locale, timeZone),
            })}
          </span>
        )}
        <Legend you={t("you")} reference={t("reference")} />
      </ContextBar>
      <section className="flex flex-col gap-4">
        <header className="flex flex-col gap-1.5">
          <h1 className="text-2xl font-semibold md:text-[1.75rem]">{t("title")}</h1>
          <p className="max-w-prose text-sm text-muted-foreground">{t("lead")}</p>
        </header>

        {sessions.length === 0 ? (
          <p className="rounded-lg border border-border bg-card px-3.5 py-3 text-muted-foreground">
            {all.length === 0 ? t("noSession") : t("noSessionInPeriod")}
          </p>
        ) : (
          <div className="grid gap-3.5 md:grid-cols-2">
            {KEY_FIGURES.map((id) => {
              const line = series(sessions, id);
              return line ? (
                <FigureCard
                  key={id}
                  line={line}
                  name={m(NAMES[id])}
                  perRound={line.basis === "per_round" ? s("perRound") : null}
                  locale={locale}
                  timeZone={timeZone}
                />
              ) : null;
            })}
          </div>
        )}

        <Panel title={t("priorities")}>
          {/* One priority's size: the usual case, and the panel ends the page, so a report with
              none (one line) or more only moves what is below it, which is nothing. */}
          <Suspense
            fallback={
              <Loading announce={false}>
                <FollowUpSkeleton rows={1} />
              </Loading>
            }
          >
            <PreviousPriorities session={all[0]?.id ?? null} locale={locale} />
          </Suspense>
        </Panel>
      </section>
    </>
  );
}

/** The previous priorities and their indicator, from the newest session's report: an extra the
 * page stands without, streamed so the figures do not wait on it. */
async function PreviousPriorities({ session, locale }: { session: string | null; locale: Locale }) {
  const latest = session ? await findSession(session) : null;
  if (latest && latest.follow_up.length > 0) {
    return <FollowUpList items={latest.follow_up} locale={locale} />;
  }
  const t = await getTranslations("progress");
  return <p className="text-sm text-muted-foreground">{t("noPriority")}</p>;
}

async function FigureCard({
  line,
  name,
  perRound,
  locale,
  timeZone,
}: {
  line: Series;
  name: string;
  perRound: string | null;
  locale: Locale;
  timeZone: string;
}) {
  const t = await getTranslations("progress");
  const format = (value: number | null) => metric(value, line.unit, line.basis, locale);
  const { digits } = style(line.unit, line.basis);
  // The change from the first session to the last, judged and written from the values as the
  // card shows them (so that it never contradicts them), signed as the number moves: in points
  // between two shares, else in the unit with its share of the first value said as such
  // ("+0.05 (+5 %)").
  const shown = line.points.map((p) => ({
    ...p,
    value: p.value === null ? null : Number(p.value.toFixed(digits)),
  }));
  const moved = change(shown, line.better);
  const trend = gapTrend(moved);
  const newest = line.points.at(-1);
  const values = shown.flatMap((p) => (p.value === null ? [] : [p.value]));
  const measured = values.length;
  const first = values[0] ?? null;
  const last = values.at(-1) ?? null;
  const units = delta(shownDifference(last, first, digits), line.unit, line.basis, locale);
  const movedText = isShare(line.unit, line.basis)
    ? units
    : `${units} (${gapPercent(relative(last, first), locale)})`;
  const points: ChartPoint[] = line.points.map((p) => {
    const date = shortDay(p.startedAt, locale, timeZone);
    const reference = p.reference === null ? null : t("ref", { value: format(p.reference) });
    // Judged on the two values as the card shows them, as the arrow is.
    const share =
      p.value === null || p.reference === null || line.better === "neutral"
        ? null
        : relative(Number(p.value.toFixed(digits)), Number(p.reference.toFixed(digits)));
    const gap = share === null ? null : share * (line.better === "lower" ? -1 : 1);
    return {
      date,
      value: format(p.value),
      reference,
      trend: gap === null ? null : gapTrend(gap),
      arrow: DIRECTION_ARROW[direction(shownDifference(p.value, p.reference, digits), digits)],
    };
  });
  const wide = measured > 1 ? geometry(line.points, WIDE) : null;
  const narrow = measured > 1 ? geometry(line.points, NARROW) : null;
  const label = t("chart", {
    name,
    count: line.points.length,
    from: points[0]?.value ?? "",
    to: points.at(-1)?.value ?? "",
  });
  return (
    <Panel
      className="@container"
      bodyClassName="px-3.5 pt-2.5 pb-2"
      title={
        <>
          {name}
          {perRound && (
            <span className="ml-1.5 text-xs font-normal text-muted-foreground">{perRound}</span>
          )}
        </>
      }
      aside={
        moved !== null && (
          // The change over the period, signed as the number moves; its word and colour say
          // whether that is better: never the colour alone.
          <span className={cn("whitespace-nowrap tabular-nums", trendClass(trend))}>
            {trend === "same"
              ? t("stable")
              : t(trend === "better" ? "betterBy" : "worseBy", { gap: movedText })}
          </span>
        )
      }
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="text-2xl font-semibold tabular-nums">{format(newest?.value ?? null)}</span>
        <span className="text-[0.8125rem] text-muted-foreground tabular-nums">
          {t("latest")}
          {newest?.reference !== null &&
            newest?.reference !== undefined &&
            ` · ${t("ref", { value: format(newest.reference) })}`}
        </span>
      </div>
      {wide && narrow ? (
        // Drawn at the card's width (a container query), so the axes keep a readable size; the
        // table says the same to screen readers.
        <div>
          {[narrow, wide].map((g) => (
            <div key={g.width} className={g === wide ? "hidden @md:block" : "@md:hidden"}>
              <ProgressChart
                geometry={g}
                points={points}
                ticks={g.ticks.map((tick) => format(tick.value))}
              />
            </div>
          ))}
          {/* `sr-only` on the table itself does not hide it: a table grows to its content, and the
              page then scrolls sideways on phones. */}
          <div className="sr-only">
            <table>
              <caption>{label}</caption>
              <thead>
                <tr>
                  <th scope="col">{t("date")}</th>
                  <th scope="col">{t("you")}</th>
                  <th scope="col">{t("reference")}</th>
                </tr>
              </thead>
              <tbody>
                {points.map((p, i) => (
                  <tr key={line.points[i]?.sessionId}>
                    <th scope="row">{p.date}</th>
                    <td>{p.value}</td>
                    <td>{p.reference ?? "–"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <p className="py-6 text-[0.8125rem] text-muted-foreground">{t("tooFew")}</p>
      )}
    </Panel>
  );
}
