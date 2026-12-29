// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";
//
// What happened in the round, one row per action: who, with what, to whom, and what it was worth.
// A row takes the time and the camera there. It is rendered once: while the round plays, only the
// row it has reached is marked, through the page.
import { memo, useMemo, useRef } from "react";
import { Arsenal, arsenalKey } from "@/components/arsenal";
import { useReliefTick } from "@/components/relief/use-relief";
import { cn } from "@/lib/cn";
import { signed } from "@/lib/format";
import type { ReliefController } from "@/lib/relief/controller";
import { clockAt, isOwnBot, type Person, type ReliefRound } from "@/lib/relief/round";
import { weaponName } from "@/lib/replay";
import { fill, fillWho } from "@/lib/round-answer";
import type { RoundEvent } from "@/lib/round-events";
import type { RoundLabels } from "./round-labels";
import { useRoving } from "./roving";
import { Shape } from "./shapes";

export type NameOf = (person: Pick<Person, "id" | "name" | "bot"> | null) => string;

/** An action in words, for who hears it and for the list of the heaviest. Those of the reader (`me`,
 * their id: another player may have taken the name "You") are said to them. */
export function eventText(
  event: RoundEvent,
  labels: RoundLabels,
  nameOf: NameOf,
  me: string | null,
): string {
  const isMe = (person: Person | null | undefined) => !!person && !person.bot && person.id === me;
  const who = (person: Person | null) => (person?.bot ? null : nameOf(person));
  const say = (template: string, values: Record<string, string | null>) =>
    fillWho(template, values, labels.answer.all.bot);
  const player = who(event.by);
  const mine = isMe(event.by);
  if (event.kind === "defuse") return say((mine ? labels.own : labels).defuses, { player });
  if (event.kind === "plant") {
    const words = mine ? labels.own : labels;
    return event.site
      ? say(words.plants, { player, site: event.site })
      : say(words.plantsAnywhere, { player });
  }
  const { kill } = event;
  const victim = who(kill?.victim ?? null);
  if (event.kind === "blast") {
    if (!kill) return labels.blast;
    return isMe(kill.victim) ? labels.blastKillsYou : say(labels.blastKills, { victim });
  }
  const fell = isMe(kill?.victim);
  if (kill && isOwnBot(kill, me)) return labels.own.botDies;
  if (!kill?.attacker || kill.attacker.id === kill.victim.id)
    return say(fell ? labels.own.dies : labels.eventDies, { victim });
  const how = [
    weaponName(kill.weapon, labels.weapons) ?? labels.world,
    kill.headshot && labels.headshot,
  ];
  return say(mine ? labels.own.kills : fell ? labels.own.killed : labels.eventKill, {
    attacker: player,
    victim,
    how: how.filter(Boolean).join(", "),
  });
}

/** What it was worth: "CT +22", or 0 for an action that changed nothing. */
const worth = ({ move }: RoundEvent) =>
  move && (move.points > 0 ? `${move.side} +${move.points}` : "0");

/** The same in the list, in a column of its own: the side at its left, the figures under each other
 * at its right. */
function Worth({ move }: RoundEvent) {
  if (!move) return <span />;
  return (
    <span className="flex items-baseline justify-between gap-1 pl-2 whitespace-nowrap tabular-nums">
      <span className="text-xs text-muted-foreground">{move.points > 0 && move.side}</span>
      <span className="text-sm font-semibold">{move.points > 0 ? `+${move.points}` : "0"}</span>
    </span>
  );
}

/** The name of the button that goes to an action. */
function seekText(
  event: RoundEvent,
  time: string,
  labels: RoundLabels,
  nameOf: NameOf,
  me: string | null,
): string {
  const values = { what: eventText(event, labels, nameOf, me), time };
  return event.move && event.move.points > 0
    ? fill(labels.seekPoints, {
        ...values,
        side: event.move.side,
        points: String(event.move.points),
      })
    : fill(labels.seek, values);
}

export const EventList = memo(function EventList({
  controller,
  events,
  labels,
  nameOf,
  me,
  onShow,
}: {
  controller: ReliefController;
  events: RoundEvent[];
  labels: RoundLabels;
  nameOf: NameOf;
  /** The signed-in player. */
  me: string;
  onShow: (event: RoundEvent) => void;
}) {
  const list = useRef<HTMLOListElement>(null);
  useRoving(list, "column");
  const marked = useRef<{ list: Element | null; events: RoundEvent[]; done: number } | null>(null);
  useReliefTick(controller, (tick) => {
    const done = events.filter((event) => event.tick <= tick).length;
    const was = marked.current;
    if (was?.done === done && was.events === events && was.list === list.current) return;
    marked.current = { list: list.current, events, done };
    const rows = [...(list.current?.querySelectorAll("button") ?? [])];
    rows.forEach((row, i) => {
      row.toggleAttribute("data-ahead", i >= done);
      if (i === done - 1) row.setAttribute("aria-current", "step");
      else row.removeAttribute("aria-current");
    });
    // The column alone scrolls to it, where the list has one: the page stays where it is.
    const [row, column] = [rows[done - 1], list.current?.closest("[data-side-column]")];
    if (!was || !row || !column || column.scrollHeight <= column.clientHeight) return;
    const [a, b] = [row.getBoundingClientRect(), column.getBoundingClientRect()];
    if (a.top < b.top) column.scrollTop += a.top - b.top;
    else if (a.bottom > b.bottom) column.scrollTop += a.bottom - b.bottom;
  });
  if (events.length === 0) return <p className="text-sm text-muted-foreground">{labels.noKills}</p>;
  return (
    <ol ref={list} className="border-t border-border">
      {events.map((event) => (
        <li key={event.key} className="border-b border-border">
          <Row
            event={event}
            time={clockAt(controller.round, event.tick).text}
            labels={labels}
            nameOf={nameOf}
            me={me}
            onShow={onShow}
            mine={event.kill !== null && event.kill === controller.round.death?.kill}
          />
        </li>
      ))}
    </ol>
  );
});

