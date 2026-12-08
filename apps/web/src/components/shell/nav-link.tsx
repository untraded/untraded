// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/cn";
import {
  RAIL_CLIP,
  RAIL_LABEL,
  RAIL_TOOLTIP,
  SECTIONS,
  type Section,
  sectionOf,
  TOUCH_CLIP,
  TOUCH_LABEL,
} from "./nav";

/** A section link, marked when the current page belongs to it: on the rail or a phone tab. */
export function NavLink({
  section,
  label,
  short,
  place,
  href: to,
  exact = false,
  also,
}: {
  section: Section;
  label: string;
  /** The label in a word or two, shown under the icon on a touch screen's folded rail. */
  short?: string;
  place: "rail" | "tab";
  /** Where the link goes, when not the section's own address (a team's pages): the link is
   * then marked by it, its section only giving the icon. */
  href?: string;
  /** With `href`: marked on that very address only, not on the pages under it. */
  exact?: boolean;
  /** With `href`: another address the link stands for, with the pages under it (a team's roles,
   * reached from its members). */
  also?: string;
}) {
  const pathname = usePathname();
  const current = to
    ? pathname === to ||
      (!exact && pathname.startsWith(`${to}/`)) ||
      (also !== undefined && (pathname === also || pathname.startsWith(`${also}/`)))
    : sectionOf(pathname) === section;
  const { icon: Icon } = SECTIONS[section];
  const href = to ?? SECTIONS[section].href;
  if (place === "tab") {
    return (
      <Link
        href={href}
        aria-current={current ? "page" : undefined}
        className="group/tab flex flex-col items-center gap-0.5 pt-2 pb-1 text-[0.6875rem] text-chrome-muted aria-[current=page]:font-semibold aria-[current=page]:text-chrome-foreground"
      >
        <Icon aria-hidden="true" className="size-5 group-aria-[current=page]/tab:text-highlight" />
        {label}
      </Link>
    );
  }
  return (
    <Link
      href={href}
      aria-current={current ? "page" : undefined}
      className={cn(
        // The same padding folded and unfolded: the icon never moves, the label opens after it
        // (folded, its window is 8 px wide and faded out).
        "group/nav relative flex h-10 shrink-0 items-center rounded-md pr-1 pl-3 text-chrome-muted hover:bg-muted hover:text-chrome-foreground",
        "aria-[current=page]:bg-highlight-soft aria-[current=page]:text-chrome-foreground",
        // The current section also has a bar on its left edge: a shape, not only a colour.
        "aria-[current=page]:before:absolute aria-[current=page]:before:inset-y-2 aria-[current=page]:before:left-0 aria-[current=page]:before:w-[3px] aria-[current=page]:before:rounded-full aria-[current=page]:before:bg-highlight forced-colors:aria-[current=page]:before:bg-[CanvasText]",
        "touch-rail:h-auto touch-rail:min-h-12 touch-rail:flex-col touch-rail:justify-center touch-rail:gap-1 touch-rail:px-0 touch-rail:py-1.5",
      )}
    >
      <Icon
        aria-hidden="true"
        className="size-[18px] shrink-0 group-aria-[current=page]/nav:text-highlight"
      />
      <span className={cn(RAIL_CLIP, TOUCH_CLIP)}>
        <span className={cn(RAIL_LABEL, TOUCH_LABEL)}>
          {short && short !== label ? (
            // On a touch screen's folded rail, the short label shows, first, and the full one is
            // read after it: the visible word stays part of the name (voice control: "tap
            // Upload").
            <>
              <span className="hidden touch-rail:inline">{short}</span>
              <span className="touch-rail:sr-only">
                <span className="hidden touch-rail:inline">, </span>
                {label}
              </span>
            </>
          ) : (
            label
          )}
        </span>
      </span>
      <span aria-hidden="true" className={RAIL_TOOLTIP}>
        {label}
      </span>
    </Link>
  );
}
