// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { buttonVariants } from "@/components/ui/button";
import type { Locale } from "@/i18n/locale";
import { PUBLIC_API_PATH } from "@/lib/api-path";
import { cn } from "@/lib/cn";
import { importable } from "@/lib/extension";
import { type PluralLabel, pluralLabel } from "@/lib/format";

/** FACEIT may be slow: past this, no reminder. */
const WAIT_MS = 10_000;
/** Coming back to the tab asks again, but not more often than this. */
const AGAIN_MS = 60_000;

/**
 * "8 FACEIT matches to import", on the home page of a player who linked the extension. Asked from
 * the browser once the page is there: the API asks FACEIT, which may be slow or down, and the page
 * never waits for it. Nothing while asking, without any, or when FACEIT does not answer. It sits
 * over the top right corner on a wide screen and ends the page on a narrow one, so it moves nothing
 * when it comes; not on a phone when the page already leads there (`offered`).
 */
export function FaceitReminder({
  arrived,
  offered,
  locale,
  labels,
}: {
  /** Names the matches on their way: a change asks again, as one may have left the list. */
  arrived: string;
  /** A block of the page already has the way to these matches. */
  offered: boolean;
  locale: Locale;
  labels: { count: PluralLabel; onComputer: string };
}) {
  const [count, setCount] = useState(0);
  /** The last request: an answer to an earlier one is dropped. */
  const asked = useRef(0);
  const askedAt = useRef(0);

  const load = useCallback(async () => {
    asked.current += 1;
    const request = asked.current;
    askedAt.current = Date.now();
    try {
      const response = await fetch(`${PUBLIC_API_PATH}/faceit/matches`, {
        cache: "no-store",
        signal: AbortSignal.timeout(WAIT_MS),
      });
      const found = response.ok ? importable(await response.json()) : null;
      // A count already there outlives one failure.
      if (request === asked.current && found !== null) setCount(found);
    } catch {
      // No answer in time: no reminder.
    }
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `arrived` is what changed, not read
  useEffect(() => {
    void load();
    return () => {
      asked.current += 1;
    };
  }, [load, arrived]);

  useEffect(() => {
    const onShow = () => {
      if (!document.hidden && Date.now() - askedAt.current > AGAIN_MS) void load();
    };
    document.addEventListener("visibilitychange", onShow);
    return () => document.removeEventListener("visibilitychange", onShow);
  }, [load]);

  if (count === 0) return null;
  return (
    <Link
      href="/upload#faceit"
      className={cn(
        buttonVariants({ variant: "outline" }),
        "order-last h-auto min-h-9 justify-between py-1.5 whitespace-normal max-lg:mt-4 lg:absolute lg:top-6 lg:right-0 lg:z-10 lg:bg-background",
        offered && "max-md:hidden",
      )}
    >
      <span>
        {pluralLabel(labels.count, count, locale)}
        <span className="block text-xs font-normal text-muted-foreground md:hidden">
          {labels.onComputer}
        </span>
      </span>
      <ChevronRight data-icon="inline-end" aria-hidden="true" />
    </Link>
  );
}
