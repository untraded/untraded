// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import { Suspense } from "react";
import {
  FollowUpList,
  FollowUpSkeleton,
  markOf,
  standingText,
  Verdict,
} from "@/components/follow-up";
import { FigureNote } from "@/components/gap-text";
import { LoadFailed } from "@/components/load-failed";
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
  direction,
  gapTrend,
  metric,
  shortDay,
  shownDifference,
  style,
  type Trend,
} from "@/lib/format";
import type { Judgement } from "@/lib/judge";
import {
  change,
  changeWord,
  curvesAbove,
  geometry,
  hasCurve,
  inPeriod,
  KEY_FIGURES,
  NARROW,
  PERIODS,
  type Period,
  periodDays,
  pickPeriod,
  placeOf,
  type Series,
  series,
  WIDE,
} from "@/lib/progress";
import { type Who, whoOf } from "@/lib/reference";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("progress"))("title") };
}

/** The page on a period: the usual one has the plain address. */
const periodHref = (period: Period) =>
  period === "days30" ? "/progress" : `/progress?period=${period}`;

/** The short names the lists use for the key figures (`matches`). */
const NAMES: Record<(typeof KEY_FIGURES)[number], string> = {
  "rating.untraded": "urating",
  "base.adr": "adr",
  "base.kast": "kast",
  "trade.untraded_deaths": "untraded",
};

/** Whom the newest session is compared with, from its report: read once, streamed, "your reference"
 * meanwhile. */
