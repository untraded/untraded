// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { Check, Copy, Map as MapIcon } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";

export interface StripMark {
  /** Accessible name of the round's button, also written under the strip once it is chosen. */
  label: string;
  /** The sentence before the commands: which round, which side, what to do in CS2. */
  command: string;
  /** Every moment to review in the round (a rule can flag several), in the order they happened. */
  moments: { tick: number; label: string; copy: string; view?: string }[];
}

export interface StripCell {
  round: number;
  won: boolean | null;
  side: "CT" | "T" | null;
  /** First round of a half: a gap before it. */
  half: boolean;
  mark?: StripMark;
}

/** One match's rounds. */
export interface Strip {
  id: string;
  title: string;
  /** `false` when the match could not be loaded: only its rounds to review, not consecutive. */
  match: boolean;
  cells: StripCell[];
}

interface Chosen {
  strip: string;
  round: number;
}

/**
 * The rounds to review of a finding, on the strip of each of its matches. One round is chosen at a
 * time across the strips (the first one to begin with): the 2D viewer's link to each of its moments
 * shows under its strip, and their `demo_gototick` commands, ready to copy, close the block. A
 * phone does not run CS2: it gets no command.
 */
export function RoundStrips({
  strips,
  labels,
}: {
  strips: Strip[];
  labels: { copied: string; view: string };
}) {
  const [chosen, setChosen] = useState<Chosen | null>(() => {
    for (const { id, cells } of strips) {
      const first = cells.find((cell) => cell.mark);
      if (first) return { strip: id, round: first.round };
    }
    return null;
  });
  const [copied, setCopied] = useState<number | null>(null);
  const mark = strips
    .find((strip) => strip.id === chosen?.strip)
    ?.cells.find((cell) => cell.round === chosen?.round)?.mark;
  if (!mark) return null;

  return (
    <div className="flex flex-col gap-3">
      {strips.map((strip) => {
        const here = strip.id === chosen?.strip;
        return (
          // Named by its match: the same round numbers come back in each one.
          <fieldset key={strip.id} className="flex min-w-0 flex-col gap-2">
            <legend className="mb-2 text-[0.8125rem] text-muted-foreground">{strip.title}</legend>
            <Cells
              strip={strip}
              chosen={here ? chosen.round : null}
              choose={(round) => {
                setChosen({ strip: strip.id, round });
                setCopied(null);
              }}
            />
            {here && <Moments mark={mark} view={labels.view} />}
          </fieldset>
        );
      })}
      <div className="flex flex-col gap-1.5 text-[0.8125rem] text-muted-foreground max-sm:hidden">
        <span>{mark.command}</span>
        <ul className="flex flex-wrap gap-x-4 gap-y-1.5">
          {mark.moments.map((moment) => {
            const command = `demo_gototick ${moment.tick}`;
            return (
              <li key={moment.tick} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                {mark.moments.length > 1 && <span>{moment.label}</span>}
                <span className="inline-flex h-8 max-w-full items-center gap-1 rounded-md border border-border bg-background pr-1 pl-2.5 text-foreground">
                  <code translate="no" className="truncate font-mono text-[0.8125rem]">
                    {command}
                  </code>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={moment.copy}
                    title={moment.copy}
                    onClick={() => {
                      navigator.clipboard.writeText(command).then(
                        () => setCopied(moment.tick),
                        () => setCopied(null),
                      );
                    }}
                  >
                    {copied === moment.tick ? (
                      <Check aria-hidden="true" />
                    ) : (
                      <Copy aria-hidden="true" />
                    )}
                  </Button>
                </span>
              </li>
            );
          })}
        </ul>
        <span aria-live="polite" className="sr-only">
          {copied === null ? "" : labels.copied}
        </span>
      </div>
    </div>
  );
}

/** The chosen round, under its strip: which one it is, and the 2D viewer on each of its moments. */
function Moments({ mark, view }: { mark: StripMark; view: string }) {
  return (
    <div className="flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1.5 text-sm">
      <span>{mark.label}</span>
      {mark.moments.map(
        (moment) =>
          moment.view && (
            <Link
              key={moment.tick}
              href={moment.view}
              className={cn(buttonVariants({ variant: "outline", size: "sm" }), "gap-1.5")}
            >
              <MapIcon aria-hidden="true" />
              {view}
              {mark.moments.length > 1 && (
                <span className="font-normal text-muted-foreground">{moment.label}</span>
              )}
              <span className="sr-only">{`, ${mark.label}`}</span>
            </Link>
          ),
      )}
    </div>
  );
}

