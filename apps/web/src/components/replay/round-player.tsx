// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";
//
// A round, replayed on the model of its map: the answer beside it, what happened, and what plays it.
// The page opens still, on its moment. Everything goes through one controller; this component is
// rendered when the round arrives and when a view is chosen, never as time goes.
import { ExternalLink } from "lucide-react";
import dynamic from "next/dynamic";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ReliefStage } from "@/components/relief/relief-stage";
import {
  useRelief,
  useReliefState,
  useReliefStep,
  useRoundReplay,
} from "@/components/relief/use-relief";
import { Panel } from "@/components/ui/panel";
import { type Locale, ROUND_VIEW_COOKIE, type Theme } from "@/i18n/locale";
import { hasClimate } from "@/lib/climates";
import { cn } from "@/lib/cn";
import { HIT } from "@/lib/hit";
import type { ReliefController } from "@/lib/relief/controller";
import { clockAt } from "@/lib/relief/round";
import { FRAMING, type ReliefView } from "@/lib/relief/shots";
import { type Side, TWO_LEVELS } from "@/lib/replay";
import { answerOf, answerTo, capital, fill, sayAnswer } from "@/lib/round-answer";
import { ownSide, type RoundEvent, roundEvents } from "@/lib/round-events";
import { playbackKey } from "@/lib/round-keys";
import { CreditList, EventList, type NameOf } from "./event-list";
import { type Opened, stayOpened } from "./opened";
import type { ViewerComment, ViewerReview } from "./review-panel";
import { RoundDock } from "./round-dock";
import type { RoundLabels } from "./round-labels";
import { FIRST, MORE, NAV, ROUND, SIDE, STAGE, TRAIL, WORDS } from "./round-layout";
import { MomentButton, RoundWords } from "./round-words";
import { TeamPanels } from "./team-panels";
import { TurnButtons } from "./turn-buttons";
import { CreditsWaiting, EventsWaiting, LinesWaiting, TeamsWaiting } from "./waiting";

/** Where the win-probability model is explained. */
const WINPROB_METHOD = "https://github.com/untraded/untraded/blob/main/docs/winprob.md";

/** A team's review in the viewer, fetched only by the team's viewer: the player's own viewer
 * carries none of it. */
const ReviewPanel = dynamic(() => import("./review-panel").then((m) => m.ReviewPanel));
const CommentMarks = dynamic(() => import("./review-panel").then((m) => m.CommentMarks));

const NO_EVENTS: RoundEvent[] = [];
const STEADY = { ...FRAMING, steady: true };

/** Remembers whether the round is looked at flat: the server opens the next one the same way. */
function remember(view: ReliefView) {
  // biome-ignore lint/suspicious/noDocumentCookie: a plain preference, read by the server.
  document.cookie = `${ROUND_VIEW_COOKIE}=${view === "flat" ? "flat" : "model"}; path=/; max-age=31536000; samesite=lax`;
}

