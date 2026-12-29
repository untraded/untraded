// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { ChevronDown, Compass, Dumbbell, ThumbsDown, ThumbsUp } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { cache, type ReactNode } from "react";
import { vote } from "@/app/actions";
import { FirstScreen } from "@/components/climate";
import { comparedText, findingText } from "@/components/finding-text";
import { placeOf, proofPicture, TITLE_ID, WatchLink } from "@/components/first-priority";
import { followTrend } from "@/components/follow-up";
import { HERO_LEAD, Hero, HeroTitle } from "@/components/hero";
import { Later } from "@/components/later";
import { ReliefBare } from "@/components/relief-proof";
import { RoundLegend } from "@/components/round-mark";
import {
  RoundLinks,
  RoundStrips,
  type Strip,
  type StripCell,
  type StripMark,
} from "@/components/round-strip";
import { SESSION_MATCHES_ID } from "@/components/session-context";
import { Explained, Told } from "@/components/term";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { PhoneMore } from "@/components/ui/phone-fold";
import type { Locale, Theme, Tone } from "@/i18n/locale";
import type { Advice, AdviceEvent, MatchDetail, SessionReport } from "@/lib/api";
import { cn } from "@/lib/cn";
import { mapName, score } from "@/lib/format";
import { headline, headlineSize } from "@/lib/headline";
import { HIT, HIT_ROWS } from "@/lib/hit";
import { momentHref } from "@/lib/match";
import { playedMatches } from "@/lib/proof-nav";
import { isDrawn } from "@/lib/proof-view";
import type { Who } from "@/lib/reference";
import {
  evidenceByMatch,
  type MatchEvidence,
  priorityToKeep,
  type RoundsToWatch,
  roundsToWatch,
  sessionMap,
  sharedRounds,
} from "@/lib/report";

/** The `id`s of the report's blocks a session without a priority points to. */
export const FOLLOW_UP_ID = "follow-up";
export const METRICS_ID = "metrics";

interface Shared {
  report: SessionReport;
  locale: Locale;
  tone: Tone;
  /** The matches the evidence comes from, to draw their rounds. */
  matches: Map<string, MatchDetail>;
  /** The read-only demo: no vote. */
  readOnly: boolean;
  /** Whose figure each finding is held against, and the whole sentence about it. */
  compared?: { who: Who | null; sentence: string };
}

/**
 * The session's priorities. The first one is the page's first screen (`FirstScreen`) with its rounds
 * on their matches' strips, then what to do about it and the vote. The others come after it (`Later`),
 * each folded under its headline, then the session's other findings, folded together, then
 * `children`, the rest of the page. What the first one draws whole (its matches' rounds, what the
 * marks mean, what a clear signal is, how to do an action), the others do not say again. Without a
 * priority, why, and where to go next.
 */
export async function Priorities({
  readOnly = false,
  theme,
  me,
  bar,
  heading,
  children,
  ...rest
}: Omit<Shared, "readOnly"> & {
  readOnly?: boolean;
  theme: Theme;
  /** The player's Steam id, to find them in their proof. */
  me: string | null;
  /** The report's own controls, on a line over everything. */
  bar?: ReactNode;
  /** The report's heading, over the first priority: they hold together on the first screen. */
  heading?: ReactNode;
  children?: ReactNode;
}) {
  const { report } = rest;
  const t = await getTranslations("advice");
  const [first, ...next] = report.advice;
  const others = report.other_findings ?? [];
  const shared = { ...rest, readOnly };
  const before = first ? roundsToWatch(first.evidence, report.match_list) : null;
  const strong = [...report.advice, ...others].find((item) => item.args.strong)?.id;
  const told = (item: Advice) => item.id === strong;
  const said = first?.args.actions ?? [];
  // What the marks mean is said over the first priority's strips; here when it has none.
  const legend = Boolean(first?.evidence.some((e) => rest.matches.get(e.match_id)?.my_team));
  return (
    <>
      {/* Right under the context bar, or at the top of a phone's page, which has none. */}
      <FirstScreen map={sessionMap(report)} className="-mt-6">
        {first ? (
          <>
            {bar}
            <Opening item={first} me={me} theme={theme} heading={heading} {...shared} />
          </>
        ) : (
          <>
            <div className="flex flex-col gap-1.5">
              {bar}
              {heading}
            </div>
            <NoPriority report={report} theme={theme} height="page" links />
          </>
        )}
      </FirstScreen>
      {first && <FirstDetails item={first} told={told(first)} {...shared} />}
      <Later>
        {next.length + others.length > 0 && (
          <Panel title={t("next")} aside={!legend && <Marks />} flush>
            {next.length > 0 && (
              <ol className="divide-y divide-line-soft">
                {next.map((item) => (
                  <Priority
                    key={item.id}
                    item={item}
                    before={before}
                    said={said}
                    told={told(item)}
                    {...shared}
                  />
                ))}
              </ol>
            )}
            {others.length > 0 && (
              // A named group: each finding inside is a `group` of its own, and its chevron must
              // follow its own fold, not this one.
              <details className={cn("group/others", next.length > 0 && "border-t border-border")}>
                <summary className="flex cursor-pointer list-none items-center justify-between gap-3 py-3 font-semibold text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
                  {t("others", { count: others.length })}
                  <ChevronDown
                    aria-hidden="true"
                    className="size-4 transition-transform group-open/others:rotate-180"
                  />
                </summary>
                <ul className="divide-y divide-line-soft border-t border-line-soft">
                  {others.map((item) => (
                    <Priority
                      key={item.id}
                      item={item}
                      numbered={false}
                      before={before}
                      said={said}
                      told={told(item)}
                      {...shared}
                    />
                  ))}
                </ul>
              </details>
            )}
          </Panel>
        )}
        {children}
      </Later>
    </>
  );
}

