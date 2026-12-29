// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { LoaderCircle, TriangleAlert } from "lucide-react";
import { cookies } from "next/headers";
import Link from "next/link";
import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import { type ReactNode, Suspense } from "react";
import { Climate, ClimateKept, FirstScreen } from "@/components/climate";
import { findingText } from "@/components/finding-text";
import { FirstPriority } from "@/components/first-priority";
import { FollowUpList, FollowUpSkeleton } from "@/components/follow-up";
import { HERO_LEAD, Hero, HeroSkeleton, HeroTitle } from "@/components/hero";
import { KeyFigures, KeyFiguresSkeleton } from "@/components/key-figures";
import { Later } from "@/components/later";
import { ScreenFailed } from "@/components/load-failed";
import { Actions, NoPriority } from "@/components/priorities";
import { describeReference, ReferenceLine } from "@/components/reference";
import { ReliefBare } from "@/components/relief-proof";
import {
  FIGURES,
  SessionRow,
  SessionRowSkeleton,
  SessionRowsHeader,
} from "@/components/session-row";
import { Loading, SkeletonLine, slots } from "@/components/skeleton";
import { FaceitReminder } from "@/components/start/faceit-reminder";
import { FirstPriorities } from "@/components/start/first-priorities";
import { FACEIT_ACTIONS, Ways } from "@/components/start/ways";
import { TitleHint } from "@/components/term";
import { buttonVariants } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { RefreshWhile } from "@/components/upload/refresh-while";
import { type Locale, pickTheme, THEME_COOKIE, type Tone } from "@/i18n/locale";
import {
  type Advice,
  type ExtensionState,
  findExtension,
  findMatches,
  findSession,
  findSessions,
  findUploads,
  type Me,
  type SessionReport,
  type SessionSummary,
} from "@/lib/api";
import { cn } from "@/lib/cn";
import { faceitWay } from "@/lib/extension";
import { countdown, justAnalysed, onTheWay, pendingOf } from "@/lib/first-report";
import { dateRange, mapName, type PluralLabel, shortDay, time } from "@/lib/format";
import { headline } from "@/lib/headline";
import { HIT } from "@/lib/hit";
import { SAMPLE } from "@/lib/landing";
import type { Start } from "@/lib/onboarding";
import { whoOf } from "@/lib/reference";
import { sessionMap } from "@/lib/report";

/** The sessions listed under the latest one. */
const RECENT = 5;
/** The page's blocks, one under the other. */
const BLOCKS = "flex flex-col gap-9";
/** The page: its first screen touches the top of the content area, whose padding it takes back. */
const PAGE = "relative -mt-6 flex flex-col md:-mt-8";
/** The first screen's own space above it, the same as the area's. */
const TOP = "pt-6 md:pt-8";
/** Two blocks side by side, the first one wider. */
const PAIR =
  "grid grid-cols-1 items-start gap-x-14 gap-y-9 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]";

/**
 * The signed-in home page. The first screen is the latest session's first priority, with the one
 * action, watching its rounds, and the way to its report; then the session's key figures, its next
 * priorities, what to do before playing again and the progress of the previous ones; then the
 * sessions before it and the matches still being analysed. The first screen has the full light of
 * its map, the rest of the page the calm one.
 *
 * No context bar: the page is not about one session or match but leads to them.
 *
 * The page shows with its first screen; what stands under it (`Later`) and the matches being analysed
 * stream in after it.
 */
