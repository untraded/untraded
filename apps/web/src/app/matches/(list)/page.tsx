// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import {
  ChevronRight,
  CircleSlash,
  Hourglass,
  type LucideIcon,
  TriangleAlert,
  Upload,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import { ConsentNotice } from "@/components/consent-notice";
import { MatchCount, MatchFilterBar } from "@/components/match/match-filter-bar";
import { ModeTag } from "@/components/match/mode-tag";
import { Pager } from "@/components/pager";
import { buttonVariants } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import type { Locale } from "@/i18n/locale";
import {
  findExtension,
  getMatches,
  getMe,
  MATCH_LIST_PAGE,
  type MatchStatus,
  type MatchSummary,
} from "@/lib/api";
import { cn } from "@/lib/cn";
import {
  byPeriod,
  mapName,
  number,
  type Period,
  percent,
  shortDay,
  signed,
  time,
  weekdayDay,
} from "@/lib/format";
import { isFiltered, type MatchListQuery, matchFilters, matchListHref } from "@/lib/match-filters";
import { consentGap } from "@/lib/onboarding";
import { offsetParam, pageOf } from "@/lib/paging";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("matches"))("title") };
}
/** The columns of a row in a wide list (56rem and more, a container query: the sidebar's labels
 * leave less room; below, rows keep their two-line layout): when, map and mode, score, K–D, ADR,
 * KAST, UD, rating, chevron. Put the rows and their heads in an `@container`. */
const COLUMNS =
  "@4xl:grid-cols-[8.5rem_minmax(0,1fr)_5.5rem_5.5rem_3rem_3.5rem_3rem_3.5rem_1rem] @4xl:items-center @4xl:gap-x-4";

/** A match not (yet) analysed says why with an icon beside the word, never the word alone in a
 * column of numbers: waiting, failed, or left out. */
const WAITING: Record<Exclude<MatchStatus, "ready">, LucideIcon> = {
  pending: Hourglass,
  downloading: Hourglass,
  parsing: Hourglass,
  failed: TriangleAlert,
  unavailable: CircleSlash,
};

/**
 * The player's matches, newest first, grouped by period (today, yesterday, this week, last week,
 * the last 30 days, older): one panel per period, its record in the band. The context bar filters
 * them by mode and map. Each row opens the match.
 */
export default async function Matches({ searchParams }: { searchParams: Promise<MatchListQuery> }) {
  const query = await searchParams;
  const offset = offsetParam(query.offset);
  const filters = matchFilters(query);
  const [list, me] = await Promise.all([getMatches(offset, filters), getMe()]);
  if (!list) redirect("/");
  const page = pageOf(list.items, offset, MATCH_LIST_PAGE);
  const noneFiltered = isFiltered(filters) && list.total === 0;
  const gap = me && consentGap(me);
  // Asked for an empty list only, which then leads to the FACEIT matches to import: not without
  // the consent, which the import would refuse.
  const faceit =
    page.items.length === 0 &&
    !page.beyond &&
    !noneFiltered &&
    !me?.demo &&
    !gap &&
    (await findExtension())?.enabled === true;
  const t = await getTranslations("matches");
  const s = await getTranslations("sessions");
  const u = await getTranslations("upload");
  const d = await getTranslations("demo");
  const timeZone = await getTimeZone();
  const now = new Date().toISOString();
  return (
    <>
      <MatchFilterBar base="/matches" filters={filters} list={list} />
      <section className="flex flex-col gap-4">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-2xl font-semibold md:text-[1.75rem]">{t("title")}</h1>
          {/* In the read-only demo, dimmed with why: it opens the page's preview. */}
          <div className="flex items-center gap-2.5">
            {me?.demo && (
              <span className="text-xs text-muted-foreground">{d("uploadAvailable")}</span>
            )}
            <Link
              href="/upload"
              className={cn(
                buttonVariants({ variant: "outline" }),
                "gap-1.5",
                me?.demo && "text-muted-foreground",
              )}
            >
              <Upload aria-hidden="true" />
              {u("cta")}
            </Link>
          </div>
        </header>
        <ConsentNotice me={me} kept={page.items.length > 0} />
        <MatchCount base="/matches" filters={filters} total={list.total} />
        {page.items.length === 0 && !noneFiltered && (
          <p className="text-muted-foreground">
            {page.beyond ? t("noMore") : t(gap === "withdrawn" ? "emptyWithdrawn" : "empty")}{" "}
            {faceit && (
              <Link href="/upload#faceit" className="text-link underline underline-offset-3">
                {t("emptyFaceit")}
              </Link>
            )}
          </p>
        )}
        {/* One size container for the heads and the rows, which so change layout together. */}
        {page.items.length > 0 && (
          <div className="@container flex flex-col gap-4">
            <ColumnHeads />
            {byPeriod(page.items, now, timeZone).map((group) => {
              const count = (result: "win" | "loss" | "tie") =>
                group.items.filter((m) => m.my_result === result).length;
              return (
                <Panel
                  key={group.items[0]?.id ?? group.period}
                  title={t(`periods.${group.period}`)}
                  aside={
                    <span className="tabular-nums">
                      {t("periodSummary", {
                        matches: group.items.length,
                        record: s("record", {
                          wins: count("win"),
                          losses: count("loss"),
                          ties: count("tie"),
                        }),
                      })}
                    </span>
                  }
                  flush
                >
                  <ul>
                    {group.items.map((match) => (
                      <MatchRow key={match.id} match={match} period={group.period} />
                    ))}
                  </ul>
                </Panel>
              );
            })}
          </div>
        )}
        <Pager
          page={page}
          base={matchListHref("/matches", filters)}
          offset={offset}
          size={MATCH_LIST_PAGE}
          label={t("pages")}
          newer={t("newer")}
          older={t("older")}
          range={page.range && t("pageOf", page.range)}
        />
      </section>
    </>
  );
}