/** The report's first screen, right under its controls (6 px, not the first screen's own gap): the
 * words, and the picture beside them, from edge to edge as in a `Hero`, whose words line up with the
 * page's. The words' column holds a regulation match on one line (24 rounds of 28 px and the space
 * between the halves); all that is left goes to the picture. */
export const OPENING =
  "mx-[calc(50%-50cqw)] -mt-2.5 flex flex-col gap-4 sm:-mt-3.5 lg:grid lg:grid-cols-[minmax(0,44.5rem)_minmax(20.5rem,1fr)] lg:gap-x-8 lg:pl-[calc(50cqw-50%)]";
export const OPENING_WORDS = "flex min-w-0 flex-col gap-4 px-4 sm:gap-5 md:px-8 lg:px-0";
/** Beside the words, the picture starts with the heading and is as tall as they are, or more where
 * the window leaves room: what to do shows under it, 27rem being what is around it. */
export const OPENING_PICTURE =
  "grid lg:max-h-[38rem] lg:min-h-[clamp(27rem,calc(100svh-27rem),36rem)]";
export const OPENING_TITLE = "text-[1.625rem] leading-tight sm:text-[2rem]";
export const OPENING_LEAD = "mt-1.5 max-w-[48rem] leading-snug sm:text-lg";

/**
 * The report's first screen. The home page gives the answer; here is the work: the first priority
 * on a line, what to do about it and what it cost in a sentence, the page's one primary button, then
 * its rounds on their matches' strips, with the first proof on the model beside it all (under it on
 * a phone).
 */
async function Opening({
  item,
  me,
  theme,
  heading,
  ...shared
}: { item: Advice; me: string | null; theme: Theme; heading?: ReactNode } & Shared) {
  const { report, locale, tone, matches } = shared;
  const t = await getTranslations("advice");
  const { fact } = headline(findingText(t, item, tone, locale));
  const watch = roundsToWatch(item.evidence, report.match_list);
  const strips = await stripsOf(item, report, matches);
  const shown = me && watch && isDrawn(watch.first.map) ? watch.first : null;
  const picture = proofPicture({ item, watch, report, me, theme, beside: true });
  const { rounds_lost: lost, rounds_touched: touched } = item.args;
  return (
    <section aria-labelledby={TITLE_ID} className={picture ? OPENING : "-mt-2.5 sm:-mt-3.5"}>
      <div className={cn(OPENING_WORDS, !picture && "px-0 md:px-0")}>
        {heading}
        <div>
          <h2
            id={TITLE_ID}
            className={cn("font-bold tracking-[-0.02em] text-pretty", OPENING_TITLE)}
          >
            {fact}
          </h2>
          <Lines item={item} className={OPENING_LEAD} {...shared}>
            <span className="font-semibold">
              {watch?.rounds === touched
                ? t("costToWatch", { lost, touched, place: placeOf(t, item, watch, report) })
                : t("costAffected", { lost, touched })}
            </span>
          </Lines>
          {watch && (
            <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2.5 sm:mt-4">
              <WatchLink
                watch={watch}
                item={item}
                session={report.id}
                label={t}
                variant="default"
              />
              {watch.proofs > 1 && (
                <span className="text-sm text-muted-foreground max-sm:hidden">
                  {t("reviewHint")}
                </span>
              )}
            </div>
          )}
        </div>
        {strips.length > 0 && (
          <div className="flex min-w-0 flex-col gap-3">
            {/* The button just above says it too: the title is for who goes from one to the next. */}
            <h3 className="sr-only">
              {watch ? t("evidence", { count: watch.rounds }) : t("evidenceClosed")}
            </h3>
            {strips.some((found) => found.match) && <Marks />}
            <RoundStrips
              strips={strips}
              model={
                watch && {
                  strip: watch.first.matchId,
                  round: watch.first.round,
                  words: shown && t("modelOn", { map: mapName(shown.map), round: shown.round }),
                }
              }
              labels={{ copied: t("copied"), view: t("view2d") }}
            />
          </div>
        )}
      </div>
      {picture && <div className={OPENING_PICTURE}>{picture}</div>}
    </section>
  );
}

