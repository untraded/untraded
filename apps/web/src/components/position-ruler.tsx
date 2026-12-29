// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import type { Position } from "@/lib/position";

/** The three marks of a ruler, for the ruler and its legends: the usual values, the reference's
 * median (a bar across it) and the value itself (a full square). Both stand on the two numbers
 * written beside the ruler, never on another average: a player reads one against the other. No empty
 * square here: that one is a lost round. */
const RULER = {
  band: "border border-input bg-band forced-colors:bg-[GrayText]",
  median: "h-5 w-1 bg-foreground forced-colors:bg-[CanvasText]",
  value: "size-[13px] bg-foreground forced-colors:bg-[CanvasText]",
} as const;

/** A length of the ruler, without the digits nobody sees. */
const share = (value: number) => `${Math.round(value * 100) / 100}%`;

const GAP: Record<"better" | "worse" | "same", string> = {
  better: "bg-win",
  worse: "bg-loss",
  same: "bg-foreground",
};

/**
 * One metric on its graduated ruler: the band holds the reference's common values (10th to 90th
 * percentile), the bar across it is its median, the square the session, the line between them the
 * gap. A thread of ground parts both from the band. The axis always runs towards better on
 * the right. Drawn with no script; the gap's colour only doubles what the word and the sign next to
 * it say, and `label` carries all of it for screen readers.
 */
export function PositionRuler({
  position,
  tone,
  label,
}: {
  position: Pick<Position, "at" | "median" | "bandFrom" | "bandTo">;
  tone: "better" | "worse" | "same";
  label: string;
}) {
  const from = Math.min(position.at, position.median);
  return (
    <div role="img" aria-label={label} className="relative mx-2 h-7 *:absolute">
      <span aria-hidden="true" className="inset-x-0 top-[13.5px] h-px bg-border" />
      <span
        aria-hidden="true"
        className={cn("top-2.5 h-2", RULER.band)}
        style={{
          left: share(position.bandFrom),
          width: share(position.bandTo - position.bandFrom),
        }}
      />
      <span
        aria-hidden="true"
        className={cn("top-[12.5px] h-[3px] outline-1 outline-background", GAP[tone])}
        style={{ left: share(from), width: share(Math.abs(position.at - position.median)) }}
      />
      <span
        aria-hidden="true"
        className={cn("top-1 -translate-x-1/2 outline-2 outline-background", RULER.median)}
        style={{ left: share(position.median) }}
      />
      <span
        aria-hidden="true"
        className={cn("top-[7.5px] -translate-x-1/2 outline-2 outline-background", RULER.value)}
        style={{ left: share(position.at) }}
      />
    </div>
  );
}

/** A mark of the ruler beside its words, in a legend. */
export function RulerKey({ mark, children }: { mark: keyof typeof RULER; children: ReactNode }) {
  return (
    <li className="flex items-center gap-1.5">
      <span
        aria-hidden="true"
        className={cn("shrink-0", mark === "band" && "h-2 w-5", RULER[mark])}
      />
      {children}
    </li>
  );
}

/** What the ruler's three marks mean, as a closed-by-default note under the section's title. */
export function RulerLegend({
  title,
  dot,
  median,
  band,
  note,
}: {
  title: string;
  dot: string;
  median: string;
  band: string;
  note: string;
}) {
  return (
    <details className="max-w-prose text-muted-foreground">
      <summary className="w-fit cursor-pointer py-1 underline decoration-dotted underline-offset-4 hover:text-foreground">
        {title}
      </summary>
      <div className="mt-1 flex flex-col gap-2 border-y border-border py-3">
        <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-sm">
          <RulerKey mark="value">{dot}</RulerKey>
          <RulerKey mark="median">{median}</RulerKey>
          <RulerKey mark="band">{band}</RulerKey>
        </ul>
        <p>{note}</p>
      </div>
    </details>
  );
}
