// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { SlidersHorizontal } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { FilterLinks } from "@/components/filter-links";
import { modeName } from "@/components/match/mode-name";
import { Skeleton } from "@/components/skeleton";
import { ContextBar } from "@/components/ui/context-bar";
import type { FilteredList } from "@/lib/api";
import { cn } from "@/lib/cn";
import { mapName } from "@/lib/format";
import { HIT } from "@/lib/hit";
import {
  isFiltered,
  type MatchFilters,
  mapChoices,
  matchListHref,
  modeChoices,
} from "@/lib/match-filters";

/** How many matches the list holds, its filters named: "12 FACEIT matches on Nuke", "No FACEIT
 * match on Nuke". */
async function countText(count: number, filters: MatchFilters): Promise<string> {
  const [t, m] = await Promise.all([getTranslations("matchFilters"), getTranslations("match")]);
  const mode = filters.mode ? modeName(m, filters.mode) : "";
  const map = filters.map ? mapName(filters.map) : "";
  if (mode && map) {
    return count > 0 ? t("countBoth", { count, mode, map }) : t("noneBoth", { mode, map });
  }
  if (mode) return count > 0 ? t("countMode", { count, mode }) : t("noneMode", { mode });
  if (map && count === 0) return t("noneMap", { map });
  return map ? t("countMap", { count, map }) : t("count", { count });
}

/**
 * The context bar of a list of matches: its mode and map filters as links (the page works without
 * script, its address can be shared). A filter with a single choice is not shown, and without any
 * filter to show there is no bar.
 */
export async function MatchFilterBar({
  base,
  filters,
  list,
}: {
  /** The list's address, without its query. */
  base: string;
  filters: MatchFilters;
  list: FilteredList;
}) {
  const [t, m] = await Promise.all([getTranslations("matchFilters"), getTranslations("match")]);
  const modes = modeChoices(list.modes, filters.mode);
  const maps = mapChoices(list.maps, filters.map);
  if (modes.length === 0 && maps.length === 0) return null;
  return (
    <ContextBar label={t("context")} wrap>
      {/* On a phone the choices alone, cut at the edge, do not read as filters. */}
      <p className="flex w-full items-center gap-2 text-sm font-semibold md:hidden">
        <SlidersHorizontal aria-hidden="true" className="size-4" />
        {t("filter")}
      </p>
      {modes.length > 0 && (
        <FilterLinks
          label={t("mode")}
          line
          choices={[
            {
              key: "all",
              label: t("allModes"),
              href: matchListHref(base, { ...filters, mode: null }),
              current: filters.mode === null,
            },
            ...modes.map((mode) => ({
              key: mode,
              label: modeName(m, mode),
              href: matchListHref(base, { ...filters, mode }),
              current: filters.mode === mode,
            })),
          ]}
        />
      )}
      {maps.length > 0 && (
        <FilterLinks
          label={t("map")}
          line
          choices={[
            {
              key: "all",
              label: t("allMaps"),
              href: matchListHref(base, { ...filters, map: null }),
              current: filters.map === null,
            },
            ...maps.map((map) => ({
              key: map,
              label: mapName(map),
              href: matchListHref(base, { ...filters, map }),
              current: filters.map === map,
            })),
          ]}
        />
      )}
    </ContextBar>
  );
}

/**
 * Beside the page's title: how many matches the list holds, its filters named, and the way out of
 * them. Without a match it stands for the list ("No FACEIT match on Nuke"); a list that is empty
 * without a filter says why itself. A status, as the page's title does not change with the filters.
 */
export async function MatchCount({
  base,
  filters,
  total,
}: {
  /** The list's address, without its query. */
  base: string;
  filters: MatchFilters;
  total: number;
}) {
  const t = await getTranslations("matchFilters");
  const filtered = isFiltered(filters);
  return (
    <div role="status" className="empty:hidden">
      {(total > 0 || filtered) && (
        <p
          className={cn(
            "flex flex-wrap gap-x-3 text-muted-foreground tabular-nums",
            total > 0 && "text-sm sm:text-[0.9375rem]",
          )}
        >
          <span>{await countText(total, filters)}</span>
          {filtered && (
            <Link href={base} className={cn("text-link underline underline-offset-3", HIT)}>
              {t("clear")}
            </Link>
          )}
        </p>
      )}
    </div>
  );
}

/** The bar while the list loads. */
export async function MatchFilterBarSkeleton() {
  const t = await getTranslations("matchFilters");
  return (
    <ContextBar label={t("context")} wrap>
      <p className="flex w-full items-center gap-2 text-sm font-semibold md:hidden">
        <SlidersHorizontal aria-hidden="true" className="size-4" />
        {t("filter")}
      </p>
      <Skeleton className="h-9 w-80 max-w-full md:h-7" />
      <Skeleton className="h-9 w-[36rem] max-w-full md:h-7" />
    </ContextBar>
  );
}
