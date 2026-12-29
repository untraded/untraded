// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { Upload } from "lucide-react";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import { ConsentNotice } from "@/components/consent-notice";
import { MapThumb } from "@/components/map-thumb";
import {
  clockRoom,
  MATCH_HEADS,
  MATCH_LINK,
  MATCH_ROW,
  ScoreCell,
  WaitingCell,
} from "@/components/match/match-cells";
import { MatchCount, MatchFilterBar } from "@/components/match/match-filter-bar";
import { modeName } from "@/components/match/mode-name";
import { Pager } from "@/components/pager";
import { buttonVariants } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { type Locale, pickTheme, THEME_COOKIE, type Theme } from "@/i18n/locale";
import { findExtension, getMatches, getMe, MATCH_LIST_PAGE, type MatchSummary } from "@/lib/api";
import { cn } from "@/lib/cn";
import {
  byPeriod,
  dayStarts,
  mapName,
  number,
  percent,
  shortDay,
  signed,
  tally,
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
 * leave less room; below, rows keep their two-line layout): day, time, the map's model and name,
 * score, mode, K–D, ADR, KAST, UD, rating. The heads and the rows share one `@container`. */
const COLUMNS =
  "@4xl:grid-cols-[6.25rem_var(--clock,3rem)_3.75rem_minmax(0,1fr)_6.25rem_4.5rem_6rem_2.5rem_3.25rem_2.25rem_2.75rem] @5xl:grid-cols-[6.25rem_var(--clock,3rem)_3.75rem_minmax(0,1fr)_9rem_4.5rem_6rem_3rem_3.5rem_3rem_3.5rem]";

