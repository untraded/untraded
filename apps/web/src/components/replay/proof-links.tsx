// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { ChevronLeft, ChevronRight, Undo2 } from "lucide-react";
import Link from "next/link";
import { type MouseEvent, useEffect, useRef } from "react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";

type Side = "previous" | "next";

/** On a phone, the arrows alone: their names are for who does not see them. */
const LINK = "gap-1 pointer-coarse:h-11 max-md:h-11 max-md:w-11 max-md:px-0";
const TEXT = "max-md:sr-only";

/** The link followed from one proof, or one round, to another: the page it leads to is a new one, and
 * the keyboard finds its focus there where it left it. */
let followed: Side | null = null;

/** The two links around a page, and what keeps the focus on them from one page to the next. `place`:
 * what tells a page from another. */
function useFollowed(place: string | number) {
  const before = useRef<HTMLAnchorElement>(null);
  const after = useRef<HTMLAnchorElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each page is a new arrival
  useEffect(() => {
    if (!followed) return;
    const [first, second] = followed === "previous" ? [before, after] : [after, before];
    followed = null;
    (first.current ?? second.current)?.focus({ preventScroll: true });
  }, [place]);
  const follow = (side: Side) => (event: MouseEvent) => {
    // Opened in another tab, this page stays.
    if (!event.metaKey && !event.ctrlKey && !event.shiftKey) followed = side;
  };
  return { before, after, follow };
}

/** The letter that follows the link from the player (`round-keys.ts`), beside what it is called. */
const KEYS = { previous: "P", next: "N" } as const;

/** What the player finds the link by, and says of its key. */
export const byKey = (side: Side, label: string) => ({
  "data-way": side,
  "aria-keyshortcuts": KEYS[side],
  title: `${label} (${KEYS[side]})`,
});

const NEIGHBOUR = cn(
  buttonVariants({ variant: "outline", size: "sm" }),
  "gap-1 pointer-coarse:h-11",
);

/** From a round to the ones around it, in the match or in a playlist. */
export function RoundLinks({
  place,
  previous,
  next,
}: {
  place: string;
  previous: RoundLink | null;
  next: RoundLink | null;
}) {
  const { before, after, follow } = useFollowed(place);
  return (
    <div className="flex w-full flex-wrap justify-between gap-1.5">
      {previous ? (
        <Link
          ref={before}
          href={previous.href}
          aria-label={previous.label}
          {...byKey("previous", previous.label)}
          onClick={follow("previous")}
          className={NEIGHBOUR}
        >
          <ChevronLeft aria-hidden="true" />
          {previous.text}
        </Link>
      ) : (
        <span />
      )}
      {next && (
        <Link
          ref={after}
          href={next.href}
          aria-label={next.label}
          {...byKey("next", next.label)}
          onClick={follow("next")}
          className={NEIGHBOUR}
        >
          {next.text}
          <ChevronRight aria-hidden="true" />
        </Link>
      )}
    </div>
  );
}

/** A neighbouring round: its address, what its button says, its full name. */
export interface RoundLink {
  href: string;
  text: string;
  label: string;
}

/** A neighbouring proof: its address and its full name. */
export interface ProofLink {
  href: string;
  label: string;
}

/**
 * From a proof to the ones around it; past the last one, it leads back to the report. The texts are
 * short: each link's full name says where it goes.
 */
export function ProofLinks({
  place,
  previous,
  next,
  report,
  labels,
}: {
  place: number;
  previous: ProofLink | null;
  next: ProofLink | null;
  report: string;
  labels: Record<"previous" | "next" | "report", string>;
}) {
  const { before, after, follow } = useFollowed(place);
  return (
    <>
      {previous && (
        <Link
          ref={before}
          href={previous.href}
          aria-label={previous.label}
          {...byKey("previous", labels.previous)}
          onClick={follow("previous")}
          className={cn(buttonVariants({ variant: "outline", size: "sm" }), LINK)}
        >
          <ChevronLeft aria-hidden="true" />
          <span className={TEXT}>{labels.previous}</span>
        </Link>
      )}
      <Link
        ref={after}
        href={next?.href ?? report}
        aria-label={next?.label}
        {...(next && byKey("next", labels.next))}
        onClick={next ? follow("next") : undefined}
        className={cn(buttonVariants({ variant: "outline", size: "sm" }), LINK)}
      >
        {next ? (
          <>
            <span className={TEXT}>{labels.next}</span>
            <ChevronRight aria-hidden="true" />
          </>
        ) : (
          <>
            <Undo2 aria-hidden="true" />
            <span className={TEXT}>{labels.report}</span>
          </>
        )}
      </Link>
    </>
  );
}
