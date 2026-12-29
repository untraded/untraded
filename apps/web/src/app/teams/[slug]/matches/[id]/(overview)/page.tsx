// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import { MatchHeader } from "@/components/match/match-header";
import { MatchRounds } from "@/components/match/match-rounds";
import { MatchState } from "@/components/match/match-state";
import { TeamTable } from "@/components/match/team-table";
import { RoundReview } from "@/components/teams/round-review";
import type { Locale } from "@/i18n/locale";
import { findMatchReview, findTeamTags, getMe, getTeam, getTeamMatch } from "@/lib/api";
import { mapName } from "@/lib/format";
import type { FlaggedMoment } from "@/lib/match";
import { roundParam, shownError } from "@/lib/review";
import { asMatchDetail, isShared, MATCH_ID } from "@/lib/team-matches";
import { readsMatches, teamHref, teamMatchHref, validTeamParam } from "@/lib/teams";

type Params = {
  params: Promise<{ slug: string; id: string }>;
  searchParams?: Promise<{ round?: string; error?: string }>;
};

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug, id } = await params;
  if (!validTeamParam(slug) || !MATCH_ID.test(id)) return {};
  const team = await getTeam(slug);
  if (!team || !readsMatches(team.my_role.permissions)) return {};
  const match = await getTeamMatch(team.slug, id);
  return match ? { title: `${mapName(match.map)} · ${team.name}` } : {};
}

/** No round flagged: the priorities are a player's, never a team's. */
const NONE = new Map<number, FlaggedMoment>();

/**
 * One of the team's matches, read from our side: the header (map, score and result from our
 * side), then the rounds (each opens the 2D viewer) and both teams, ours first. Nothing of a
 * player's coaching (sessions, priorities, the player's own figures against their previous
 * matches): a team sees matches, not coaching. A member's shared solo match, where the team has no
 * side, reads as the match stands (team A, then team B). Before the analysis ends, where it stands
 * instead. Once parsed, the team's review of it, round by round (`?round=` opens one, as the review
 * forms come back to it).
 */
export default async function TeamMatchPage({ params, searchParams }: Params) {
  const { slug, id } = await params;
  const query = (await searchParams) ?? {};
  if (!validTeamParam(slug) || !MATCH_ID.test(id)) notFound();
  const [me, team] = await Promise.all([getMe(), getTeam(slug)]);
  if (!me || !team) redirect("/");
  if (!readsMatches(team.my_role.permissions)) notFound();
  const found = await getTeamMatch(team.slug, id);
  if (!found) redirect("/");
  const match = asMatchDetail(found);
  const ready = match.status === "ready";
  const reviewed = ready && match.rounds.length > 0;
  const [tm, timeZone, review, tags] = await Promise.all([
    getTranslations("teamMatches"),
    getTimeZone(),
    reviewed ? findMatchReview(team.slug, match.id) : null,
    // Only the tag fields use them, which the demo never shows.
    reviewed && me.demo !== true ? findTeamTags(team.slug) : null,
  ]);
  const locale = (await getLocale()) as Locale;
  const ours = match.my_team ?? "A";
  const members = new Set(found.players.filter((p) => p.member).map((p) => p.steam_id));
  const theirs = ours === "A" ? "B" : "A";
  return (
    <>
      <MatchHeader
        match={match}
        back={{ href: teamHref(team.slug, "matches"), label: tm("back") }}
        note={found.our_team === null && (isShared(found) ? tm("sharedTitle") : tm("noSide"))}
        locale={locale}
        timeZone={timeZone}
      />
      <article className="flex flex-col gap-9" aria-label={team.name}>
        {!ready && (
          <MatchState match={match} href={teamMatchHref(team.slug, match.id)} ours="team" />
        )}

        {ready && match.rounds.length > 0 && (
          <MatchRounds match={match} flagged={NONE} ours="team" team={team.slug} />
        )}

        {ready && (
          <div className="grid grid-cols-1 items-start gap-x-14 gap-y-9 lg:grid-cols-2">
            <TeamTable
              match={match}
              team={ours}
              me={me.steam_id}
              locale={locale}
              ours="team"
              members={members}
            />
            <TeamTable
              match={match}
              team={theirs}
              me={me.steam_id}
              locale={locale}
              ours="team"
              members={members}
            />
          </div>
        )}

        {ready && match.rounds.length > 0 && (
          <RoundReview
            slug={team.slug}
            match={match}
            review={review}
            open={roundParam(query.round)}
            error={shownError(query.error)}
            readOnly={me.demo === true}
            locale={locale}
            timeZone={timeZone}
            tagSuggestions={(tags ?? []).map((tag) => tag.label)}
          />
        )}
      </article>
    </>
  );
}
