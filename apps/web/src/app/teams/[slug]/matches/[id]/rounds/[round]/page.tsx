// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { type RoundQuery, RoundView, roundNumber } from "@/components/replay/round-view";
import { getMe, getTeam, getTeamMatch } from "@/lib/api";
import { roundHref } from "@/lib/match";
import { asMatchDetail, MATCH_ID } from "@/lib/team-matches";
import { readsMatches, teamHref, teamMatchHref, validTeamParam } from "@/lib/teams";

type Params = {
  params: Promise<{ slug: string; id: string; round: string }>;
  searchParams: Promise<RoundQuery>;
};

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug, id, round } = await params;
  const number = roundNumber(round);
  if (!validTeamParam(slug) || !MATCH_ID.test(id) || number === null) return {};
  const team = await getTeam(slug);
  if (!team || !readsMatches(team.my_role.permissions)) return {};
  const t = await getTranslations("viewer");
  return { title: `${t("title", { round: number })} · ${team.name}` };
}

/**
 * One round of a team's match in the 2D viewer (`RoundView`), in the team's space: the rail stays
 * on the team, the breadcrumb leads back to the team's matches and match, the previous and next
 * rounds stay here, and the result reads from our side. The same rights as the team's match page:
 * a role that does not read the team's matches gets the 404 page.
 */
export default async function TeamRoundPage({ params, searchParams }: Params) {
  const { slug, id, round } = await params;
  const number = roundNumber(round);
  if (!validTeamParam(slug) || !MATCH_ID.test(id) || number === null) notFound();
  const [me, team] = await Promise.all([getMe(), getTeam(slug)]);
  if (!me || !team) redirect("/");
  if (!readsMatches(team.my_role.permissions)) notFound();
  const found = await getTeamMatch(team.slug, id);
  if (!found) redirect("/");
  return (
    <RoundView
      match={asMatchDetail(found)}
      me={me}
      number={number}
      query={await searchParams}
      list={{
        href: teamHref(team.slug, "matches"),
        label: (await getTranslations("teamMatches"))("back"),
      }}
      matchHref={teamMatchHref(team.slug, found.id)}
      roundHref={(n) => roundHref(found.id, n, { team: team.slug })}
      self={false}
    />
  );
}