/** Under the first screen: what to do about the first priority, side by side where there is room,
 * and the vote. */
async function FirstDetails({ item, told, ...shared }: { item: Advice; told: boolean } & Shared) {
  const { report, readOnly } = shared;
  const t = await getTranslations("advice");
  const actions = await Actions({ ids: item.args.actions, brief: true });
  return (
    <div className="flex flex-col gap-3">
      {actions && <Panel title={t("actionsTitle")}>{actions}</Panel>}
      <Verdict
        item={item}
        session={report.id}
        readOnly={readOnly}
        told={told}
        label={t("helpful")}
      />
    </div>
  );
}

/**
 * The first screen of a session without a priority, which has two very different reasons: no rule
 * fired (then the last priority still worth keeping in mind), or no reference to compare with yet
 * (then what is missing). Chance is only named against the player's own matches: against a level,
 * the worker does not test it. `links` leads to the report's own blocks.
 */
export async function NoPriority({
  report,
  theme,
  height,
  above,
  links = false,
  children,
}: {
  report: SessionReport;
  theme: Theme;
  height: "screen" | "page";
  /** Over the headline: the session, where the page does not already name it. */
  above?: ReactNode;
  links?: boolean;
  /** The page's own next step. */
  children?: ReactNode;
}) {
  const t = await getTranslations("advice");
  const { reference } = report;
  const kept = reference.enough
    ? priorityToKeep(report.follow_up, (item) => followTrend(item) === "better")
    : null;
  const label = kept && `rules.${kept.rule_id}.label`;
  const keep = label && t.has(label) ? t(label) : null;
  const link = cn("text-link underline decoration-1 underline-offset-3 hover:decoration-2", HIT);
  const title = !reference.enough
    ? t(reference.level_pending ? "waitingLevel" : "waiting")
    : t(reference.kind === "self" ? "noneChance" : "noneLevel");
  const map = sessionMap(report);
  return (
    <Hero
      picture={isDrawn(map) ? <ReliefBare map={map} theme={theme} /> : null}
      height={height}
      labelledBy="no-priority"
    >
      {above}
      <HeroTitle id="no-priority" size={headlineSize(title)}>
        {title}
      </HeroTitle>
      <p className={HERO_LEAD}>
        {reference.enough
          ? t("noneLead")
          : reference.level_pending
            ? t("waitingLevelLead", {
                minMatches: reference.min_matches,
                minRounds: reference.min_rounds,
              })
            : t("waitingLead", {
                matches: reference.matches,
                minMatches: reference.min_matches,
                rounds: reference.rounds,
                minRounds: reference.min_rounds,
              })}
      </p>
      {keep && (
        <p className="mt-3 max-w-prose">
          {t("noneFollow", { label: keep })}{" "}
          {links && (
            <a href={`#${FOLLOW_UP_ID}`} className={link}>
              {t("noneFollowLink")}
            </a>
          )}
        </p>
      )}
      {links && (
        <p className={cn("mt-5 flex flex-wrap gap-x-5 gap-y-1.5 pointer-coarse:mt-6", HIT_ROWS)}>
          <a href={`#${SESSION_MATCHES_ID}`} className={link}>
            {t("matchesLink")}
          </a>
          <a href={`#${METRICS_ID}`} className={link}>
            {t("metricsLink")}
          </a>
        </p>
      )}
      {children}
    </Hero>
  );
}

