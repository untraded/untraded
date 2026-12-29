// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";
//
// What plays the round, under the model: the playback, the views, the figures of the instant, and
// the curve that is also the timeline. It is there before the replay, its buttons waiting. What
// follows the time is written through refs: playing renders nothing.
import { Pause, Play } from "lucide-react";
import { memo, type ReactNode, useMemo, useRef } from "react";
import { useReliefState, useReliefTick } from "@/components/relief/use-relief";
import { Button } from "@/components/ui/button";
import type { Locale } from "@/i18n/locale";
import { cn } from "@/lib/cn";
import { percentSign } from "@/lib/format";
import { type ReliefController, SPEEDS } from "@/lib/relief/controller";
import { chanceFor, clockAt } from "@/lib/relief/round";
import type { ReliefView } from "@/lib/relief/shots";
import type { Side } from "@/lib/replay";
import { fill } from "@/lib/round-answer";
import { oddsStep, percentFor, type RoundEvent } from "@/lib/round-events";
import { ChanceBorder, placeOf } from "./chance-border";
import type { RoundLabels } from "./round-labels";
import { DOCK, NOW, PLAYBACK, PRESS, SCRUB, TRANSPORT, VIEWS } from "./round-layout";
import { useRoving } from "./roving";
import { Shape } from "./shapes";

/** The views and the storeys on one line of a phone. */
const TIGHT = "max-md:min-w-9 max-md:px-1 max-md:text-[0.8125rem]";

