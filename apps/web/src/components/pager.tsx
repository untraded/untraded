// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import type { ComponentType, ReactNode } from "react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { type Page, pageHref } from "@/lib/paging";

export interface PageLinkProps {
  href: string;
  /** Where the page it opens starts in the list. */
  offset: number;
  className: string;
  children: ReactNode;
}

function PageLink({ offset: _, ...link }: PageLinkProps) {
  return <Link {...link} />;
}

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
  link: To = PageLink,
}: {
  page: Page<unknown>;
  /** The address of the list's first page, its filters included. */
  base: string;
  offset: number;
  size: number;
  /** The navigation's accessible name. */
  label?: string;
  newer: string;
  older: string;
  /** The range in words, `null` when the page is empty. */
  range: string | null;
  /** The link to another page, when a plain one will not do. */
  link?: ComponentType<PageLinkProps>;
}) {
  if (offset === 0 && !page.more) return null;
  // Past the end, back to the first page rather than to another empty one.
  const before = page.beyond ? 0 : Math.max(0, offset - size);
  const pager = cn(buttonVariants({ variant: "outline" }), "h-8 gap-1.5 text-[0.8125rem]");
  return (
    <nav aria-label={label} className="flex items-center justify-between gap-3">
      {offset > 0 ? (
        <To href={pageHref(base, before)} offset={before} className={pager}>
          <ChevronLeft aria-hidden="true" className="size-4" />
          {newer}
        </To>
      ) : (
        <span />
      )}
      {range && <span className="text-[0.8125rem] text-muted-foreground">{range}</span>}
      {page.more ? (
        <To href={pageHref(base, offset + size)} offset={offset + size} className={pager}>
          {older}
          <ChevronRight aria-hidden="true" className="size-4" />
        </To>
      ) : (
        <span />
      )}
    </nav>
  );
}
