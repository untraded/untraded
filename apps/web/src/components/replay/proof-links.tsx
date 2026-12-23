// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { ChevronLeft, ChevronRight, Undo2 } from "lucide-react";
import Link from "next/link";
import { type MouseEvent, type ReactNode, useEffect, useRef } from "react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";

type Side = "previous" | "next";

/** The link followed from one proof to another: the page it leads to is a new one, and the keyboard
 * finds its focus there where it left it. */
let followed: Side | null = null;

/** A neighbouring proof: its address and its full name. */
export interface ProofLink {
  href: string;
  label: string;
}

/**
 * From a proof to the ones around it: the next one is the page's main action, and past the last
 * one it leads back to the report. `children` (the round, on a phone) stands between the two.
 */
export function ProofLinks({
  place,
  previous,
  next,
  report,
  labels,
  children,
}: {
  place: number;
  previous: ProofLink | null;
  next: ProofLink | null;
  report: string;
  labels: Record<
    "previous" | "next" | "report" | "previousShort" | "nextShort" | "reportShort",
    string
  >;
  children?: ReactNode;
}) {
  const before = useRef<HTMLAnchorElement>(null);
  const after = useRef<HTMLAnchorElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each proof is a new arrival
  useEffect(() => {
    if (!followed) return;
    const link = followed === "previous" ? (before.current ?? after.current) : after.current;
    followed = null;
    link?.focus({ preventScroll: true });
  }, [place]);
  const follow = (side: Side) => (event: MouseEvent) => {
    // Opened in another tab, this page stays.
    if (!event.metaKey && !event.ctrlKey && !event.shiftKey) followed = side;
  };
  return (
    <>
      {previous && (
        <Link
          ref={before}
          href={previous.href}
          aria-label={previous.label}
          onClick={follow("previous")}
          className={cn(buttonVariants({ variant: "outline", size: "sm" }), "gap-1")}
        >
          <ChevronLeft aria-hidden="true" />
          <Text long={labels.previous} short={labels.previousShort} />
        </Link>
      )}
      {children}
      <Link
        ref={after}
        href={next?.href ?? report}
        aria-label={next?.label ?? labels.report}
        onClick={next ? follow("next") : undefined}
        className={cn(buttonVariants({ size: "sm" }), "gap-1")}
      >
        {next ? (
          <>
            <Text long={labels.next} short={labels.nextShort} />
            <ChevronRight aria-hidden="true" />
          </>
        ) : (
          <>
            <Undo2 aria-hidden="true" />
            <Text long={labels.report} short={labels.reportShort} />
          </>
        )}
      </Link>
    </>
  );
}

/** A button's text, shorter on a phone. */
function Text({ long, short }: { long: string; short: string }) {
  return (
    <>
      <span className="max-sm:hidden">{long}</span>
      <span className="sm:hidden">{short}</span>
    </>
  );
}