export async function Dashboard({
  me,
  tone,
  start,
}: {
  me: Me;
  tone: Tone;
  /** Where the player said they play, if they did: that way in comes first. */
  start: Start | null;
}) {
  const t = await getTranslations("dashboard");
  return (
    <div className={PAGE}>
      <h1 className="sr-only">{t("title")}</h1>
      {!me.demo && (
        <Suspense fallback={null}>
          <Reminder />
        </Suspense>
      )}
      {/* Nothing while loading: there is rarely a match being analysed, and a placeholder would
          then leave an empty line above the report. */}
      <Suspense fallback={null}>
        <PendingShort me={me} />
      </Suspense>
      {me.source?.last_error && (
        <p
          role="status"
          className="my-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-y border-destructive/60 py-2 text-sm"
        >
          <TriangleAlert aria-hidden="true" className="size-4 shrink-0 text-destructive" />
          {t("codesBroken")}
          <Link href="/settings" className={cn("text-link underline underline-offset-3", HIT)}>
            {t("codesBrokenLink")}
          </Link>
        </p>
      )}
      {/* No placeholder of its own: the page's (`DashboardSkeleton`), the same, stays until the
          first screen comes. */}
      <div className={BLOCKS}>
        <Sessions me={me} tone={tone} start={start} />
      </div>
    </div>
  );
}

/** The matches still being analysed, newest first (fetched once per request). Streamed after the
 * page started, so an API failure shows nothing rather than an error screen. */
async function pendingMatches() {
  return pendingOf((await findMatches(0))?.items ?? []);
}

/** How many matches are on their way, the demos just sent included: those join the match list once
 * analysed only. The public demo sends none. */
async function comingMatches(me: Me) {
  const [matches, uploads] = await Promise.all([findMatches(0), me.demo ? null : findUploads()]);
  return onTheWay(matches?.items ?? [], uploads?.items ?? []);
}

/** Whether the page has its own way to the FACEIT matches to import, for a player who linked the
 * extension: the ways in before the first session, then the next step of the first priorities. */
async function importOffered(): Promise<boolean> {
  const [sessions, matches] = await Promise.all([findSessions(0), findMatches(0)]);
  if (sessions === null) return false;
  const latest = sessions.items[0];
  if (!latest) return true;
  const report = await findSession(latest.id);
  if (report?.reference.kind !== "none") return false;
  const { reference } = report;
  // Meanwhile the way is in the first screen, but beside a priority: `Latest`.
  if (reference.level_pending && report.advice.length > 0) return false;
  const need = { matches: reference.min_matches, rounds: reference.min_rounds };
  return countdown(matches?.items ?? [], new Date(), need)?.mode === "faceit";
}

/** The FACEIT matches left to import, for a player who linked the extension: counted by the
 * browser, so that the page never waits for FACEIT. */
async function Reminder() {
  const extension = await findExtension();
  if (!extension?.enabled || !extension.linked_at) return null;
  const [t, uploads, offered, locale] = await Promise.all([
    getTranslations("start"),
    findUploads(),
    importOffered(),
    getLocale() as Promise<Locale>,
  ]);
  return (
    <FaceitReminder
      arrived={(uploads?.items ?? []).map((u) => `${u.upload_id}:${u.state}`).join()}
      offered={offered}
      locale={locale}
      labels={{ count: t.raw("toImport") as PluralLabel, onComputer: t("toImportComputer") }}
    />
  );
}

/** The match being analysed, in one line on a phone. Not before the first session, whose panel
 * says it. */
async function PendingShort({ me }: { me: Me }) {
  const [pending, coming, sessions, t, locale, timeZone] = await Promise.all([
    pendingMatches(),
    comingMatches(me),
    findSessions(0),
    getTranslations("dashboard"),
    getLocale() as Promise<Locale>,
    getTimeZone(),
  ]);
  const first = pending[0];
  if (coming === 0 || sessions?.items.length === 0) return null;
  return (
    <p className="my-3 flex items-center gap-2 text-sm text-muted-foreground md:hidden">
      <LoaderCircle aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
      {first && coming === 1
        ? t("pendingShort", {
            map: mapName(first.map),
            time: time(first.played_at, locale, timeZone),
          })
        : t("pendingTitle", { count: coming })}
    </p>
  );
}

