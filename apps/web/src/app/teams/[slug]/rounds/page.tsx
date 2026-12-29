// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { X } from "lucide-react";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getLocale, getMessages, getTimeZone, getTranslations } from "next-intl/server";
import { Climate } from "@/components/climate";
import { type PageLinkProps, Pager } from "@/components/pager";
import { AddressLink } from "@/components/teams/address-link";
import { BOARD, INSTEAD, SEARCH } from "@/components/teams/overlay-layout";
import {
  type FilterField,
  type FilterOption,
  RoundFilters,
} from "@/components/teams/round-filters";
import { RoundHeads, RoundRow } from "@/components/teams/round-list";
import { type OverlayLabels, RoundOverlay } from "@/components/teams/round-overlay";
import { RoundSelection } from "@/components/teams/round-selection";
import { AddressProvider } from "@/components/teams/use-address";
import { buttonVariants } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import type { Locale } from "@/i18n/locale";
import {
  type RoundFilters as Filters,
  findTagChoices,
  getMe,
  getPlaylists,
  getTeam,
  getTeamRounds,
  TEAM_ROUND_PAGE,
  type TeamRoundList,
} from "@/lib/api";
import { cn } from "@/lib/cn";
import { mapName, number } from "@/lib/format";
import { offsetParam } from "@/lib/paging";
import { RADAR_MAPS } from "@/lib/replay";
import { REVIEW_ERRORS, type ReviewError } from "@/lib/review";
import { openingAnchor, overlayPath } from "@/lib/team-overlay";
import {
  activeFilters,
  BUYS,
  NO_FILTERS,
  OUTCOMES,
  PLANTS,
  type RadarShow,
  type RoundsQuery,
  type RoundsView,
  roundFiltersOf,
  roundKey,
  roundsHref,
  SIDES,
  SITUATIONS,
  showOf,
  viewOf,
  viewParams,
  without,
  withoutParams,
} from "@/lib/team-rounds";
import { DEFAULT_DAYS, PERIODS, TYPES } from "@/lib/team-stats";
import { readsMatches, teamHref, validTeamParam } from "@/lib/teams";

/** The most the API skips. */
const MAX_OFFSET = 1_000_000;

type Params = { params: Promise<{ slug: string }>; searchParams: Promise<RoundsQuery> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params;
  if (!validTeamParam(slug)) return {};
  const [team, t] = await Promise.all([getTeam(slug), getTranslations("teamRounds")]);
  return team ? { title: `${t("title")} · ${team.name}` } : {};
}

/**
 * The team's rounds over its matches: the ones a coach looks for, by situation, to replay
 * and gather in a playlist. The filters are the page's address, so a search can be shared, and
 * every number of the Stats page that counts rounds opens on its own. The rounds are listed, or
 * those of one map laid over each other on its radar (`view=radar`, same filters, `show` what it
 * shows). A role that does not read the team's matches gets the 404 page; ticking rounds is for
 * those who manage the review.
 */