/**
 * The player's matches, newest first, grouped by period (today, yesterday, this week, last week,
 * the last 30 days, older), each period's record at the right of its name. The context bar filters
 * them by mode and map. Each row, with the small model of its map, opens the match.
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
  const theme = pickTheme((await cookies()).get(THEME_COOKIE)?.value);
  const now = new Date().toISOString();
  return (
    <>
      <MatchFilterBar base="/matches" filters={filters} list={list} />
      <section className="flex flex-col gap-5">
        <header className="flex flex-wrap items-baseline gap-x-5 gap-y-2">
          <h1 className="text-2xl font-semibold md:text-[1.75rem]">{t("title")}</h1>
          <MatchCount base="/matches" filters={filters} total={list.total} />
          {/* In the read-only demo, dimmed with why: it opens the page's preview. */}
          <div className="ml-auto flex items-center gap-2.5 self-center">
            {me?.demo && (
              <span className="text-[0.8125rem] text-muted-foreground">{d("uploadAvailable")}</span>
            )}
            <Link
              href="/upload"
              className={cn(
                buttonVariants({ variant: "outline" }),
                me?.demo && "text-muted-foreground",
              )}
            >
              <Upload aria-hidden="true" />
              {u("cta")}
            </Link>
          </div>
        </header>
        <ConsentNotice me={me} kept={page.items.length > 0} />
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
          <div className="@container flex flex-col gap-6">
            {byPeriod(page.items, now, timeZone).map((group, i) => {
              const days = dayStarts(group.items, timeZone);
              const { wins, losses, ties, ...others } = tally(group.items, (m) => m.my_result);
              return (
                <Panel
                  key={group.items[0]?.id ?? group.period}
                  title={t(`periods.${group.period}`)}
                  aside={
                    <span className="tabular-nums">
                      {t("periodSummary", {
                        matches: group.items.length,
                        record: s("record", { wins, losses, ties }),
                        ...others,
                      })}
                    </span>
                  }
                  flush
                >
                  {i === 0 && <ColumnHeads />}
                  <ul>
                    {group.items.map((match) => (
                      <MatchRow
                        key={match.id}
                        match={match}
                        theme={theme}
                        newDay={days.has(match)}
                      />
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

/** The column names, once over the first rows of a wide list. Hidden from screen readers: each row
 * names its numbers. */
async function ColumnHeads() {
  const t = await getTranslations("matches");
  const f = await getTranslations("matchFilters");
  return (
    <div
      aria-hidden="true"
      className={cn(
        MATCH_HEADS,
        "hidden gap-x-3 border-b border-line-soft *:text-right @4xl:grid",
        COLUMNS,
        clockRoom((await getLocale()) as Locale),
      )}
    >
      <span className="col-span-2 text-left!">{t("when")}</span>
      <span className="col-span-2 text-left!">{t("map")}</span>
      <span className="text-left!">{t("score")}</span>
      <span className="text-left!">{f("mode")}</span>
      <span>{t("kd")}</span>
      <span>{t("adr")}</span>
      <span>{t("kast")}</span>
      <span title={t("untraded")}>{t("untradedShort")}</span>
      <span title={t("urating")}>{t("uratingShort")}</span>
    </div>
  );
}

async function MatchRow({
  match,
  theme,
  newDay,
}: {
  match: MatchSummary;
  theme: Theme;
  /** The first of its day: the only one whose row writes the day in a wide list. */
  newDay: boolean;
}) {
  const t = await getTranslations("matches");
  const m = await getTranslations("match");
  const word = await getTranslations("status");
  const locale = (await getLocale()) as Locale;
  const timeZone = await getTimeZone();
  const at = match.played_at;
  const clock = time(at, locale, timeZone);
  const line = match.status === "ready" ? match.my_line : null;
  const mine = match.my_team === "B" ? match.score_b : match.score_a;
  const theirs = match.my_team === "B" ? match.score_a : match.score_b;
  const mode = modeName(m, match.mode);
  const wide = "hidden text-right tabular-nums @4xl:block";
  return (
    <li className={MATCH_ROW}>
      <Link
        href={`/matches/${match.id}`}
        className={cn(
          MATCH_LINK,
          "grid-cols-[3.75rem_minmax(0,1fr)_auto] gap-y-0.5",
          COLUMNS,
          clockRoom(locale),
        )}
      >
        {/* A phone writes the day on every row, without its weekday. */}
        <span className="col-start-2 row-start-2 truncate text-[0.8125rem] text-muted-foreground tabular-nums @4xl:hidden">
          {at ? `${shortDay(at, locale, timeZone)}, ${clock}` : clock}
        </span>
        <span className="hidden text-sm whitespace-nowrap @4xl:block">
          <span className={newDay ? undefined : "sr-only"}>
            {at && weekdayDay(at, locale, timeZone)}
          </span>
        </span>
        <span className="hidden text-sm whitespace-nowrap text-muted-foreground tabular-nums @4xl:block">
          {clock}
        </span>
        <MapThumb
          map={match.map}
          theme={theme}
          className="col-start-1 row-span-2 row-start-1 @4xl:col-start-3 @4xl:row-span-1"
        />
        <span className="col-start-2 row-start-1 flex min-w-0 items-baseline gap-2 @4xl:col-start-4">
          <span className="truncate font-semibold">{mapName(match.map)}</span>
          <span className="text-[0.8125rem] text-muted-foreground @4xl:hidden">{mode}</span>
        </span>
        {match.status === "ready" && match.my_result && mine !== null && theirs !== null ? (
          <ScoreCell
            result={match.my_result}
            score={[mine, theirs]}
            className="col-start-3 row-start-1 justify-end @4xl:col-start-5 @4xl:justify-start"
          />
        ) : (
          <WaitingCell
            status={match.status}
            className="col-start-3 row-start-1 justify-end @4xl:col-start-5 @4xl:col-end-[-1] @4xl:justify-start"
          >
            {/* The state in a word on phones, in a sentence on wide screens, in place of the
                numbers. */}
            <span className="@4xl:hidden">{word(match.status)}</span>
            <span className="hidden @4xl:inline">
              {mode} · {t(`waiting.${match.status}`)}
            </span>
          </WaitingCell>
        )}
        {line && (
          <>
            <span className="col-start-3 row-start-2 text-right text-[0.8125rem] whitespace-nowrap text-muted-foreground tabular-nums @4xl:hidden">
              <span className="sr-only">{t("kd")} </span>
              {number(line.kills, locale)}–{number(line.deaths, locale)} ·{" "}
              <span className="sr-only">{t("urating")} </span>
              {number(line.untraded, locale, 2)}
            </span>
            <span className="hidden text-sm @4xl:block">{mode}</span>
            <span className={cn(wide, "whitespace-nowrap")}>
              <span className="sr-only">{t("kd")} </span>
              {number(line.kills, locale)}–{number(line.deaths, locale)}
              {/* The difference in a place of its own: the figures stay under one another. */}
              <span className="inline-block w-8 text-sm text-muted-foreground">
                {line.kills !== null && line.deaths !== null
                  ? signed(line.kills - line.deaths, locale)
                  : ""}
              </span>
            </span>
            <span className={wide}>
              <span className="sr-only">{t("adr")} </span>
              {number(line.adr, locale)}
            </span>
            <span className={wide}>
              <span className="sr-only">{t("kast")} </span>
              {percent(line.kast, locale)}
            </span>
            <span className={wide}>
              <span className="sr-only">{t("untraded")} </span>
              {number(line.untraded_deaths, locale)}
            </span>
            <span className={cn(wide, "font-semibold")}>
              <span className="sr-only">{t("urating")} </span>
              {number(line.untraded, locale, 2)}
            </span>
          </>
        )}
      </Link>
    </li>
  );
}