/** The matches being analysed, in a panel at the end of the page on a computer. */
async function PendingPanel({ me }: { me: Me }) {
  const [pending, coming, t, s, locale, timeZone] = await Promise.all([
    pendingMatches(),
    comingMatches(me),
    getTranslations("dashboard"),
    getTranslations("start"),
    getLocale() as Promise<Locale>,
    getTimeZone(),
  ]);
  const first = pending[0];
  if (coming === 0) return null;
  return (
    <Panel
      className="hidden md:block"
      title={
        <span className="flex items-center gap-2">
          <LoaderCircle
            aria-hidden="true"
            className="size-3.5 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
          />
          {t("pendingTitle", { count: coming })}
        </span>
      }
    >
      <p className="text-sm text-muted-foreground">
        {first
          ? t("pendingBody", {
              map: mapName(first.map),
              time: time(first.played_at, locale, timeZone),
            })
          : s("joinSoon")}
      </p>
    </Panel>
  );
}

/** The latest session's report and what follows it, or the way to a first one. While matches are on
 * their way, or could be (codes given, extension linked) before the first priorities, the page
 * refreshes itself. */
async function Sessions({ me, tone, start }: { me: Me; tone: Tone; start: Start | null }) {
  const [sessions, matches, uploads] = await Promise.all([
    findSessions(0),
    findMatches(0),
    me.demo ? null : findUploads(),
  ]);
  // Streamed after the page started: when the API fails, its place says so, with the ways out, and
  // never the "first session" wait for a player who has sessions.
  if (sessions === null) return <Failed part="sessions" />;
  const latest = sessions.items[0];
  const report = latest ? await findSession(latest.id) : null;
  if (latest && !report) {
    return (
      <>
        <Failed part="report" />
        <Recent items={sessions.items.slice(0, RECENT)} />
      </>
    );
  }
  // No session, and no telling whether matches are on their way.
  if (!latest && (matches === null || (!me.demo && uploads === null))) {
    return <Failed part="arrivals" />;
  }

  const coming = onTheWay(matches?.items ?? [], uploads?.items ?? []);
  const starting = !me.demo && (!report || report.reference.kind === "none");
  const extension = starting ? await findExtension() : null;
  const expecting =
    starting && (me.source?.enabled === true || (extension?.enabled && extension.linked_at));
  // Analysed, and not in a session yet: the first report is being put together.
  const analysed = !report && justAnalysed(uploads?.items ?? [], new Date());
  const levelPending = report?.reference.level_pending === true;
  const refresh = (
    <RefreshWhile
      active={coming > 0 || analysed || Boolean(expecting) || levelPending}
      seconds={20}
      // An import of a month of matches is long, a level comes within the hour; a wait for a match
      // may last days.
      minutes={coming > 0 ? 120 : levelPending ? 60 : 30}
    />
  );

  if (!report) {
    return (
      <>
        {refresh}
        <FirstReport
          me={me}
          start={start}
          coming={coming}
          analysed={analysed}
          extension={extension}
          uploadsOff={uploads?.refusal === "off"}
          failed={["failed", "refused"].includes(uploads?.items[0]?.state ?? "")}
        />
      </>
    );
  }
  const { min_matches, min_rounds } = report.reference;
  const left = starting
    ? countdown(matches?.items ?? [], new Date(), { matches: min_matches, rounds: min_rounds })
    : null;
  const more = left && (await moreMatches(left.mode, extension, uploads?.refusal === "off"));
  const [first, ...next] = report.advice;
  const work = first && (await Actions({ ids: first.args.actions, max: 2 }));
  const follow = report.follow_up.length > 0;
  const recent = sessions.items.slice(1, 1 + RECENT);
  return (
    <>
      {refresh}
      <Climate map={sessionMap(report)} />
      <FirstScreen map={sessionMap(report)} className={TOP}>
        <Latest report={report} tone={tone} me={me} more={levelPending ? more : null} />
      </FirstScreen>
      {/* While FACEIT confirms the match, the first screen says so, with the way to more matches:
          nothing to count. */}
      {left && !levelPending && (
        <FirstPriorities
          countdown={left}
          established={report.advice.length > 0 || sessions.items.some((s) => s.enough)}
          action={more}
        />
      )}
      <Later>
        <Beside
          first={<LatestFigures report={report} />}
          second={next.length > 0 ? <Next items={next} tone={tone} /> : null}
        />
        {(work || follow) && (
          <Beside
            first={work ? <WorkOn>{work}</WorkOn> : <Progress report={report} />}
            second={work && follow ? <Progress report={report} /> : null}
          />
        )}
        {recent.length > 0 && <Recent items={recent} />}
        {/* Nothing while loading: usually nothing to show, and it ends the page, so it moves
          nothing when it comes. */}
        <Suspense fallback={null}>
          <PendingPanel me={me} />
        </Suspense>
      </Later>
    </>
  );
}

