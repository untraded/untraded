// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { Check, ChevronDown, Copy, Map as MapIcon } from "lucide-react";
import Link from "next/link";
import { useId, useState } from "react";
import { CopyCommand } from "@/components/copy-command";
import { Halves, halvesOf, ROUND_PLACE, RoundMark, SideMark } from "@/components/round-mark";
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
  overtime: boolean;
}

/** One match's rounds. Many findings show the same match: `cells` is then one list, which the page
 * sends once. */
export interface Strip {
  id: string;
  title: string;
  /** The match in two words: its map and its score. */
  name: string;
  /** `false` when the match could not be loaded: only its rounds to review, not consecutive. */
  match: boolean;
  cells: StripCell[];
  /** The rounds to review, by number. */
  marks: Record<number, StripMark>;
}

interface Chosen {
  strip: string;
  round: number;
}

/**
 * The rounds to review of a finding, on the strip of each of its matches. One round is chosen at a
 * time across the strips (the model's to begin with, else the first one): the 2D viewer's link to each of its moments
 * shows under its strip, and their `demo_gototick` commands, ready to copy, close the block. A
 * phone does not run CS2: it gets no command.
 */
export function RoundStrips({
  strips,
  model = null,
  labels,
}: {
  strips: Strip[];
  /** The round the model beside them shows, and the sentence that says so once another is chosen: it
   * does not follow, each round being some 60 kB to fetch. */
  model?: { strip: string; round: number; words: string | null } | null;
  labels: { copied: string; view: string };
}) {
  const [chosen, setChosen] = useState<Chosen | null>(() => {
    // The round the picture and the button above open, which is not always the first one.
    const shown = model && strips.find((strip) => strip.id === model.strip);
    if (model && shown?.marks[model.round]) return { strip: shown.id, round: model.round };
    for (const { id, cells, marks } of strips) {
      const first = cells.find((cell) => marks[cell.round]);
      if (first) return { strip: id, round: first.round };
    }
    return null;
  });
  const [copied, setCopied] = useState<number | null>(null);
  const mark = chosen && strips.find((strip) => strip.id === chosen.strip)?.marks[chosen.round];
  if (!mark) return null;
  const elsewhere =
    model && (chosen.strip !== model.strip || chosen.round !== model.round) ? model.words : null;

  return (
    <div className="flex flex-col gap-3">
      {strips.map((strip) => {
        const here = strip.id === chosen?.strip;
        return (
          // Named by its match: the same round numbers come back in each one.
          <fieldset key={strip.id} className="flex min-w-0 flex-col gap-2">
            <legend className="mb-2 text-sm text-muted-foreground">{strip.title}</legend>
            <Cells
              strip={strip}
              chosen={here ? chosen.round : null}
              choose={(round) => {
                setChosen({ strip: strip.id, round });
                setCopied(null);
              }}
            />
            {here && <Moments mark={mark} view={labels.view} note={elsewhere} />}
          </fieldset>
        );
      })}
      {/* On one line only where it has room to spare: a few pixels short, it would break until the
          page's font comes, and the command jump back beside its sentence. */}
      <div className="flex flex-col gap-1.5 text-sm text-muted-foreground max-sm:hidden xl:flex-row xl:flex-wrap xl:items-center xl:gap-x-3">
        <span>{mark.command}</span>
        <ul className="flex flex-wrap gap-x-4 gap-y-1.5">
          {mark.moments.map((moment) => {
            const command = `demo_gototick ${moment.tick}`;
            return (
              <li key={moment.tick} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                {mark.moments.length > 1 && <span>{moment.label}</span>}
                <span className="inline-flex h-8 max-w-full items-center gap-1 border border-border pr-1 pl-2.5 text-foreground">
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

/** One match's rounds to review, alone: what a finding after the first one shows. */
export interface RoundList {
  id: string;
  name: string;
  rounds: {
    round: number;
    won: boolean | null;
    /** Which side, won or lost: the link's name. */
    label: string;
    /** The 2D viewer on its first moment; the viewer leads to the next ones. */
    view?: string;
    /** `demo_gototick` for each of its moments. */
    ticks: number[];
  }[];
}

/**
 * The rounds to review of a finding under the first one: each on its own mark, which opens it. The
 * whole match is drawn once, over the page's first priority, and so is what the marks mean. The
 * commands for CS2 come when they are asked for; a phone, which does not run it, has none.
 */
export function RoundLinks({
  lists,
  note,
  labels,
}: {
  lists: RoundList[];
  /** Under them: that they were already to review above. */
  note: string | null;
  labels: { commands: string; how: string; copy: string };
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      {lists.map((list) => (
        <div key={list.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-sm text-muted-foreground">{list.name}</span>
          <ul className="flex flex-wrap gap-x-1 gap-y-2">
            {list.rounds.map(({ round, won, label, view }) => {
              const drawn = (
                <>
                  <span aria-hidden="true" className="contents">
                    <RoundMark won={won} review={round} />
                  </span>
                  <span className="sr-only">{label}</span>
                </>
              );
              const place = cn(ROUND_PLACE, "w-8 border-b-0");
              return (
                <li key={round}>
                  {view ? (
                    <Link
                      href={view}
                      prefetch={false}
                      title={label}
                      className={cn(place, "group/round")}
                    >
                      {drawn}
                    </Link>
                  ) : (
                    <span className={place}>{drawn}</span>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      {note && <p className="basis-full text-sm text-muted-foreground">{note}</p>}
      <div className="basis-full text-sm text-muted-foreground max-sm:hidden">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
          className="inline-flex cursor-pointer items-center gap-1.5 py-1 hover:text-foreground pointer-coarse:py-3"
        >
          {labels.commands}
          <ChevronDown
            aria-hidden="true"
            className={cn("size-3.5 transition-transform motion-reduce:transition-none", {
              "rotate-180": open,
            })}
          />
        </button>
        <div id={id} hidden={!open}>
          {open && (
            <>
              <p>{labels.how}</p>
              <ul className="mt-1.5 flex flex-col gap-1.5">
                {lists.flatMap((list) =>
                  list.rounds.map(({ round, label, ticks }) => (
                    <li
                      key={`${list.id} ${round}`}
                      className="flex flex-wrap items-center gap-x-3 gap-y-1"
                    >
                      <span>{lists.length > 1 ? `${list.name}, ${label}` : label}</span>
                      {ticks.map((tick) => {
                        const command = `demo_gototick ${tick}`;
                        return (
                          <CopyCommand
                            key={tick}
                            command={command}
                            copy={labels.copy.replace("{command}", command)}
                          />
                        );
                      })}
                    </li>
                  )),
                )}
              </ul>
            </>
          )}
        </div>
      </div>
    </>
  );
}

/** The chosen round, under its strip: which one it is, the 2D viewer on each of its moments, and
 * `note`, the round the model still shows. */
function Moments({ mark, view, note }: { mark: StripMark; view: string; note: string | null }) {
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
      {note && <span className="text-muted-foreground">{note}</span>}
    </div>
  );
}

/**
 * A match's rounds: full or empty = won or lost, tall = to review (`RoundMark`), the side beside
 * each half. The chosen one stands on a bar.
 */
function Cells({
  strip: { cells, match, marks },
  chosen,
  choose,
}: {
  strip: Strip;
  /** The chosen round, when it is one of this strip's. */
  chosen: number | null;
  choose: (round: number) => void;
}) {
  const place = (c: StripCell, wide = false) => {
    const mark = marks[c.round];
    if (!mark) {
      return (
        <span key={c.round} aria-hidden="true" className={ROUND_PLACE}>
          <RoundMark won={c.won} />
        </span>
      );
    }
    return (
      <button
        key={c.round}
        type="button"
        aria-pressed={c.round === chosen}
        aria-label={mark.label}
        onClick={() => choose(c.round)}
        className={cn(ROUND_PLACE, "group/round round-choice", wide && "w-11")}
      >
        <RoundMark
          won={c.won}
          review={
            wide ? (
              <span className="grid justify-items-center gap-1">
                {c.round}
                {c.side && <SideMark side={c.side} className="text-[0.8125rem]" />}
              </span>
            ) : (
              c.round
            )
          }
        />
      </button>
    );
  };

  if (!match) {
    // Rounds that do not follow each other: fixed places, the side written in each one.
    return (
      <div className="flex flex-wrap gap-x-1 gap-y-2.5 pb-1.5">
        {cells.map((c) => place(c, true))}
      </div>
    );
  }

  const halves = halvesOf(cells, ({ side, overtime }) => ({ side, overtime }));
  return (
    <Halves
      halves={halves.map((half) => ({
        key: half[0]?.round ?? 0,
        side: half[0]?.side ?? null,
        count: half.length,
        rounds: half.map((c) => place(c)),
      }))}
    />
  );
}
