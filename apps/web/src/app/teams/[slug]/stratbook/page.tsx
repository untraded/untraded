// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { CircleCheck, OctagonX } from "lucide-react";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { FilterLinks } from "@/components/filter-links";
import { LineupsBlock } from "@/components/stratbook/lineups-block";
import { PlanBlock } from "@/components/stratbook/plan-block";
import { ContextBar } from "@/components/ui/context-bar";
import { RefreshWhile } from "@/components/upload/refresh-while";
import {
  findTeamClips,
  getExecs,
  getLineups,
  getMe,
  getStratbook,
  getStrats,
  getTeam,
} from "@/lib/api";
import { cn } from "@/lib/cn";
import { mapName } from "@/lib/format";
import {
  chosenMap,
  knownLineups,
  mapParam,
  offeredMaps,
  type StratbookQuery,
  shownDone,
  shownError,
  stratbookHref,
  viewOf,
} from "@/lib/stratbook";
import { knownExecs, knownStrats, shownPlanNotice } from "@/lib/stratbook-plans";
import { readsMatches, validTeamParam } from "@/lib/teams";

type Params = { params: Promise<{ slug: string }>; searchParams: Promise<StratbookQuery> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params;
  if (!validTeamParam(slug)) return {};
  const [team, t] = await Promise.all([getTeam(slug), getTranslations("stratbook")]);
  return team && readsMatches(team.my_role.permissions)
    ? { title: `${t("title")} · ${team.name}` }
    : {};
}

/**
 * A team's stratbook, map by map, for a member who reads its matches (the 404 page for a role
 * that does not, as the API refuses it). The context bar holds the title and the map, which is
 * kept in the address; under it the page is a column of blocks, one per kind of element, each
 * with its own filters and its open element in the address: the lineups, the strats, then the
 * execs, which the bar's counts lead to. Writing shows with `can_edit` only; the API refuses the
 * rest anyway.
 */
export default async function TeamStratbook({ params, searchParams }: Params) {
  const { slug } = await params;
  if (!validTeamParam(slug)) notFound();
  const [me, team, query] = await Promise.all([getMe(), getTeam(slug), searchParams]);
  if (!me || !team) redirect("/");
  if (!readsMatches(team.my_role.permissions)) notFound();
  const [stratbook, t] = await Promise.all([getStratbook(team.slug), getTranslations("stratbook")]);
  if (!stratbook) redirect("/");
  const canEdit = stratbook.can_edit && me.demo !== true;
  const asked = mapParam(Array.isArray(query.map) ? query.map[0] : query.map);
  const maps = offeredMaps(stratbook.maps, canEdit, asked);
  const map = chosenMap(maps, asked);
  // What a write did: a strat's or an exec's is said in its block, a lineup's at the top.
  const planNotice = shownPlanNotice(query.done, query.error);
  const done = planNotice ? null : shownDone(query.done);
  const error = planNotice ? null : shownError(query.error);
  const title = <h1 className="text-lg leading-tight font-semibold xl:shrink-0">{t("title")}</h1>;
  if (!map) {
    // Nothing written yet, and a role that only reads: no map to choose.
    return (
      <>
        <ContextBar label={t("context")}>{title}</ContextBar>
        <p className="max-w-prose rounded-lg border border-dashed border-border px-3.5 py-3 text-sm text-muted-foreground">
          {t("emptyBook")}
        </p>
      </>
    );
  }
  const view = viewOf(query, map);
  const [served, servedStrats, servedExecs, clips] = await Promise.all([
    getLineups(team.slug, map),
    getStrats(team.slug, map),
    getExecs(team.slug, map),
    // Who sends clips reads what the team's clips allow; without them, sending is closed.
    canEdit ? findTeamClips(team.slug) : null,
  ]);
  if (!served || !servedStrats || !servedExecs) redirect("/");
  const lineups = knownLineups(served);
  const strats = knownStrats(servedStrats);
  const execs = knownExecs(servedExecs);
  const sections = [
    { id: "lineups", label: t("sections.lineups", { count: lineups.length }) },
    { id: "strats", label: t("sections.strats", { count: strats.length }) },
    { id: "execs", label: t("sections.execs", { count: execs.length }) },
  ];
  const blocks = { slug: team.slug, view, lineups, roster: stratbook.roster, canEdit, clips };
  return (
    <>
      <ContextBar label={t("context")} wrap>
        {title}
        <nav aria-label={t("maps")} className="min-w-0">
          <FilterLinks
            label={t("maps")}
            choices={maps.map((m) => ({
              key: m.map,
              label: mapName(m.map),
              href: stratbookHref(team.slug, { map: m.map }),
              current: m.map === map,
              // An empty map, offered to who may write its first element, shows no count.
              count:
                m.lineups + m.strats + m.execs > 0
                  ? {
                      value: m.lineups + m.strats + m.execs,
                      label: t("mapCount", { count: m.lineups + m.strats + m.execs }),
                    }
                  : undefined,
            }))}
          />
        </nav>
        <nav aria-label={t("sections.label", { map: mapName(map) })} className="lg:ml-auto">
          <ul className="flex flex-wrap gap-x-3 gap-y-1 text-[0.8125rem] tabular-nums">
            {sections.map((section) => (
              <li key={section.id}>
                <a href={`#${section.id}`} className="text-link underline underline-offset-3">
                  {section.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </ContextBar>
      <div className="flex flex-col gap-4">
        {(done || error) && (
          <p
            id="notice"
            role={error ? "alert" : "status"}
            className={cn(
              "flex scroll-mt-4 items-start gap-2 rounded-lg border px-3.5 py-2.5 text-sm",
              error ? "border-destructive/40 text-destructive" : "border-border bg-card",
            )}
          >
            {error ? (
              <OctagonX aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            ) : (
              <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-win" />
            )}
            {error ? t(`errors.${error}`) : t(`done.${done ?? "saved"}`)}
          </p>
        )}
        <LineupsBlock
          slug={team.slug}
          view={view}
          lineups={lineups}
          canEdit={canEdit}
          clips={clips}
        />
        <PlanBlock
          {...blocks}
          type="strat"
          plans={strats}
          notice={planNotice?.type === "strat" ? planNotice : null}
        />
        <PlanBlock
          {...blocks}
          type="exec"
          plans={execs}
          notice={planNotice?.type === "exec" ? planNotice : null}
        />
      </div>
      {/* A clip being checked becomes playable, or is rejected, within seconds. */}
      <RefreshWhile
        active={[...lineups, ...strats, ...execs].some((e) => e.clip?.status === "pending")}
        seconds={5}
      />
    </>
  );
}
