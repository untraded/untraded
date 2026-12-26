// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { Compass, Dumbbell, LoaderCircle, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { FollowUpList, FollowUpSkeleton } from "@/components/follow-up";
import { describeReference } from "@/components/reference";
import {
  Figures,
  SessionRow,
  SessionRowSkeleton,
  SessionRowsHeader,
} from "@/components/session-row";
import { Loading, Skeleton, SkeletonLine, slots } from "@/components/skeleton";
import { FaceitReminder } from "@/components/start/faceit-reminder";
import { FirstPriorities } from "@/components/start/first-priorities";
import { FACEIT_ACTIONS, Ways } from "@/components/start/ways";
import { buttonVariants } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { RefreshWhile } from "@/components/upload/refresh-while";
import type { Locale, Tone } from "@/i18n/locale";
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
import {
  dateRange,
  mapName,
  metric,
  type PluralLabel,
  placeName,
  shortDay,
  time,
} from "@/lib/format";
import type { Start } from "@/lib/onboarding";

/** The sessions listed under the latest one. */
const RECENT = 5;
/** The body of the head panels (the latest session, the wait for a first one): roomier. */
const HEAD_BODY = "px-3.5 py-3 md:px-5 md:py-4";

/**
 * The signed-in home page, in one order of importance: the latest session with its priorities
 * and the one action, opening its report; then what to work on before playing again and the
 * progress of the previous priorities, side by side and quieter; then the sessions before it and
 * the matches still being analysed. On a phone it fits about one screen: shorter priorities, no
 * instructions, no recent sessions, the analysis in one line at the top.
 *
 * No context bar: the page is not about one session or match but leads to them, and a bar would
 * repeat the latest session's panel right under it.
 *
 * The title is sent at once; the session's report and the matches being analysed each stream in
 * when the API gives them, so neither waits on the other.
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
    <div className="relative flex flex-col gap-3 md:gap-4">
      <h1 className="sr-only text-2xl font-semibold md:not-sr-only md:text-[1.75rem]">
        {t("title")}
      </h1>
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
          className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-destructive/40 bg-card px-3 py-2.5 text-sm"
        >
          <TriangleAlert aria-hidden="true" className="size-4 shrink-0 text-destructive" />
          {t("codesBroken")}
          <Link href="/settings" className={cn(buttonVariants({ variant: "link" }), "h-auto")}>
            {t("codesBrokenLink")}
          </Link>
        </p>
      )}
      <Suspense
        fallback={
          <Loading announce={false} className="flex flex-col gap-3 md:gap-4">
            <SessionsSkeleton />
          </Loading>
        }
      >
        <Sessions me={me} tone={tone} start={start} />
      </Suspense>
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
    <p className="flex items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-2 text-[0.8125rem] text-muted-foreground md:hidden">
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
      <p className="text-[0.8125rem] text-muted-foreground">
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
  const [sessions, matches, uploads, actions] = await Promise.all([
    findSessions(0),
    findMatches(0),
    me.demo ? null : findUploads(),
    getTranslations("actions"),
  ]);
  // Streamed after the page started: when the API fails, show nothing rather than an error
  // screen, and never the "first session" wait for a player who has sessions.
  if (sessions === null) return null;
  const latest = sessions.items[0];
  const report = latest ? await findSession(latest.id) : null;
  if (latest && !report) return null;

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
  // What to work on: the first priority's drills and adjustments this site can describe.
  const first = report.advice[0];
  const known = first
    ? first.args.actions.filter((id) => actions.has(`${id}.title`)).slice(0, 2)
    : [];
  const work = first && known.length > 0 ? first : null;
  const follow = report.follow_up.length > 0;
  const recent = sessions.items.slice(1, 1 + RECENT);
  return (
    <>
      {refresh}
      <Latest report={report} tone={tone} />
      {left && (
        <FirstPriorities
          countdown={left}
          levelPending={report.reference.level_pending === true}
          established={report.advice.length > 0 || sessions.items.some((s) => s.enough)}
          action={await moreMatches(left.mode, extension, uploads?.refusal === "off")}
        />
      )}
      {(work || follow) && (
        // Side by side only when both are there: one alone takes the width.
        <div className={cn("grid items-start gap-3 md:gap-4", work && follow && "lg:grid-cols-2")}>
          {work && <WorkOn item={work} known={known} />}
          {follow && <Progress report={report} />}
        </div>
      )}
      {recent.length > 0 && <Recent items={recent} />}
      {/* Nothing while loading: usually nothing to show, and it ends the page, so it moves
          nothing when it comes. */}
      <Suspense fallback={null}>
        <PendingPanel me={me} />
      </Suspense>
    </>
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
  return (
    <Panel
      title={
        <span className="flex items-center gap-2">
          {arriving && (
            <LoaderCircle
              aria-hidden="true"
              className="size-3.5 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
            />
          )}
          {title}
        </span>
      }
      bodyClassName={cn(HEAD_BODY, "flex flex-col gap-3")}
    >
      <p className="max-w-prose text-muted-foreground">{lead}</p>
      {failed && !arriving && (
        <p role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <TriangleAlert aria-hidden="true" className="size-4 shrink-0 text-destructive" />
          {t("lastFailed")}{" "}
          <Link href="/upload" className="text-link underline underline-offset-3">
            {t("lastFailedLink")}
          </Link>
        </p>
      )}
      {!me.demo && (
        <>
          <Ways me={me} extension={extension} uploadsOff={uploadsOff} start={start} />
          {!uploadsOff && (
            <p className="text-[0.8125rem] text-muted-foreground">
              {t("otherModes")}{" "}
              <Link href="/upload" className="text-link underline underline-offset-3">
                {t("sendDemo")}
              </Link>
            </p>
          )}
        </>
      )}
    </Panel>
  );
}

