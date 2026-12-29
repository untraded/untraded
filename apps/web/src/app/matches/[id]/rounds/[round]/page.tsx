// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { cache } from "react";
import {
  openedMoment,
  type ProofNav,
  type RoundQuery,
  RoundView,
  roundNumber,
  ruleParam,
} from "@/components/replay/round-view";
import { findSession, findSessionOf, getMatch, getMe, type MatchDetail } from "@/lib/api";
import { mapName } from "@/lib/format";
import { momentHref, roundHref } from "@/lib/match";
import { findProof, type Proof, type ProofPlace, sessionParam } from "@/lib/proof-nav";

type Params = {
  params: Promise<{ id: string; round: string }>;
  searchParams: Promise<RoundQuery>;
};

/** `findProof` on the player's sessions, once per request, for the title and the page: its
 * arguments are plain values. */
const findPlace = cache(
  (
    matchId: string,
    playedAt: string | null,
    round: number,
    tick: number,
    event: number | null,
    rule: string,
    named: string | null,
  ) =>
    findProof(rule, { matchId, round, tick, event }, named, {
      report: findSession,
      sessionOfMatch: async () => (await findSessionOf(matchId, playedAt))?.id ?? null,
    }),
);

/** The place of the round's moment among its finding's proofs; `null` for a round opened as such,
 * or when no report of the player's holds it. */
async function placeOf(match: MatchDetail, round: number, query: RoundQuery) {
  const opened = openedMoment(query);
  const rule = ruleParam(query);
  if (!opened || !rule || match.status !== "ready") return null;
  const { tick, event } = opened;
  const named = sessionParam(query.s);
  return findPlace(match.id, match.played_at, round, tick, event, rule, named);
}

export async function generateMetadata({ params, searchParams }: Params): Promise<Metadata> {
  const { id, round } = await params;
  const query = await searchParams;
  const number = roundNumber(round) ?? 0;
  const t = await getTranslations("viewer");
  // A proof's title says which one it is: it is what a screen reader hears on the way to the next.
  const rule = openedMoment(query) ? ruleParam(query) : null;
  const match = rule ? await getMatch(id) : null;
  const found = match && (await placeOf(match, number, query));
  if (!found) return { title: t("title", { round: number }) };
  const advice = await getTranslations("advice");
  const label = advice.has(`rules.${rule}.label`)
    ? advice(`rules.${rule}.label`)
    : t("proof.unknown");
  const { place, total, rounds } = found.place;
  const title = rounds === total ? "proof.title" : "proof.titleRounds";
  return { title: t(title, { label, place, total, rounds }) };
}

/**
 * One of the player's rounds in the 2D viewer (`RoundView`), in the player's own space. Opened on a
 * moment of the session's report, it leads to the finding's other proofs, across its matches.
 */
export default async function RoundPage({ params, searchParams }: Params) {
  const { id, round } = await params;
  const number = roundNumber(round);
  if (number === null) notFound();
  const query = await searchParams;
  // The report the link names, asked for with the match rather than after it.
  const named = ruleParam(query) ? sessionParam(query.s) : null;
  if (named) void findSession(named);
  const [me, match] = await Promise.all([getMe(), getMatch(id)]);
  if (!me || !match) redirect("/");
  const found = await placeOf(match, number, query);
  return (
    <RoundView
      match={match}
      me={me}
      number={number}
      query={query}
      list={{ href: "/matches", label: (await getTranslations("matches"))("title") }}
      matchHref={`/matches/${encodeURIComponent(match.id)}`}
      roundHref={(n) => roundHref(match.id, n)}
      proof={found && (await proofNav(found.session, found.place, ruleParam(query) ?? ""))}
    />
  );
}

/** The proof's place and neighbours as the viewer's bar says them. */
async function proofNav(session: string, place: ProofPlace, rule: string): Promise<ProofNav> {
  const t = await getTranslations("viewer.proof");
  const link = (proof: Proof | null, label: "previousLabel" | "nextLabel") =>
    proof && {
      href: momentHref(proof.matchId, proof.round, {
        tick: proof.tick,
        event: proof.event,
        rule,
        session,
      }),
      label: t(label, { round: proof.round, map: mapName(proof.map) }),
    };
  return {
    place: place.place,
    total: place.total,
    rounds: place.rounds,
    previous: link(place.previous, "previousLabel"),
    next: link(place.next, "nextLabel"),
    report: `/sessions/${encodeURIComponent(session)}`,
  };
}