/** The column names, once above the periods' panels on wider screens, in line with their rows (1 px
 * more for the panels' border). Hidden from screen readers: each row names its numbers. */
async function ColumnHeads() {
  const t = await getTranslations("matches");
  return (
    <div
      aria-hidden="true"
      className={cn(
        "-mb-2.5 hidden px-[calc(1rem+1px)] text-xs font-medium text-muted-foreground @4xl:grid",
        COLUMNS,
      )}
    >
      <span>{t("when")}</span>
      <span>{t("map")}</span>
      <span>{t("score")}</span>
      <span className="text-right">{t("kd")}</span>
      <span className="text-right">{t("adr")}</span>
      <span className="text-right">{t("kast")}</span>
      <span className="text-right" title={t("untraded")}>
        {t("untradedShort")}
      </span>
      <span className="text-right" title={t("urating")}>
        {t("uratingShort")}
      </span>
      <span />
    </div>
  );
}

async function MatchRow({ match, period }: { match: MatchSummary; period: Period }) {
  const t = await getTranslations("matches");
  const s = await getTranslations("sessions");
  const results = await getTranslations("result");
  const locale = (await getLocale()) as Locale;
  const timeZone = await getTimeZone();
  const at = match.played_at;
  const clock = time(at, locale, timeZone);
  const recent = !at || period === "today" || period === "yesterday";
  // Phones get the day without its weekday, so the row keeps to two lines.
  const when = recent ? clock : `${weekdayDay(at, locale, timeZone)}, ${clock}`;
  const whenShort = recent ? clock : `${shortDay(at, locale, timeZone)}, ${clock}`;
  const line = match.status === "ready" ? match.my_line : null;
  const mine = match.my_team === "B" ? match.score_b : match.score_a;
  const theirs = match.my_team === "B" ? match.score_a : match.score_b;
  const diff =
    line && line.kills !== null && line.deaths !== null ? line.kills - line.deaths : null;
  const kd = diff === null ? "" : signed(diff, locale);
  const label = "text-muted-foreground @4xl:sr-only";
  return (
    <li className="border-t border-line-soft first:border-t-0">
      <Link
        href={`/matches/${match.id}`}
        className={cn(
          "grid grid-cols-[minmax(0,1fr)_auto_1rem] gap-x-3 gap-y-1 px-3.5 py-2.5 hover:bg-muted @4xl:px-4 @4xl:py-2",
          COLUMNS,
        )}
      >
        <span className="col-start-1 row-start-2 text-xs whitespace-nowrap text-muted-foreground tabular-nums @4xl:row-start-1 @4xl:text-sm">
          <span className="@4xl:hidden">{whenShort}</span>
          <span className="hidden @4xl:inline">{when}</span>
        </span>
        <span className="col-start-1 row-start-1 flex min-w-0 items-center gap-2 @4xl:col-start-2">
          {/* On wide screens, the tags line up under one another. */}
          <span className="truncate font-semibold @4xl:min-w-16">{mapName(match.map)}</span>
          <ModeTag mode={match.mode} />
        </span>
        {match.status === "ready" && match.my_result && mine !== null && theirs !== null ? (
          <span className="col-start-2 row-start-1 flex items-center justify-end gap-2 font-semibold tabular-nums @4xl:col-start-3 @4xl:justify-start">
            <span
              aria-hidden="true"
              className={cn(
                "grid size-5 place-items-center rounded-[3px] text-[0.6875rem] font-semibold",
                match.my_result === "win" && "bg-win/15",
                match.my_result === "loss" && "bg-loss/15",
                match.my_result === "tie" && "bg-muted",
              )}
            >
              {s(`resultShort.${match.my_result}`)}
            </span>
            <span className="sr-only">{results(match.my_result)}</span>
            <span className="whitespace-nowrap">
              {mine} – {theirs}
            </span>
          </span>
        ) : (
          <Waiting status={match.status} />
        )}
        {line && (
          <>
            <span className="col-start-2 row-start-2 text-right text-xs whitespace-nowrap text-muted-foreground tabular-nums @4xl:hidden">
              <span className="sr-only">{t("kd")} </span>
              {number(line.kills, locale)}–{number(line.deaths, locale)} ·{" "}
              <span className="sr-only">{t("urating")} </span>
              {number(line.untraded, locale, 2)}
            </span>
            <span className="hidden text-right whitespace-nowrap tabular-nums @4xl:block">
              <span className={label}>{t("kd")} </span>
              {number(line.kills, locale)}–{number(line.deaths, locale)}{" "}
              <span className="text-xs text-muted-foreground">{kd}</span>
            </span>
            <span className="hidden text-right tabular-nums @4xl:block">
              <span className={label}>{t("adr")} </span>
              {number(line.adr, locale)}
            </span>
            <span className="hidden text-right tabular-nums @4xl:block">
              <span className={label}>{t("kast")} </span>
              {percent(line.kast, locale)}
            </span>
            <span className="hidden text-right tabular-nums @4xl:block">
              <span className={label}>{t("untraded")} </span>
              {number(line.untraded_deaths, locale)}
            </span>
            <span className="hidden text-right font-semibold tabular-nums @4xl:block">
              <span className={label}>{t("urating")} </span>
              {number(line.untraded, locale, 2)}
            </span>
          </>
        )}
        <ChevronRight
          aria-hidden="true"
          className="col-start-3 row-span-2 row-start-1 size-4 self-center text-muted-foreground @4xl:col-start-9 @4xl:row-span-1"
        />
      </Link>
    </li>
  );
}

/** Where a match not analysed says so: the state in a word on phones, in a sentence on wide
 * screens (in place of the numbers), with its icon. A failure reads in the text colour. */
async function Waiting({ status }: { status: MatchStatus }) {
  const t = await getTranslations("matches");
  const word = await getTranslations("status");
  const Icon = status === "ready" ? null : WAITING[status];
  return (
    <span
      className={cn(
        "col-start-2 row-start-1 flex items-center justify-end gap-1.5 text-[0.8125rem] @4xl:col-span-6 @4xl:col-start-3 @4xl:justify-start",
        status === "failed" ? "text-foreground" : "text-muted-foreground",
      )}
    >
      {Icon && <Icon aria-hidden="true" className="size-3.5 shrink-0" />}
      <span className="@4xl:hidden">{word(status)}</span>
      <span className="hidden @4xl:inline">{t(`waiting.${status}`)}</span>
    </span>
  );
}
