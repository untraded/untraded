// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";
//
// The chance of winning over the round, drawn as the border between two camps, and the round's
// timeline in the same figure: the head stands on it, and it is pressed or dragged to move in time.
// The figure is rendered once; while the round plays, only one element slides over it.
import {
  type MouseEvent,
  memo,
  type RefObject,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/cn";
import { nameAt } from "@/lib/curve-names";
import type { ReliefRound } from "@/lib/relief/round";
import type { Side } from "@/lib/replay";
import type { RoundEvent } from "@/lib/round-events";
import { MARKED, readAt } from "@/lib/winprob";
import { CURVE } from "./round-layout";
import { Shape } from "./shapes";

/** A tick's place on the round, 0 to 100. */
export const placeOf = ({ start, end }: Pick<ReliefRound, "start" | "end">, tick: number) =>
  Math.min(100, Math.max(0, ((tick - start) / Math.max(1, end - start)) * 100));

/** How far from a mark a press still means it, and how far apart a press and its release may be, in
 * pixels. */
const REACH = { mouse: 11, touch: 20 };
const SAME_PLACE = 6;
/** The marks stay this far from the figure's edges, in pixels (0.625rem). */
const MARGIN = 10;
/** Without a curve, the sentence that says so has the top of the figure for itself, and the timeline
 * what is under it (`BARE`, in pixels: `top-5`). */
const BARE = 20;

interface Drawn {
  round: ReliefRound;
  /** Whose ground is under the border. */
  side: Side;
  events: RoundEvent[];
  names: { own: string; other: string };
}

/** The slider's thumb is a line: where the pointer is, is where the round goes. */
const RANGE =
  "absolute inset-0 m-0 size-full cursor-pointer appearance-none bg-transparent opacity-0 disabled:cursor-default [&::-moz-range-thumb]:w-px [&::-moz-range-thumb]:border-0 [&::-webkit-slider-thumb]:w-px [&::-webkit-slider-thumb]:appearance-none";

export function ChanceBorder({
  drawn,
  label,
  none,
  slider,
  head,
  onSeek,
  onShow,
}: {
  /** Null while the round loads: the place is kept. */
  drawn: Drawn | null;
  label: string;
  /** In place of the curve, for a round without one. */
  none: string;
  slider: RefObject<HTMLInputElement | null>;
  /** What slides: the head, and the veil over what has not happened yet. */
  head: RefObject<HTMLDivElement | null>;
  onSeek: (tick: number) => void;
  /** A mark was pressed: its action is shown, rather than its instant alone. */
  onShow: (event: RoundEvent) => void;
}) {
  /** Where the press began, and with what: a drag that ends on a mark is not a press on it. */
  const pressed = useRef<{ x: number; y: number; reach: number } | null>(null);
  const bare = drawn !== null && !drawn.round.winprob;
  function onClick(event: MouseEvent<HTMLInputElement>) {
    const from = pressed.current;
    pressed.current = null;
    if (!drawn || !from) return;
    if (Math.hypot(event.clientX - from.x, event.clientY - from.y) > SAME_PLACE) return;
    const box = event.currentTarget.getBoundingClientRect();
    const { round, side, events } = drawn;
    const top = bare ? BARE : 0;
    const height = box.height - top;
    let best: { far: number; event: RoundEvent } | null = null;
    for (const one of events) {
      const x = (placeOf(round, one.tick) / 100) * box.width;
      const y = (1 - ownAt(round, side, one.tick)) * height;
      const up = top + Math.min(height - MARGIN, Math.max(MARGIN, y));
      const far = Math.hypot(from.x - box.left - x, from.y - box.top - up);
      if (far <= from.reach && (!best || far < best.far)) best = { far, event: one };
    }
    if (best) onShow(best.event);
  }
  return (
    <div className={cn(CURVE, "bg-muted")}>
      {bare && (
        <p className="pointer-events-none absolute top-1 left-2 text-xs leading-none font-medium whitespace-nowrap">
          {none}
        </p>
      )}
      <div className={cn("absolute inset-x-0 bottom-0", bare ? "top-5" : "top-0")}>
        {drawn && <Border {...drawn} />}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 -right-[3px] left-0 overflow-hidden"
        >
          <div
            ref={head}
            className={cn(
              "absolute inset-y-0 left-0 w-[calc(100%-3px)] border-l-[3px] border-foreground bg-background/50 will-change-transform",
              !drawn && "invisible",
            )}
          />
        </div>
        {drawn && <Marks {...drawn} />}
      </div>
      <input
        ref={slider}
        type="range"
        data-timeline=""
        aria-label={label}
        min={drawn?.round.start ?? 0}
        max={drawn?.round.end ?? 1}
        step={1}
        defaultValue={0}
        disabled={!drawn}
        onChange={(event) => onSeek(Number(event.target.value))}
        onPointerDown={({ clientX: x, clientY: y, pointerType }) => {
          pressed.current = { x, y, reach: REACH[pointerType === "mouse" ? "mouse" : "touch"] };
        }}
        onClick={onClick}
        className={cn(RANGE, "peer")}
      />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute -inset-0.5 peer-focus-visible:outline-3 peer-focus-visible:outline-ring"
      />
    </div>
  );
}

const FILLS: Record<Side, string> = { CT: "fill-side-ct", T: "fill-side-t" };

/** The two grounds, the border between them, the buy time and the names. */
const Border = memo(function Border({ round, side, events, names }: Drawn) {
  const line = useMemo(() => {
    // Past its last point, level to the end of the round.
    const last = round.odds.at(-1);
    return (
      last && last.tick < round.end ? [...round.odds, { ...last, tick: round.end }] : round.odds
    )
      .map(({ tick, p }) => {
        const own = side === "CT" ? p : 1 - p;
        return `${(placeOf(round, tick) * 10).toFixed(1)},${(100 - own * 100).toFixed(1)}`;
      })
      .join("L");
  }, [round, side]);
  const freeze = placeOf(round, round.freezeEnd) * 10;
  const planted = round.planted === null ? null : placeOf(round, round.planted) * 10;
  const at = (x: number) => (
    <path
      d={`M${x},0V100`}
      className="fill-none stroke-foreground/45"
      vectorEffect="non-scaling-stroke"
    />
  );
  return (
    <>
      <svg
        viewBox="0 0 1000 100"
        preserveAspectRatio="none"
        aria-hidden="true"
        className="absolute inset-0 size-full"
      >
        {line && (
          <>
            <path
              d={`M0,0L${line}L1000,0Z`}
              className={FILLS[side === "CT" ? "T" : "CT"]}
              fillOpacity="0.28"
            />
            <path d={`M0,100L${line}L1000,100Z`} className={FILLS[side]} fillOpacity="0.52" />
          </>
        )}
        <rect width={freeze} height="100" className="fill-background" fillOpacity="0.4" />
        {at(freeze)}
        {planted !== null && at(planted)}
        {line && (
          <path
            d={`M${line}`}
            className="fill-none stroke-foreground"
            strokeWidth="2"
            vectorEffect="non-scaling-stroke"
          />
        )}
      </svg>
      {line && <Names round={round} side={side} events={events} names={names} />}
    </>
  );
});

/** Whose ground each is, written on it where the border leaves the room. A ground too thin for its
 * name goes without: the list of the players beside the model names both teams. */
function Names({ round, side, events, names }: Drawn) {
  const box = useRef<HTMLSpanElement>(null);
  const other = useRef<HTMLSpanElement>(null);
  const own = useRef<HTMLSpanElement>(null);
  /** From the left, in pixels; hidden until it is known, and where there is no room. */
  const [left, setLeft] = useState<Record<"own" | "other", number | null>>({
    own: null,
    other: null,
  });
  useLayoutEffect(() => {
    const [figure, above, below] = [box.current, other.current, own.current];
    if (!figure || !above || !below) return;
    const place = () => {
      const { clientWidth: width, clientHeight: height } = figure;
      const x = (tick: number) => (placeOf(round, tick) / 100) * width;
      const line = round.odds.map(
        ({ tick, p }) => [x(tick), (side === "CT" ? p : 1 - p) * height] as const,
      );
      const marks = events.map(({ tick }) => {
        const up = ownAt(round, side, tick) * height;
        return [x(tick), Math.min(height - MARGIN, Math.max(MARGIN, up))] as const;
      });
      const down = ([at, up]: readonly [number, number]) => [at, height - up] as const;
      // The moment the page is about is marked at the top edge.
      const asked = round.moment.asked ? [[x(round.moment.tick), 0] as const] : [];
      const next = {
        own: nameAt(line, marks, below.offsetWidth, width),
        other: nameAt(line.map(down), [...marks.map(down), ...asked], above.offsetWidth, width),
      };
      setLeft((now) => (now.own === next.own && now.other === next.other ? now : next));
    };
    place();
    // The figure's width, and the names' once their font is there.
    const seen = new ResizeObserver(place);
    for (const element of [figure, above, below]) seen.observe(element);
    return () => seen.disconnect();
  }, [round, side, events]);
  const at = (from: number | null) => ({ left: from ?? 0 });
  return (
    <span
      ref={box}
      aria-hidden="true"
      className="absolute inset-0 overflow-hidden text-xs leading-none font-semibold whitespace-nowrap"
    >
      <span
        ref={other}
        className={cn("absolute top-1.5", left.other === null && "invisible")}
        style={at(left.other)}
      >
        {names.other}
      </span>
      <span
        ref={own}
        className={cn("absolute bottom-1.5", left.own === null && "invisible")}
        style={at(left.own)}
      >
        {names.own}
      </span>
    </span>
  );
}

/** What happened, on the border: the form says who did it, the size that it is the player's own
 * death. The list beside the model says the same in words. */
const Marks = memo(function Marks({ round, side, events }: Drawn) {
  const { winprob, moment, death } = round;
  return (
    <span aria-hidden="true" className="pointer-events-none">
      {moment.asked && (
        <span
          className="absolute top-0 size-0 -translate-x-1/2 border-x-[6px] border-t-[8px] border-x-transparent border-t-foreground"
          style={{ left: `${placeOf(round, moment.tick)}%` }}
        />
      )}
      {events.map((event) => {
        const own = ownAt(round, side, event.tick);
        const mine = death !== null && event.kill === death.kill;
        // A kill that hardly moved the border is a smaller mark on it.
        const light = event.kind === "kill" && (event.move?.points ?? 0) < MARKED * 100;
        return (
          <span
            key={event.key}
            className="absolute grid -translate-x-1/2 translate-y-1/2 place-items-center"
            style={{
              left: `${placeOf(round, event.tick)}%`,
              // Whole within the curve: nothing rises over the controls.
              bottom: `clamp(0.625rem, ${(own * 100).toFixed(1)}%, calc(100% - 0.625rem))`,
            }}
          >
            <Shape
              of={event.kind === "kill" ? (event.by?.side ?? null) : "bomb"}
              className={cn(
                "outline-2 outline-background",
                mine ? "size-3.5 outline-foreground" : light && winprob ? "size-2" : "size-2.5",
              )}
            />
          </span>
        );
      })}
    </span>
  );
});

/** A side's chance as the border shows it at a tick, once it has stepped; half without a model. */
function ownAt({ odds }: ReliefRound, side: Side, tick: number): number {
  const ct = readAt(odds, tick).after;
  return side === "CT" ? ct : 1 - ct;
}