/**
 * A match's rounds, the ones to review framed: filled = won, the bottom line = the side played,
 * also written above each half.
 */
function Cells({
  strip: { cells, match },
  chosen,
  choose,
}: {
  strip: Strip;
  /** The chosen round, when it is one of this strip's. */
  chosen: number | null;
  choose: (round: number) => void;
}) {
  if (!match) {
    // Rounds that do not follow each other: fixed cells, the side written in each one.
    return (
      <div className="flex flex-wrap gap-1">
        {cells.map((c) => (
          <button
            key={c.round}
            type="button"
            aria-pressed={c.round === chosen}
            aria-label={c.mark?.label}
            onClick={() => choose(c.round)}
            className={cn(
              "flex h-10 w-11 cursor-pointer flex-col items-center justify-center rounded-[2px] border border-border text-xs leading-tight font-semibold shadow-[inset_0_0_0_2px_var(--foreground)]",
              c.side === "CT" && "border-b-[3px] border-b-side-ct",
              c.side === "T" && "border-b-[3px] border-b-side-t",
              c.round === chosen && "bg-foreground text-background",
            )}
          >
            {c.round}
            <span className="text-[0.625rem] font-normal">{c.side}</span>
          </button>
        ))}
      </div>
    );
  }

  // Consecutive rounds played on the same side: the halves (and overtime halves).
  const halves: StripCell[][] = [];
  for (const cell of cells) {
    const last = halves.at(-1);
    if (last && !cell.half && last[0]?.side === cell.side) last.push(cell);
    else halves.push([cell]);
  }
  const widest = Math.max(...halves.map((h) => h.length));
  const sides = halves.some((h) => h[0]?.side);

  const cell = (c: StripCell, phone: boolean) => {
    const look = cn(
      "grid h-[26px] place-items-center rounded-[2px] border border-border text-[0.6875rem]",
      c.won && "bg-muted",
      c.side === "CT" && "border-b-[3px] border-b-side-ct",
      c.side === "T" && "border-b-[3px] border-b-side-t",
      !phone && c.half && "ml-1.5",
    );
    if (!c.mark) {
      return (
        <span key={c.round} aria-hidden="true" className={cn(look, "text-muted-foreground")}>
          {c.round}
        </span>
      );
    }
    const on = c.round === chosen;
    return (
      <button
        key={c.round}
        type="button"
        aria-pressed={on}
        aria-label={c.mark.label}
        onClick={() => choose(c.round)}
        className={cn(
          look,
          "cursor-pointer font-semibold text-foreground shadow-[inset_0_0_0_2px_var(--foreground)]",
          on && "bg-foreground text-background",
        )}
      >
        {c.round}
      </button>
    );
  };

  return (
    <>
      {/* Phone: one row per half, the side written above it, so the rounds stay readable even
          with 24 rounds and overtime. */}
      <div className="flex flex-col gap-1.5 sm:hidden">
        {halves.map((half) => (
          <div key={half[0]?.round} className="flex flex-col gap-0.5">
            {sides && (
              <span
                aria-hidden="true"
                className="text-[0.6875rem] font-semibold text-muted-foreground"
              >
                {half[0]?.side}
              </span>
            )}
            <div
              className="grid gap-0.5"
              style={{ gridTemplateColumns: `repeat(${widest}, minmax(0, 1fr))` }}
            >
              {half.map((c) => cell(c, true))}
            </div>
          </div>
        ))}
      </div>
      {/* Wider screens: the whole match on one row, the side written above each half. */}
      <div className="hidden flex-col gap-1 sm:flex">
        {sides && (
          <div
            aria-hidden="true"
            className="grid gap-[3px]"
            style={{ gridTemplateColumns: `repeat(${cells.length}, minmax(0, 1fr))` }}
          >
            {halves.map((half, i) => (
              <span
                key={half[0]?.round}
                style={{ gridColumn: `span ${half.length}` }}
                className={cn(
                  "border-l border-border pl-1 text-[0.6875rem] font-semibold text-muted-foreground",
                  i > 0 && "ml-1.5",
                )}
              >
                {half[0]?.side}
              </span>
            ))}
          </div>
        )}
        <div
          className="grid gap-[3px]"
          style={{ gridTemplateColumns: `repeat(${cells.length}, minmax(0, 1fr))` }}
        >
          {cells.map((c) => cell(c, false))}
        </div>
      </div>
    </>
  );
}
