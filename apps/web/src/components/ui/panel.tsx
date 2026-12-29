// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

/** A panel's title line, for what draws one by hand (a skeleton, a fold). */
export const PANEL_HEAD =
  "flex min-h-11 flex-wrap items-end justify-between gap-x-4 gap-y-1 border-b border-border pb-2";
export const PANEL_TITLE = "text-[1.0625rem] leading-tight font-semibold";

/**
 * A panel, a part of a page: its title (a heading, `h2` by default) and, at the right, a short note
 * or the panel's own controls, a rule under them, then the body. No frame and no ground of its own:
 * the space above the title parts it from the panel before. `flush` drops the body's padding, for a
 * list whose rows bring their height. It does not clip its content: a row's focus ring may reach its
 * edges.
 */
export function Panel({
  id,
  title,
  aside,
  level = 2,
  danger,
  flush = false,
  className,
  bodyClassName,
  children,
}: {
  /** For a link of the page to lead to it. */
  id?: string;
  title: ReactNode;
  /** At the right of the title: a note (counts, a unit) or controls (a choice, a link). */
  aside?: ReactNode;
  level?: 2 | 3;
  /** What acts here cannot be undone, in a word ("Permanent"): said with a sign beside the title,
   * and a bar along the panel. Never by the colour alone. */
  danger?: string;
  flush?: boolean;
  className?: string;
  bodyClassName?: string;
  children: ReactNode;
}) {
  const Heading = level === 2 ? "h2" : "h3";
  return (
    <section
      id={id}
      className={cn(
        danger && // In the margin: the title keeps its place.
          "-ml-4 border-l-[3px] border-l-destructive pl-[13px]",
        className,
      )}
    >
      <div className={PANEL_HEAD}>
        <Heading className={PANEL_TITLE}>{title}</Heading>
        {danger && (
          <p className="flex items-center gap-1.5 text-sm font-semibold">
            <TriangleAlert aria-hidden="true" className="size-4 text-destructive" />
            {danger}
          </p>
        )}
        {aside && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">{aside}</div>
        )}
      </div>
      <div className={panelBody(flush, bodyClassName)}>{children}</div>
    </section>
  );
}

/** The body's classes. Its text starts under the title, whatever inset a page asks for; its rows
 * start there too (`test/panel.test.ts`): a row with a ground under the pointer lets it run past the
 * text on both sides (`-mx-2 px-2`). */
export function panelBody(flush: boolean, className?: string): string {
  return cn(!flush && "py-3", className, "px-0 sm:px-0");
}
