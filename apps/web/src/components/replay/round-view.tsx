// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getLocale, getTimeZone, getTranslations } from "next-intl/server";
import { CopyCommand } from "@/components/copy-command";
import { CopyTick } from "@/components/replay/copy-tick";
import { type ProofLink, ProofLinks } from "@/components/replay/proof-links";
import { ReplayViewer, type ViewerLabels } from "@/components/replay/replay-viewer";
import type { ViewerReview } from "@/components/replay/review-panel";
import { buttonVariants } from "@/components/ui/button";
import { ContextBar } from "@/components/ui/context-bar";
import type { Locale } from "@/i18n/locale";
import type { MatchDetail, Me } from "@/lib/api";
import { cn } from "@/lib/cn";
import { mapName, score, shortDay } from "@/lib/format";
import type { OpenedMoment } from "@/lib/proof-nav";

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

/** Where the round's moment stands among the proofs of its finding, the proofs around it (they take
 * the place of the match's rounds) and the report they come from. */
export interface ProofNav {
  place: number;
  total: number;
  previous: ProofLink | null;
  next: ProofLink | null;
  report: string;
}

/**
 * One round, replayed from above (`?t=` the tick it opens on, `?player=` the player highlighted,
 * by default the signed-in one). The rounds to review of a report open it 5 s before their event,
 * with `?e=` the event's tick and `?p=` the rule of the priority they are evidence for. `?at=` only
 * opens it at a tick, as from a team's radar: nothing there is a moment to review. With
 * `proof`, the bar says which proof of the priority this is and leads to the others.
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
  const opened = openedMoment(query);
  const start = opened?.tick ?? null;
  const event = opened?.event ?? null;
  const at = opened ? null : tickParam(query.at);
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
  const tp = await getTranslations("viewer.proof");
  const rule = start !== null ? ruleParam(query) : null;
  const finding = rule && advice.has(`rules.${rule}.label`) ? advice(`rules.${rule}.label`) : null;
  // Only for a rule the site names: the messages hold other things under a part of a rule's id.
  const watch = finding && t.has(`watch.rules.${rule}`) ? t(`watch.rules.${rule}`) : null;
  const matchLink = (
    <Link href={matchHref} className="text-link underline underline-offset-3">
      {t("crumb", {
        map: mapName(match.map),
        date: match.played_at ? shortDay(match.played_at, locale, timeZone) : "–",
        score: score(match.score_a, match.score_b, match.my_team),
      })}
    </Link>
  );
  const path = proof && (
    <nav
      aria-label={t("crumbs")}
      className="flex flex-wrap items-center gap-x-1.5 text-muted-foreground"
    >
      <Link href={proof.report} className="text-link underline underline-offset-3">
        {tp("crumb")}
      </Link>
      <span aria-hidden="true">/</span>
      {matchLink}
    </nav>
  );
  const result = won !== null && (
    <span
      className={cn(
        "rounded-sm px-2 py-0.5 text-xs font-semibold",
        won ? "bg-win/15" : "bg-loss/15",
      )}
    >
      {t(won ? "won" : "lost")}
    </span>
  );

  return (
    <>
      {proof ? (
        <ContextBar label={t("context")} wrap>
          <div className="min-w-0 max-sm:w-full">
            <h1 className="flex items-baseline gap-x-1.5 leading-tight sm:text-lg">
              <span className="min-w-0 truncate font-semibold">{finding ?? tp("unknown")}</span>
              <span className="shrink-0 text-sm text-muted-foreground tabular-nums">
                <span aria-hidden="true">· </span>
                {tp("place", { place: proof.place, total: proof.total })}
              </span>
            </h1>
            <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[0.8125rem] max-sm:hidden">
              <span className="font-medium">{t("title", { round: number })}</span>
              {result}
              {path}
            </div>
          </div>
          <div className="flex items-center gap-1.5 max-sm:w-full max-sm:justify-between sm:ml-auto">
            {command && (
              <CopyTick
                key={command}
                command={command}
                labels={{ copy: t("copy", { command }), copied: t("copied") }}
                className="mr-1.5 max-sm:hidden"
              />
            )}
            <ProofLinks
              place={proof.place}
              previous={proof.previous}
              next={proof.next}
              report={proof.report}
              labels={{
                previous: tp("previous"),
                next: tp("next"),
                previousShort: tp("previousShort"),
                nextShort: tp("nextShort"),
                report: tp("report"),
                reportShort: tp("crumb"),
              }}
            >
              <span
                className={cn(
                  "min-w-0 truncate rounded-sm px-2 py-0.5 text-xs font-semibold sm:hidden",
                  won !== null && (won ? "bg-win/15" : "bg-loss/15"),
                )}
              >
                {won === null
                  ? t("title", { round: number })
                  : tp(won ? "won" : "lost", { round: number })}
              </span>
            </ProofLinks>
          </div>
        </ContextBar>
      ) : (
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
                {result}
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
            {matchLink}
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
      )}
      <article className="flex flex-col gap-3.5" aria-label={t("title", { round: number })}>
        {command && !proof && (
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 rounded-lg bg-highlight-soft px-3.5 py-2 text-sm">
            <span>
              {finding && `${t("proofFor", { label: finding })} `}
              {t("focus")} {focusName && t("focusPlayer", { name: focusName })}
            </span>
            <span className="flex flex-wrap items-center gap-2 sm:ml-auto">
              <span className="text-muted-foreground">{t("inGame")}</span>
              <CopyCommand command={command} copy={t("copy", { command })} />
            </span>
          </div>
        )}
        <ReplayViewer
          // Two proofs may be in the same round: each opens afresh, on its own moment.
          key={`${match.id}-${number}-${start}-${event}-${at}`}
          matchId={match.id}
          round={number}
          map={match.map}
          start={start}
          moment={event}
          at={at}
          focus={focus}
          watch={watch}
          proof={proof !== null}
          labels={labels}
          locale={locale}
          review={review}
        />
        {/* No room for it in the bar on a phone. */}
        {path && <div className="text-[0.8125rem] sm:hidden">{path}</div>}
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
    bot: t("bot"),
    dies: t("dies", { victim: keep("victim") }),
    weapons: {
      knife: t("knife"),
      c4: t("c4"),
      flash: t("grenades.flash"),
      smoke: t("grenades.smoke"),
      he: t("grenades.he"),
      molotov: t("grenades.molotov"),
      incendiary: t("grenades.incendiary"),
      decoy: t("grenades.decoy"),
    },
    watch: t("watch.title"),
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
    markDies: t("markDies", { victim: keep("victim"), time: keep("time") }),
    winprob: {
      title: t("winprob.title"),
      model: t("winprob.model", { model: keep("model") }),
      method: t("winprob.method"),
      legend: t("winprob.legend"),
      moments: t("winprob.moments"),
      kill: t("winprob.kill", { attacker: keep("attacker"), victim: keep("victim") }),
      dies: t("dies", { victim: keep("victim") }),
      bot: t("bot"),
      plant: t("winprob.plant", { player: keep("player") }),
      defuse: t("winprob.defuse", { player: keep("player") }),
      forSide: t("winprob.forSide", { points: keep("points"), side: keep("side") }),
      seek: t("winprob.seek", { what: keep("what"), time: keep("time") }),
    },
    noWinprob: t("winprob.none"),
  };
}
