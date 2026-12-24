// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// A team's Rounds page (`/teams/[slug]/rounds`): its filters, read from and written to its
// address, and the lists the numbers of the Stats page open on. The API tests hold each of these
// lists to its number (`test_team_rounds.py`).

import type { BuyRow, BuyType, RoundFilters, TeamStats } from "./api";
import { DEFAULT_DAYS, filtersOf, MAP, type StatsQuery } from "./team-stats";
import { teamHref } from "./teams";

export const SIDES = ["CT", "T"] as const;
export const BUYS: readonly BuyType[] = ["pistol", "eco", "semi", "force", "full"];
export const PLANTS = ["any", "A", "B", "unknown", "none"] as const;
export const OUTCOMES = ["won", "lost"] as const;

/** The filters beyond the Stats page's own, by their name in the address. */
const EXTRA = {
  side: "side",
  buy: "buy",
  enemy_buy: "enemyBuy",
  plant: "plant",
  situation: "situation",
  opening: "opening",
  result: "result",
  tag: "tag",
} as const satisfies Record<string, keyof RoundFilters>;

/** How the page shows the rounds: one by one, or laid over each other on the radar. */
export type RoundsView = "list" | "radar";

/** What the radar shows, one at a time: where everyone is, the grenades of one kind, or the kills
 * and the deaths. */
export const RADAR_SHOWS = ["positions", "smoke", "flash", "he", "fire", "kills"] as const;
export type RadarShow = (typeof RADAR_SHOWS)[number];

export type RoundsQuery = StatsQuery & {
  [name in keyof typeof EXTRA]?: string;
} & { offset?: string; view?: string; show?: string };

/** The view of the address: the list, unless it asks for the radar. */
export function viewOf(query: RoundsQuery): RoundsView {
  return query.view === "radar" ? "radar" : "list";
}

/** What the address asks the radar to show: the positions, unless it says otherwise. */
export function showOf(query: RoundsQuery): RadarShow {
  return one(RADAR_SHOWS, query.show) ?? "positions";
}

function one<T extends string>(choices: readonly T[], value: unknown): T | null {
  return choices.find((c) => c === value) ?? null;
}

function text(value: unknown, pattern: RegExp): string | null {
  return typeof value === "string" && pattern.test(value) ? value : null;
}

/** The filters of the address, as the API takes them: anything else is left out. */
export function roundFiltersOf(query: RoundsQuery): RoundFilters {
  return {
    ...filtersOf(query),
    side: one(SIDES, query.side),
    buy: one(BUYS, query.buy),
    enemyBuy: one(BUYS, query.enemy_buy),
    plant: one(PLANTS, query.plant),
    situation: text(query.situation, /^\d{1,2}v\d{1,2}$/),
    opening: one(OUTCOMES, query.opening),
    result: one(OUTCOMES, query.result),
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the API refuses them
    tag: text(query.tag, /^[^\x00-\x1f\x7f]{1,32}$/),
  };
}

/** The filters as the API takes them, the same for the list and the overlay. */
export function apiFilters(filters: RoundFilters): URLSearchParams {
  const query = new URLSearchParams({ days: String(filters.days), type: filters.type });
  if (filters.map) query.set("map", filters.map);
  for (const [name, key] of Object.entries(EXTRA)) {
    const value = filters[key];
    if (value) query.set(name, String(value));
  }
  return query;
}

/** What the address says beside the filters: the view, and what its radar shows. The defaults are
 * left out. */
export function viewParams(view: RoundsView, show: RadarShow): Record<string, string> {
  if (view === "list") return {};
  return show === "positions" ? { view } : { view, show };
}

/** The address of the page with these filters, the defaults left out. */
export function roundsHref(
  slug: string,
  filters: Partial<RoundFilters>,
  view: RoundsView = "list",
  show: RadarShow = "positions",
): string {
  const query = new URLSearchParams();
  if (filters.map) query.set("map", filters.map);
  if (filters.days && filters.days !== DEFAULT_DAYS) query.set("days", String(filters.days));
  if (filters.type && filters.type !== "all") query.set("type", filters.type);
  for (const [name, key] of Object.entries(EXTRA)) {
    const value = filters[key];
    if (value) query.set(name, String(value));
  }
  for (const [name, value] of Object.entries(viewParams(view, show))) query.set(name, value);
  const rest = query.toString();
  return `${teamHref(slug, "rounds")}${rest ? `?${rest}` : ""}`;
}

