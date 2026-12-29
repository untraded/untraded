// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import Link from "next/link";
import { type KeyboardEvent, type MouseEvent, useReducer, useRef } from "react";
import { Judged } from "@/components/judged";
import type { Trend } from "@/lib/format";
import {
  type Geometry,
  LEFT,
  NOT_POINTED,
  opensReport,
  pointed,
  RIGHT,
  said,
} from "@/lib/progress";

/** One session of the curve, already written out on the server. */
export interface ChartPoint {
  /** The session's report. */
  href: string;
  /** What its link says: the day, the value, the reference, where it leads. */
  open: string;
  date: string;
  value: string;
  /** "ref. 1.02", or `null` without a reference that session. */
  reference: string | null;
  /** How the session compares to its reference, when it has one: the arrow's mark. */
  trend: Trend | null;
  /** Whether the value is above (▲) or below (▼) its reference, as displayed; empty when equal or
   * without one. It shows the number, never the verdict. */
  arrow: string;
}

/**
 * A key figure's curve, drawn from a geometry computed on the server: the player's line, the
 * reference dashed, one point per session. The card gives the last value and the reference: the
 * drawing does not write them again.
 * Pointing at a session shows its date, value and reference; opening it (a click, Enter) leads to
 * its report. A finger does one after the other: a first tap shows them, a second one on the same
 * session opens it; the first one is also said aloud, since a screen reader's double tap is a tap
 * like any other and would seem to do nothing. The whole chart is one stop for the Tab key, on its last session: the arrows
 * go from one to the next. The page gives the same values as a table.
 */
export function ProgressChart({
  geometry: g,
  label,
  points,
  ticks,
  tapAgain,
}: {
  geometry: Geometry;
  /** What the chart shows, for assistive technologies. */
  label: string;
  points: ChartPoint[];
  /** The value guides, written out (same order as `geometry.ticks`). */
  ticks: string[];
  /** Beside the values a finger brought up: that a second tap opens the report. */
  tapAgain: string;
}) {
  const [now, send] = useReducer(pointed, NOT_POINTED);
  const { active, tapped } = now;
  // A click does not say what made it in every browser: what was pressed just before does.
  const finger = useRef(false);
  const band = active === null ? null : g.bands[active];
  const point = active === null ? null : points[active];
  const last = g.dots.length - 1;
  const end = points.length - 1;
  const move = (event: KeyboardEvent<Element>, from: number) => {
    const to = { ArrowLeft: from - 1, ArrowRight: from + 1, Home: 0, End: end }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const links = event.currentTarget.parentElement?.querySelectorAll("a");
    links?.[Math.min(end, Math.max(0, to))]?.focus();
  };
  const click = (event: MouseEvent, index: number) => {
    // `detail` is 0 for a key.
    if (opensReport(now, index, finger.current && event.detail > 0)) return;
    event.preventDefault();
    send({ kind: "tap", index });
  };
  return (
    <div
      className="mt-1"
      onPointerDown={(event) => {
        finger.current = event.pointerType === "touch";
      }}
      onPointerLeave={(event) => send({ kind: "out", touch: event.pointerType === "touch" })}
    >
      {/* The session pointed at, on a line kept for it above the curve: a bubble over the chart
          covered the card's figures. Empty, it keeps its height, so the curve does not move. */}
      <p
        aria-hidden="true"
        className="flex h-5 items-baseline gap-1.5 text-[0.8125rem] whitespace-nowrap text-muted-foreground"
      >
        {point && (
          <>
            <span>{point.date}</span>
            <span className="text-sm font-semibold text-foreground tabular-nums">
              {point.value}
            </span>
            {point.reference && <span className="tabular-nums">{point.reference}</span>}
            {point.trend && point.arrow && <Judged trend={point.trend}>{point.arrow}</Judged>}
            {tapped !== null && <span className="ml-auto min-w-0 truncate pl-1">{tapAgain}</span>}
          </>
        )}
      </p>
      <p role="status" className="sr-only">
        {said(now, points, tapAgain)}
      </p>
      <div className="relative">
        {/* biome-ignore lint/a11y/useSemanticElements: a drawing whose sessions are links, not fields */}
        <svg
          viewBox={`0 0 ${g.width} ${g.height}`}
          role="group"
          aria-label={label}
          className="block h-auto w-full"
        >
          {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: lines, nothing in it takes the focus */}
          <g aria-hidden="true">
            {g.ticks.map((tick) => (
              <line
                key={tick.y}
                x1={LEFT}
                x2={g.width - RIGHT}
                y1={tick.y}
                y2={tick.y}
                stroke="var(--line-soft)"
              />
            ))}
            {band && (
              <line
                x1={band.x + band.width / 2}
                x2={band.x + band.width / 2}
                y1={g.plot.top}
                y2={g.plot.bottom}
                stroke="var(--border)"
              />
            )}
            <path
              d={g.referenceLine}
              fill="none"
              stroke="var(--muted-foreground)"
              strokeWidth={1.5}
              strokeDasharray="5 4"
            />
            <path d={g.line} fill="none" stroke="var(--foreground)" strokeWidth={2} />
            {g.dots.map((dot, i) => (
              <circle
                key={`${dot.x}-${dot.y}`}
                cx={dot.x}
                cy={dot.y}
                r={i === last ? 4.5 : 3}
                fill={i === last ? "var(--foreground)" : "var(--background)"}
                stroke="var(--foreground)"
                strokeWidth={1.5}
              />
            ))}
          </g>
          <g>
            {g.bands.map((b, i) => (
              <Link
                key={b.x}
                href={points[i]?.href ?? "#"}
                prefetch={false}
                aria-label={points[i]?.open}
                tabIndex={i === (active ?? end) ? 0 : -1}
                onPointerEnter={(event) =>
                  send({ kind: "over", index: i, touch: event.pointerType === "touch" })
                }
                onFocus={() => send({ kind: "focus", index: i })}
                onBlur={() => send({ kind: "blur" })}
                onClick={(event) => click(event, i)}
                onKeyDown={(event) => move(event, i)}
              >
                <rect
                  x={b.x}
                  y={0}
                  width={b.width}
                  height={g.plot.bottom}
                  fill="transparent"
                  className="cursor-pointer"
                />
              </Link>
            ))}
          </g>
        </svg>
        <Words geometry={g} points={points} ticks={ticks} />
      </div>
    </div>
  );
}

