// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { ChevronRight } from "lucide-react";
import { cookies } from "next/headers";
import Link from "next/link";
import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import { Judged, JudgedMark } from "@/components/judged";
import { MapChips } from "@/components/map-chips";
import { sessionModes } from "@/components/reference";
import { Skeleton, SkeletonLine, slots } from "@/components/skeleton";
import { type Locale, pickTheme, THEME_COOKIE } from "@/i18n/locale";
import type { Comparison, SessionSummary } from "@/lib/api";
import { cn } from "@/lib/cn";
import { deltaOf, hours, mapName, metric, weekdayDay } from "@/lib/format";
import { judge } from "@/lib/judge";

/** The four key figures of a session, in this order: the same in every list and on the home. */
export const FIGURES = [
  { id: "rating.untraded", label: "urating" },
  { id: "base.adr", label: "adr" },
  { id: "base.kast", label: "kast" },
  { id: "trade.untraded_deaths", label: "untraded" },
] as const;

/** The name of a figure: the session context's own words, and the untraded deaths per round
 * (the basis the sessions compare them on), said so on screen. */
function figureName(
  t: Awaited<ReturnType<typeof getTranslations<"sessions">>>,
  label: (typeof FIGURES)[number]["label"],
): string {
  return label === "untraded" ? t("figures.untraded") : t(`context.${label}`);
}

/** Whether a figure has a gap to show: a reference, and its difference. */
function hasGap(c: Comparison | undefined, enough: boolean): boolean {
  return !!c && enough && c.reference !== null && c.delta !== null;
}

/** The same on one line, where there is no room for it (a phone, the head of a column). */
const shortName = (
  t: Awaited<ReturnType<typeof getTranslations<"sessions">>>,
  label: (typeof FIGURES)[number]["label"],
) =>
  label === "untraded" || label === "urating" ? t(`figuresShort.${label}`) : figureName(t, label);

/**
 * The columns of a session row from `xl`: the day, the record, its maps, the four figures, the
 * chevron. Below `xl` a row stacks: the day and the record, the maps, the figures in a row of four.
 */
const COLUMNS = "xl:grid-cols-[9rem_7rem_minmax(0,1fr)_repeat(4,5rem)_1rem]";

/**
 * The head of the figures' columns and what the gap under each compares, drawn from `xl` once over
 * the `SessionRow`s of a page, and kept in sight with `sticky`. Hidden from assistive technologies:
 * each figure carries its own name.
 */
export async function SessionRowsHeader({ sticky = false }: { sticky?: boolean }) {
  const t = await getTranslations("sessions");
  return (
    <div
      aria-hidden="true"
      className={cn(
        "hidden items-end gap-x-4 border-b border-line-soft py-2 text-[0.8125rem] leading-tight text-muted-foreground xl:grid",
        sticky && "sticky top-0 z-10 bg-background",
        COLUMNS,
      )}
    >
      <span className="col-span-3 flex flex-wrap items-center gap-x-3">
        {t("rowGap")}
        <span className="inline-flex items-center gap-1">
          <JudgedMark trend="better" />
          {t("better")}
        </span>
        <span className="inline-flex items-center gap-1">
          <JudgedMark trend="worse" />
          {t("worse")}
        </span>
      </span>
      {FIGURES.map(({ id, label }) => (
        <span
          key={id}
          title={figureName(t, label)}
          translate={label === "untraded" ? undefined : "no"}
          className="text-right"
        >
          {shortName(t, label)}
        </span>
      ))}
    </div>
  );
}

/**
 * One session in a list, as a link to its report: the day and hours, the record and the mode, its
 * maps with their small model and their result on one line, then the four key figures with their
 * signed gap to the reference and its mark, better or worse.
 */
export async function SessionRow({ session }: { session: SessionSummary }) {
  const [t, results, locale, timeZone, store] = await Promise.all([
    getTranslations("sessions"),
    getTranslations("result"),
    getLocale() as Promise<Locale>,
    getTimeZone(),
    cookies(),
  ]);
  const theme = pickTheme(store.get(THEME_COOKIE)?.value);
  const modes = await sessionModes(session.modes, locale);
  return (
    <li className="group border-t border-line-soft first:border-t-0">
      <Link
        href={`/sessions/${encodeURIComponent(session.id)}`}
        className={cn(
          "-mx-2 grid scroll-mt-14 grid-cols-[minmax(0,1fr)_1rem] gap-x-3 gap-y-2 px-2 py-2.5 hover:bg-muted xl:items-center xl:gap-x-4",
          COLUMNS,
        )}
      >
        <span className="flex flex-wrap items-baseline justify-between gap-x-3 xl:contents">
          <span className="flex flex-wrap items-baseline gap-x-2 xl:block">
            <span className="text-sm font-semibold xl:block">
              {weekdayDay(session.started_at, locale, timeZone)}
            </span>
            <span className="text-[0.8125rem] whitespace-nowrap text-muted-foreground tabular-nums">
              {hours(session.started_at, session.ended_at, locale, timeZone)}
            </span>
          </span>
          <span className="flex items-baseline gap-x-2 xl:block">
            <span className="text-sm font-semibold whitespace-nowrap tabular-nums xl:block">
              {t("record", { wins: session.wins, losses: session.losses, ties: session.ties })}
            </span>
            {modes && <span className="text-[0.8125rem] text-muted-foreground">{modes}</span>}
          </span>
        </span>
        <div className="flex min-w-0 overflow-x-clip text-[0.8125rem]">
          <ul aria-label={t("mapsPlayed")} className="sr-only">
            {session.maps.map((played) => (
              <li key={played.match_id}>
                {played.result && `${results(played.result)}, `}
                <span translate="no">{mapName(played.map)}</span>
                {played.my_score !== null &&
                  played.their_score !== null &&
                  `, ${played.my_score}–${played.their_score}`}
              </li>
            ))}
          </ul>
          <MapChips maps={session.maps} t={t} theme={theme} />
        </div>
        <Figures session={session} />
        <ChevronRight
          aria-hidden="true"
          className="col-start-2 row-span-3 row-start-1 size-4 self-center text-muted-foreground xl:col-start-8 xl:row-span-1"
        />
      </Link>
    </li>
  );
}

