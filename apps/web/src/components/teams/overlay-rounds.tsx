// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { type KeyboardEvent, memo, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import type { OverlayRound } from "@/lib/team-overlay";
import { roundKey } from "@/lib/team-rounds";

export interface RowWords {
  /** How a round went: a letter to see, its word to hear. */
  won: { letter: string; name: string };
  lost: { letter: string; name: string };
  round: string;
  scoreAtStart: string;
}

/**
 * The rounds laid over each other, one line each: what the drawing shows, for the keyboard and
 * screen readers. The list is one stop of the Tab key, the arrows go through it: the round with the
 * focus stands out on the radar, Enter or a click chooses it, or lets it go. It scrolls on its own;
 * a round chosen on the radar comes into view in it.
 */
export const OverlayRounds = memo(function OverlayRounds({
  rounds,
  chosen,
  onChoose,
  onFocus,
  dayOf,
  words,
}: {
  rounds: readonly OverlayRound[];
  chosen: string | null;
  onChoose: (key: string | null) => void;
  onFocus: (key: string | null) => void;
  dayOf: (round: OverlayRound) => string;
  words: RowWords;
}) {
  const list = useRef<HTMLUListElement>(null);
  /** Where the Tab key enters the list: the round last reached, else the first. */
  const [stop, setStop] = useState<string | null>(null);
  const keys = rounds.map(roundKey);
  const entry = stop !== null && keys.includes(stop) ? stop : keys[0];

  useEffect(() => {
    if (chosen === null) return;
    setStop(chosen);
    const box = list.current?.parentElement;
    const row = list.current?.querySelector<HTMLElement>(`[data-round="${CSS.escape(chosen)}"]`);
    if (!box || !row) return;
    // The list's own scroll only: `scrollIntoView` would move the page away from the radar.
    const { top, bottom } = row.getBoundingClientRect();
    const frame = box.getBoundingClientRect();
    if (top < frame.top) box.scrollTop -= frame.top - top;
    else if (bottom > frame.bottom) box.scrollTop += bottom - frame.bottom;
  }, [chosen]);

  function onKey(event: KeyboardEvent<HTMLUListElement>) {
    const buttons = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-round]")];
    const at = buttons.indexOf(event.target as HTMLElement);
    const next = {
      ArrowDown: Math.min(buttons.length - 1, at + 1),
      ArrowUp: Math.max(0, at - 1),
      Home: 0,
      End: buttons.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    buttons[next]?.focus();
  }

  return (
    <ul ref={list} onKeyDown={onKey}>
      {rounds.map((round, i) => {
        const key = keys[i] ?? "";
        return (
          <li key={key} className="border-t border-line-soft first:border-t-0">
            <button
              type="button"
              data-round={key}
              tabIndex={key === entry ? 0 : -1}
              aria-pressed={key === chosen}
              onClick={() => onChoose(key === chosen ? null : key)}
              onFocus={(event) => {
                setStop(key);
                // Reached with the keyboard. A click focuses it too, but chooses it, or no longer.
                if (event.currentTarget.matches(":focus-visible")) onFocus(key);
              }}
              onBlur={() => onFocus(null)}
              className="grid w-full grid-cols-[1.25rem_2.25rem_minmax(0,1fr)_auto_1.5rem] items-center gap-x-2.5 px-3.5 py-2 text-left text-sm tabular-nums hover:bg-muted focus-visible:outline-offset-[-2px] aria-pressed:bg-highlight-soft lg:py-1.5"
            >
              <span
                aria-hidden="true"
                className={cn(
                  "grid size-5 place-items-center rounded-[3px] text-[0.6875rem] font-semibold",
                  round.won ? "bg-win/15" : "bg-loss/15",
                )}
              >
                {words[round.won ? "won" : "lost"].letter}
              </span>
              <span className="font-semibold">
                <span aria-hidden="true">R</span>
                <span className="sr-only">{words.round} </span>
                {round.round}
              </span>
              <span className="truncate text-xs text-muted-foreground">{dayOf(round)}</span>
              <span className="text-xs text-muted-foreground">
                <span className="sr-only">, {words.scoreAtStart} </span>
                {round.score_us}–{round.score_them}
                <span className="sr-only">, </span>
              </span>
              <span className="text-right text-xs font-medium">
                {round.side}
                <span className="sr-only">, {words[round.won ? "won" : "lost"].name}</span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
});
