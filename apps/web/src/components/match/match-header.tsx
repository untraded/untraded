// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only

import { cookies } from "next/headers";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { Climate, ClimateKept } from "@/components/climate";
import { MapBand } from "@/components/map-band";
import { ResultMark } from "@/components/round-mark";
import { Skeleton, SkeletonLine } from "@/components/skeleton";
import { type Locale, pickTheme, THEME_COOKIE } from "@/i18n/locale";
import type { MatchDetail } from "@/lib/api";
import { cn } from "@/lib/cn";
import { dateTime, mapName } from "@/lib/format";
import { HIT } from "@/lib/hit";
import { minutes } from "@/lib/match";

const TITLE =
  "flex flex-wrap gap-x-[0.35em] text-[clamp(1.875rem,4.4cqw,3.25rem)] leading-[1.05] font-bold tracking-[-0.035em]";
const META = "mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm sm:text-[0.9375rem]";
const BACK = cn("text-sm text-muted-foreground hover:text-foreground", HIT);

/**
 * The top of a match's page, over the model of its map (`MapBand`): the way back, the map and the
 * score from the player's side as the page's title, the result (a square and its word) or, before
 * the analysis ends, its status; then the mode, the date and how long it lasted. The page takes the
 * light of the map, calm: it is read for long.
 */
export async function MatchHeader({
  match,
  back,
  note,
  locale,
  timeZone,
}: {
  match: MatchDetail;
  back: { href: string; label: string };
  /** A sentence about the match itself (a team's page says why it sees it). */
  note?: ReactNode;
  locale: Locale;
  timeZone: string;
}) {
  const [t, results, status, store] = await Promise.all([
    getTranslations("match"),
    getTranslations("result"),
    getTranslations("status"),
    cookies(),
  ]);
  const theme = pickTheme(store.get(THEME_COOKIE)?.value);
  const ready = match.status === "ready";
  const result = ready ? match.my_result : null;
  const hasScore = match.score_a !== null && match.score_b !== null;
  const [mine, theirs] =
    match.my_team === "B" ? [match.score_b, match.score_a] : [match.score_a, match.score_b];
  const mode = `modes.${match.mode}`;
  const length = minutes(match.played_at, match.ended_at);
  return (
    <>
      <Climate map={match.map} />
      <MapBand map={match.map} theme={theme}>
        <Link href={back.href} className={BACK}>
          <span aria-hidden="true">← </span>
          {back.label}
        </Link>
        <h1 className={TITLE}>
          <span>{mapName(match.map)}</span>{" "}
          {hasScore && (
            <span className="whitespace-nowrap tabular-nums">
              <span className="sr-only">{t("context.score")} </span>
              {mine}
              <span aria-hidden="true">–</span>
              <span className="sr-only"> {t("context.to")} </span>
              {theirs}
            </span>
          )}
        </h1>
        <p className={META}>
          {/* A parsed match without a result (a team with no side in it) says nothing here. */}
          {(result || !ready) && (
            <span className="inline-flex items-center gap-2 font-semibold">
              {result ? (
                <ResultMark result={result} />
              ) : (
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-2.5 border-2 border-foreground",
                    (match.status === "parsing" || match.status === "downloading") &&
                      "bg-foreground motion-safe:animate-pulse",
                  )}
                />
              )}
              {result ? results(result) : status(match.status)}
            </span>
          )}
          {t.has(mode) && <span>{t(mode)}</span>}
          {match.played_at && <span>{dateTime(match.played_at, locale, timeZone)}</span>}
          {length !== null && (
            <span className="text-muted-foreground">{t("duration", { minutes: length })}</span>
          )}
        </p>
        {note && <p className="mt-1.5 max-w-prose text-muted-foreground">{note}</p>}
      </MapBand>
    </>
  );
}

/** The same band while the match loads: its map is not known yet. */
export function MatchHeaderSkeleton({ back }: { back: { href?: string; label: string } }) {
  const label = (
    <>
      <span aria-hidden="true">← </span>
      {back.label}
    </>
  );
  return (
    <>
      <ClimateKept />
      <MapBand theme="system">
        {back.href ? (
          <Link href={back.href} className={BACK}>
            {label}
          </Link>
        ) : (
          <span className={BACK}>{label}</span>
        )}
        <div aria-hidden="true">
          <span className={TITLE}>
            <Skeleton className="my-[0.15em] h-[0.75em] w-[5.5em] max-w-full" />
          </span>
          <span className={META}>
            <SkeletonLine width="w-60 max-w-full" />
          </span>
        </div>
      </MapBand>
    </>
  );
}