export default async function TeamRoundsPage({ params, searchParams }: Params) {
  const { slug } = await params;
  if (!validTeamParam(slug)) notFound();
  const query = await searchParams;
  const filters = roundFiltersOf(query);
  const view = viewOf(query);
  const radar = view === "radar";
  const show = showOf(query);
  const offset = radar ? 0 : Math.min(offsetParam(query.offset), MAX_OFFSET);
  const [me, team] = await Promise.all([getMe(), getTeam(slug)]);
  if (!me || !team) redirect("/");
  if (!readsMatches(team.my_role.permissions)) notFound();
  const [list, tags, t, overlay, stats, review, locale] = await Promise.all([
    // The radar asks for its rounds itself: only the totals are read here.
    getTeamRounds(team.slug, filters, offset, radar ? 1 : TEAM_ROUND_PAGE),
    findTagChoices(team.slug),
    getTranslations("teamRounds"),
    getTranslations("teamOverlay"),
    getTranslations("teamStats"),
    getTranslations("teamReview"),
    getLocale() as Promise<Locale>,
  ]);
  if (!list) redirect("/");
  const manager = me.demo !== true && list.permissions.manage;
  const manage = manager && !radar && list.items.length > 0;
  const playlists = manage ? ((await getPlaylists(team.slug)) ?? []) : [];

  const buys = BUYS.map((b) => ({ value: b, label: stats(`buys.${b}`) }));
  const outcome = (of: "results" | "openings") =>
    OUTCOMES.map((o) => ({ value: o, label: t(`${of}.${o}`) }));
  const versus = (situations: string[]) => situations.map((s) => ({ value: s, label: s }));
  const known = [...SITUATIONS.more, ...SITUATIONS.even, ...SITUATIONS.fewer];
  const any = { value: "", label: t("any") };
  /** A value of the address stays a choice even when the page does not offer it. */
  const kept = (options: FilterOption[], value: string | null, label = value ?? "") =>
    value && !options.some((o) => o.value === value) ? [...options, { value, label }] : options;
  const field = (
    name: string,
    label: string,
    value: string | null,
    options: FilterOption[],
  ): FilterField => ({
    name,
    label,
    value: value ?? "",
    fallback: "",
    options: [any, ...options],
  });
  const maps = kept(
    list.maps.map((map) => ({ value: map, label: mapName(map) })),
    filters.map,
    mapName(filters.map),
  );
  const fields: Record<keyof Filters, FilterField> = {
    days: {
      name: "days",
      label: stats("period"),
      value: String(filters.days),
      fallback: String(DEFAULT_DAYS),
      options: PERIODS.map((days) => ({ value: String(days), label: stats("days", { days }) })),
    },
    type: {
      name: "type",
      label: stats("type"),
      value: filters.type,
      fallback: "all",
      options: TYPES.map((type) => ({ value: type, label: stats(`types.${type}`) })),
    },
    map: field("map", stats("map"), filters.map, maps),
    side: field(
      "side",
      t("side"),
      filters.side,
      SIDES.map((side) => ({ value: side, label: side })),
    ),
    result: field("result", t("result"), filters.result, outcome("results")),
    buy: field("buy", t("buy"), filters.buy, buys),
    enemyBuy: field("enemy_buy", t("enemyBuy"), filters.enemyBuy, buys),
    opening: field("opening", t("opening"), filters.opening, outcome("openings")),
    plant: field(
      "plant",
      t("plant"),
      filters.plant,
      PLANTS.map((p) => ({ value: p, label: p === "any" ? t("anyPlant") : stats(`site.${p}`) })),
    ),
    situation: {
      ...field(
        "situation",
        t("situation"),
        filters.situation,
        known.includes(filters.situation ?? "") ? [] : kept([], filters.situation),
      ),
      groups: (["more", "even", "fewer"] as const).map((group) => ({
        label: t(`situations.${group}`),
        options: versus(SITUATIONS[group]),
      })),
    },
    tag: field(
      "tag",
      t("tag"),
      filters.tag,
      // The API does not mind the case: neither does the choice shown.
      kept(tags, tags.find((x) => sameTag(x.value, filters.tag))?.value ?? filters.tag),
    ),
  };
  const tag = tags.find((x) => sameTag(x.value, filters.tag));
  if (tag) fields.tag.value = tag.value;

  const active = activeFilters(filters);
  const base = roundsHref(team.slug, filters);
  const from = list.offset + 1;
  const to = list.offset + list.items.length;
  const rows = (
    <div className="@container">
      <RoundHeads select={manage} />
      <ul>
        {list.items.map((round) => (
          <RoundRow key={roundKey(round)} slug={team.slug} round={round} select={manage} />
        ))}
      </ul>
    </div>
  );
  const search = (
    <>
      <div className="relative">
        <RoundFilters
          action={teamHref(team.slug, "rounds")}
          keep={viewParams(view, show)}
          fields={[
            fields.days,
            fields.type,
            fields.map,
            fields.side,
            fields.result,
            fields.buy,
            fields.enemyBuy,
            fields.opening,
            fields.plant,
            fields.situation,
            fields.tag,
          ]}
          active={active.length}
          beside={radar}
          labels={{
            form: t("filters"),
            toggle: t("filters"),
            apply: t("apply"),
          }}
        />
        {radar && (
          // Beside the filters' button, over what is under it: it takes no height from the radar.
          <details className="absolute top-0 right-0 text-sm @6xl:hidden [@media(scripting:none)]:static">
            <summary className="flex h-8 cursor-pointer items-center justify-end text-link underline underline-offset-3 pointer-coarse:h-11">
              {overlay("how")}
            </summary>
            <p className="absolute top-full right-0 z-10 mt-1 w-72 max-w-[calc(100cqw-2rem)] border border-border bg-popover p-3 shadow-md [@media(scripting:none)]:static">
              {overlay("lead")}
            </p>
          </details>
        )}
      </div>
      {active.length > 0 && (
        <ul aria-label={t("activeFilters")} className="flex flex-wrap items-center gap-1.5">
          {active.map((key) => {
            const { label, value, options, groups } = fields[key];
            const every = [...options, ...(groups ?? []).flatMap((g) => g.options)];
            const chosen = every.find((o) => o.value === value)?.label ?? value;
            return (
              <li key={key}>
                <AddressLink
                  href={roundsHref(team.slug, without(filters, key), view, show)}
                  params={withoutParams(key)}
                  aria-label={t("removeFilter", { label, value: chosen })}
                  className="inline-flex h-7 items-center gap-1.5 rounded-sm border border-highlight bg-highlight-soft px-2.5 text-[0.8125rem] hover:border-foreground"
                >
                  <span className="text-muted-foreground">{label}</span>
                  <span className="font-semibold">{chosen}</span>
                  <X aria-hidden="true" className="size-3.5" />
                </AddressLink>
              </li>
            );
          })}
          {active.length > 1 && (
            <li>
              <AddressLink
                href={roundsHref(team.slug, { days: filters.days }, view, show)}
                params={NO_FILTERS}
                className="px-1 text-[0.8125rem] text-link underline underline-offset-3"
              >
                {t("clearFilters")}
              </AddressLink>
            </li>
          )}
        </ul>
      )}
      <div role="status" className="text-sm tabular-nums">
        {list.total > 0 && (
          <p>
            <strong className="font-semibold">{t("total", { rounds: list.total })}</strong>{" "}
            {t("summary", {
              matches: list.matches,
              won: list.won,
              rate: number((list.won / list.total) * 100, locale),
            })}
          </p>
        )}
        {list.pending > 0 && (
          <p className="text-xs text-muted-foreground">
            {stats("pending", { count: list.pending })}
          </p>
        )}
      </div>
    </>
  );
  const views = (
    <nav aria-label={overlay("view")} className="flex shrink-0">
      {(["list", "radar"] as const).map((v) => (
        <AddressLink
          key={v}
          href={roundsHref(team.slug, filters, v, show)}
          // The list has nothing of what the radar shows.
          params={
            v === "list" ? { view: null, show: null, offset: null } : { view: v, offset: null }
          }
          aria-current={v === view ? "page" : undefined}
          className="inline-flex h-10 items-center px-3 text-sm font-medium hover:bg-muted focus-visible:outline-offset-[-2px] aria-[current=page]:font-semibold aria-[current=page]:shadow-[inset_0_-3px_0_var(--primary)] pointer-coarse:h-11"
        >
          {overlay(v)}
        </AddressLink>
      ))}
    </nav>
  );
  const none =
    list.items.length === 0
      ? list.total > 0
        ? t("beyond")
        : active.length > 0
          ? t("emptyFilters")
          : stats("empty")
      : null;

  // One tree for both views: from one to the other, the focus stays on its link and the filters stay
  // open.
  return (
    <AddressProvider>
      <Climate map={mapOf(filters, list)} />
      <section aria-label={t("title")} className={radar ? BOARD : "flex flex-col gap-4"}>
        <div className={radar ? SEARCH : "flex flex-col gap-4"}>
          <div
            className={cn(
              "flex flex-wrap items-center justify-between gap-x-4",
              !radar && "mb-1 gap-y-2",
            )}
          >
            <h1
              className={cn(
                "font-semibold",
                radar ? "text-xl leading-tight" : "text-2xl break-words md:text-[1.75rem]",
              )}
            >
              {t("title")}
            </h1>
            {views}
          </div>
          <p
            className={cn(
              "text-sm text-muted-foreground",
              radar ? "@max-6xl:hidden" : "max-w-prose",
            )}
          >
            {radar ? overlay("lead") : manager ? t("leadManage") : t("lead")}
          </p>
          {search}
        </div>
        {none ? (
          <p className={cn(radar && INSTEAD, "max-w-prose py-3 text-sm text-muted-foreground")}>
            {none}
          </p>
        ) : radar ? (
          <RadarView slug={team.slug} filters={filters} show={show} list={list} />
        ) : (
          <Panel
            title={t("title")}
            aside={
              <span className="tabular-nums">
                {list.total > list.items.length
                  ? t("range", { from, to, total: list.total })
                  : t("order")}
              </span>
            }
            flush
          >
            {manage ? (
              <RoundSelection
                // Another page or other filters: the ticks start again.
                key={`${base} ${offset}`}
                slug={team.slug}
                playlists={playlists.map(({ id, name }) => ({ id, name }))}
                labels={{
                  form: t("selection"),
                  selected: Array.from({ length: list.items.length + 1 }, (_, count) =>
                    count === 0 ? t("noneSelected") : t("selected", { count }),
                  ),
                  added: Array.from({ length: list.items.length + 1 }, (_, count) =>
                    t("added", { count }),
                  ),
                  selectPage: t("selectPage"),
                  clear: t("clearSelection"),
                  playlist: t("playlist"),
                  newPlaylist: t("newPlaylist"),
                  name: t("playlistName"),
                  namePlaceholder: review("namePlaceholder"),
                  add: review("addToPlaylist"),
                  open: t("openPlaylist"),
                  errors: {
                    ...(Object.fromEntries(
                      REVIEW_ERRORS.map((e) => [e, review(`errors.${e}`)]),
                    ) as Record<ReviewError, string>),
                    // Several at once: it may have room left, only not for all of them.
                    playlist_full: t("playlistFull"),
                  },
                }}
              >
                {rows}
              </RoundSelection>
            ) : (
              rows
            )}
          </Panel>
        )}
        {!radar && (
          <Pager
            page={{
              items: list.items,
              more: to < list.total,
              range: list.items.length > 0 ? { from, to } : null,
              beyond: offset > 0 && list.items.length === 0,
            }}
            base={base}
            offset={offset}
            size={TEAM_ROUND_PAGE}
            label={t("pages")}
            newer={t("previousPage")}
            older={t("nextPage")}
            range={list.items.length > 0 ? t("range", { from, to, total: list.total }) : null}
            link={RoundsPageLink}
          />
        )}
      </section>
    </AddressProvider>
  );
}

