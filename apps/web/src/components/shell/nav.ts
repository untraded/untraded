// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The app's sections: where they live and which pages belong to them. Admin shows to admins only
// (`me.admin`), the player's team to its members; the read-only demo (`me.demo`) shows Upload as
// a preview of what an account gets.

import {
  BookOpen,
  CalendarDays,
  ChartColumn,
  Crosshair,
  House,
  ListFilter,
  type LucideIcon,
  MessagesSquare,
  Repeat,
  ShieldCheck,
  Sigma,
  SlidersHorizontal,
  TrendingUp,
  Upload,
  UsersRound,
} from "lucide-react";

export type Section =
  | "home"
  | "sessions"
  | "matches"
  | "habits"
  | "progress"
  | "upload"
  | "formulas"
  | "teams"
  | "stats"
  | "rounds"
  | "review"
  | "stratbook"
  | "admin"
  | "settings";

export const SECTIONS: Record<Section, { href: string; icon: LucideIcon }> = {
  home: { href: "/", icon: House },
  sessions: { href: "/sessions", icon: CalendarDays },
  matches: { href: "/matches", icon: Crosshair },
  habits: { href: "/habits", icon: Repeat },
  progress: { href: "/progress", icon: TrendingUp },
  upload: { href: "/upload", icon: Upload },
  formulas: { href: "/formulas", icon: Sigma },
  /** The player's own team; its link names the team (`NavLink`'s `href`). */
  teams: { href: "/teams", icon: UsersRound },
  /** A team's stats only: its link gives the team's address (`NavLink`'s `href`). */
  stats: { href: "/teams", icon: ChartColumn },
  /** A team's rounds: only on a team's pages, whose links give their own address. */
  rounds: { href: "/teams", icon: ListFilter },
  /** A team's review: only on a team's pages, whose links give their own address. */
  review: { href: "/teams", icon: MessagesSquare },
  /** A team's stratbook: only on a team's pages, whose links give their own address. */
  stratbook: { href: "/teams", icon: BookOpen },
  admin: { href: "/admin", icon: ShieldCheck },
  settings: { href: "/settings", icon: SlidersHorizontal },
};

/** The section a page belongs to, to mark it in the navigation. */
export function sectionOf(pathname: string): Section | null {
  if (pathname === "/") return "home";
  for (const section of [
    "sessions",
    "matches",
    "habits",
    "progress",
    "upload",
    "formulas",
    "teams",
    "admin",
    "settings",
  ] as const) {
    const { href } = SECTIONS[section];
    if (pathname === href || pathname.startsWith(`${href}/`)) return section;
  }
  return null;
}

/** Whether a page is one of these links' own, or under it. */
export function isUnder(pathname: string, hrefs: readonly (string | null | undefined)[]): boolean {
  return hrefs.some((href) => href && (pathname === href || pathname.startsWith(`${href}/`)));
}

/**
 * Folding and unfolding the rail is one movement: the rail's width, the height of its head, the
 * toggle's place and the labels' fade share this duration and this curve (fast start, soft
 * landing). Nothing moves for a player who asked for reduced motion, nor on a touch tablet, whose
 * folded rail is laid out differently (labels under the icons): there the change is immediate.
 * Add the `transition-*` that names what moves.
 */
export const RAIL_MOTION =
  "duration-200 ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none touch-tablet:transition-none";

/**
 * A tooltip beside its trigger, a flat block of ink: drawn on hover and on keyboard focus, in CSS
 * only. The parent
 * carries `group/nav` and is positioned. Faded out, it lets the pointer through to the page under
 * it; shown, it takes the pointer, and a bridge over the gap (`before:`) lets the pointer move
 * from the icon onto it without it closing.
 */
export const TOOLTIP =
  "pointer-events-none absolute top-1/2 left-full z-30 ml-3 -translate-y-1/2 bg-foreground px-2 py-1 text-[0.8125rem] font-medium whitespace-nowrap text-background opacity-0 transition-opacity group-hover/nav:pointer-events-auto group-hover/nav:opacity-100 group-focus-visible/nav:opacity-100 motion-reduce:transition-none before:absolute before:inset-y-0 before:right-full before:w-3";

/**
 * A rail entry's tooltip: on the folded rail only (the default, `data-collapsed="true"` on the
 * shell), and never on a touch screen, which shows the label under the icon. It repeats the
 * label for the eye: mark it `aria-hidden`, the label itself names the entry.
 */
export const RAIL_TOOLTIP = `${TOOLTIP} md:group-data-[collapsed=false]/shell:hidden touch-rail:hidden`;

/**
 * The window a rail entry's label shows through, after the icon. It takes the room the rail
 * leaves: none when folded, so the label is cut by the rail's edge as it moves, and fades with
 * it. Faded out and cut, the label is never hidden: it stays the entry's accessible name. The
 * icon keeps its place in both states, so only the label appears to move.
 */
export const RAIL_CLIP = `min-w-0 flex-1 overflow-hidden opacity-0 transition-opacity md:group-data-[collapsed=false]/shell:opacity-100 ${RAIL_MOTION}`;

/**
 * On a touch screen with the folded rail (`touch-rail`), the label sits under its icon, small, in
 * its short form, like the phone's tabs. Added after `RAIL_CLIP` (the window) and `RAIL_LABEL`
 * (the text), so these win.
 */
export const TOUCH_CLIP =
  "touch-rail:max-w-full touch-rail:flex-none touch-rail:overflow-visible touch-rail:opacity-100 touch-rail:transition-none";

export const RAIL_LABEL =
  "block overflow-hidden pl-2.5 text-[0.9375rem] font-medium text-ellipsis whitespace-nowrap group-aria-[current=page]/nav:font-semibold";

export const TOUCH_LABEL =
  "touch-rail:overflow-visible touch-rail:pl-0 touch-rail:text-center touch-rail:text-[0.6875rem] touch-rail:leading-tight touch-rail:font-normal touch-rail:wrap-anywhere touch-rail:whitespace-normal touch-rail:group-aria-[current=page]/nav:font-semibold";

/** A tab of the phone's foot: the icon over its label. With the rule above, 3.2rem high: what is
 * glued above the tabs counts on it (the viewer's controls, a selection's bar). */
export const TAB =
  "group/tab relative flex min-h-[calc(3.2rem-1px)] flex-col items-center justify-center gap-0.5 text-[0.6875rem] text-chrome-muted";

/** The open tab: a bar on the rule above it, a shape and not only a colour. Any `aria-current`: the
 * "More" tab holds the current page without being it (`true`, not `page`). */
export const TAB_BAR =
  "aria-[current]:font-semibold aria-[current]:text-chrome-foreground aria-[current]:before:absolute aria-[current]:before:inset-x-3 aria-[current]:before:-top-px aria-[current]:before:h-[3px] aria-[current]:before:bg-highlight forced-colors:aria-[current]:before:bg-[CanvasText]";