/**
 * Under a finding's title: what to do about it (coach), then its figure beside the reference's and
 * whose that is, in both tones, then `children`. The analyst's sentence is that figure.
 */
async function Lines({
  item,
  className,
  children,
  locale,
  tone,
  compared,
}: { item: Advice; className: string; children?: ReactNode } & Shared) {
  const [t, s] = await Promise.all([getTranslations("advice"), getTranslations("sessions")]);
  const { fact, rest } = headline(findingText(t, item, tone, locale));
  const figures = compared?.who ? comparedText(t, item, locale) : null;
  const advice = tone === "analyst" && figures ? null : rest;
  return (
    <>
      {advice && (
        <p className={className}>
          <Explained text={advice} title={fact} />
        </p>
      )}
      {(figures || children) && (
        <p className={className}>
          {figures && compared?.who && (
            <>
              {figures.before}
              <Told title={t("referenceNote", { value: figures.usual })} text={compared.sentence}>
                {figures.usual} {s("against.among", { who: compared.who })}
              </Told>
              {". "}
            </>
          )}
          {children}
        </p>
      )}
    </>
  );
}

/** A finding folded under its headline: its rank and its cost beside it, then, once open, what to do,
 * and its rounds by their number alone. */
async function Priority({
  item,
  before,
  said,
  told,
  numbered = true,
  ...shared
}: {
  item: Advice;
  /** The first priority's rounds, which this one may lead to again. */
  before: RoundsToWatch | null;
  /** The first priority's actions, explained there. */
  said: string[];
  /** Says what a clear signal is. */
  told: boolean;
  /** Shows its rank: the priorities have one, the other findings do not. */
  numbered?: boolean;
} & Shared) {
  const { report, locale, tone, matches, readOnly } = shared;
  const t = await getTranslations("advice");
  const { args } = item;
  const { fact } = headline(findingText(t, item, tone, locale));
  const watch = roundsToWatch(item.evidence, report.match_list);
  const [actions, strips] = await Promise.all([
    Actions({ ids: args.actions, said, brief: true }),
    stripsOf(item, report, matches),
  ]);
  const known = watch ? sharedRounds(watch, before) : 0;
  return (
    <li>
      <details className="group">
        <summary className="grid cursor-pointer list-none grid-cols-[minmax(0,1fr)_1rem] items-baseline gap-x-4 py-3 hover:text-highlight [&::-webkit-details-marker]:hidden">
          <span
            className={cn(
              "grid gap-x-3 gap-y-0.5 sm:items-baseline sm:gap-x-6",
              numbered
                ? "grid-cols-[1.25rem_minmax(0,1fr)] sm:grid-cols-[1.25rem_minmax(0,1fr)_auto]"
                : "sm:grid-cols-[minmax(0,1fr)_auto]",
            )}
          >
            {numbered && (
              <span className="font-heading text-xl leading-snug font-semibold text-muted-foreground tabular-nums">
                {item.priority}
              </span>
            )}
            <h3
              className={cn(
                "leading-snug font-semibold text-pretty",
                numbered ? "text-xl" : "text-[1.0625rem]",
              )}
            >
              {fact}
            </h3>
            <span
              className={cn(
                "text-sm text-muted-foreground tabular-nums sm:text-right",
                numbered && "max-sm:col-start-2",
              )}
            >
              <span className="font-semibold text-foreground">
                {t("costRounds", { touched: args.rounds_touched })}
              </span>
              {`, ${t("costLost", { lost: args.rounds_lost })}`}
              {args.strong && <span className="sm:block">{` · ${t("strong")}`}</span>}
            </span>
          </span>
          <ChevronDown
            aria-hidden="true"
            className="size-4 self-center text-muted-foreground transition-transform group-open:rotate-180"
          />
        </summary>
        <div className={cn("flex flex-col gap-5 pb-6", numbered && "sm:pl-8")}>
          <div className="flex flex-col gap-1.5">
            <Lines item={item} className="max-w-prose" {...shared} />
          </div>
          {strips.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              {watch ? (
                <WatchLink
                  watch={watch}
                  item={item}
                  session={report.id}
                  label={t}
                  variant="outline"
                />
              ) : (
                <p className="text-sm text-muted-foreground">{t("evidenceClosed")}</p>
              )}
              <RoundLinks
                lists={strips.map(({ id, name, title, match, cells, marks }) => ({
                  id,
                  name: match ? name : title,
                  rounds: cells.flatMap(({ round, won }) => {
                    const mark = marks[round];
                    return mark
                      ? {
                          round,
                          won,
                          label: mark.label,
                          view: mark.moments[0]?.view,
                          ticks: mark.moments.map((moment) => moment.tick),
                        }
                      : [];
                  }),
                }))}
                note={
                  known > 0
                    ? t(known === watch?.rounds ? "sharedAll" : "sharedSome", { count: known })
                    : null
                }
                labels={{
                  commands: t("commands"),
                  how: t("commandsHow"),
                  copy: t("copyCommand", { command: "{command}" }),
                }}
              />
            </div>
          )}
          {actions && (
            <div className="flex flex-col gap-3">
              <p className="text-sm font-medium text-muted-foreground">{t("actionsTitle")}</p>
              {actions}
            </div>
          )}
          <Verdict
            item={item}
            session={report.id}
            readOnly={readOnly}
            told={told}
            label={t(numbered ? "helpful" : "helpfulFinding")}
          />
        </div>
      </details>
    </li>
  );
}

