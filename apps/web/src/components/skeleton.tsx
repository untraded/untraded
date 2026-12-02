// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

const PULSE = "animate-pulse rounded-[3px] bg-muted motion-reduce:animate-none";

/**
 * A muted block standing for content on its way: a chart, a button, a box. Never the accent,
 * which is kept for actions and selection. Still for players who ask for reduced motion.
 */
export function Skeleton({ className }: { className?: string }) {
  return <span aria-hidden="true" className={cn("block", PULSE, className)} />;
}

/**
 * One line of text on its way. `className` takes the real text's size classes, so the line is
 * exactly as tall as the text it stands for (its line box comes from that font size and line
 * height); `width` is the bar's width.
 */
export function SkeletonLine({
  className,
  width = "w-32",
}: {
  className?: string;
  width?: string;
}) {
  return (
    <span aria-hidden="true" className={cn("block", className)}>
      <span className={cn("inline-block h-[0.75em] max-w-full align-middle", PULSE, width)} />
    </span>
  );
}

/**
 * A page or a part of one that is loading: busy for assistive technologies, with a hidden
 * "Loading…" read out. `announce` is off for the parts that stream in below an already loaded
 * page, so a screen reader is not told several times.
 */
export async function Loading({
  className,
  children,
  announce = true,
}: {
  className?: string;
  children: ReactNode;
  announce?: boolean;
}) {
  const t = await getTranslations("loading");
  // The label sits outside the busy region: screen readers keep quiet inside one.
  return (
    <>
      <span role={announce ? "status" : undefined} className="sr-only">
        {t("label")}
      </span>
      <div aria-busy="true" className={className}>
        {children}
      </div>
    </>
  );
}

/** Keys for `count` placeholders: they never move, so their position is their identity. */
export function slots(count: number): string[] {
  return Array.from({ length: count }, (_, i) => `slot-${i}`);
}

/**
 * A panel while it loads: the title band of `Panel` (the title known, or a placeholder), with a
 * placeholder line at its right, then the body with the same paddings. Pages and parts of pages
 * share it, so a skeleton's band is always exactly the real one's height.
 */
export function PanelSkeleton({
  title,
  note,
  aside = "w-24",
  asideClassName,
  flush = false,
  className,
  bodyClassName,
  children,
}: {
  title?: string;
  /** A short note at the band's right known before the page (a hint, a rule), in place of the
   * placeholder: as the band of `Panel` sets it. */
  note?: string;
  /** The width classes of the placeholder at the band's right; `null` for none. */
  aside?: string | null;
  /** Classes of the placeholder's line itself (its place in the band). */
  asideClassName?: string;
  flush?: boolean;
  className?: string;
  bodyClassName?: string;
  children?: ReactNode;
}) {
  return (
    <div className={cn("rounded-lg border border-border bg-card", className)}>
      <div className="flex min-h-10 flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-t-[3px] border-b border-border bg-panel-head px-3.5 py-1.5">
        {title ? (
          <h2 className="text-[0.8125rem] font-semibold">{title}</h2>
        ) : (
          <SkeletonLine className="text-[0.8125rem]" width="w-28" />
        )}
        {note ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">{note}</div>
        ) : (
          aside && <SkeletonLine className={cn("text-xs", asideClassName)} width={aside} />
        )}
      </div>
      <div className={cn(!flush && "px-3.5 py-3", bodyClassName)}>{children}</div>
    </div>
  );
}

/**
 * Rows of a list on their way, edge to edge in a `flush` panel: each row two lines (what it is,
 * then a detail), with a short value at its right, as most of the site's lists are on a phone.
 */
export function RowsSkeleton({ rows, className }: { rows: number; className?: string }) {
  return (
    <div>
      {slots(rows).map((i) => (
        <div
          key={i}
          className={cn(
            "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 border-t border-line-soft px-3.5 py-2.5 first:border-t-0",
            className,
          )}
        >
          <div>
            <SkeletonLine width="w-40 max-w-full" />
            <SkeletonLine className="mt-1 text-xs" width="w-28" />
          </div>
          <SkeletonLine className="text-sm" width="w-14" />
        </div>
      ))}
    </div>
  );
}
