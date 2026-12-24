// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { ChevronDown, Compass, Dumbbell, Play, ThumbsDown, ThumbsUp } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { setTone, vote } from "@/app/actions";
import { Choice } from "@/components/choice";
import { followTrend } from "@/components/follow-up";
import { RoundStrips, type Strip, type StripCell } from "@/components/round-strip";
import { SESSION_MATCHES_ID } from "@/components/session-context";
import { Button, buttonVariants } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { type Locale, TONES, type Tone } from "@/i18n/locale";
import type { Advice, AdviceEvent, MatchDetail, SessionReport } from "@/lib/api";
import { cn } from "@/lib/cn";
import { mapName, metric, placeName, score } from "@/lib/format";
import { momentHref } from "@/lib/match";
import {
  evidenceByMatch,
  evidenceRounds,
  type MatchEvidence,
  priorityToKeep,
  roundsToWatch,
} from "@/lib/report";

/** The `id`s of the report's blocks a session without a priority points to. */
export const FOLLOW_UP_ID = "follow-up";
export const METRICS_ID = "metrics";

/**
 * The session's priorities, the first one open: the finding in the chosen tone with its cost at the
 * right, then the way to its first proof, what to do, the rounds on their matches' strips, and the
 * vote. The session's other findings come under them, folded. Without a priority, why, and where to
 * go next.
 */
export async function Priorities({
  report,
  locale,
  tone,
  matches,
  readOnly = false,
}: {
  report: SessionReport;
  locale: Locale;
  tone: Tone;
  /** The matches the evidence comes from, to draw their rounds. */
  matches: Map<string, MatchDetail>;
  /** The read-only demo: no vote. */
  readOnly?: boolean;
}) {
  const t = await getTranslations("advice");
  const { advice } = report;
  const others = report.other_findings ?? [];
  const shared = { report, locale, tone, matches, readOnly };
  return (
    <Panel
      title={t("title")}
      flush
      aside={
        <Choice
          action={setTone}
          name="tone"
          label={t("tone")}
          value={tone}
          options={TONES.map((option) => ({ value: option, label: t(option) }))}
        />
      }
    >
      {advice.length === 0 ? (
        <NoPriority report={report} />
      ) : (
        <ol className="divide-y divide-line-soft">
          {advice.map((item, index) => (
            <Priority key={item.id} item={item} first={index === 0} {...shared} />
          ))}
        </ol>
      )}
      {others.length > 0 && (
        // A named group: each finding inside is a `group` of its own, and its chevron must follow
        // its own fold, not this one.
        <details className="group/others border-t border-border">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-2.5 font-semibold text-muted-foreground hover:bg-muted/40 hover:text-foreground sm:px-5 [&::-webkit-details-marker]:hidden">
            {t("others", { count: others.length })}
            <ChevronDown
              aria-hidden="true"
              className="size-4 transition-transform group-open/others:rotate-180"
            />
          </summary>
          <ul className="divide-y divide-line-soft border-t border-line-soft">
            {others.map((item) => (
              <Priority key={item.id} item={item} numbered={false} {...shared} />
            ))}
          </ul>
        </details>
      )}
    </Panel>
  );
}

/**
 * The panel of a session without a priority, which has two very different reasons: no rule fired
 * (then the last priority still worth keeping in mind), or no reference to compare with yet (then
 * what is missing). Both end on the session itself. Chance is only named against the player's own
 * matches: against a level, the worker does not test it.
 */
async function NoPriority({ report }: { report: SessionReport }) {
  const t = await getTranslations("advice");
  const { reference } = report;
  const kept = reference.enough
    ? priorityToKeep(report.follow_up, (item) => followTrend(item) === "better")
    : null;
  const label = kept && `rules.${kept.rule_id}.label`;
  const keep = label && t.has(label) ? t(label) : null;
  const link = "text-link underline decoration-1 underline-offset-3 hover:decoration-2";
  return (
    <div className="flex flex-col gap-2 p-4 sm:px-5">
      <p className="text-base leading-snug font-semibold text-pretty sm:text-[1.0625rem]">
        {!reference.enough
          ? t(reference.level_pending ? "waitingLevel" : "waiting")
          : t(reference.kind === "self" ? "noneChance" : "noneLevel")}
      </p>
      <p className="max-w-prose text-sm text-muted-foreground">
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
        <p className="text-sm">
          {t("noneFollow", { label: keep })}{" "}
          <a href={`#${FOLLOW_UP_ID}`} className={link}>
            {t("noneFollowLink")}
          </a>
        </p>
      )}
      <p className="flex flex-wrap gap-x-5 gap-y-1.5 pt-1 text-sm">
        <a href={`#${SESSION_MATCHES_ID}`} className={link}>
          {t("matchesLink")}
        </a>
        <a href={`#${METRICS_ID}`} className={link}>
          {t("metricsLink")}
        </a>
      </p>
    </div>
  );
}

