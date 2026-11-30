// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import type { ViewerReview } from "@/components/replay/review-panel";
import {
  type PlaylistNav,
  type RoundLink,
  type RoundQuery,
  RoundView,
  roundNumber,
} from "@/components/replay/round-view";
import {
  findMatchReview,
  findPlaylist,
  getMe,
  getTeam,
  getTeamMatch,
  type MatchReview,
  type Me,
} from "@/lib/api";
import { mapName } from "@/lib/format";
import { roundHref } from "@/lib/match";
import {
  chronological,
  idParam,
  type PlaylistPlace,
  playlistPlace,
  REVIEW_ERRORS,
  type ReviewError,
  reviewHref,
  reviewRoundHref,
} from "@/lib/review";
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
 * on the team, the breadcrumb leads back to the team's matches and match, and the result reads
 * from our side. The team's review of the round comes with it: its comments on the timeline and
 * beside the map, and the form to comment at the current instant for the roles allowed to (never
 * in the read-only demo). Opened from a playlist (`?playlist=`), the previous and next rounds are
 * the playlist's, across its matches; else the match's. `?c=` opens on a comment's instant. The
 * same rights as the team's match page: a role that does not read the team's matches gets the
 * 404 page.
 */
export default async function TeamRoundPage({ params, searchParams }: Params) {
  const { slug, id, round } = await params;
  const query = await searchParams;
  const number = roundNumber(round);
  if (!validTeamParam(slug) || !MATCH_ID.test(id) || number === null) notFound();
  const [me, team] = await Promise.all([getMe(), getTeam(slug)]);
  if (!me || !team) redirect("/");
  if (!readsMatches(team.my_role.permissions)) notFound();
  const playlistId = idParam(query.playlist);
  const [found, review, playlist] = await Promise.all([
    getTeamMatch(team.slug, id),
    findMatchReview(team.slug, id),
    playlistId ? findPlaylist(team.slug, playlistId) : null,
  ]);
  if (!found) redirect("/");
  const match = asMatchDetail(found);
  // A playlist that does not hold this round (any more) is left: the match's rounds lead on.
  const place = playlist ? playlistPlace(playlist.items, found.id, number) : null;
  const nav =
    playlist && place
      ? await playlistNav(team.slug, playlist.id, playlist.name, found.id, place)
      : null;
  const inMatch = match.rounds.some((r) => r.round === number);
  return (
    <RoundView
      match={match}
      me={me}
      number={number}
      query={query}
      list={{
        href: teamHref(team.slug, "matches"),
        label: (await getTranslations("teamMatches"))("back"),
      }}
      matchHref={teamMatchHref(team.slug, found.id)}
      roundHref={(n) => roundHref(found.id, n, { team: team.slug })}
      self={false}
      playlist={nav}
      review={
        review && inMatch
          ? await viewerReview(team.slug, found.id, number, review, me, query)
          : null
      }
    />
  );
}

/** The playlist's place and neighbours as the viewer's context bar says them. */
async function playlistNav(
  slug: string,
  id: string,
  name: string,
  matchId: string,
  place: PlaylistPlace,
): Promise<PlaylistNav> {
  const t = await getTranslations("viewer");
  const link = (item: PlaylistPlace["previous"], side: "previous" | "next"): RoundLink | null => {
    if (!item) return null;
    const where = t("playlistRound", { map: mapName(item.map), round: item.round });
    return {
      href: roundHref(item.match_id, item.round, { team: slug, playlist: id }),
      // In this match, the round's number is enough; in another, its map says which match.
      text: item.match_id === matchId ? t(side, { round: item.round }) : where,
      label: t(side === "previous" ? "playlistPreviousLabel" : "playlistNextLabel", {
        name: where,
      }),
    };
  };
  return {
    name,
    href: reviewHref(slug, id),
    place: place.place,
    total: place.total,
    previous: link(place.previous, "previous"),
    next: link(place.next, "next"),
  };
}

/** The round's comments as the viewer shows them, and what its form may do. */
async function viewerReview(
  slug: string,
  matchId: string,
  round: number,
  review: MatchReview,
  me: Me,
  query: RoundQuery,
): Promise<ViewerReview> {
  const t = await getTranslations("viewer.review");
  const tr = await getTranslations("teamReview");
  const comments = chronological(review.comments.filter((c) => c.round === round));
  const readOnly = me.demo === true;
  const open = idParam(query.c);
  const errors = Object.fromEntries(REVIEW_ERRORS.map((e) => [e, tr(`errors.${e}`)])) as Record<
    ReviewError,
    string
  >;
  const keep = (key: string) => `{${key}}`;
  return {
    comments: comments.map((c) => ({
      id: c.id,
      tick: c.tick,
      body: c.body,
      author: c.mine ? tr("you") : (c.author_name ?? tr("formerMember")),
      former: c.author_name === null,
      mine: c.mine,
      edited: c.edited_at !== null,
    })),
    open: open && comments.some((c) => c.id === open) ? open : null,
    compose: !readOnly && review.permissions.comment ? { slug, match: matchId, round } : null,
    note: readOnly ? tr("errors.read_only") : review.permissions.comment ? null : t("readOnly"),
    manageHref:
      !readOnly && comments.some((c) => c.can_edit || c.can_delete)
        ? reviewRoundHref(slug, matchId, round)
        : null,
    labels: {
      title: t("title"),
      none: t("none"),
      wholeRound: t("wholeRound"),
      edited: tr("edited"),
      mark: t("mark", { author: keep("author"), time: keep("time") }),
      markMine: t("markMine", { time: keep("time") }),
      seek: t("seek", { time: keep("time") }),
      field: t("field", { time: keep("time") }),
      submit: tr("send"),
      sent: t("sent"),
      legend: t("legend"),
      manage: t("manage"),
      errors,
    },
  };
}