/** The first screen when the API did not answer: what is missing, then where to go meanwhile. */
async function Failed({ part }: { part: "sessions" | "report" | "arrivals" }) {
  const t = await getTranslations("loadFailed");
  return (
    <FirstScreen map={null} className={TOP}>
      <ScreenFailed
        part={part}
        href="/"
        ways={[
          { href: "/sessions", label: t("toSessions") },
          { href: "/matches", label: t("toMatches") },
        ]}
      />
    </FirstScreen>
  );
}

/** Two blocks side by side on a wide screen; one alone takes the width. */
function Beside({ first, second }: { first: ReactNode; second: ReactNode }) {
  return second ? (
    <div className={PAIR}>
      {first}
      {second}
    </div>
  ) : (
    first
  );
}

/** What brings the next matches of `mode`, before the first priorities: for FACEIT, the import (or
 * setting it up first); nothing for a mode whose matches come by themselves or as files. */
async function moreMatches(mode: string, extension: ExtensionState | null, uploadsOff: boolean) {
  const way = faceitWay(extension, uploadsOff);
  const action = FACEIT_ACTIONS[way];
  if (mode !== "faceit" || !extension?.enabled || action === null) return null;
  const t = await getTranslations("start");
  return {
    href: way === "import" ? "/upload#faceit" : "/welcome?play=faceit",
    label: t(action),
  };
}

/**
 * Before the first session: where the player stands (matches on their way, followed, or nothing
 * yet), then each way to bring matches in, with its next action. The public demo is only told that
 * nothing is there.
 */
async function FirstReport({
  me,
  start,
  coming,
  analysed,
  extension,
  uploadsOff,
  failed,
}: {
  me: Me;
  start: Start | null;
  /** How many matches are on their way. */
  coming: number;
  analysed: boolean;
  extension: ExtensionState | null;
  uploadsOff: boolean;
  /** The last demo sent was refused or could not be analysed: its reason is on the upload page. */
  failed: boolean;
}) {
  const [t, d] = await Promise.all([getTranslations("start"), getTranslations("dashboard")]);
  const arriving = coming > 0 || analysed;
  const collected = me.source?.enabled === true;
  const [title, lead] = arriving
    ? [t("arriving"), coming > 0 ? t("arrivingLead", { count: coming }) : t("arrivingReady")]
    : collected
      ? [d("waiting"), d("waitingLead")]
      : me.demo
        ? [d("waiting"), d("waitingOperator")]
        : [t("bring"), t("bringLead")];
  const theme = pickTheme((await cookies()).get(THEME_COOKIE)?.value);
  return (
    <>
      {/* The map of the sample report: the player has none of theirs yet. */}
      <Climate map={SAMPLE.map} />
      <FirstScreen map={SAMPLE.map} className={TOP}>
        <Hero picture={<ReliefBare map={SAMPLE.map} theme={theme} />} labelledBy="first-report">
          <HeroTitle id="first-report" size="medium">
            {title}
            {arriving && (
              <LoaderCircle
                aria-hidden="true"
                className="ml-3 inline size-[0.7em] animate-spin text-muted-foreground motion-reduce:animate-none"
              />
            )}
          </HeroTitle>
          <p className={HERO_LEAD}>{lead}</p>
          {failed && !arriving && (
            <p role="status" className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
              <TriangleAlert aria-hidden="true" className="size-4 shrink-0 text-destructive" />
              {t("lastFailed")}{" "}
              <Link href="/upload" className="text-link underline underline-offset-3">
                {t("lastFailedLink")}
              </Link>
            </p>
          )}
          {!me.demo && (
            <div className="mt-5 flex flex-col gap-3 sm:mt-7">
              <Ways me={me} extension={extension} uploadsOff={uploadsOff} start={start} />
              {!uploadsOff && (
                <p className="text-sm text-muted-foreground">
                  {t("otherModes")}{" "}
                  <Link href="/upload" className="text-link underline underline-offset-3">
                    {t("sendDemo")}
                  </Link>
                </p>
              )}
            </div>
          )}
        </Hero>
      </FirstScreen>
    </>
  );
}