async function Priority({
  item,
  first = false,
  numbered = true,
  report,
  locale,
  tone,
  matches,
  readOnly,
}: {
  item: Advice;
  /** The first priority: open, and its rounds are the page's one primary action. */
  first?: boolean;
  /** Shows its rank: the priorities have one, the other findings do not. */
  numbered?: boolean;
  report: SessionReport;
  locale: Locale;
  tone: Tone;
  matches: Map<string, MatchDetail>;
  readOnly: boolean;
}) {
  const t = await getTranslations("advice");
  const { args } = item;
  const basis = args.basis === "pattern" ? "value" : args.basis;
  const text = t(`rules.${item.rule_id}.${tone}`, {
    events: args.events,
    session: metric(args.session, args.unit, basis, locale),
    reference: metric(args.reference, args.unit, basis, locale),
    zone: placeName(args.zone, (site) => t("bombsite", { site })),
    map: mapName(args.map ?? null),
    side: args.side ?? "",
    history: args.history_events ?? 0,
  });
  const watch = roundsToWatch(item.evidence, report.match_list, matches);
  return (
    <li>
      <details open={first} className="group">
        {/* A phone gives the finding the whole width, under its rank and its cost. */}
        <summary
          className={cn(
            "grid cursor-pointer list-none items-start gap-x-3 gap-y-1.5 p-4 max-[22rem]:gap-x-1.5 hover:bg-muted/40 sm:gap-y-1 sm:px-5 [&::-webkit-details-marker]:hidden",
            numbered
              ? "grid-cols-[auto_minmax(0,1fr)_auto_1rem] [grid-template-areas:'rank_badge_cost_fold'_'text_text_text_text'] sm:grid-cols-[1.25rem_minmax(0,1fr)_auto_1rem] sm:[grid-template-areas:'rank_text_cost_fold'_'._badge_cost_fold']"
              : "grid-cols-[minmax(0,1fr)_auto_1rem] [grid-template-areas:'badge_cost_fold'_'text_text_text'] sm:[grid-template-areas:'text_cost_fold'_'badge_cost_fold']",
          )}
        >
          {numbered && (
            <span className="text-[1.0625rem] leading-snug font-semibold text-muted-foreground [grid-area:rank]">
              {item.priority}
            </span>
          )}
          <span className="text-base leading-snug font-semibold text-pretty [grid-area:text] sm:text-[1.0625rem]">
            {text}
          </span>
          {args.strong && (
            <span className="justify-self-start whitespace-nowrap rounded border border-border px-1.5 py-px text-xs font-medium [grid-area:badge]">
              {t("strong")}
            </span>
          )}
          <span className="flex gap-x-1 text-[0.8125rem] whitespace-nowrap text-muted-foreground tabular-nums [grid-area:cost] max-sm:self-center sm:flex-col sm:items-end sm:pl-3 sm:leading-snug">
            <span className="font-semibold text-foreground sm:text-[1.0625rem]">
              {t("costLost", { lost: args.rounds_lost })}
            </span>{" "}
            <span>{t("costOf", { touched: args.rounds_touched })}</span>
          </span>
          <ChevronDown
            aria-hidden="true"
            className="mt-1 size-4 text-muted-foreground transition-transform [grid-area:fold] group-open:rotate-180"
          />
        </summary>
        <div
          className={cn("flex flex-col gap-5 px-4 pb-4 sm:pr-5", numbered ? "sm:pl-13" : "sm:pl-5")}
        >
          {watch && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <Link
                href={momentHref(watch.first.matchId, watch.first.round, {
                  tick: watch.first.tick,
                  event: watch.first.event,
                  rule: item.rule_id,
                  session: report.id,
                })}
                className={cn(
                  buttonVariants({ variant: first ? "default" : "outline" }),
                  "max-sm:w-full",
                )}
              >
                <Play aria-hidden="true" />
                {watch.rounds === 1
                  ? t("reviewOne", { round: watch.first.round })
                  : t("review", { count: watch.rounds })}
                <span className="sr-only">{`, ${t(`rules.${item.rule_id}.label`)}`}</span>
              </Link>
              {watch.proofs > 1 && (
                <span className="text-[0.8125rem] text-muted-foreground max-sm:hidden">
                  {t("reviewHint")}
                </span>
              )}
            </div>
          )}
          <Actions ids={args.actions} title={t("actionsTitle")} />
          <Evidence item={item} report={report} matches={matches} />
          {(args.strong || !readOnly) && (
            <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1.5 border-t border-line-soft pt-2.5 text-[0.8125rem] text-muted-foreground">
              {args.strong && (
                <p className="max-w-prose min-w-0 flex-1 basis-60">{t("strongHint")}</p>
              )}
              {!readOnly && (
                <form action={vote} className="ml-auto flex items-center gap-1">
                  <input type="hidden" name="advice" value={item.id} />
                  <input type="hidden" name="session" value={report.id} />
                  <input type="hidden" name="current" value={item.my_vote ?? 0} />
                  <span className="mr-1">{t(numbered ? "helpful" : "helpfulFinding")}</span>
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
          )}
        </div>
      </details>
    </li>
  );
}

/** A finding's rounds to review, each match on its strip, in the order played. */
async function Evidence({
  item,
  report,
  matches,
}: {
  item: Advice;
  report: SessionReport;
  matches: Map<string, MatchDetail>;
}) {
  const t = await getTranslations("advice");
  const strips = await Promise.all(
    evidenceByMatch(item.evidence, report.match_list).map((evidence) =>
      strip(evidence, matches.get(evidence.matchId), item.rule_id, report.id),
    ),
  );
  if (strips.length === 0) return null;
  return (
    <div className="flex flex-col gap-3">
      <p className="flex flex-wrap justify-between gap-x-4 gap-y-1 text-[0.8125rem] text-muted-foreground">
        <span className="font-medium">
          {t("evidence", { count: evidenceRounds(item.evidence) })}
        </span>
        {strips.some((found) => found.match) && <span>{t("stripLegend")}</span>}
      </p>
      <RoundStrips strips={strips} labels={{ copied: t("copied"), view: t("view2d") }} />
    </div>
  );
}

/** The rounds to review in one match: on its strip of rounds when the match is known. */
async function strip(
  { matchId, rounds: byRound }: MatchEvidence,
  match: MatchDetail | undefined,
  /** The finding's rule: the viewer says what the moment is evidence for. */
  rule: string,
  /** The report's session: the viewer leads from one of its proofs to the next. */
  sessionId: string,
): Promise<Strip> {
  const t = await getTranslations("advice");
  const map = mapName(match?.map ?? [...byRound.values()][0]?.[0]?.map ?? null);
  // The demo to open: its score tells two matches on one map apart.
  const demo = match ? `${map} ${score(match.score_a, match.score_b, match.my_team)}` : map;
  // The 2D viewer opens on the moment (5 s before the event), when the match can be loaded.
  const viewer = (event: AdviceEvent, round: number) =>
    match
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
    const cells = match.rounds.map((round, i): StripCell => {
      const side = round.ct_team === me ? "CT" : "T";
      const won = round.winner_team === null ? null : round.winner_team === me;
      const moments = byRound.get(round.round);
      const previous = match.rounds[i - 1];
      return {
        round: round.round,
        won,
        side,
        half: previous !== undefined && previous.ct_team !== round.ct_team,
        mark: moments ? mark(moments, round.round, side, won) : undefined,
      };
    });
    const title = t("stripTitle", {
      map,
      score: score(match.score_a, match.score_b, me),
      rounds: match.rounds.length,
    });
    return { id: matchId, title, match: true, cells };
  }
  // The match could not be loaded: its rounds to review alone, one cell each, still with their
  // commands.
  const cells = [...byRound].map(([round, moments]): StripCell => {
    const side = moments[0]?.side;
    const known = side === "CT" || side === "T" ? side : null;
    return {
      round,
      won: null,
      side: known,
      half: false,
      mark: mark(moments, round, side ?? "", null),
    };
  });
  return { id: matchId, title: t("stripUnavailable", { map }), match: false, cells };
}

/** The actions of a priority, from the catalog (`messages/*.json`, `actions`): in-game
 * adjustments and drills. An action missing from the catalog is not shown. */
async function Actions({ ids, title }: { ids: string[]; title: string }) {
  const t = await getTranslations("actions");
  const known = ids.filter((id) => t.has(`${id}.title`));
  if (known.length === 0) return null;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-[0.8125rem] font-medium text-muted-foreground">{title}</p>
      <ul className="flex flex-col gap-3">
        {known.map((id) => {
          const kind = id.split(".")[0] ?? "";
          const Icon = kind === "drill" ? Dumbbell : Compass;
          return (
            <li key={id} className="grid grid-cols-[1rem_minmax(0,1fr)] gap-x-2.5">
              <Icon aria-hidden="true" className="mt-1 size-4 text-muted-foreground" />
              <div>
                <span className="font-semibold">{t(`${id}.title`)}</span>{" "}
                <span className="text-[0.8125rem] text-muted-foreground">{t(`kinds.${kind}`)}</span>
                <p className="mt-0.5 max-w-prose text-sm text-muted-foreground">{t(`${id}.how`)}</p>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