function Row({
  event,
  time,
  labels,
  nameOf,
  me,
  onShow,
  mine,
}: {
  event: RoundEvent;
  time: string;
  labels: RoundLabels;
  nameOf: NameOf;
  /** The signed-in player. */
  me: string;
  onShow: (event: RoundEvent) => void;
  mine: boolean;
}) {
  const { kill, by } = event;
  const weapon = kill && arsenalKey(kill.weapon);
  return (
    <button
      type="button"
      aria-label={seekText(event, time, labels, nameOf, me)}
      onClick={() => onShow(event)}
      className="grid min-h-11 w-full grid-cols-[1.75rem_minmax(0,1fr)_4rem_minmax(0,1fr)_3.5rem] items-center gap-1 px-1 text-left md:@2xl:@max-4xl:grid-cols-[1.75rem_minmax(0,1fr)_2.75rem_minmax(0,1fr)_3.125rem] text-sm leading-tight md:text-[0.8125rem] outline-offset-[-3px] hover:bg-muted data-ahead:text-muted-foreground aria-[current=step]:bg-muted aria-[current=step]:shadow-[inset_3px_0_0_var(--primary)]"
    >
      <span className="text-[0.8125rem] text-muted-foreground tabular-nums">{time}</span>
      {kill && by && by.id !== kill.victim.id && !isOwnBot(kill, me) ? (
        <>
          <span className="flex min-w-0 items-center gap-1">
            <Shape of={by.side} />
            <span className="truncate font-medium">{nameOf(by)}</span>
          </span>
          <span
            className="flex min-w-0 items-center justify-center gap-1"
            title={eventText(event, labels, nameOf, me)}
          >
            {/* As large as its column: a long gun is as wide as it, a pistol as high as the row. */}
            {weapon && <Arsenal name={weapon} className="h-5 w-auto min-w-0 shrink" />}
            {kill.headshot && <Arsenal name="headshot" className="h-3.5 w-auto shrink-0" />}
          </span>
          <span className="flex min-w-0 items-center gap-1">
            <Shape of={kill.victim.side} />
            <span className={cn("truncate font-medium", mine && "font-bold")}>
              {nameOf(kill.victim)}
            </span>
          </span>
        </>
      ) : (
        // Nobody shot, or they died by their own hand: said in words, over the three columns.
        <span className="col-span-3 flex min-w-0 items-center gap-1.5 py-1">
          <Shape of={event.kind === "kill" ? null : "bomb"} />
          <span className={cn("min-w-0 font-medium break-words", mine && "font-bold")}>
            {eventText(event, labels, nameOf, me)}
          </span>
        </span>
      )}
      <Worth {...event} />
    </button>
  );
}

/** Who moved the chance of winning: every action that did, with each player's part in it; the
 * heaviest three stand out. */
export const CreditList = memo(function CreditList({
  round,
  events,
  labels,
  nameOf,
  me,
  onShow,
}: {
  round: ReliefRound;
  events: RoundEvent[];
  labels: RoundLabels;
  nameOf: NameOf;
  /** The signed-in player. */
  me: string;
  onShow: (event: RoundEvent) => void;
}) {
  const list = useRef<HTMLOListElement>(null);
  useRoving(list, "column");
  const rows = useMemo(() => events.filter((event) => event.credits.length > 0), [events]);
  const name = (id: string) =>
    nameOf({ id, name: round.players.find((p) => p.id === id)?.name ?? null });
  return (
    <ol ref={list} className="grid gap-x-8 @3xl:grid-cols-2">
      {rows.map((event) => {
        const time = clockAt(round, event.tick).text;
        return (
          <li key={event.key} className="border-b border-line-soft">
            <button
              type="button"
              aria-label={`${seekText(event, time, labels, nameOf, me)}. ${event.credits
                .map((c) => `${name(c.player)} ${signed(c.points, "en")}`)
                .join(", ")}`}
              onClick={() => onShow(event)}
              className="grid min-h-10 w-full grid-cols-[2.25rem_minmax(0,1fr)_auto] items-baseline gap-x-2 px-1.5 py-2 text-left text-sm hover:bg-muted pointer-coarse:min-h-11"
            >
              <span className="text-muted-foreground tabular-nums">{time}</span>
              <span className="min-w-0">
                <span className={cn(event.heavy && "font-bold")}>
                  {eventText(event, labels, nameOf, me)}
                </span>{" "}
                <span className="text-[0.8125rem] text-muted-foreground tabular-nums">
                  {event.credits
                    .map((c) => `${name(c.player)} ${signed(c.points, "en")}`)
                    .join(" · ")}
                </span>
              </span>
              <span className={cn("whitespace-nowrap tabular-nums", event.heavy && "font-bold")}>
                {worth(event)}
              </span>
            </button>
          </li>
        );
      })}
    </ol>
  );
});