/**
 * The whole page while it loads (`app/(home)/loading.tsx`): the title, then the report's place.
 * Nothing for the matches being analysed, as on the page while they load.
 */
export async function DashboardSkeleton() {
  const t = await getTranslations("dashboard");
  return (
    <div className="flex flex-col gap-3 md:gap-4">
      <h1 className="sr-only text-2xl font-semibold md:not-sr-only md:text-[1.75rem]">
        {t("title")}
      </h1>
      <Loading className="flex flex-col gap-3 md:gap-4">
        <SessionsSkeleton />
      </Loading>
    </div>
  );
}

/**
 * The page while the report loads, laid out as `Sessions` lays out a player with sessions (the
 * common case): the latest session with its figures, three priorities and its button, what to
 * work on and the previous priorities side by side, then the recent sessions on a computer, as their rows.
 */
async function SessionsSkeleton() {
  const t = await getTranslations("dashboard");
  return (
    <>
      <Panel title={t("latest")} bodyClassName={HEAD_BODY}>
        <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-3">
          <div>
            <SkeletonLine className="text-xl md:text-2xl" width="w-52" />
            <SkeletonLine className="mt-1 text-sm" width="w-56" />
          </div>
          <div className="hidden grid-cols-[repeat(4,auto)] gap-x-6 md:grid">
            {slots(4).map((i) => (
              <div key={i} className="leading-tight">
                <SkeletonLine className="text-[0.6875rem]" width="w-14" />
                <SkeletonLine className="text-base" width="w-10" />
                <SkeletonLine className="text-xs" width="w-10" />
              </div>
            ))}
          </div>
        </div>
        <div className="mt-3 md:mt-4">
          {slots(3).map((i) => (
            <div
              key={i}
              className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-3 border-t border-line-soft py-2 md:grid-cols-[1.75rem_minmax(0,1fr)] md:py-2.5"
            >
              <SkeletonLine className="md:text-xl" width="w-3" />
              <div>
                <SkeletonLine className="text-[0.9375rem]" width="w-3/4" />
                <SkeletonLine className="hidden text-[0.8125rem] md:block" width="w-48" />
              </div>
            </div>
          ))}
        </div>
        <Skeleton className="mt-3 h-9 w-full rounded-md md:mt-4 md:w-40" />
      </Panel>
      <div className="grid items-start gap-3 md:gap-4 lg:grid-cols-2">
        <Panel title={t("work")}>
          <SkeletonLine className="hidden text-[0.9375rem] md:block" width="w-36" />
          {slots(2).map((i) => (
            <div key={i} className="py-1.5 md:border-t md:border-line-soft md:py-2.5">
              <SkeletonLine className="text-sm" width="w-48" />
              <SkeletonLine className="mt-0.5 hidden text-sm md:block" width="w-full" />
            </div>
          ))}
        </Panel>
        <Panel title={t("progress")}>
          <SkeletonLine className="mb-2.5 hidden text-[0.8125rem] md:block" width="w-64" />
          <FollowUpSkeleton rows={2} compact />
        </Panel>
      </div>
      <Panel title={t("recent")} className="hidden md:block" flush>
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
 * The latest session, the head of the page: its day, size and record with its four key figures,
 * its priorities in order, and the page's one primary action, opening the report. Larger type and
 * the only accent button keep it first.
 */
async function Latest({ report, tone }: { report: SessionReport; tone: Tone }) {
  const [t, sessions, advice, locale, timeZone] = await Promise.all([
    getTranslations("dashboard"),
    getTranslations("sessions"),
    getTranslations("advice"),
    getLocale() as Promise<Locale>,
    getTimeZone(),
  ]);
  const named = await describeReference(report.reference, locale);
  return (
    <Panel
      title={t("latest")}
      aside={
        <span className="hidden tabular-nums md:inline">
          {dateRange(report.started_at, report.ended_at, locale, timeZone)}
        </span>
      }
      bodyClassName={HEAD_BODY}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-3">
        <div>
          <p className="text-xl leading-tight font-semibold md:text-2xl">
            {sessions("titleOf", { date: shortDay(report.started_at, locale, timeZone) })}
          </p>
          <p className="mt-1 flex flex-wrap gap-x-3.5 gap-y-0.5 text-sm text-muted-foreground">
            <span>{sessions("count", { matches: report.matches, rounds: report.rounds })}</span>
            <span className="font-semibold text-foreground tabular-nums">
              {sessions("record", { wins: report.wins, losses: report.losses, ties: report.ties })}
            </span>
          </p>
        </div>
        <Figures
          headlines={report.headlines}
          enough={report.reference.enough}
          className="hidden grid-cols-[repeat(4,auto)] gap-x-6 md:grid"
          valueClassName="text-base"
        />
      </div>
      {report.advice.length === 0 ? (
        <p className="mt-3 border-t border-line-soft pt-3 text-sm text-muted-foreground md:mt-4">
          {report.reference.enough
            ? advice("none")
            : advice(report.reference.level_pending ? "levelPending" : "noReference")}
        </p>
      ) : (
        <ol className="mt-3 md:mt-4">
          {report.advice.map((item) => (
            <li
              key={item.id}
              className="grid grid-cols-[1.25rem_minmax(0,1fr)_auto] items-baseline gap-x-3 border-t border-line-soft py-2 md:grid-cols-[1.75rem_minmax(0,1fr)] md:py-2.5"
            >
              <span className="font-semibold text-muted-foreground tabular-nums md:row-span-2 md:text-xl md:leading-none">
                {item.priority}
              </span>
              <span className="text-[0.9375rem] font-semibold">
                <span className="md:hidden">{advice(`rules.${item.rule_id}.label`)}</span>
                <span className="hidden md:inline">{finding(item, tone, advice, locale)}</span>
              </span>
              <span className="text-[0.8125rem] whitespace-nowrap text-muted-foreground md:col-start-2">
                <span className="md:hidden">
                  {t("lostOf", { lost: item.args.rounds_lost, touched: item.args.rounds_touched })}
                </span>
                <span className="hidden md:inline">
                  {advice("costLong", {
                    touched: item.args.rounds_touched,
                    lost: item.args.rounds_lost,
                  })}
                </span>
              </span>
            </li>
          ))}
        </ol>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 md:mt-4">
        <Link
          href={`/sessions/${encodeURIComponent(report.id)}`}
          className={cn(buttonVariants(), "w-full md:w-auto")}
        >
          {t("openReport")}
        </Link>
        {named.short && (
          <p className="hidden text-[0.8125rem] text-muted-foreground md:block">
            {sessions("referenceLabel", { reference: named.short })}
          </p>
        )}
      </div>
    </Panel>
  );
}

/** The finding of a priority, in the chosen tone (the same text as in the report). */
function finding(
  item: Advice,
  tone: Tone,
  t: Awaited<ReturnType<typeof getTranslations<"advice">>>,
  locale: Locale,
): string {
  const { args } = item;
  const basis = args.basis === "pattern" ? "value" : args.basis;
  return t(`rules.${item.rule_id}.${tone}`, {
    events: args.events,
    session: metric(args.session, args.unit, basis, locale),
    reference: metric(args.reference, args.unit, basis, locale),
    zone: placeName(args.zone, (site) => t("bombsite", { site })),
    map: mapName(args.map ?? null),
    side: args.side ?? "",
    history: args.history_events ?? 0,
  });
}

/** The first priority's drills and adjustments (`known`: those this site can describe). */
async function WorkOn({ item, known }: { item: Advice; known: string[] }) {
  const [t, advice, actions] = await Promise.all([
    getTranslations("dashboard"),
    getTranslations("advice"),
    getTranslations("actions"),
  ]);
  return (
    <Panel title={t("work")} aside={<span className="hidden md:inline">{t("workLead")}</span>}>
      <p className="hidden text-[0.9375rem] font-semibold md:block">
        {advice(`rules.${item.rule_id}.label`)}
      </p>
      <ul className="md:mt-1">
        {known.map((id) => {
          const kind = id.split(".")[0] ?? "";
          const Icon = kind === "drill" ? Dumbbell : Compass;
          return (
            <li
              key={id}
              className="grid grid-cols-[1rem_minmax(0,1fr)] gap-x-2.5 py-1.5 md:border-t md:border-line-soft md:py-2.5 md:last:pb-0"
            >
              <Icon aria-hidden="true" className="mt-1 size-4 text-muted-foreground" />
              <div className="text-sm">
                <span className="font-semibold">{actions(`${id}.title`)}</span>{" "}
                <span className="text-xs text-muted-foreground">{actions(`kinds.${kind}`)}</span>
                <p className="mt-0.5 hidden text-muted-foreground md:block">
                  {actions(`${id}.how`)}
                </p>
              </div>
            </li>
          );
        })}
      </ul>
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
      <p className="mb-2.5 hidden text-[0.8125rem] text-muted-foreground md:block">
        {t("progressLead")}
      </p>
      <FollowUpList items={report.follow_up} locale={locale} compact />
    </Panel>
  );
}

/** The sessions before the latest, as rows of the session list (a computer only). */
async function Recent({ items }: { items: SessionSummary[] }) {
  const t = await getTranslations("dashboard");
  return (
    <Panel
      title={t("recent")}
      aside={
        <Link
          href="/sessions"
          className={cn(buttonVariants({ variant: "link" }), "h-auto text-xs")}
        >
          {t("allSessions")}
        </Link>
      }
      className="hidden md:block"
      flush
    >
      <SessionRowsHeader />
      <ul>
        {items.map((session) => (
          <SessionRow key={session.id} session={session} />
        ))}
      </ul>
    </Panel>
  );
}
