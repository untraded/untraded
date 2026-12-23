// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The mode and map filters of a list of matches (`/matches`, `/teams/[slug]/matches`), read from
// and written to the page's address.

/** The modes the API filters by, in the order it offers them. */
export const MATCH_MODES = ["premier", "faceit", "esea", "scrim", "pro"] as const;
export type MatchMode = (typeof MATCH_MODES)[number];

export interface MatchFilters {
  mode: MatchMode | null;
  map: string | null;
}

/** The address's parameters, as Next.js gives them (a parameter written twice is a list). */
export type MatchListQuery = Partial<Record<"offset" | "mode" | "map", string | string[]>>;

const MAP = /^[a-z0-9_]{1,40}$/;

/** The filters of the address, as the API takes them: anything it would refuse is no filter. */
export function matchFilters(query: MatchListQuery): MatchFilters {
  return {
    mode: MATCH_MODES.find((mode) => mode === query.mode) ?? null,
    map: typeof query.map === "string" && MAP.test(query.map) ? query.map : null,
  };
}

export function isFiltered(filters: MatchFilters): boolean {
  return filters.mode !== null || filters.map !== null;
}

/** The filters as a query, in a fixed order, those not set left out: for the page's address and
 * for the API alike. */
export function filterParams(filters: MatchFilters): Record<string, string> {
  return {
    ...(filters.mode && { mode: filters.mode }),
    ...(filters.map && { map: filters.map }),
  };
}

/** The address of the first page of the list `base` with these filters. */
export function matchListHref(base: string, filters: MatchFilters): string {
  const query = new URLSearchParams(filterParams(filters)).toString();
  return query ? `${base}?${query}` : base;
}

/** The modes to choose from, in the site's order: those of the list, and the one chosen even
 * without a match. None when that leaves a single one: a player of one mode sees no mode filter. */
export function modeChoices(present: readonly MatchMode[], chosen: MatchMode | null): MatchMode[] {
  const found = MATCH_MODES.filter((mode) => mode === chosen || present.includes(mode));
  return found.length > 1 ? found : [];
}

/** The maps to choose from, by name: those of the mode chosen, and the one chosen even without a
 * match. A chosen map stays on show even alone (the mode chosen may hold no other), so that it can
 * always be dropped without the mode. */
export function mapChoices(present: readonly string[], chosen: string | null): string[] {
  const found = new Set(chosen ? [...present, chosen] : present);
  return chosen || found.size > 1 ? [...found].sort() : [];
}