/** The map the page is about: the one of the filters, else the team's only one. */
function mapOf(filters: Filters, list: TeamRoundList): string | null {
  return filters.map ?? (list.maps.length === 1 ? (list.maps[0] ?? null) : null);
}

/** Another page of the list, with the filters just asked for. */
function RoundsPageLink({ offset, ...link }: PageLinkProps) {
  return <AddressLink {...link} scroll params={{ offset: offset > 0 ? String(offset) : null }} />;
}

/** The most rounds the API lays over each other. */
const MAX_OVERLAY = 100;

/** The rounds on their map's radar. The positions only make sense on one map: without one in the
 * filters, the team's only map, else a map to choose. */
async function RadarView({
  slug,
  filters,
  show,
  list,
}: {
  slug: string;
  filters: Filters;
  show: RadarShow;
  list: TeamRoundList;
}) {
  const [t, rounds, s, messages, locale, timeZone] = await Promise.all([
    getTranslations("teamOverlay"),
    getTranslations("teamRounds"),
    getTranslations("sessions"),
    getMessages(),
    getLocale() as Promise<Locale>,
    getTimeZone(),
  ]);
  const view: RoundsView = "radar";
  const map = mapOf(filters, list);
  const drawn = list.maps.filter((m) => RADAR_MAPS.has(m));
  if (map === null && drawn.length > 0) {
    return (
      <Panel title={t("chooseMap")} className={INSTEAD}>
        <ul aria-label={t("maps")} className="flex flex-wrap gap-2">
          {drawn.map((m) => (
            <li key={m}>
              <AddressLink
                href={roundsHref(slug, { ...filters, map: m }, view, show)}
                params={{ map: m }}
                className={cn(buttonVariants({ variant: "outline" }))}
              >
                {mapName(m)}
              </AddressLink>
            </li>
          ))}
        </ul>
      </Panel>
    );
  }
  if (map === null || !RADAR_MAPS.has(map)) {
    return (
      <p className={cn(INSTEAD, "max-w-prose py-3 text-sm text-muted-foreground")}>
        {t("noRadar")}
      </p>
    );
  }
  const side = (value: "CT" | "T") => roundsHref(slug, { ...filters, side: value }, view, show);
  return (
    <RoundOverlay
      slug={slug}
      map={map}
      path={overlayPath(slug, map, filters)}
      expected={Math.min(list.total, MAX_OVERLAY)}
      opens={openingAnchor(filters)}
      show={show}
      sides={filters.side === null ? { CT: side("CT"), T: side("T") } : null}
      labels={messages.teamOverlay as OverlayLabels}
      words={{
        won: { letter: s("resultShort.win"), name: rounds("results.won") },
        lost: { letter: s("resultShort.loss"), name: rounds("results.lost") },
        round: rounds("round"),
        scoreAtStart: rounds("scoreAtStart"),
      }}
      locale={locale}
      timeZone={timeZone}
    />
  );
}

function sameTag(a: string, b: string | null): boolean {
  return b !== null && a.toLowerCase() === b.toLowerCase();
}