export function RoundPlayer({
  matchId,
  round,
  map,
  theme,
  start,
  event,
  at,
  focus,
  focusName,
  me,
  team,
  distance,
  flat: openFlat,
  labels,
  locale,
  review,
  head,
  tools,
  nav,
  navFirst,
  trail,
  outcome,
}: {
  matchId: string;
  round: number;
  /** The match's map, known before the replay: its picture and its model are fetched alongside. */
  map: string | null;
  theme: Theme;
  /** The moment to review, and its event when the link has it. */
  start: number | null;
  event: number | null;
  /** Without a moment to review, the tick it opens on. */
  at: number | null;
  /** The player the page is about, and their name when the match has it. */
  focus: string;
  focusName: string | null;
  /** The signed-in player: they are "you". */
  me: string;
  /** The team the page calls "your team", when the match says it. */
  team: "A" | "B" | null;
  /** Whether the question is about the closest teammate: the line to them is then the answer. */
  distance: boolean;
  /** The player looked at their last round flat. */
  flat: boolean;
  labels: RoundLabels;
  locale: Locale;
  review: ViewerReview | null;
  /** The round's title and its question. */
  head: ReactNode;
  tools: ReactNode;
  /** Where the page leads: the proofs or the rounds around it. */
  nav: ReactNode;
  /** They are proofs: a phone has them over the model, beside the button that plays the moment. */
  navFirst: boolean;
  /** The way back, for a phone: elsewhere it is over the title. */
  trail: ReactNode;
  /** How the round ended. */
  outcome: string;
}) {
  const { replay, problem, retry } = useRoundReplay(matchId, round, map);
  const asks: Opened = {
    place: [matchId, round, focus, start, event, at].join("/"),
    comment: review?.open ?? null,
    at: at ?? review?.comments.find((c) => c.id === review.open)?.tick ?? null,
  };
  const [kept, setKept] = useState(asks);
  const opened = stayOpened(kept, asks, replay !== null);
  const [picks, setChosen] = useState(opened.comment);
  if (opened !== kept) {
    setKept(opened);
    // The comment of the address deleted by a teammate: the one picked on the page stays.
    if (opened.place !== kept.place || opened.comment !== null) setChosen(opened.comment);
  }
  // A comment deleted is no longer chosen.
  const chosen = review?.comments.some((c) => c.id === picks) ? picks : null;
  const openView: ReliefView = openFlat ? "flat" : "moment";
  const controller = useRelief(
    replay,
    { me: focus, start, event, at: start === null ? opened.at : null, distance },
    openView,
  );
  // An empty replay has no controller: there is nothing to show.
  const lost = problem ?? (replay && !controller ? "missing" : null);
  /** The replay is on its way: the room of what it brings is kept. */
  const waiting = !controller && !lost;
  const state = useReliefState(controller);
  const view = state?.view ?? (controller ? null : openView);
  const [kind, setKind] = useState<"model" | "flat" | null>(null);
  const [unloaded, setUnloaded] = useState(false);
  const onKind = useCallback((now: "model" | "flat" | null, away: boolean) => {
    setKind(now);
    setUnloaded(away);
  }, []);

  const shown = controller?.round ?? null;
  const you = focus === me;
  const name = you ? null : (shown?.players.find((p) => p.mine)?.name ?? focusName);
  const events = useMemo(() => (shown ? roundEvents(shown) : NO_EVENTS), [shown]);
  const own = useMemo(() => shown && ownSide(shown, team, me), [shown, team, me]);
  const side: Side = own ?? "CT";
  /** The same two names wherever the teams are: a player changes sides, and colours with them. */
  const names = useMemo(() => {
    const other: Side = side === "CT" ? "T" : "CT";
    if (!shown) return { own: labels.yourTeam, other: labels.sides[other] };
    return own
      ? {
          own: fill(labels.teams.own, { side }),
          other: fill(labels.teams.other, { side: other }),
        }
      : { own: labels.sides[side], other: labels.sides[other] };
  }, [own, shown, side, labels]);
  const sides = useMemo(
    () => [
      { side, name: names.own },
      { side: (side === "CT" ? "T" : "CT") as Side, name: names.other },
    ],
    [side, names],
  );
  /** The action chosen in the list or on the curve: the words are then about it, until the page's
   * own moment is asked for again. */
  const picked = state && shown && state.moment !== shown.moment ? state.moment : null;
  const answer = useMemo(() => {
    if (!shown) return null;
    const question = {
      blinds: replay?.blinds ?? [],
      team: { side, name: own ? labels.yourTeam : names.own },
    };
    return picked
      ? answerTo(shown, picked, question)
      : answerOf(shown, { ...question, proof: start !== null });
  }, [shown, replay, start, picked, side, own, names, labels]);
  const nameOf = useCallback<NameOf>(
    (person) =>
      person === null
        ? labels.world
        : person.bot
          ? capital(labels.answer.all.bot)
          : person.id === me
            ? labels.you
            : (person.name ?? "?"),
    [labels, me],
  );
  const words = useMemo(
    () => ({
      ...labels.stage,
      you: name ?? labels.you,
      label: answer ? sayAnswer(answer, labels.answer, name) : labels.stage.label,
    }),
    [labels, name, answer],
  );

  /** Whose form is whose, and the bomb's when it is ever seen by itself. */
  const legend = useMemo(() => {
    if (!shown) return undefined;
    const teams = sides.map((one) => ({ side: one.side, text: one.name }));
    const lies = shown.planted !== null || shown.bomb.events.some(({ type }) => type === "dropped");
    return lies ? [...teams, { side: "bomb" as const, text: capital(labels.bomb) }] : teams;
  }, [shown, sides, labels]);

  const onView = useCallback(
    (to: ReliefView) => {
      remember(to);
      controller?.look(to);
    },
    [controller],
  );
  const onShow = useCallback(
    ({ kill, tick }: RoundEvent) => {
      if (kill) controller?.showKill(kill);
      else controller?.showTick(tick);
    },
    [controller],
  );
  const roundTime = useCallback(
    (tick: number) => (shown ? clockAt(shown, tick).text : ""),
    [shown],
  );
  /** A comment chosen: the playback pauses on its instant, so that it is read where it was said. */
  const choose = useCallback(
    (comment: ViewerComment) => {
      setChosen(comment.id);
      if (comment.tick === null || !controller) return;
      controller.pause();
      controller.seek(comment.tick);
    },
    [controller],
  );
  // Another comment of this round in the address: gone to like one chosen on the page.
  const followed = useRef(opened);
  useEffect(() => {
    const was = followed.current;
    followed.current = opened;
    if (was.place !== opened.place || was.comment === opened.comment) return;
    const comment = review?.comments.find((c) => c.id === opened.comment);
    if (comment) choose(comment);
  }, [opened, review, choose]);

  const player = useRef<HTMLDivElement>(null);
  // From anywhere on the page: nobody has to find what holds the keys first.
  useEffect(() => {
    if (!controller) return;
    const onKey = (pressed: KeyboardEvent) => {
      if (pressed.defaultPrevented) return;
      const page = player.current;
      // Past the rail by its link, the focus is on what holds the page: there too.
      const inside =
        page !== null &&
        (page.contains(pressed.target as Node | null) || page.closest("main") === pressed.target);
      const does = playbackKey(pressed, inside);
      if (does === null) return;
      if (does === "next" || does === "previous") {
        const link = page?.querySelector<HTMLAnchorElement>(`a[data-way="${does}"]`);
        if (!link) return;
        pressed.preventDefault();
        if (pressed.repeat) return;
        link.focus({ preventScroll: true });
        link.click();
        return;
      }
      pressed.preventDefault();
      if (typeof does === "number") controller.jump(does);
      // Held down, it is one press.
      else if (pressed.repeat) return;
      else if (does === "toggle") controller.toggle();
      else {
        controller.flip();
        remember(controller.getState().view ?? "moment");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [controller]);

  const note = [
    kind === "flat" &&
      view !== "flat" &&
      shown?.mapped &&
      (unloaded ? labels.stage.unloaded : labels.stage.flat),
    shown && !shown.mapped && labels.stage.unknownMap,
    shown?.truncated && labels.stage.truncated,
  ].filter(Boolean);
  const comments = review?.comments.some((c) => c.tick !== null) && review;
  return (
    <div ref={player} className={ROUND}>
      <div className={FIRST}>
        <div className={cn(WORDS, "group/words")} data-chosen={picked ? "" : undefined}>
          {head}
          <RoundWords
            controller={controller}
            answer={answer}
            chosen={picked}
            playing={state?.playing ?? false}
            name={name}
            proof={start !== null}
            apart={navFirst}
            lost={lost !== null}
            labels={labels}
            locale={locale}
            tools={tools}
          />
          {note.length > 0 && (
            <p className="mt-2 text-[0.8125rem] text-muted-foreground">{note.join(" ")}</p>
          )}
        </div>

        {navFirst && (
          <div className={NAV}>
            {!lost && (
              <MomentButton
                controller={controller}
                chosen={picked !== null}
                proof
                labels={labels}
                className="max-w-[9rem] px-2 md:hidden"
              />
            )}
            {nav}
          </div>
        )}
        <div className={cn(STAGE, "text-foreground")} data-tint={hasClimate(map) ? map : undefined}>
          {kind === "model" && controller && (
            <TurnButtons controller={controller} labels={labels} />
          )}
          <ReliefStage
            map={map}
            controller={controller}
            problem={lost}
            onRetry={retry}
            theme={theme}
            words={words}
            framing={STEADY}
            studied
            flat={view === "flat"}
            legend={legend}
            notes={false}
            faded
            sketched
            onKind={onKind}
            className="absolute inset-0 aspect-auto sm:aspect-auto"
          />
        </div>
        {!navFirst && <div className={NAV}>{nav}</div>}
      </div>

      <RoundDock
        controller={controller}
        events={events}
        side={side}
        names={names}
        you={you}
        storeys={shown ? shown.storeys : map !== null && TWO_LEVELS.has(map)}
        openView={openView}
        onView={onView}
        onShow={onShow}
        labels={labels}
        locale={locale}
        marks={
          shown &&
          comments && (
            <CommentMarks
              comments={comments.comments}
              from={shown.start}
              to={shown.end}
              chosen={chosen}
              onChoose={choose}
              roundTime={roundTime}
              labels={comments.labels}
            />
          )
        }
      />

      <div className={TRAIL}>{trail}</div>

      <div className={SIDE} data-side-column="">
        {review && (
          <Review
            controller={controller}
            last={replay?.end_tick ?? null}
            review={review}
            chosen={chosen}
            onChoose={controller ? choose : null}
            roundTime={controller ? roundTime : null}
          />
        )}
        <section>
          <h2 className="pb-2 text-[1.0625rem] leading-tight font-semibold">{outcome}</h2>
          {waiting && <EventsWaiting />}
          {lost && <p className="text-sm text-muted-foreground">{labels.noActions}</p>}
          {controller && (
            <EventList
              controller={controller}
              events={events}
              labels={labels}
              nameOf={nameOf}
              me={me}
              onShow={onShow}
            />
          )}
        </section>
      </div>

      <div className={MORE}>
        {waiting && (
          <div data-waiting="" className="contents">
            <Panel title={labels.players} bodyClassName="py-4">
              <TeamsWaiting />
            </Panel>
            <Panel title={labels.credits}>
              <p className="pb-2 text-[0.8125rem]">
                <LinesWaiting widths={["w-2/3"]} />
              </p>
              <CreditsWaiting />
            </Panel>
          </div>
        )}
        {controller && shown && (
          <>
            <Panel title={labels.players} bodyClassName="py-4">
              <TeamPanels controller={controller} sides={sides} labels={labels} nameOf={nameOf} />
            </Panel>
            <Panel
              title={labels.credits}
              aside={
                <span className="flex flex-wrap gap-x-3">
                  {shown.winprob && (
                    <span>{fill(labels.model, { model: shown.winprob.model })}</span>
                  )}
                  <a
                    href={WINPROB_METHOD}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={cn(
                      "inline-flex items-center gap-1 text-link underline underline-offset-3",
                      HIT,
                    )}
                  >
                    {labels.method}
                    <ExternalLink aria-hidden="true" className="size-3" />
                  </a>
                </span>
              }
            >
              <p className="pb-2 text-[0.8125rem] text-muted-foreground">
                {shown.winprob ? labels.creditsNote : labels.noWinprob}
              </p>
              {shown.winprob && (
                <CreditList
                  round={shown}
                  events={events}
                  labels={labels}
                  nameOf={nameOf}
                  me={me}
                  onShow={onShow}
                />
              )}
            </Panel>
          </>
        )}
        {/* How to read a round that is not there: nothing. */}
        {!lost && (
          <p className="flex flex-wrap gap-x-5 gap-y-1 text-[0.8125rem] text-muted-foreground">
            <span className="sr-only">{labels.reading}</span>
            {start !== null && <span>{labels.legendMoment}</span>}
            {comments && <span>{comments.labels.legend}</span>}
            <span className="pointer-coarse:hidden">{labels.keys}</span>
          </p>
        )}
      </div>
    </div>
  );
}

/** The team's comments, and the form to write one at the instant shown. The instant is what the
 * form's label says: exact while the round is still, a whole second of it while it plays, so that
 * the panel is not rendered at each frame. */
function Review({
  controller,
  last,
  ...panel
}: {
  controller: ReliefController | null;
  /** The round's last tick: a comment is within it. */
  last: number | null;
  review: ViewerReview;
  chosen: string | null;
  onChoose: ((comment: ViewerComment) => void) | null;
  roundTime: ((tick: number) => string) | null;
}) {
  const tick = useReliefStep(controller, (now, { round, getState }) =>
    getState().playing
      ? round.start + Math.floor((now - round.start) / round.tickrate) * round.tickrate
      : Math.round(now),
  );
  return <ReviewPanel {...panel} tick={tick === null ? null : Math.min(tick, last ?? tick)} />;
}