/** What a clear signal means, and the player's vote. */
async function Verdict({
  item,
  session,
  readOnly,
  told,
  label,
}: {
  item: Advice;
  session: string;
  readOnly: boolean;
  /** Says what a clear signal is: once in the page, where the first one is. */
  told: boolean;
  /** The vote's question. */
  label: string;
}) {
  const t = await getTranslations("advice");
  if (!told && readOnly) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1.5 border-t border-line-soft pt-2.5 text-sm text-muted-foreground">
      {told && <p className="max-w-prose min-w-0 flex-1 basis-60">{t("strongHint")}</p>}
      {!readOnly && (
        <form action={vote} className="flex items-center gap-1">
          <input type="hidden" name="advice" value={item.id} />
          <input type="hidden" name="session" value={session} />
          <input type="hidden" name="current" value={item.my_vote ?? 0} />
          <span className="mr-1">{label}</span>
          <Button
            type="submit"
            name="vote"
            value={1}
            variant="ghost"
            size="icon-sm"
            aria-pressed={item.my_vote === 1}
            aria-label={t("useful")}
            title={t("useful")}
          >
            <ThumbsUp aria-hidden="true" />
          </Button>
          <Button
            type="submit"
            name="vote"
            value={-1}
            variant="ghost"
            size="icon-sm"
            aria-pressed={item.my_vote === -1}
            aria-label={t("notUseful")}
            title={t("notUseful")}
          >
            <ThumbsDown aria-hidden="true" />
          </Button>
        </form>
      )}
    </div>
  );
}

/** A finding's rounds to review, each match on its strip, in the order played. */
const stripsOf = (item: Advice, report: SessionReport, matches: Map<string, MatchDetail>) => {
  const open = new Set(playedMatches(report.match_list).map((match) => match.id));
  return Promise.all(
    evidenceByMatch(item.evidence, report.match_list).map((evidence) =>
      strip(
        evidence,
        matches.get(evidence.matchId),
        open.has(evidence.matchId),
        item.rule_id,
        report.id,
      ),
    ),
  );
};

/** What the marks mean, once in the page. */
async function Marks() {
  const t = await getTranslations("advice");
  return <RoundLegend lost={t("strip.lost")} won={t("strip.won")} review={t("strip.review")} />;
}

/** A match's rounds as its strips draw them, seen from the player. One list per match, however many
 * findings show it: the page then sends it once. */
const cellsOf = cache((match: MatchDetail): StripCell[] =>
  match.rounds.map((round) => ({
    round: round.round,
    won: round.winner_team === null ? null : round.winner_team === match.my_team,
    side: round.ct_team === match.my_team ? "CT" : "T",
    overtime: round.is_overtime,
  })),
);