/**
 * The whole page while it loads (`app/(home)/loading.tsx`). Nothing for the matches being
 * analysed, as on the page while they load.
 */
export async function DashboardSkeleton() {
  const t = await getTranslations("dashboard");
  return (
    <div className={PAGE}>
      <h1 className="sr-only">{t("title")}</h1>
      <Loading className={BLOCKS}>
        <SessionsSkeleton />
      </Loading>
    </div>
  );
}

/**
 * The page while the report loads, laid out as `Sessions` lays out a player with sessions (the
 * common case): the first screen, the key figures and the next priorities, what to do and the
 * previous priorities, then the recent sessions.
 */
async function SessionsSkeleton() {
  const [t, advice] = await Promise.all([getTranslations("dashboard"), getTranslations("advice")]);
  return (
    <>
      <ClimateKept />
      <FirstScreen map={null} className={TOP}>
        <HeroSkeleton above />
      </FirstScreen>
      <div className={PAIR}>
        <KeyFiguresSkeleton rows={FIGURES.length} />
        <Panel title={advice("next")} flush>
          {slots(2).map((i) => (
            <div key={i} className="border-t border-line-soft py-3 first:border-t-0">
              <SkeletonLine className="text-lg leading-snug" width="w-3/4" />
              <SkeletonLine className="text-sm" width="w-32" />
            </div>
          ))}
        </Panel>
      </div>
      <div className={PAIR}>
        <Panel title={t("work")}>
          {slots(2).map((i) => (
            <div key={i} className="py-1.5">
              <SkeletonLine width="w-48" />
              <SkeletonLine className="mt-0.5 text-sm" width="w-full" />
            </div>
          ))}
        </Panel>
        <Panel title={t("progress")}>
          <FollowUpSkeleton rows={2} compact />
        </Panel>
      </div>
      <Panel title={t("recent")} flush>
        <SessionRowsHeader />
        <div>
          {slots(RECENT).map((i) => (
            <SessionRowSkeleton key={i} />
          ))}
        </div>
      </Panel>
    </>
  );
}

/**
 * The page's first screen: the latest session, named with its size and its record, over its first
 * priority and its proof. Without a priority, why, the report as the next step, and `more`: what
 * brings the player's next matches, when nothing else on the page leads there.
 */
async function Latest({
  report,
  tone,
  me,
  more,
}: {
  report: SessionReport;
  tone: Tone;
  me: Me;
  more: { href: string; label: string } | null;
}) {
  const [t, sessions, advice, locale, timeZone, store] = await Promise.all([
    getTranslations("dashboard"),
    getTranslations("sessions"),
    getTranslations("advice"),
    getLocale() as Promise<Locale>,
    getTimeZone(),
    cookies(),
  ]);
  const theme = pickTheme(store.get(THEME_COOKIE)?.value);
  const reportHref = `/sessions/${encodeURIComponent(report.id)}`;
  const record = { wins: report.wins, losses: report.losses, ties: report.ties };
  const above = (
    <p className="mb-3 flex flex-wrap items-baseline gap-x-3 text-sm text-muted-foreground sm:mb-5">
      <span className="text-base font-medium text-foreground sm:text-lg">
        {sessions("titleOf", { date: shortDay(report.started_at, locale, timeZone) })}
      </span>
      <span className="max-sm:hidden">
        {dateRange(report.started_at, report.ended_at, locale, timeZone)}
      </span>
      <span>{sessions("count", { matches: report.matches, rounds: report.rounds })}</span>
      <span className="tabular-nums">
        <span aria-hidden="true">{sessions("record", record)}</span>
        <span className="sr-only">{sessions("recordLong", record)}</span>
      </span>
    </p>
  );
  const first = report.advice[0];
  if (!first) {
    return (
      <NoPriority report={report} theme={theme} height="screen" above={above}>
        <div className="mt-5 flex flex-wrap gap-2.5 sm:mt-7">
          <Link href={reportHref} className={cn(buttonVariants(), "max-sm:w-full")}>
            {t("openReport")}
          </Link>
          {more && (
            <Link
              href={more.href}
              className={cn(buttonVariants({ variant: "outline" }), "max-sm:w-full")}
            >
              {more.label}
            </Link>
          )}
        </div>
      </NoPriority>
    );
  }
  return (
    <FirstPriority
      item={first}
      text={findingText(advice, first, tone, locale)}
      report={report}
      me={me.steam_id}
      theme={theme}
      above={above}
      reportHref={reportHref}
    />
  );
}