const whoIn = async (session: string | null): Promise<Who | null> => {
  const report = session ? await findSession(session) : null;
  return report ? whoOf(report.reference) : null;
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
  const newest = all[0]?.id ?? null;
  const lines = KEY_FIGURES.flatMap((id) => {
    const line = series(sessions, id);
    return line ? [{ id, line }] : [];
  });
  const above = curvesAbove(lines.map(({ line }) => line));

  return (
    <>
      <ContextBar label={t("context")}>
        <nav
          aria-label={t("period")}
          className="inline-flex shrink-0 overflow-hidden border border-border"
        >
          {PERIODS.map((p) => (
            <Link
              key={p}
              href={periodHref(p)}
              aria-current={p === period ? "page" : undefined}
              className={cn(
                "flex h-8 items-center border-l border-border px-3 text-[0.8125rem] first:border-l-0 hover:bg-muted xl:h-7 xl:px-2.5 pointer-coarse:h-11",
                p === period && "bg-highlight-soft font-semibold hover:bg-highlight-soft",
              )}
            >
              {t(`periods.${p}`)}
            </Link>
          ))}
        </nav>
        {first && last && (
          <span className="text-sm text-muted-foreground tabular-nums xl:min-w-0 xl:truncate">
            {t("range", {
              count: sessions.length,
              from: shortDay(first.started_at, locale, timeZone),
              to: shortDay(last.started_at, locale, timeZone),
            })}
          </span>
        )}
        {/* Not whose figures the line is: that can change from one session to the next. Each figure
            names those of the last one. */}
        <Legend you={t("you")} reference={t("reference")} />
      </ContextBar>
      <section className="flex flex-col gap-7">
        <header className="flex flex-col gap-1.5">
          <h1 className="text-2xl font-semibold md:text-[1.75rem]">{t("title")}</h1>
          <p className="max-w-prose text-muted-foreground">{t("lead")}</p>
        </header>

        {sessions.length === 0 ? (
          <p className="text-muted-foreground border-y border-border py-2.5">
            {all.length === 0 ? t("noSession") : t("noSessionInPeriod")}
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-x-14 gap-y-9 md:grid-cols-2">
            {lines.map(({ id, line }) => (
              <FigureCard
                key={id}
                line={line}
                session={newest}
                name={m(NAMES[id])}
                notes={[
                  line.basis === "per_round" && s("perRound"),
                  line.better === "lower" && s("lowerBetter"),
                ]}
                locale={locale}
                timeZone={timeZone}
              />
            ))}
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
            <PreviousPriorities session={newest} period={period} locale={locale} above={above} />
          </Suspense>
        </Panel>
      </section>
    </>
  );
}

/** The previous priorities and their indicator, from the newest session's report: an extra the
 * page stands without, streamed so the figures do not wait on it. */
async function PreviousPriorities({
  session,
  period,
  locale,
  above,
}: {
  session: string | null;
  period: Period;
  locale: Locale;
  above: Record<string, string>;
}) {
  const latest = session ? await findSession(session) : null;
  if (latest && latest.follow_up.length > 0) {
    return <FollowUpList report={latest} locale={locale} above={above} />;
  }
  // The session is in the list: without its report, nothing says there is no priority.
  if (session && !latest) {
    return <LoadFailed part="followed" href={periodHref(period)} className="py-0" />;
  }
  const t = await getTranslations("progress");
  return <p className="text-sm text-muted-foreground">{t("noPriority")}</p>;
}

/** Where a figure stands, in one sentence after one mark: against the period's first session, then
 * against the reference, each with its figure. */
async function Standing({
  since,
  moved,
  standing,
  reference,
  who,
}: {
  /** "better than on 28 Nov (0.26)"; `null` with one session. */
  since: string | null;
  moved: Trend | null;
  standing: Judgement | null;
  reference: string;
  who: Promise<Who | null> | null;
}) {
  const [advice, named] = await Promise.all([getTranslations("advice"), who]);
  const said = [since, standing && standingText(advice, standing, moved, named, reference)];
  const text = said.filter(Boolean).join(", ");
  return text ? <Verdict mark={markOf(moved, standing)}>{text}</Verdict> : null;
}

/** A key figure over the period: the last session's, what it is worth in one sentence, and its
 * curve. Each is said once: the curve names neither. */
async function FigureCard({
  line,
  session,
  name,
  notes,
  locale,
  timeZone,
}: {
  line: Series;
  /** The newest session, whose report says whom it is compared with. */
  session: string | null;
  name: string;
  /** What it is counted in, and that less is better. */
  notes: (string | false)[];
  locale: Locale;
  timeZone: string;
}) {
  const t = await getTranslations("progress");
  const format = (value: number | null) => metric(value, line.unit, line.basis, locale);
  const { digits } = style(line.unit, line.basis);
  // The change from the first session to the last is judged from the values as the card shows them,
  // so that it never contradicts them.
  const shown = line.points.map((p) => ({
    ...p,
    value: p.value === null ? null : Number(p.value.toFixed(digits)),
  }));
  const moved = change(shown, line.better);
  // Where that change starts: the period's name does not say it.
  const since = shown.find((p) => p.value !== null)?.startedAt ?? null;
  const trend = gapTrend(moved);
  const newest = line.points.at(-1);
  const values = shown.flatMap((p) => (p.value === null ? [] : [p.value]));
  const standing = {
    since:
      moved !== null && since
        ? t(`since.${changeWord(moved)}`, {
            date: shortDay(since, locale, timeZone),
            value: format(values[0] ?? null),
          })
        : null,
    moved: moved === null ? null : trend,
    standing: line.standing,
    reference: format(newest?.reference ?? null),
  };
  const points: ChartPoint[] = line.points.map((p) => {
    const date = shortDay(p.startedAt, locale, timeZone);
    const reference = p.reference === null ? null : t("ref", { value: format(p.reference) });
    return {
      href: `/sessions/${encodeURIComponent(p.sessionId)}`,
      open: t("open", {
        date,
        value: format(p.value),
        reference: reference ? `, ${reference}` : "",
      }),
      date,
      value: format(p.value),
      reference,
      trend: p.trend,
      arrow: DIRECTION_ARROW[direction(shownDifference(p.value, p.reference, digits), digits)],
    };
  });
  const wide = hasCurve(line) ? geometry(line.points, WIDE) : null;
  const narrow = hasCurve(line) ? geometry(line.points, NARROW) : null;
  const label = t("chart", {
    name,
    count: line.points.length,
    from: points[0]?.value ?? "",
    to: points.at(-1)?.value ?? "",
  });
  return (
    <Panel
      id={placeOf(line.metricId)}
      className="@container scroll-mt-14"
      bodyClassName="pt-2.5 pb-2"
      title={
        <>
          {name} <FigureNote notes={notes} className="text-sm font-normal text-muted-foreground" />
        </>
      }
    >
      <p className="flex items-baseline gap-x-2">
        <span className="text-2xl font-semibold tabular-nums">{format(newest?.value ?? null)}</span>
        <span className="text-sm text-muted-foreground">{t("latest")}</span>
      </p>
      <div className="mt-0.5 min-h-[1lh] text-sm tabular-nums">
        {/* The same words while the report says whom: only the name changes. */}
        <Suspense fallback={<Standing {...standing} who={null} />}>
          <Standing {...standing} who={whoIn(session)} />
        </Suspense>
      </div>
      {wide && narrow ? (
        // Drawn at the card's width (a container query), so the axes keep a readable size; the
        // table says the same to screen readers.
        <div>
          {[narrow, wide].map((g) => (
            <div key={g.width} className={g === wide ? "hidden @md:block" : "@md:hidden"}>
              <ProgressChart
                geometry={g}
                label={label}
                points={points}
                ticks={g.ticks.map((tick) => format(tick.value))}
                tapAgain={t("tapAgain")}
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
        <p className="py-6 text-sm text-muted-foreground">{t("tooFew")}</p>
      )}
    </Panel>
  );
}
