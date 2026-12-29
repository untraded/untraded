// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Every word a round's page writes in the browser, taken from the messages on the server. A
// `{value}` left in a text is filled in by the page (`fill`).
import { getTranslations } from "next-intl/server";
import type { ReliefWords } from "@/components/relief/relief-stage";
import type { PluralLabel } from "@/lib/format";
import type { Side, WeaponKind } from "@/lib/replay";
import type { AnswerWords } from "@/lib/round-answer";

export interface RoundLabels {
  /** The stage's own words; its label becomes the answer once it is known. */
  stage: Omit<ReliefWords, "you">;
  /** The signed-in player, wherever their name would be. */
  you: string;
  answer: AnswerWords;
  points: PluralLabel;
  /** `{weapon}` and `{metres}`; the second for a headshot. */
  shot: string;
  shotHead: string;
  /** The same with who shot whom, `{killer}` and `{name}`, where the sentence does not say it:
   * to the player, or of them; `bare` without a distance. */
  killedBy: Record<"you" | "them", Record<"shot" | "head" | "bare", string>>;
  headshot: string;
  world: string;
  weapons: Record<WeaponKind, string>;
  /** In place of the answer for who has no JavaScript. */
  noScript: string;
  /** In place of the actions without a replay. */
  noActions: string;
  turn: Record<"title" | "left" | "right" | "higher" | "lower", string>;
  playMoment: string;
  /** `{time}`: over what is said of an action chosen in the round. */
  chosen: string;
  backToProof: string;
  backToMoment: string;
  /** `{seconds}`: when it comes. `{time}`: before what is said of it. */
  momentSoon: string;
  momentAt: string;
  playback: string;
  /** The names of two keys. */
  shift: string;
  space: string;
  play: string;
  pause: string;
  back: string;
  back5: string;
  forward: string;
  forward5: string;
  speed: string;
  views: string;
  viewDeath: string;
  viewMoment: string;
  viewFollowYou: string;
  viewFollow: string;
  viewMap: string;
  viewFlat: string;
  level: string;
  upper: string;
  lower: string;
  freeze: string;
  bomb: string;
  yourTeam: string;
  sides: Record<Side, string>;
  /** Before the word of `odds`. */
  chance: string;
  /** A chance of winning in words, from none to certain (`oddsStep`): how high it is at the instant
   * shown, never what became of the round. */
  odds: string[];
  timeline: string;
  /** In place of a curve. */
  noCurve: string;
  /** What the timeline says of its place: `{time}` and `{chance}`. */
  scrub: string;
  noKills: string;
  plants: string;
  plantsAnywhere: string;
  defuses: string;
  eventKill: string;
  eventDies: string;
  /** The same, when the player is the one who did it, or who fell. */
  own: Record<
    "plants" | "plantsAnywhere" | "defuses" | "kills" | "killed" | "dies" | "botDies",
    string
  >;
  blast: string;
  blastKills: string;
  blastKillsYou: string;
  seek: string;
  seekPoints: string;
  players: string;
  alive: string;
  dead: string;
  health: string;
  credits: string;
  creditsNote: string;
  noWinprob: string;
  /** `{model}`: the version of the model behind the chances. */
  model: string;
  method: string;
  reading: string;
  /** The two teams once the player's side is known, wherever they are named; `{side}` is its two
   * letters: they change at half time, as the colours do. */
  teams: Record<"own" | "other", string>;
  legendMoment: string;
  keys: string;
}

export async function roundLabels(round: number): Promise<RoundLabels> {
  const t = await getTranslations("viewer");
  const p = await getTranslations("viewer.page");
  const sides = p.raw("sides") as Record<Side, string>;
  return {
    stage: {
      label: p("stage", { round }),
      metres: "{metres}\u00a0m",
      otherStorey: p("otherStorey"),
      loading: t("loading"),
      missing: t("missing"),
      failed: t("failed"),
      retry: p("retry"),
      flat: p("flatNote"),
      unloaded: p("unloadedNote"),
      unknownMap: p("unknownMap"),
      truncated: p("truncated"),
    },
    you: p("you"),
    answer: p.raw("answer") as AnswerWords,
    points: p.raw("points") as PluralLabel,
    shot: p.raw("shot"),
    shotHead: p.raw("shotHead"),
    killedBy: p.raw("killedBy") as RoundLabels["killedBy"],
    headshot: t("headshot"),
    world: t("world"),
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
    noScript: p("noScript"),
    noActions: p("noActions"),
    turn: {
      title: p("turn.title"),
      left: p("turn.left"),
      right: p("turn.right"),
      higher: p("turn.higher"),
      lower: p("turn.lower"),
    },
    playMoment: t("playMoment"),
    chosen: p.raw("chosen"),
    backToProof: p("backToProof"),
    backToMoment: p("backToMoment"),
    momentSoon: t.raw("momentSoon"),
    momentAt: t.raw("momentAt"),
    playback: p("playback"),
    shift: p("shift"),
    space: p("space"),
    play: t("play"),
    pause: t("pause"),
    back: t("back"),
    back5: p("back5"),
    forward: t("forward"),
    forward5: p("forward5"),
    speed: t("speed"),
    views: p("views"),
    viewDeath: p("viewDeath"),
    viewMoment: p("viewMoment"),
    viewFollowYou: p("viewFollowYou"),
    viewFollow: p("viewFollow"),
    viewMap: p("viewMap"),
    viewFlat: p("viewFlat"),
    level: t("level"),
    upper: t("upper"),
    lower: t("lower"),
    freeze: t("freeze"),
    bomb: t("bomb"),
    yourTeam: p("yourTeam"),
    sides,
    chance: p("chance"),
    odds: Object.values(p.raw("odds") as Record<string, string>),
    timeline: t("timeline"),
    noCurve: p("noCurve"),
    scrub: p.raw("scrub"),
    noKills: t("noKills"),
    plants: p.raw("plants"),
    plantsAnywhere: p.raw("plantsAnywhere"),
    defuses: p.raw("defuses"),
    eventKill: p.raw("eventKill"),
    eventDies: p.raw("eventDies"),
    own: p.raw("own") as RoundLabels["own"],
    blast: p("blast"),
    blastKills: p.raw("blastKills"),
    blastKillsYou: p("blastKillsYou"),
    seek: p.raw("seek"),
    seekPoints: p.raw("seekPoints"),
    players: p("players"),
    alive: t.raw("alive"),
    dead: t("dead"),
    health: p("health"),
    credits: p("credits"),
    creditsNote: p("creditsNote"),
    noWinprob: t("winprob.none"),
    model: t.raw("winprob.model"),
    method: t("winprob.method"),
    reading: p("reading"),
    teams: p.raw("teams") as RoundLabels["teams"],
    legendMoment: p("legendMoment"),
    keys: t("keys"),
  };
}
