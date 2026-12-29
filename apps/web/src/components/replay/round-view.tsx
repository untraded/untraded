// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { cookies } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import { preload } from "react-dom";
import { Climate } from "@/components/climate";
import { CopyTick } from "@/components/replay/copy-tick";
import {
  type ProofLink,
  ProofLinks,
  type RoundLink,
  RoundLinks,
} from "@/components/replay/proof-links";
import type { ViewerReview } from "@/components/replay/review-panel";
import { roundLabels } from "@/components/replay/round-labels";
import { RoundPlayer } from "@/components/replay/round-player";
import { ResultMark } from "@/components/round-mark";
import { type Locale, pickTheme, ROUND_VIEW_COOKIE, THEME_COOKIE } from "@/i18n/locale";
import type { MatchDetail, Me } from "@/lib/api";
import { cn } from "@/lib/cn";
import { mapName, score, shortDay } from "@/lib/format";
import { HIT, HIT_ROWS } from "@/lib/hit";
import type { OpenedMoment } from "@/lib/proof-nav";
import { aboutDistance } from "@/lib/proof-view";
import { modelSrc, modelStoreys } from "@/lib/relief/model";
import { FETCHED, replaySrc } from "@/lib/replay";

/** What the viewer's address may carry (see `RoundView`); `s` on the player's own only,
 * `playlist` and `c` on a team's only. */
export type RoundQuery = {
  t?: string;
  e?: string;
  at?: string;
  player?: string;
  p?: string;
  s?: string;
  playlist?: string;
  c?: string;
};

const STEAM_ID = /^\d{1,20}$/;

/** A round number from the address, or `null` when it cannot be one. */
export function roundNumber(raw: string): number | null {
  const number = Number(raw);
  return Number.isInteger(number) && number >= 0 ? number : null;
}

const tickParam = (raw: string | undefined) =>
  raw !== undefined && /^\d+$/.test(raw) ? Number(raw) : null;

/** The moment to review the address names (`?t=`, `?e=`), or `null` for a round opened as such. */
export function openedMoment(query: RoundQuery): Omit<OpenedMoment, "matchId" | "round"> | null {
  const start = tickParam(query.t);
  return start === null ? null : { tick: start, event: tickParam(query.e) };
}

/** The rule of the finding the moment is evidence for (`?p=`), or `null` when it cannot be one. */
export function ruleParam(query: RoundQuery): string | null {
  return query.p && /^[a-z0-9_.]{1,64}$/.test(query.p) ? query.p : null;
}

export type { RoundLink };

/** The playlist a team's viewer was opened from: its name and page, where the round stands in it,
 * and its previous and next rounds, which take the place of the match's. */
export interface PlaylistNav {
  name: string;
  href: string;
  place: number;
  total: number;
  previous: RoundLink | null;
  next: RoundLink | null;
}

/** Where the round's moment stands among the proofs of its finding, the proofs around it (they take
 * the place of the match's rounds) and the report they come from. */
export interface ProofNav {
  place: number;
  total: number;
  /** The rounds they are in. */
  rounds: number;
  previous: ProofLink | null;
  next: ProofLink | null;
  report: string;
}

/**
 * One round, on the model of its map (`?t=` the tick it opens on, `?player=` the player it is about,
 * by default the signed-in one). The rounds to review of a report open it on their event, `?e=`
 * the event's tick (else 5 s after `?t=`) and `?p=` the rule of the priority they are evidence for:
 * the page then asks that finding's question and answers it. `?at=` only opens it at a tick, as
 * from a team's radar: nothing there is a moment to review. With `proof`, the page says which
 * proof of the priority this is and leads to the others.
 *
 * The same page in the player's space and in a team's: `list` and `matchHref` lead back to the
 * matches and the match, `roundHref` where the previous and next rounds lead, so that a team's
 * viewer stays in the team's space. On a team's pages, `playlist` puts the playlist's previous and
 * next rounds in the place of the match's, and `review` adds the team's comments. The result and
 * the chance of winning read from `match.my_team`: the player's side, or the team's ("our side")
 * on its pages. `self`: the signed-in player is named by default even if missing from the match's
 * players; `false` on a team's pages, where they may not have played.
 */