/** The rounds to review in one match: on its strip of rounds when the match is known. */
async function strip(
  { matchId, rounds: byRound }: MatchEvidence,
  match: MatchDetail | undefined,
  /** Whether its rounds can be opened: the session lists it as ready, as for the main button. */
  open: boolean,
  /** The finding's rule: the viewer says what the moment is evidence for. */
  rule: string,
  /** The report's session: the viewer leads from one of its proofs to the next. */
  sessionId: string,
): Promise<Strip> {
  const t = await getTranslations("advice");
  const map = mapName(match?.map ?? [...byRound.values()][0]?.[0]?.map ?? null);
  // The demo to open: its score tells two matches on one map apart.
  const demo = match ? `${map} ${score(match.score_a, match.score_b, match.my_team)}` : map;
  // The 2D viewer opens on the moment (5 s before the event). It loads the match itself: one whose
  // details did not reach this page still opens.
  const viewer = (event: AdviceEvent, round: number) =>
    open
      ? momentHref(event.match_id, round, {
          tick: event.goto_tick,
          event: event.tick,
          rule,
          session: sessionId,
        })
      : undefined;
  const mark = (moments: AdviceEvent[], round: number, side: string, won: boolean | null) => ({
    label:
      won === null
        ? t("roundLabelSide", { round, side })
        : t("roundLabel", { round, side, result: t(won ? "won" : "lost") }),
    command:
      moments.length > 1
        ? t("roundCommandMany", { map: demo, round, side, count: moments.length })
        : t("roundCommand", { map: demo, round, side }),
    moments: moments.map((event, i) => {
      const command = `demo_gototick ${event.goto_tick}`;
      return {
        tick: event.goto_tick,
        label: t("moment", { index: i + 1, count: moments.length }),
        copy: t("copyCommand", { command }),
        view: viewer(event, round),
      };
    }),
  });
  if (match && match.rounds.length > 0 && match.my_team) {
    const me = match.my_team;
    const cells = cellsOf(match);
    const marks: Record<number, StripMark> = {};
    for (const { round, side, won } of cells) {
      const moments = byRound.get(round);
      if (moments) marks[round] = mark(moments, round, side ?? "", won);
    }
    const title = t("stripTitle", {
      map,
      score: score(match.score_a, match.score_b, me),
      rounds: match.rounds.length,
    });
    return { id: matchId, title, name: demo, match: true, cells, marks };
  }
  // The match could not be loaded: its rounds to review alone, one cell each, still with their
  // links and commands.
  const marks: Record<number, StripMark> = {};
  const cells = [...byRound].map(([round, moments]): StripCell => {
    const side = moments[0]?.side;
    marks[round] = mark(moments, round, side === "CT" || side === "T" ? side : "", null);
    return {
      round,
      won: null,
      side: side === "CT" || side === "T" ? side : null,
      overtime: false,
    };
  });
  const title = t("stripUnavailable", { map });
  return { id: matchId, title, name: demo, match: false, cells, marks };
}

/** A finding's actions: as many columns as they need. */
export const ACTIONS =
  "flex flex-col gap-3 sm:grid sm:grid-cols-[repeat(auto-fit,minmax(16rem,1fr))] sm:gap-x-10 sm:gap-y-4";

/** The actions of a priority, from the catalog (`messages/*.json`, `actions`): in-game
 * adjustments and drills. An action missing from the catalog is not shown; null without any. */
export async function Actions({
  ids,
  said = [],
  max,
  brief = false,
}: {
  ids: string[];
  /** Those the page already explains, under its first priority: here, their name. */
  said?: string[];
  max?: number;
  /** The report's: side by side where there is room, and on a phone, how to do the second one and the
   * next is folded under its name. */
  brief?: boolean;
}) {
  const [t, advice] = await Promise.all([getTranslations("actions"), getTranslations("advice")]);
  const known = ids.filter((id) => t.has(`${id}.title`)).slice(0, max);
  if (known.length === 0) return null;
  return (
    <ul className={brief ? ACTIONS : "flex flex-col gap-3"}>
      {known.map((id, i) => {
        const kind = id.split(".")[0] ?? "";
        const Icon = kind === "drill" ? Dumbbell : Compass;
        const line = (
          <>
            <span className="font-semibold">{t(`${id}.title`)}</span>{" "}
            <span className="text-sm text-muted-foreground">{t(`kinds.${kind}`)}</span>
          </>
        );
        const again = said.includes(id);
        const how = (
          <p className="mt-0.5 max-w-prose text-muted-foreground">
            {again ? advice("actionSaid") : t(`${id}.how`)}
          </p>
        );
        const folds = brief && i > 0 && !again;
        return (
          <li key={id} className="grid grid-cols-[1rem_minmax(0,1fr)] gap-x-2.5">
            <Icon
              aria-hidden="true"
              className={cn("mt-1 size-4 text-muted-foreground", folds && "max-sm:mt-2")}
            />
            {folds ? (
              <PhoneMore line={line}>{how}</PhoneMore>
            ) : (
              <div>
                {line}
                {how}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
