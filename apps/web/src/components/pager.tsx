// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import type { Page } from "@/lib/paging";

/**
 * Newer and older links under a list read in pages, with the range shown between them. Nothing on
 * a first page that holds the whole list; no "older" link on the last page, even when it is full;
 * no range past the end of the list.
 */
export function Pager({
  page,
  base,
  offset,
  size,
  label,
  newer,
  older,
  range,
}: {
  page: Page<unknown>;
  /** The list's address, without its query. */
  base: string;
  offset: number;
  size: number;
  /** The navigation's accessible name. */
  label?: string;
  newer: string;
  older: string;
  /** The range in words, `null` when the page is empty. */
  range: string | null;
}) {
  if (offset === 0 && !page.more) return null;
  const pager = cn(buttonVariants({ variant: "outline" }), "h-8 gap-1.5 text-[0.8125rem]");
  return (
    <nav aria-label={label} className="flex items-center justify-between gap-3">
      {offset > 0 ? (
        // Past the end, back to the first page rather than to another empty one.
        <Link
          href={page.beyond ? base : `${base}?offset=${Math.max(0, offset - size)}`}
          className={pager}
        >
          <ChevronLeft aria-hidden="true" className="size-4" />
          {newer}
        </Link>
      ) : (
        <span />
      )}
      {range && <span className="text-[0.8125rem] text-muted-foreground">{range}</span>}
      {page.more ? (
        <Link href={`${base}?offset=${offset + size}`} className={pager}>
          {older}
          <ChevronRight aria-hidden="true" className="size-4" />
        </Link>
      ) : (
        <span />
      )}
    </nav>
  );
}
