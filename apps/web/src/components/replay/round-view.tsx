// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import { CopyCommand } from "@/components/copy-command";
import { ReplayViewer, type ViewerLabels } from "@/components/replay/replay-viewer";
import type { ViewerReview } from "@/components/replay/review-panel";
import { buttonVariants } from "@/components/ui/button";
import { ContextBar } from "@/components/ui/context-bar";
import type { Locale } from "@/i18n/locale";
import type { MatchDetail, Me } from "@/lib/api";
import { cn } from "@/lib/cn";
import { mapName, score, shortDay } from "@/lib/format";

/** What the viewer's address may carry (see `RoundView`); `playlist` and `c` on a team's only. */
export type RoundQuery = {
  t?: string;
  e?: string;
  player?: string;
  p?: string;
  playlist?: string;
  c?: string;
};

const STEAM_ID = /^\d{1,20}$/;

/** A round number from the address, or `null` when it cannot be one. */
export function roundNumber(raw: string): number | null {
  const number = Number(raw);
  return Number.isInteger(number) && number >= 0 ? number : null;
}

/** A neighbouring round the viewer leads to: its address, what its button says, its full name. */
export interface RoundLink {
  href: string;
  text: string;
  label: string;
}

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

/**
 * One round, replayed from above (`?t=` the tick it opens on, `?player=` the player highlighted,
 * by default the signed-in one). The rounds to review of a report open it 5 s before their event,
 * with `?e=` the event's tick and `?p=` the rule of the priority they are evidence for.
 *
 * The context bar says the round (its number, its result, its match) and leads to the rounds
 * around it; the viewer follows. The same page in the player's space and in a team's: `list` and
 * `matchHref` lead back to the matches and the match, `roundHref` where the previous and next
 * rounds lead, so that a team's viewer stays in the team's space. On a team's pages, `playlist`
 * puts the playlist's previous and next rounds in the place of the match's, and `review` adds the
 * team's comments to the viewer. The result reads from `match.my_team`: the player's side, or the
 * team's ("our side") on its pages. `self`: the signed-in player is named when highlighted by
 * default even if missing from the match's players; `false` on a team's pages, where they may not
 * have played.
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
  review?: ViewerReview | null;
}) {
  if (match.status !== "ready") notFound();
  const t = await getTranslations("viewer");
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
  const start = query.t !== undefined && /^\d+$/.test(query.t) ? Number(query.t) : null;
  const event = start !== null && query.e && /^\d+$/.test(query.e) ? Number(query.e) : null;
  const focus = query.player && STEAM_ID.test(query.player) ? query.player : me.steam_id;
  const focusName =
    match.players.find((p) => p.steam_id === focus)?.name ??
    (self && focus === me.steam_id ? me.display_name : null);
  const won =
    round && match.my_team && round.winner_team ? round.winner_team === match.my_team : null;
  const reasons = t.raw("reasons") as Record<string, string>;
  const reason = round ? reasons[round.reason] : undefined;
  const labels = await viewerLabels(number);
  const command = start !== null ? `demo_gototick ${start}` : null;
  const advice = await getTranslations("advice");
  const rule = query.p && /^[a-z0-9_.]{1,64}$/.test(query.p) ? `rules.${query.p}.label` : null;
  const proof = start !== null && rule && advice.has(rule) ? advice(rule) : null;

  return (
    <>
      <ContextBar label={t("context")} wrap>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <h1 className="text-lg leading-tight font-semibold">
            {t("title", { round: number })}
            {rounds.length > 0 && (
              <span className="ml-1.5 text-sm font-normal text-muted-foreground">
                {t("of", { count: rounds.length })}
              </span>
            )}
          </h1>
          {round?.winner_side && (
            <p className="flex flex-wrap items-center gap-2 text-sm">
              {won !== null && (
                <span
                  className={cn(
                    "rounded-sm px-2 py-0.5 text-xs font-semibold",
                    won ? "bg-win/15" : "bg-loss/15",
                  )}
                >
                  {t(won ? "won" : "lost")}
                </span>
              )}
              <span className="text-muted-foreground">
                {reason
                  ? t("winnerReason", { side: round.winner_side, reason })
                  : t("winner", { side: round.winner_side })}
              </span>
            </p>
          )}
        </div>
        <nav
          aria-label={t("crumbs")}
          className="flex flex-wrap items-center gap-x-1.5 text-[0.8125rem] text-muted-foreground"
        >
          <Link href={list.href} className="text-link underline underline-offset-3">
            {list.label}
          </Link>
          <span aria-hidden="true">/</span>
          <Link href={matchHref} className="text-link underline underline-offset-3">
            {t("crumb", {
              map: mapName(match.map),
              date: match.played_at ? shortDay(match.played_at, locale, timeZone) : "–",
              score: score(match.score_a, match.score_b, match.my_team),
            })}
          </Link>
        </nav>
        {(playlist || previous || next) && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 lg:ml-auto">
            {playlist && (
              <p className="text-[0.8125rem] text-muted-foreground">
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
            {(previous || next) && (
              <div className="flex flex-wrap gap-1.5">
                {previous && (
                  <Link
                    href={previous.href}
                    aria-label={previous.label}
                    className={cn(buttonVariants({ variant: "outline", size: "sm" }), "gap-1")}
                  >
                    <ChevronLeft aria-hidden="true" />
                    {previous.text}
                  </Link>
                )}
                {next && (
                  <Link
                    href={next.href}
                    aria-label={next.label}
                    className={cn(buttonVariants({ variant: "outline", size: "sm" }), "gap-1")}
                  >
                    {next.text}
                    <ChevronRight aria-hidden="true" />
                  </Link>
                )}
              </div>
            )}
          </div>
        )}
      </ContextBar>
      <article className="flex flex-col gap-3.5" aria-label={t("title", { round: number })}>
        {command && (
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 rounded-lg bg-highlight-soft px-3.5 py-2 text-sm">
            <span>
              {proof && `${t("proofFor", { label: proof })} `}
              {t("focus")} {focusName && t("focusPlayer", { name: focusName })}
            </span>
            <span className="flex flex-wrap items-center gap-2 sm:ml-auto">
              <span className="text-muted-foreground">{t("inGame")}</span>
              <CopyCommand command={command} copy={t("copy", { command })} />
            </span>
          </div>
        )}
        <ReplayViewer
          key={`${match.id}-${number}`}
          matchId={match.id}
          round={number}
          map={match.map}
          start={start}
          moment={event}
          focus={focus}
          labels={labels}
          locale={locale}
          review={review}
        />
      </article>
    </>
  );
}

async function viewerLabels(round: number): Promise<ViewerLabels> {
  const t = await getTranslations("viewer");
  const keep = (key: string) => `{${key}}`;
  return {
    canvas: t("canvas", { round }),
    loading: t("loading"),
    missing: t("missing"),
    failed: t("failed"),
    noGraphics: t("noGraphics"),
    play: t("play"),
    pause: t("pause"),
    back: t("back"),
    forward: t("forward"),
    speed: t("speed"),
    timeline: t("timeline"),
    level: t("level"),
    upper: t("upper"),
    lower: t("lower"),
    freeze: t("freeze"),
    bomb: t("bomb"),
    noRadar: t("noRadar"),
    alive: t("alive", { count: keep("count") }),
    dead: t("dead"),
    kills: t("kills"),
    noKills: t("noKills"),
    headshot: t("headshot"),
    world: t("world"),
    knife: t("knife"),
    c4: t("c4"),
    keys: t("keys"),
    legendKill: t("legendKill"),
    legendBomb: t("legendBomb"),
    legendFocus: t("legendFocus"),
    markPlant: t("markPlant", { time: keep("time") }),
    markFocus: t("markFocus"),
    playMoment: t("playMoment"),
    momentSoon: t("momentSoon", { seconds: keep("seconds") }),
    momentAt: t("momentAt", { time: keep("time") }),
    momentLine: t("momentLine", { when: keep("when"), event: keep("event") }),
    momentKilled: t("momentKilled", {
      victim: keep("victim"),
      attacker: keep("attacker"),
      weapon: keep("weapon"),
    }),
    momentKills: t("momentKills", {
      attacker: keep("attacker"),
      victim: keep("victim"),
      weapon: keep("weapon"),
    }),
    momentOther: t("momentOther"),
    momentDies: t("momentDies", { victim: keep("victim"), cause: keep("cause") }),
    causeBomb: t("causeBomb"),
    causeWorld: t("causeWorld"),
    momentSuicideGrenade: t("momentSuicideGrenade", { victim: keep("victim") }),
    momentSuicide: t("momentSuicide", { victim: keep("victim") }),
    markKill: t("markKill", {
      attacker: keep("attacker"),
      victim: keep("victim"),
      time: keep("time"),
    }),
    winprob: {
      title: t("winprob.title"),
      model: t("winprob.model", { model: keep("model") }),
      method: t("winprob.method"),
      legend: t("winprob.legend"),
      moments: t("winprob.moments"),
      kill: t("winprob.kill", { attacker: keep("attacker"), victim: keep("victim") }),
      plant: t("winprob.plant", { player: keep("player") }),
      defuse: t("winprob.defuse", { player: keep("player") }),
      forSide: t("winprob.forSide", { points: keep("points"), side: keep("side") }),
      seek: t("winprob.seek", { what: keep("what"), time: keep("time") }),
    },
    noWinprob: t("winprob.none"),
  };
}