/**
 * The words of a drawing: the guides' values and the dates.
 * Laid over it rather than drawn in it: the drawing shrinks and grows with its card, and its texts
 * would with it, down to 9 px on a phone. They let the pointer through to the sessions under them.
 */
function Words({
  geometry: g,
  points,
  ticks,
}: {
  geometry: Geometry;
  points: ChartPoint[];
  ticks: string[];
}) {
  const across = (x: number) => `${Math.round((x / g.width) * 10_000) / 100}%`;
  const down = (y: number) => `${Math.round((y / g.height) * 10_000) / 100}%`;
  /** Ends at `x`, whatever its length. */
  const upTo = (x: number) => ({ right: across(g.width - Math.min(g.width, x)) });
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 text-[0.8125rem] leading-none whitespace-nowrap text-muted-foreground tabular-nums *:absolute"
    >
      {g.ticks.map((tick, i) => (
        <span
          key={tick.y}
          className="-translate-y-1/2"
          style={{ ...upTo(LEFT - 8), top: down(tick.y) }}
        >
          {ticks[i]}
        </span>
      ))}
      {g.dates.map((date, i) =>
        // Two sessions on the same day: their date once. The last one ends where the chart does.
        points[date.index]?.date === points[g.dates[i - 1]?.index ?? -1]?.date ? null : (
          <span
            key={date.index}
            className={date.x > g.width - 30 ? "right-0 bottom-0" : "bottom-0 -translate-x-1/2"}
            style={date.x > g.width - 30 ? undefined : { left: across(date.x) }}
          >
            {points[date.index]?.date}
          </span>
        ),
      )}
    </div>
  );
}