/** Parts of the address to change, by their name in it: a value, or null to take one off. */
export type Params = Record<string, string | null>;

/** What takes one filter off. The list starts again from its first page. */
export function withoutParams(key: keyof RoundFilters): Params {
  const name = Object.entries(EXTRA).find(([, filter]) => filter === key)?.[0] ?? key;
  return { [name]: null, offset: null };
}

/** What takes every filter off, the ones just asked for too. The period stays, and the view. */
export const NO_FILTERS: Params = Object.fromEntries(
  ["map", "type", ...Object.keys(EXTRA), "offset"].map((name) => [name, null]),
);

/** An address asked for, whose page is not there yet. */
export interface Asked {
  /** The address shown when it was asked for. */
  from: string;
  href: string;
  /** It leaves the page shown in the history. */
  push: boolean;
}

/** The address to ask for: these parts changed in the one still `pending`, else in the one `shown`.
 * A page that never came had no place in the history: what replaces it takes the one it asked for.
 * What was asked for from another address, left since with the browser's own buttons, is given up. */
export function askNext(
  pending: Asked | null,
  shown: string,
  params: Params,
  push: boolean,
): Asked {
  const last = pending?.from === shown ? pending : null;
  const [path = "", query = ""] = (last?.href ?? shown).split("?");
  return {
    from: shown,
    href: `${path}${withParams(query, params)}`,
    push: push || (last?.push ?? false),
  };
}

/** A query with some of its values changed, or taken off (null): `?a=1&b=2`, or nothing at all. */
export function withParams(query: string, params: Params): string {
  const next = new URLSearchParams(query);
  for (const [name, value] of Object.entries(params)) {
    if (value === null) next.delete(name);
    else next.set(name, value);
  }
  const rest = next.toString();
  return rest ? `?${rest}` : "";
}

/** The filters set, but for the period (always one): what the page offers to take off. */
export function activeFilters(filters: RoundFilters): (keyof RoundFilters)[] {
  const active = (["map", ...Object.values(EXTRA)] as const).filter((key) => filters[key] !== null);
  return filters.type === "all" ? active : ["type", ...active];
}

/** The filters without one of them. */
export function without(filters: RoundFilters, key: keyof RoundFilters): RoundFilters {
  return { ...filters, [key]: key === "type" ? "all" : key === "days" ? DEFAULT_DAYS : null };
}

/** The situations at a plant to choose from, ours first, by who has the players. */
export const SITUATIONS = (() => {
  const every = [5, 4, 3, 2, 1].flatMap((us) => [5, 4, 3, 2, 1].map((them) => ({ us, them })));
  const named = (keep: (us: number, them: number) => boolean) =>
    every.filter((s) => keep(s.us, s.them)).map((s) => `${s.us}v${s.them}`);
  return {
    more: named((us, them) => us > them),
    even: named((us, them) => us === them),
    fewer: named((us, them) => us < them),
  };
})();

/** The buys worth a row and a column in the table of our buys against theirs: a pistol round is
 * one for both sides, so it has a line of its own above and only comes here if it ever met
 * another buy. */
export function crossedBuys(economy: readonly BuyRow[]): BuyType[] {
  const met = new Set<BuyType>();
  for (const row of economy) {
    for (const against of row.against ?? []) {
      if (against.rounds === 0 || (row.buy === "pistol" && against.buy === "pistol")) continue;
      met.add(row.buy);
      met.add(against.buy);
    }
  }
  return BUYS.filter((buy) => met.has(buy));
}

/** The address of the rounds a number of the Stats page counts: its own selection (map, period,
 * type), then what the number is about. `null` for a map whose name an address cannot carry: the
 * list would be of every map. */
export function countedIn(slug: string, stats: Pick<TeamStats, "map" | "days" | "type">) {
  const { map, days, type } = stats;
  return (about: Partial<RoundFilters>): string | null => {
    const filters = { map, days, type, ...about };
    return filters.map && !MAP.test(filters.map) ? null : roundsHref(slug, filters);
  };
}

/** A round as the selection form sends it, and back. */
export function roundKey(round: { match_id: string; round: number }): string {
  return `${round.match_id}:${round.round}`;
}

export function roundOfKey(key: string): { match_id: string; round: number } | null {
  const [, id, number] =
    /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):([1-9]\d?)$/i.exec(key) ?? [];
  return id && number ? { match_id: id.toLowerCase(), round: Number(number) } : null;
}
