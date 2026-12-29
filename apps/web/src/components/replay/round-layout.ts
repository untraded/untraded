// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Where the parts of a round's page stand, for the page (`round-player.tsx`) and for its skeleton
// (`loading.tsx`), so that nothing moves when the one takes the place of the other.
//
// The first screen holds the words, the model and what plays it. On a wide page: the words, the
// model and what happened side by side, the controls and the curve under them, all in the height of
// the window. Narrower: the words over the model. On a phone, one column: the model takes what the
// words leave of the first screen, and the playback, the chance and the curve stay glued above the
// tabs.

/** The whole page, edge to edge of the content area as a context bar is. From 56rem, the column of what
 * happened holds on a line two names of about nine letters, between them a weapon that reads from
 * afar, and the points in a column of their own, its scroll bar included. */
export const ROUND = [
  "group/round mx-[calc(50%-50cqw)] -mt-3 flex flex-col px-4 md:-mt-4 md:px-6",
  "md:@2xl:grid md:@2xl:gap-x-6 md:@2xl:grid-cols-[minmax(0,1fr)_17rem]",
  "md:@4xl:grid-cols-[minmax(0,1fr)_21rem]",
  "md:@2xl:grid-rows-[auto_minmax(18rem,calc(100dvh-25rem))_auto_auto_auto]",
  "md:@2xl:[grid-template-areas:'words_words'_'stage_side'_'dock_dock'_'nav_nav'_'more_more']",
  "md:@6xl:gap-x-7 md:@6xl:grid-cols-[20.5rem_minmax(0,1fr)_22rem]",
  "md:@6xl:grid-rows-[minmax(20rem,calc(100dvh-14.25rem))_minmax(3rem,auto)_auto_auto]",
  "md:@6xl:[grid-template-areas:'words_stage_side'_'nav_stage_side'_'dock_dock_dock'_'more_more_more']",
].join(" ");

/** The words, the model and where the page leads. On a phone, they fill the screen down to the views: 18rem are the site's
 * header and tabs, the views and the bar (`PLAYBACK`), which is taller with a team's comments. */
export const FIRST = [
  "md:contents max-md:flex max-md:min-h-[calc(100dvh-18rem)] max-md:flex-col",
  "max-md:group-has-[[data-comment-marks]]/round:min-h-[calc(100dvh-19.5rem)]",
  "max-md:group-has-[[data-install-strip]]/shell:min-h-[calc(100dvh-21.5rem)]",
].join(" ");

/** The words scroll in their column rather than push the model down: it starts a little higher, not
 * to cut the ring of a link on their first line. */
export const WORDS =
  "[grid-area:words] flex flex-col max-md:pb-1 md:pb-3 md:@6xl:-mt-3 md:@6xl:min-h-0 md:@6xl:overflow-y-auto md:@6xl:pt-3";

export const STAGE =
  "[grid-area:stage] relative max-md:-mx-4 max-md:min-h-60 max-md:flex-1 md:h-[min(60dvh,30rem)] md:@2xl:h-auto md:@2xl:min-h-0";

/** What plays the round: the playback, the views, the figures, the curve. The figures' column holds
 * the longest of what it may say in either language ("100 %", "Chance : très bonne",
 * "Counter-terrorists"): the curve never moves while the round plays. */
export const DOCK =
  "[grid-area:dock] max-md:contents md:mt-3 md:grid md:grid-cols-[20rem_minmax(0,1fr)] md:items-center md:gap-x-5 md:gap-y-2";

/** The playback, the figures and the curve: together on a phone, above its tabs, the figures at the
 * left of the curve. */
export const PLAYBACK =
  "max-md:sticky max-md:grid max-md:grid-cols-[5rem_minmax(0,1fr)] max-md:gap-x-2 max-md:bottom-[calc(3.1875rem+env(safe-area-inset-bottom))] max-md:z-[5] max-md:order-last max-md:-mx-4 max-md:border-t max-md:border-border max-md:bg-background max-md:px-4 max-md:pt-1 max-md:pb-2 max-md:group-has-[[data-install-strip]]/shell:bottom-[calc(6.75rem+env(safe-area-inset-bottom))] md:contents";
export const TRANSPORT =
  "flex items-center gap-1 max-md:col-span-full md:col-span-full md:row-start-1 md:justify-self-start";
export const VIEWS =
  "flex flex-wrap items-center gap-x-4 max-md:mt-1 md:col-span-full md:row-start-2 md:justify-self-start md:@4xl:row-start-1 md:@4xl:justify-self-end";
export const NOW =
  "flex max-md:h-14 max-md:mt-2.5 max-md:flex-col max-md:justify-between md:min-h-12 md:items-center md:gap-3 md:col-start-1 md:row-start-3 md:@4xl:row-start-2";
/** On a phone, the marks that rise over the curve have their own room under the playback. */
export const SCRUB = "min-w-0 max-md:pt-2.5 md:col-start-2 md:row-start-3 md:@4xl:row-start-2";
/** The curve's own height. */
export const CURVE = "relative h-14 md:h-20";

/** Where the page leads. On a phone, it is in the first screen: over the model for a proof, with the
 * button of the moment, else under it. */
export const NAV =
  "[grid-area:nav] flex min-h-12 flex-wrap items-center gap-x-1.5 gap-y-1 max-md:min-h-11 md:gap-x-3";
/** On a phone, the way back to the report and the match: no room for it over the title. */
export const TRAIL = "mt-3 border-t border-border pt-2 md:hidden";
export const SIDE =
  "[grid-area:side] flex min-w-0 flex-col gap-6 max-md:mt-5 md:@max-2xl:mt-6 md:@2xl:min-h-0 md:@2xl:overflow-y-auto";
export const MORE = "[grid-area:more] @container mt-8 flex min-w-0 flex-col gap-8 max-md:pb-6";

/** A button of the dock: its choice is a rule under it, as in the bar of a page. Forced colours take
 * shadows away: the rule is then a border. */
export const PRESS =
  "inline-flex min-h-10 min-w-10 items-center justify-center px-2 text-sm font-medium whitespace-nowrap tabular-nums hover:bg-muted disabled:pointer-events-none disabled:opacity-50 aria-pressed:shadow-[inset_0_-3px_0_var(--primary)] forced-colors:aria-pressed:border-b-[3px] forced-colors:aria-pressed:border-[Highlight] pointer-coarse:min-h-11 lg:px-3";
