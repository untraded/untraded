// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { ChevronDown, Compass, Dumbbell, ThumbsDown, ThumbsUp } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { setTone, vote } from "@/app/actions";
import { Choice } from "@/components/choice";
import { RoundStrip, type StripCell } from "@/components/round-strip";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { type Locale, TONES, type Tone } from "@/i18n/locale";
import type { Advice, AdviceEvent, MatchDetail } from "@/lib/api";
import { cn } from "@/lib/cn";
import { mapName, metric, placeName, score } from "@/lib/format";
import { momentHref } from "@/lib/match";

/**
 * The session's priorities, the first one open: the finding in the chosen tone and its cost, then
 * the rounds to review on their match's strip, what to do, and the vote. The session's other
 * findings come under them, folded.
 */
export async function Priorities({
  advice,
  others,
  sessionId,
  locale,
  tone,
  hasReference,
  matches,
  readOnly = false,
}: {
  advice: Advice[];
  /** The other rules that fired, beyond the priorities. */
  others: Advice[];
  sessionId: string;
  locale: Locale;
  tone: Tone;
  hasReference: boolean;
  /** The matches the evidence comes from, to draw their rounds. */
  matches: Map<string, MatchDetail>;
  /** The read-only demo: no vote. */
  readOnly?: boolean;
}) {
  const t = await getTranslations("advice");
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
        <p className="p-4 text-muted-foreground">{hasReference ? t("none") : t("noReference")}</p>
      ) : (
        <ol className="divide-y divide-line-soft">
          {advice.map((item, index) => (
            <Priority
              key={item.id}
              item={item}
              open={index === 0}
              sessionId={sessionId}
              locale={locale}
              tone={tone}
              matches={matches}
              readOnly={readOnly}
            />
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
              <Priority
                key={item.id}
                item={item}
                open={false}
                numbered={false}
                sessionId={sessionId}
                locale={locale}
                tone={tone}
                matches={matches}
                readOnly={readOnly}
              />
            ))}
          </ul>
        </details>
      )}
    </Panel>
  );
}

async function Priority({
  item,
  open,
  numbered = true,
  sessionId,
  locale,
  tone,
  matches,
  readOnly,
}: {
  readOnly: boolean;
  item: Advice;
  open: boolean;
  /** Shows its rank: the priorities have one, the other findings do not. */
  numbered?: boolean;
  sessionId: string;
  locale: Locale;
  tone: Tone;
  matches: Map<string, MatchDetail>;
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
  const byMatch = new Map<string, AdviceEvent[]>();
  for (const event of item.evidence) {
    const group = byMatch.get(event.match_id);
    if (group) group.push(event);
    else byMatch.set(event.match_id, [event]);
  }
  return (
    <li>
      <details open={open} className="group">
        <summary
          className={cn(
            "grid cursor-pointer list-none hover:bg-muted/40 gap-x-3 gap-y-0.5 p-4 sm:px-5 [&::-webkit-details-marker]:hidden",
            numbered
              ? "grid-cols-[1.25rem_minmax(0,1fr)_1.25rem]"
              : "grid-cols-[minmax(0,1fr)_1.25rem]",
          )}
        >
          {numbered && (
            <span className="text-[1.0625rem] font-semibold text-muted-foreground">
              {item.priority}
            </span>
          )}
          <span className="text-base leading-snug font-semibold text-pretty sm:text-[1.0625rem]">
            {text}
          </span>
          <ChevronDown
            aria-hidden="true"
            className="mt-1 size-4 text-muted-foreground transition-transform group-open:rotate-180"
          />
          <span
            className={cn(
              "flex flex-wrap items-center gap-x-2 gap-y-1 text-[0.8125rem] text-muted-foreground",
              numbered && "col-start-2",
            )}
          >
            {args.strong && (
              <span className="rounded border border-border px-1.5 py-px text-xs font-medium text-foreground">
                {t("strong")}
              </span>
            )}
            {t("costLong", { touched: args.rounds_touched, lost: args.rounds_lost })}
          </span>
        </summary>
        <div
          className={cn("flex flex-col gap-5 px-4 pb-4 sm:pr-5", numbered ? "sm:pl-12" : "sm:pl-5")}
        >
          {args.strong && <p className="text-sm text-muted-foreground">{t("strongHint")}</p>}
          <div className="flex flex-col gap-3">
            <p className="text-[0.8125rem] font-medium text-muted-foreground">
              {t("evidence", { count: item.evidence.length })}
            </p>
            {[...byMatch].map(([matchId, events]) => (
              <Evidence
                key={matchId}
                events={events}
                match={matches.get(matchId)}
                rule={item.rule_id}
                sessionId={sessionId}
              />
            ))}
          </div>
          <Actions ids={args.actions} title={t("actionsTitle")} />
          {!readOnly && (
            <form
              action={vote}
              className="flex items-center justify-end gap-1 border-t border-line-soft pt-2.5 text-[0.8125rem] text-muted-foreground"
            >
              <input type="hidden" name="advice" value={item.id} />
              <input type="hidden" name="session" value={sessionId} />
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
      </details>
    </li>
  );
}

/** The rounds to review in one match: on its strip of rounds when the match is known. */
async function Evidence({
  events,
  match,
  rule,
  sessionId,
}: {
  events: AdviceEvent[];
  match: MatchDetail | undefined;
  /** The priority's rule: the viewer says what the moment is evidence for. */
  rule: string;
  /** The report's session: the viewer leads from one of its proofs to the next. */
  sessionId: string;
}) {
  const t = await getTranslations("advice");
  // A rule can flag several moments in one round (two teammates untraded, two team flashes):
  // every one of them stays reachable from its round.
  const byRound = new Map<number, AdviceEvent[]>();
  for (const event of events) {
    const group = byRound.get(event.round);
    if (group) group.push(event);
    else byRound.set(event.round, [event]);
  }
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
        ? t("roundCommandMany", { round, side, count: moments.length })
        : t("roundCommand", { round, side }),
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
  let cells: StripCell[];
  let title: string;
  if (match && match.rounds.length > 0 && match.my_team) {
    const me = match.my_team;
    cells = match.rounds.map((round, i) => {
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
    title = t("stripTitle", {
      map: mapName(match.map),
      score: score(match.score_a, match.score_b, me),
      rounds: match.rounds.length,
    });
  } else {
    // The match could not be loaded: its rounds to review alone, one cell each, still with their
    // commands.
    cells = [...byRound].map(([round, moments]) => {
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
    title = t("stripUnavailable", { map: mapName(events[0]?.map ?? null) });
  }
  return (
    <RoundStrip
      title={title}
      match={Boolean(match && match.rounds.length > 0 && match.my_team)}
      legend={t("stripLegend")}
      cells={cells}
      labels={{ copied: t("copied"), view: t("view2d") }}
    />
  );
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
