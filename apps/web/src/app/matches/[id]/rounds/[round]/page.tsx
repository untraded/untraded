// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { type RoundQuery, RoundView, roundNumber } from "@/components/replay/round-view";
import { getMatch, getMe } from "@/lib/api";
import { roundHref } from "@/lib/match";

type Params = {
  params: Promise<{ id: string; round: string }>;
  searchParams: Promise<RoundQuery>;
};

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { round } = await params;
  return { title: (await getTranslations("viewer"))("title", { round: Number(round) || 0 }) };
}

/** One of the player's rounds in the 2D viewer (`RoundView`), in the player's own space. */
export default async function RoundPage({ params, searchParams }: Params) {
  const { id, round } = await params;
  const number = roundNumber(round);
  if (number === null) notFound();
  const [me, match] = await Promise.all([getMe(), getMatch(id)]);
  if (!me || !match) redirect("/");
  return (
    <RoundView
      match={match}
      me={me}
      number={number}
      query={await searchParams}
      list={{ href: "/matches", label: (await getTranslations("matches"))("title") }}
      matchHref={`/matches/${encodeURIComponent(match.id)}`}
      roundHref={(n) => roundHref(match.id, n)}
    />
  );
}
