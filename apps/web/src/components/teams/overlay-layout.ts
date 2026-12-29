// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Where the parts of the radar view of a team's rounds stand. It is a working screen: on a wide
// page, the search, the radar and the rounds are side by side, the radar as large as the window
// leaves it with its controls in one band under it. Narrower, the search folds over the radar and
// the rounds stay beside it; on a phone, one column.

/** The whole view, edge to edge of the content area. */
export const BOARD = [
  "mx-[calc(50%-50cqw)] -mt-3 flex flex-col px-4 md:-mt-4 md:px-6",
  "md:@3xl:grid md:@3xl:gap-x-6 md:@3xl:grid-cols-[minmax(0,1fr)_17rem]",
  "md:@3xl:[grid-template-areas:'search_search'_'map_list'_'band_list']",
  "md:@6xl:gap-x-7 md:@6xl:grid-cols-[18rem_minmax(0,1fr)_18rem]",
  "md:@6xl:grid-rows-[minmax(20rem,calc(100dvh-13.5rem))_auto]",
  "md:@6xl:[grid-template-areas:'search_map_list'_'search_band_list']",
].join(" ");

export const SEARCH =
  "[grid-area:search] flex min-w-0 flex-col gap-3 pb-3 md:@6xl:gap-4 md:@6xl:pb-0";

/** The radar's place, and the picture in it (`RADAR`), where the map is fit (`radar-fit.ts`): all
 * of the place on a wide page; else as wide as the page and as tall as the map asks for, which
 * `--radar` says (its width for its height), up to what leaves the controls in sight. */
export const MAP = "[grid-area:map] relative min-w-0 max-md:-mx-4";
export const RADAR =
  "relative aspect-(--radar) max-h-[100vw] w-full md:max-h-[max(20rem,calc(100dvh-17.5rem))] md:@6xl:absolute md:@6xl:inset-0 md:@6xl:aspect-auto md:@6xl:h-full md:@6xl:max-h-none";

export const BAND = "[grid-area:band] flex min-w-0 flex-col pt-2";

/** Beside the radar, as tall as it and its band, whatever it holds: the rounds scroll in it. The
 * room around its content is a focus outline's, which `overflow-hidden` would cut. Under the radar,
 * the rounds (`ROUNDS`) scroll in a place of their own too: a round chosen far down still shows, on
 * the radar and by its name. */
export const LIST = "[grid-area:list] relative min-w-0 max-md:mt-6 md:@max-3xl:mt-6";
export const LIST_BODY =
  "flex flex-col gap-6 md:@3xl:absolute md:@3xl:-inset-1.5 md:@3xl:overflow-hidden md:@3xl:p-1.5";
export const ROUNDS = "relative max-h-96 overflow-y-auto md:@3xl:max-h-none md:@3xl:min-h-0";

/** What is said in the place of the radar and its rounds. */
export const INSTEAD = "[grid-area:map] min-w-0 md:@3xl:[grid-area:map/map/band/list]";