export const RoundDock = memo(function RoundDock({
  controller,
  events,
  side,
  names,
  you,
  storeys,
  openView,
  onView,
  onShow,
  labels,
  locale,
  marks,
}: {
  controller: ReliefController | null;
  events: RoundEvent[];
  /** Whose chance is written, and whose ground is under the border. */
  side: Side;
  names: { own: string; other: string };
  /** The player of the page is the reader. */
  you: boolean;
  /** The map has two storeys: known before the replay, so that the choice has its place. */
  storeys: boolean;
  /** The view the page opens on, until the controller says it. */
  openView: ReliefView;
  onView: (view: ReliefView) => void;
  /** An action pressed on the curve. */
  onShow: (event: RoundEvent) => void;
  labels: RoundLabels;
  locale: Locale;
  /** Under the curve and at its scale: a team's comments. */
  marks: ReactNode;
}) {
  const state = useReliefState(controller);
  const speeds = useMemo(() => {
    const format = new Intl.NumberFormat(locale);
    return SPEEDS.map((value) => ({ value, text: `×${format.format(value)}` }));
  }, [locale]);
  const transport = useRef<HTMLDivElement>(null);
  const storey = useRef<HTMLDivElement>(null);
  const looks = useRef<HTMLDivElement>(null);
  useRoving(transport, "row");
  useRoving(storey, "row");
  useRoving(looks, "row");
  const time = useRef<HTMLSpanElement>(null);
  const kind = useRef<HTMLSpanElement>(null);
  const chance = useRef<HTMLElement>(null);
  const word = useRef<HTMLSpanElement>(null);
  const slider = useRef<HTMLInputElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const said = useRef<{ text: string; from: ReliefController | null }>({ text: "", from: null });
  useReliefTick(controller, (tick, from) => {
    const { round } = from;
    if (head.current) {
      head.current.style.transform = `translateX(${placeOf(round, tick).toFixed(3)}%)`;
    }
    const clock = clockAt(round, tick);
    const odds = chanceFor(round, "CT", tick);
    const percent = odds === null ? null : percentFor(side, odds);
    const text = `${clock.kind} ${clock.text} ${percent} ${side}`;
    const same = said.current.text === text && said.current.from === from;
    if (slider.current && (!same || !from.getState().playing)) {
      slider.current.value = String(Math.round(tick));
    }
    if (same) return;
    said.current = { text, from };
    if (time.current) time.current.textContent = clock.text;
    if (kind.current) {
      kind.current.textContent =
        clock.kind === "bomb" ? labels.bomb : clock.kind === "freeze" ? labels.freeze : "\u00a0";
    }
    if (chance.current)
      chance.current.textContent = percent === null ? "–" : `${percent}${percentSign(locale)}`;
    if (word.current) {
      word.current.textContent = percent === null ? "" : (labels.odds[oddsStep(percent)] ?? "");
    }
    slider.current?.setAttribute(
      "aria-valuetext",
      percent === null
        ? clock.text
        : fill(labels.scrub, { time: clock.text, chance: String(percent) }),
    );
  });

  const waiting = !controller;
  const playing = state?.playing ?? false;
  const view = state ? state.view : openView;
  const round = controller?.round ?? null;
  const drawn = useMemo(
    () => round && { round, side, events, names },
    [round, side, events, names],
  );
  /** The round has no chance of winning to write: the figure and its words are not there. */
  const charted = !round || round.winprob !== null;
  const views: { key: ReliefView; text: string; off?: boolean }[] = [
    {
      key: "moment",
      text: you && round?.moment.kind === "death" ? labels.viewDeath : labels.viewMoment,
    },
    {
      key: "follow",
      text: you ? labels.viewFollowYou : labels.viewFollow,
      off: round !== null && round.me === null,
    },
    { key: "map", text: labels.viewMap },
    { key: "flat", text: labels.viewFlat },
  ];
  return (
    <div className={DOCK} data-waiting={waiting ? "" : undefined}>
      <div data-playback="" className={PLAYBACK}>
        <div ref={transport} role="toolbar" aria-label={labels.playback} className={TRANSPORT}>
          <Button
            className="h-10 gap-2 px-3 max-md:w-13 md:min-w-30 pointer-coarse:h-11"
            aria-label={playing ? labels.pause : labels.play}
            title={`${playing ? labels.pause : labels.play} (${labels.space})`}
            disabled={waiting}
            onClick={() => controller?.toggle()}
          >
            {playing ? (
              <Pause aria-hidden="true" fill="currentColor" />
            ) : (
              <Play aria-hidden="true" fill="currentColor" />
            )}
            <span aria-hidden="true" className="max-md:hidden">
              {playing ? labels.pause : labels.play}
            </span>
          </Button>
          <button
            type="button"
            className={cn(PRESS, "md:ml-2")}
            aria-label={labels.back}
            title={`${labels.back} (${labels.shift} + ←)`}
            disabled={waiting}
            onClick={() => controller?.jump(-5)}
          >
            {labels.back5}
          </button>
          <button
            type="button"
            className={PRESS}
            aria-label={labels.forward}
            title={`${labels.forward} (${labels.shift} + →)`}
            disabled={waiting}
            onClick={() => controller?.jump(5)}
          >
            {labels.forward5}
          </button>
          <fieldset className="m-0 flex max-md:ml-auto md:ml-3">
            <legend className="sr-only">{labels.speed}</legend>
            {speeds.map(({ value, text }) => (
              <button
                key={value}
                type="button"
                className={cn(PRESS, "max-md:min-w-9 max-md:px-1.5")}
                aria-pressed={(state?.speed ?? 1) === value}
                disabled={waiting}
                onClick={() => controller?.setSpeed(value)}
              >
                {text}
              </button>
            ))}
          </fieldset>
        </div>
        <p className={NOW}>
          <span className="text-xs leading-none whitespace-nowrap tabular-nums max-md:order-3 md:min-w-11 md:text-sm md:leading-tight">
            <span ref={time} className="font-medium md:block" />{" "}
            <span ref={kind} className="text-muted-foreground md:block md:text-xs" />
          </span>
          {charted && (
            <strong
              ref={chance}
              className="font-heading text-[1.625rem] leading-none font-bold tracking-tighter whitespace-nowrap tabular-nums md:min-w-[2.6em] md:text-[2.5rem]"
            />
          )}
          <span className="text-xs leading-none whitespace-nowrap md:text-sm md:leading-tight">
            {/* The figure always says whose it is: the curve may hide its names. On a phone, the name
                takes the place of the level in words, and a side is the two letters that fit there. */}
            <span className="flex items-center gap-1.5 font-medium">
              <Shape of={side} />
              <span className="max-md:sr-only">{names.own}</span>
              <span aria-hidden="true" className="md:hidden">
                {names.own === labels.sides[side] ? side : labels.yourTeam}
              </span>
            </span>
            {charted && (
              <span
                className={cn("block text-muted-foreground max-md:sr-only", !round && "invisible")}
              >
                {labels.chance} <span ref={word} />
              </span>
            )}
          </span>
        </p>
        <div className={SCRUB}>
          <ChanceBorder
            drawn={drawn}
            label={labels.timeline}
            none={labels.noCurve}
            slider={slider}
            head={head}
            onSeek={(tick) => controller?.seek(tick)}
            onShow={onShow}
          />
          {marks}
        </div>
      </div>
      <div className={cn(VIEWS, storeys && "max-md:gap-x-1")}>
        <div ref={looks} role="toolbar" aria-label={labels.views} className="flex max-md:flex-1">
          {views.map(({ key, text, off }) => (
            <button
              key={key}
              type="button"
              className={cn(PRESS, "max-md:flex-1", storeys && TIGHT)}
              aria-pressed={view === key}
              disabled={waiting || off}
              {...(key === "flat" && { title: `${text} (F)`, "aria-keyshortcuts": "F" })}
              onClick={() => onView(key)}
            >
              {text}
            </button>
          ))}
        </div>
        {storeys && (
          // After the views: where the two do not fit on a line of a phone, the views stay in sight.
          <div ref={storey} role="toolbar" aria-label={labels.level} className="flex items-center">
            {(["upper", "lower"] as const).map((level) => (
              <button
                key={level}
                type="button"
                className={cn(PRESS, TIGHT)}
                aria-pressed={state?.storey === level}
                disabled={waiting}
                // Pressed again, it follows the player as before.
                onClick={() => controller?.setStorey(state?.chosenStorey === level ? null : level)}
              >
                {labels[level]}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
});