/**
 * The four key figures of a session as a description list: each name (on one line, so that the
 * figures stay level; the column's head from `xl`), its value and, against a reference, its signed
 * gap with its mark (and the trend in words for assistive technologies). A figure the session lacks
 * reads as a dash, so columns stay aligned. The three lines are shared by the four figures.
 */
async function Figures({ session }: { session: SessionSummary }) {
  const { headlines, enough, rounds } = session;
  const [t, locale] = await Promise.all([
    getTranslations("sessions"),
    getLocale() as Promise<Locale>,
  ]);
  return (
    <dl
      className={cn(
        "grid grid-cols-4 grid-rows-[repeat(3,auto)] gap-x-3 xl:contents",
        // The narrowest phones: more room for the KAST, whose gap is written with its unit.
        "max-[22.4375rem]:grid-cols-[repeat(2,minmax(0,1fr))_minmax(0,1.2fr)_minmax(0,1fr)] max-[22.4375rem]:gap-x-2",
      )}
    >
      {FIGURES.map(({ id, label }) => {
        const c = headlines.find((h) => h.metric_id === id);
        const judged = c && hasGap(c, enough) ? judge(c, rounds) : null;
        return (
          <div
            key={id}
            className="row-span-3 grid grid-rows-subgrid leading-tight xl:row-span-1 xl:grid-rows-none xl:text-right"
          >
            <dt
              translate={label === "untraded" ? undefined : "no"}
              className="text-[0.8125rem] whitespace-nowrap text-muted-foreground"
            >
              <span aria-hidden="true" className="xl:hidden">
                {shortName(t, label)}
              </span>
              <span className="sr-only">{figureName(t, label)}</span>
            </dt>
            <dd className="text-sm font-semibold tabular-nums">
              {c ? metric(c.session, c.unit, c.basis, locale) : "—"}
            </dd>
            <dd
              aria-hidden={judged ? undefined : true}
              className="text-[0.8125rem] whitespace-nowrap tabular-nums"
            >
              {c && judged ? (
                <>
                  <span className="sr-only">{t("context.gap")} </span>
                  {/* Signed as the number moves; the mark judges it, and the word for screen
                      readers. */}
                  <Judged trend={judged.trend}>{deltaOf(c, locale)}</Judged>
                  <span className="sr-only"> ({t(judged.word)})</span>
                </>
              ) : (
                // Keeps the rows the same height when a figure has no reference.
                <span className="invisible">+0</span>
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

/** A session row on its way, laid out as `SessionRow` (with its figures' names below `xl`). Put
 * the rows in their own container, as the real rows are in their list, so the first has no rule. */
export function SessionRowSkeleton() {
  return (
    <div
      className={cn(
        "grid gap-x-4 gap-y-2 border-t border-line-soft py-2.5 pr-7 first:border-t-0 xl:items-center xl:pr-0",
        COLUMNS,
      )}
    >
      <div className="flex items-baseline justify-between gap-x-2 xl:contents">
        <div className="flex items-baseline gap-x-2 xl:block">
          <SkeletonLine className="text-sm" width="w-24" />
          <SkeletonLine className="text-[0.8125rem]" width="w-20" />
        </div>
        <div className="xl:self-start">
          <SkeletonLine className="text-sm" width="w-14" />
          <SkeletonLine className="hidden text-[0.8125rem] xl:block" width="w-12" />
        </div>
      </div>
      <Skeleton className="h-9 w-64 max-w-full" />
      <div className="grid grid-cols-4 gap-x-3 xl:contents">
        {slots(4).map((j) => (
          <div key={j} className="leading-tight xl:grid xl:justify-items-end">
            <SkeletonLine className="text-[0.8125rem] xl:hidden" width="w-12" />
            <SkeletonLine className="text-sm" width="w-10" />
            <SkeletonLine className="text-[0.8125rem]" width="w-10" />
          </div>
        ))}
      </div>
    </div>
  );
}
