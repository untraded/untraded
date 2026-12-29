// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// How a round is drawn everywhere: a square, full when it is won and empty when it is lost, tall
// with its number when it is to review. Shape alone says it; nothing here depends on a colour.
import type { CSSProperties, ReactNode } from "react";
import type { Result } from "@/lib/api";
import { cn } from "@/lib/cn";

/** Won (`.ink`, and the classes of a round, are in `app/globals.css`: a report draws hundreds). */
const INK = "ink";

/** A round's mark, at the foot of its place (`ROUND_PLACE`). `won` is null when nobody knows: a
 * bar on the ground. */
export function RoundMark({ won, review }: { won: boolean | null; review?: ReactNode }) {
  const tall = review !== undefined;
  return (
    <span
      className={cn(
        "round-mark",
        tall && "round-mark-tall",
        won && INK,
        won === null &&
          (tall ? "border sm:border" : "border-0 border-b-[3px] sm:border-0 sm:border-b-[3px]"),
      )}
    >
      {review}
    </span>
  );
}

/** A result's square, full or empty as a round's; a bar for a tie. Its word comes beside it. */
export function ResultMark({ result, className }: { result: Result; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "size-3 shrink-0 border-[3px] border-foreground",
        result === "tie"
          ? "h-[3px] border-0 bg-foreground forced-colors:bg-[CanvasText]"
          : result === "win" && INK,
        className,
      )}
    />
  );
}

/** A result where a word has no room: its square and its letter. Hidden from screen readers, which
 * the caller gives the word. */
export function ResultLetter({ result, letter }: { result: Result; letter: string }) {
  return (
    <span
      aria-hidden="true"
      className="inline-flex shrink-0 items-center gap-1 text-[0.8125rem] leading-none font-semibold"
    >
      <ResultMark result={result} className="size-2.5 border-2" />
      {letter}
    </span>
  );
}

/** The place of a round on its strip, on the strip's line. */
export const ROUND_PLACE = "round-place";

/** The side played: a disc for the CT, a diamond for the T, and its letters. */
export function SideMark({ side, className }: { side: "CT" | "T"; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 text-[0.8125rem] leading-none text-muted-foreground",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "size-2 shrink-0",
          side === "CT" ? "rounded-full bg-side-ct" : "rotate-45 bg-side-t",
        )}
      />
      {side}
    </span>
  );
}

/** The rounds a half may have on one row: a regulation half. */
const ROW = 12;

/** A match's rounds in the order played, cut where the side changes and where overtime starts (its
 * first half is played on the side of the half before: together they would not fit a row). */
export function halvesOf<T>(
  rounds: readonly T[],
  of: (round: T) => { side: string | null; overtime: boolean },
): T[][] {
  const halves: T[][] = [];
  let last: ReturnType<typeof of> | null = null;
  for (const round of rounds) {
    const here = of(round);
    if (last && last.side === here.side && last.overtime === here.overtime) {
      halves.at(-1)?.push(round);
    } else halves.push([round]);
    last = here;
  }
  return halves;
}

/**
 * A match's rounds by half: one row per half on a phone, the side before it; side by side on wider
 * screens, the side under each half, on a second line where the first has no room left. A round
 * keeps the width of two digits (24 px on a phone, whose narrowest writes the sides over their half,
 * 26 elsewhere) and is as wide in every half; the strip does not stretch over a wide page.
 */
export function Halves({
  halves,
}: {
  halves: { key: number; side: "CT" | "T" | null; count: number; rounds: ReactNode }[];
}) {
  const widest = Math.min(ROW, Math.max(...halves.map((half) => half.count)));
  const sides = halves.some((half) => half.side);
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:gap-x-5 sm:gap-y-3">
      {halves.map((half) => (
        <div
          key={half.key}
          className="flex min-w-0 items-start gap-1 max-[21.25rem]:flex-col max-[21.25rem]:items-stretch sm:max-w-[calc(var(--count)*1.75rem)] sm:grow-(--count) sm:basis-[calc(var(--count)*1.625rem)] sm:flex-col-reverse sm:items-stretch sm:gap-2"
          style={{ "--count": Math.min(ROW, half.count), "--widest": widest } as CSSProperties}
        >
          {sides && (
            <span
              aria-hidden="true"
              className="flex h-11 w-4.5 shrink-0 items-end pb-1 max-[21.25rem]:h-auto max-[21.25rem]:w-auto sm:h-auto sm:w-auto sm:pb-0"
            >
              {/* Its letters under its sign on a phone: the width goes to the rounds. */}
              {half.side && (
                <SideMark side={half.side} className="min-[21.25rem]:max-sm:flex-col" />
              )}
            </span>
          )}
          <div className="grid min-w-0 flex-1 grid-cols-[repeat(var(--widest),minmax(0,1fr))] sm:flex-none sm:grid-cols-[repeat(var(--count),minmax(0,1fr))]">
            {half.rounds}
          </div>
        </div>
      ))}
    </div>
  );
}

/** What the marks mean, beside every strip: the full one first. A round to review is a tall one,
 * full or empty: both are shown. Leave `review` out where no round is to review. */
export function RoundLegend({ lost, won, review }: { lost: string; won: string; review?: string }) {
  const item = "inline-flex items-center gap-1.5";
  return (
    <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
      <span className={item}>
        <span aria-hidden="true" className={cn("size-2.5", INK)} />
        {won}
      </span>
      <span className={item}>
        <span aria-hidden="true" className="size-2.5 border-2 border-foreground" />
        {lost}
      </span>
      {review && (
        <span className={item}>
          <span aria-hidden="true" className="inline-flex items-end gap-0.5">
            <span className={cn("h-[1.125rem] w-2.5", INK)} />
            <span className="h-[1.125rem] w-2.5 border-2 border-foreground" />
          </span>
          {review}
        </span>
      )}
    </span>
  );
}
