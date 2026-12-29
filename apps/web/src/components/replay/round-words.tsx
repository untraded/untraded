// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";
//
// What the page says of its moment, beside the model: the answer, what it cost, with what, and what
// was left. The replay brings it a moment after the page: its place is kept.
import { Play, Undo2 } from "lucide-react";
import { type ReactNode, useMemo, useRef } from "react";
import { useReliefTick } from "@/components/relief/use-relief";
import { Button } from "@/components/ui/button";
import type { Locale } from "@/i18n/locale";
import { cn } from "@/lib/cn";
import { pluralLabel, signed } from "@/lib/format";
import type { ReliefController } from "@/lib/relief/controller";
import { clockAt, type Moment } from "@/lib/relief/round";
import { weaponName } from "@/lib/replay";
import { fill, type RoundAnswer, sayAnswer, sayPart } from "@/lib/round-answer";
import type { RoundLabels } from "./round-labels";
import { LinesWaiting, SENTENCE, WORDS_ROOM } from "./waiting";

export function RoundWords({
  controller,
  answer,
  chosen,
  playing,
  name,
  proof,
  apart,
  lost,
  labels,
  locale,
  tools,
}: {
  controller: ReliefController | null;
  answer: RoundAnswer | null;
  /** The action chosen in the round, which `answer` is then about; null: the page's own moment. */
  chosen: Moment | null;
  /** The round plays on: what is said of one instant is then quieter. */
  playing: boolean;
  /** Who the sentence is about; null: the reader. */
  name: string | null;
  /** The page was opened on a moment to review: its answer is longer. */
  proof: boolean;
  /** On a phone, the moment's button is elsewhere: with the proofs around this one. */
  apart: boolean;
  /** There is no replay, hence no answer to wait for. */
  lost: boolean;
  labels: RoundLabels;
  locale: Locale;
  /** For who has the demo open in the game. */
  tools: ReactNode;
}) {
  const said = useMemo(
    () => answer && sayAnswer(answer, labels.answer, name),
    [answer, labels, name],
  );
  /** Of which instant the sentence is, unless it says it: the picture moves on, not the words. */
  const when =
    proof && !chosen && controller && answer && !answer.parts.some((p) => "time" in p.values)
      ? fill(labels.momentAt, {
          time: clockAt(controller.round, controller.round.moment.tick).text,
        })
      : null;
  const quiet = playing && "text-muted-foreground";
  const box = useRef<HTMLDivElement>(null);
  const { points = null, shot = null, after = null } = answer ?? {};
  const weapon = shot && (weaponName(shot.weapon, labels.weapons) ?? null);
  const how = shot && weapon ? shotText(shot, weapon, name, labels) : null;
  // The command for the game needs no replay.
  if (lost) return <div className="mt-2">{tools}</div>;
  return (
    <div
      ref={box}
      tabIndex={-1}
      className={cn("outline-none", WORDS_ROOM[!proof ? "round" : apart ? "proof" : "moment"])}
    >
      {!said && (
        <noscript>
          <style>{"[data-waiting]{display:none!important}"}</style>
          <p className="text-[1.0625rem] leading-snug font-medium">{labels.noScript}</p>
        </noscript>
      )}
      {/* Choosing an action changes what is said: a screen reader hears it. */}
      <div aria-live="polite">
        {chosen && controller && (
          <p className="mb-1 text-sm text-muted-foreground tabular-nums">
            {fill(labels.chosen, { time: clockAt(controller.round, chosen.tick).text })}
          </p>
        )}
        <p
          className={cn(
            "text-[1.0625rem] leading-snug font-medium text-pretty md:@6xl:text-[1.375rem] md:@6xl:leading-[1.32]",
            quiet,
          )}
        >
          {when && (
            <>
              <span className="font-normal whitespace-nowrap text-muted-foreground tabular-nums">
                {when}
              </span>{" "}
            </>
          )}
          {said ?? <LinesWaiting widths={proof ? SENTENCE : SENTENCE.slice(0, 1)} />}
        </p>
      </div>
      {/* Its height follows the answer's: it comes with it, rather than be pushed down by it. */}
      {!said && proof && (
        <div className="mt-3 text-sm md:@6xl:mt-5 md:@6xl:text-base">
          <LinesWaiting widths={["w-1/3", "w-1/2"]} />
        </div>
      )}
      {/* On a phone, the cost shares its line with the button, or with who shot. */}
      <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 md:@6xl:mt-4 md:@6xl:flex-col md:@6xl:items-start md:@6xl:gap-y-2">
        {points ? (
          <strong
            className={cn(
              "font-heading text-[2.125rem] leading-none font-bold tracking-tighter tabular-nums md:@6xl:text-[3.25rem]",
              quiet,
            )}
          >
            {signed(points, locale)}{" "}
            <span className="text-lg tracking-tight md:@6xl:text-2xl">
              {pluralLabel(labels.points, Math.abs(points), locale)}
            </span>
          </strong>
        ) : null}
        {how && (
          <p
            className={cn(
              "text-sm font-medium",
              apart
                ? "max-md:min-w-0 max-md:flex-1 max-md:leading-tight"
                : "max-md:order-2 max-md:basis-full",
            )}
          >
            {how}
          </p>
        )}
        {after && (
          <p className="leading-snug text-muted-foreground max-md:hidden">
            {sayPart(after, labels.answer, name)}
          </p>
        )}
        {said && (proof || chosen) && (
          <div
            className={cn(
              "flex flex-wrap items-center gap-x-3 gap-y-2 md:@6xl:mt-2",
              apart && "max-md:hidden",
            )}
          >
            <MomentButton
              controller={controller}
              chosen={chosen !== null}
              proof={proof}
              labels={labels}
              // Without a proof, the button leaves with the action: the focus stays here.
              onBack={proof ? undefined : () => box.current?.focus({ preventScroll: true })}
            />
            {!chosen && (
              <>
                {tools}
                <Countdown controller={controller} labels={labels} />
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** With what the player was killed and from how far; with whose hand, when the answer is about the
 * teammate: a weapon alone would be anyone's. */
function shotText(
  { by, metres, headshot }: NonNullable<RoundAnswer["shot"]>,
  weapon: string,
  name: string | null,
  labels: RoundLabels,
): string {
  const values = { weapon, metres: String(metres) };
  if (by === undefined) {
    return metres === null ? weapon : fill(headshot ? labels.shotHead : labels.shot, values);
  }
  const said = labels.killedBy[name === null ? "you" : "them"];
  return fill(metres === null ? said.bare : headshot ? said.head : said.shot, {
    ...values,
    killer: by,
    name: name ?? "",
  });
}

/** Plays the page's moment, or goes back to it from an action chosen in the round. */
export function MomentButton({
  controller,
  chosen,
  proof,
  labels,
  onBack,
  className,
}: {
  controller: ReliefController | null;
  chosen: boolean;
  proof: boolean;
  labels: RoundLabels;
  onBack?: (() => void) | undefined;
  className?: string;
}) {
  return (
    <Button
      variant="outline"
      size="sm"
      className={cn("pointer-coarse:h-11", className)}
      disabled={!controller}
      onClick={() => {
        if (!chosen) return controller?.playMoment();
        controller?.back();
        onBack?.();
      }}
    >
      {chosen ? <Undo2 aria-hidden="true" /> : <Play aria-hidden="true" />}
      <span className="min-w-0 truncate">
        {!chosen ? labels.playMoment : proof ? labels.backToProof : labels.backToMoment}
      </span>
    </Button>
  );
}

/** In how long the moment comes; nothing once it is there. */
function Countdown({
  controller,
  labels,
}: {
  controller: ReliefController | null;
  labels: RoundLabels;
}) {
  const said = useRef<HTMLSpanElement>(null);
  useReliefTick(controller, (tick, { round }) => {
    const left = Math.ceil((round.moment.tick - tick) / round.tickrate);
    const text = left > 0 ? fill(labels.momentSoon, { seconds: String(left) }) : "";
    if (said.current && said.current.textContent !== text) said.current.textContent = text;
  });
  return <span ref={said} className="text-[0.8125rem] text-muted-foreground tabular-nums" />;
}