export async function RoundView({
  match,
  me,
  number,
  query,
  list,
  matchHref,
  roundHref,
  self = true,
  playlist = null,
  proof = null,
  review = null,
}: {
  match: MatchDetail;
  me: Me;
  number: number;
  query: RoundQuery;
  list: { href: string; label: string };
  matchHref: string;
  roundHref: (round: number) => string;
  self?: boolean;
  playlist?: PlaylistNav | null;
  proof?: ProofNav | null;
  review?: ViewerReview | null;
}) {
  if (match.status !== "ready") notFound();
  // On its way before the page's script: everything the page says of the round is in it. Not for a
  // match without rounds, which has no replay either.
  if (match.rounds.some((r) => r.round === number)) {
    preload(replaySrc(match.id, number), FETCHED);
  }
  const [t, tp, advice, labels, jar] = await Promise.all([
    getTranslations("viewer"),
    getTranslations("viewer.proof"),
    getTranslations("advice"),
    roundLabels(number),
    cookies(),
  ]);
  const flat = jar.get(ROUND_VIEW_COOKIE)?.value === "flat";
  // The model's outlines, which the round is first drawn on. Not for who opens it on the radar.
  if (!flat && match.map) {
    for (const storey of modelStoreys(match.map)) preload(modelSrc(match.map, storey), FETCHED);
  }
  const locale = (await getLocale()) as Locale;
  const timeZone = await getTimeZone();
  const rounds = match.rounds.map((r) => r.round);
  const round = match.rounds.find((r) => r.round === number);
  if (rounds.length > 0 && !round) notFound();
  const index = rounds.indexOf(number);
  const link = (n: number | undefined, side: "previous" | "next"): RoundLink | null =>
    n === undefined
      ? null
      : { href: roundHref(n), text: t(side, { round: n }), label: t(`${side}Label`, { round: n }) };
  const previous = playlist
    ? playlist.previous
    : link(index > 0 ? rounds[index - 1] : undefined, "previous");
  const next = playlist
    ? playlist.next
    : link(index >= 0 && index < rounds.length - 1 ? rounds[index + 1] : undefined, "next");
  const opened = openedMoment(query);
  const start = opened?.tick ?? null;
  const focus = query.player && STEAM_ID.test(query.player) ? query.player : me.steam_id;
  const focusName =
    match.players.find((p) => p.steam_id === focus)?.name ??
    (self && focus === me.steam_id ? me.display_name : null);
  const won =
    round && match.my_team && round.winner_team ? round.winner_team === match.my_team : null;
  const reasons = t.raw("reasons") as Record<string, string>;
  const reason = round ? reasons[round.reason] : undefined;
  const command = start !== null ? `demo_gototick ${start}` : null;
  const rule = start !== null ? ruleParam(query) : null;
  const finding = rule && advice.has(`rules.${rule}.label`) ? advice(`rules.${rule}.label`) : null;
  // Only for a rule the site names: the messages hold other things under a part of a rule's id.
  const watch = finding && t.has(`watch.rules.${rule}`) ? t(`watch.rules.${rule}`) : null;

  const path = (
    <nav
      aria-label={t("crumbs")}
      className={cn(
        "flex min-w-0 flex-wrap items-center gap-x-1.5 text-[0.8125rem] text-muted-foreground",
        HIT_ROWS,
      )}
    >
      <Link
        href={proof?.report ?? list.href}
        className={cn("text-link underline decoration-1 underline-offset-3", HIT)}
      >
        {proof ? tp("crumb") : list.label}
      </Link>
      <span aria-hidden="true">/</span>
      <Link
        href={matchHref}
        className={cn("text-link underline decoration-1 underline-offset-3", HIT)}
      >
        {t("crumb", {
          map: mapName(match.map),
          date: match.played_at ? shortDay(match.played_at, locale, timeZone) : "–",
          score: score(match.score_a, match.score_b, match.my_team),
        })}
      </Link>
    </nav>
  );

  const head = (
    <>
      <div className="mb-2 max-md:hidden">{path}</div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h1 className="text-xl leading-tight font-semibold">
          {t("page.heading", { round: number, map: mapName(match.map) })}
          {rounds.length > 0 && !proof && (
            <span className="ml-1.5 text-sm font-normal text-muted-foreground">
              {t("of", { count: rounds.length })}
            </span>
          )}
        </h1>
        {won !== null ? (
          <span className="inline-flex items-center gap-1.5 text-sm font-semibold">
            <ResultMark result={won ? "win" : "loss"} />
            {t(won ? "won" : "lost")}
          </span>
        ) : (
          // Nobody's side: who won is said all the same.
          round?.winner_side && (
            <span className="text-sm font-semibold">
              {t("winner", { side: round.winner_side })}
            </span>
          )
        )}
      </div>
      {/* The proof's question, not that of another action chosen in the round. */}
      {watch && (
        <p className="mt-0.5 leading-snug text-pretty text-muted-foreground group-data-chosen/words:hidden max-md:text-sm">
          {watch}
        </p>
      )}
    </>
  );

  const nav = (
    <>
      {proof ? (
        <>
          <p className="min-w-0 flex-1 text-sm leading-tight text-muted-foreground max-md:text-right max-md:text-[0.8125rem]">
            <span className="md:hidden">
              {tp("short", { place: proof.place, total: proof.total })}
            </span>
            <span className="max-md:hidden">
              {tp(proof.rounds === proof.total ? "title" : "titleRounds", {
                label: finding ?? tp("unknown"),
                place: proof.place,
                total: proof.total,
                rounds: proof.rounds,
              })}
            </span>
          </p>
          <div className="flex gap-1.5">
            <ProofLinks
              place={proof.place}
              previous={proof.previous}
              next={proof.next}
              report={proof.report}
              labels={{
                previous: tp("previousShort"),
                next: tp("nextShort"),
                report: tp("report"),
              }}
            />
          </div>
        </>
      ) : (
        <>
          {finding && !playlist && (
            <p className="min-w-0 basis-full text-sm leading-tight text-muted-foreground">
              {t("proofFor", { label: finding })}
            </p>
          )}
          {playlist && (
            <p className="min-w-0 basis-full text-sm leading-tight text-muted-foreground">
              {t.rich("playlist", {
                name: () => (
                  <Link
                    href={playlist.href}
                    className="font-semibold text-link underline underline-offset-3"
                  >
                    {playlist.name}
                  </Link>
                ),
                place: playlist.place,
                total: playlist.total,
              })}
            </p>
          )}
          <RoundLinks
            // Two rounds of a playlist may have the same number.
            place={`${match.id}/${number}/${playlist?.place ?? ""}`}
            previous={previous}
            next={next}
          />
        </>
      )}
    </>
  );

  return (
    <>
      <Climate map={match.map} full="evening" />
      <article aria-label={t("title", { round: number })}>
        <RoundPlayer
          matchId={match.id}
          round={number}
          map={match.map}
          theme={pickTheme(jar.get(THEME_COOKIE)?.value)}
          start={start}
          event={opened?.event ?? null}
          at={opened ? null : tickParam(query.at)}
          focus={focus}
          focusName={focusName}
          me={me.steam_id}
          team={match.my_team}
          distance={rule === null || aboutDistance(rule)}
          flat={flat}
          labels={labels}
          locale={locale}
          review={review}
          head={head}
          tools={
            command && (
              // The game is not on a phone.
              <CopyTick
                key={command}
                command={command}
                labels={{ copy: t("copy", { command }), copied: t("copied") }}
                className="max-md:hidden"
              />
            )
          }
          nav={nav}
          navFirst={proof !== null}
          trail={path}
          outcome={
            round?.winner_side
              ? reason
                ? t("winnerReason", { side: round.winner_side, reason })
                : t("winner", { side: round.winner_side })
              : t("page.events")
          }
        />
      </article>
    </>
  );
}