/** The latest session's four figures, against its named reference. */
async function LatestFigures({ report }: { report: SessionReport }) {
  const locale = (await getLocale()) as Locale;
  const named = await describeReference(report.reference, locale, report.modes);
  return (
    <KeyFigures
      figures={FIGURES.flatMap(
        ({ id }) => report.headlines.find((found) => found.metric_id === id) ?? [],
      )}
      enough={report.reference.enough}
      rounds={report.rounds}
      locale={locale}
      reference={<ReferenceLine named={named} />}
      who={whoOf(report.reference)}
    />
  );
}

/** The session's other priorities: their headline and what they cost. The report has the rest. */
async function Next({ items, tone }: { items: Advice[]; tone: Tone }) {
  const [t, home, locale] = await Promise.all([
    getTranslations("advice"),
    getTranslations("dashboard"),
    getLocale() as Promise<Locale>,
  ]);
  return (
    <Panel title={t("next")} flush>
      <ol className="divide-y divide-line-soft">
        {items.map((item) => {
          const { fact } = headline(findingText(t, item, tone, locale));
          return (
            <li key={item.id} className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-3 py-3">
              <span className="font-heading text-lg leading-snug font-semibold text-muted-foreground tabular-nums">
                {item.priority}
              </span>
              <div>
                <h3 className="text-lg leading-snug font-semibold text-pretty">{fact}</h3>
                <p className="text-sm text-muted-foreground tabular-nums">
                  <TitleHint title={fact}>
                    {home("lostOf", {
                      lost: item.args.rounds_lost,
                      touched: item.args.rounds_touched,
                    })}
                  </TitleHint>
                </p>
              </div>
            </li>
          );
        })}
      </ol>
    </Panel>
  );
}

/** The first priority's drills and adjustments. */
async function WorkOn({ children }: { children: ReactNode }) {
  const t = await getTranslations("dashboard");
  return (
    <Panel title={t("work")} aside={<span className="hidden md:inline">{t("workLead")}</span>}>
      {children}
    </Panel>
  );
}

/** The previous priorities, over the last sessions. */
async function Progress({ report }: { report: SessionReport }) {
  const [t, locale] = await Promise.all([
    getTranslations("dashboard"),
    getLocale() as Promise<Locale>,
  ]);
  return (
    <Panel title={t("progress")}>
      <p className="mb-2.5 hidden text-sm text-muted-foreground md:block">{t("progressLead")}</p>
      <FollowUpList report={report} locale={locale} compact />
    </Panel>
  );
}

/** The sessions before the latest, as rows of the session list: three on a phone. */
async function Recent({ items }: { items: SessionSummary[] }) {
  const t = await getTranslations("dashboard");
  return (
    <Panel
      title={t("recent")}
      aside={
        <Link href="/sessions" className={cn("text-link underline underline-offset-3", HIT)}>
          {t("allSessions")}
        </Link>
      }
      flush
    >
      <SessionRowsHeader />
      <ul className="max-md:[&>li:nth-child(n+4)]:hidden">
        {items.map((session) => (
          <SessionRow key={session.id} session={session} />
        ))}
      </ul>
    </Panel>
  );
}
