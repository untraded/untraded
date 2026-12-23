// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The filters of a team's Stats page (`/teams/[slug]/stats`), read from and written to its address.

import type { TeamMatchType } from "./api";
import { teamHref } from "./teams";

export type StatsQuery = { map?: string; days?: string; type?: string };

/** Up to a year, the most the API reads. */
export const PERIODS = [7, 30, 90, 180, 365] as const;
export const TYPES: readonly TeamMatchType[] = ["all", "scrim", "official"];
export const DEFAULT_DAYS = 30;
/** The map names an address can carry. */
export const MAP = /^[a-z0-9_]{1,40}$/;

/** The filters of the address, as the API takes them: anything else falls back to the default. */
export function filtersOf(query: StatsQuery): {
  map: string | null;
  days: number;
  type: TeamMatchType;
} {
  const map = typeof query.map === "string" && MAP.test(query.map) ? query.map : null;
  return {
    map,
    days: PERIODS.find((days) => String(days) === query.days) ?? DEFAULT_DAYS,
    type: TYPES.find((type) => type === query.type) ?? "all",
  };
}

/** The address of the page with some filters changed, the defaults left out. */
export function statsHref(
  slug: string,
  filters: { map: string | null; days: number; type: TeamMatchType },
): string {
  const query = new URLSearchParams();
  if (filters.map) query.set("map", filters.map);
  if (filters.days !== DEFAULT_DAYS) query.set("days", String(filters.days));
  if (filters.type !== "all") query.set("type", filters.type);
  const rest = query.toString();
  return `${teamHref(slug, "stats")}${rest ? `?${rest}` : ""}`;
}
