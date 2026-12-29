// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The sentence a round opens on: what its proof says, from what its replay holds and nothing more.
// Each fact missing from the replay makes the sentence shorter, never vaguer. Here are the facts
// and the choice of the words; the words themselves are the messages' (`viewer.page.answer`). Pure.

import { CLOSE } from "./proof-nav";
import {
  aliveAt,
  clockAt,
  isAnswerTo,
  isFull,
  isOwnBot,
  METRE,
  type Moment,
  metresBetween,
  type Person,
  playersAt,
  type ReliefKill,
  type ReliefRound,
} from "./relief/round";
import { type BombEventType, killerless, type Replay, type Side, weaponKind } from "./replay";
import { chancesFor, chancesOf, isBlown } from "./round-events";

/** A death is traded when a teammate kills the killer within this time, in seconds
 * (`trade.window_s` of the metrics). */
export const TRADE_WINDOW = 5;
/** A teammate farther than this from the killer is out of reach of a trade
 * (`trade.opportunity_distance`). */
export const TRADE_REACH = 1300 * METRE;
/** A teammate this close to the player should have traded: the page says what became of them. */
const BESIDE = CLOSE * METRE;
/** How much farther from the killer than from the player a teammate must be for the page to oppose
 * the two distances, in metres: a second and a half of running, about a third of a trade's reach.
 * Below it, "32 m from you but 33 m from your killer" opposes nothing. */
export const FAR_GAP = 10;

/** The sentences that speak to the player, or of them by their name: `viewer.page.answer.you.*` and
 * `viewer.page.answer.them.*`. */
export type Said =
  | "far"
  | "near"
  | "traded"
  | "mateNear"
  | "closeDies"
  | "closeFalls"
  | "closeLives"
  | "mateTraded"
  | "avenged"
  | "avengedAsBot"
  | "mutual"
  | "alone"
  | "killed"
  | "teamKilled"
  | "bomb"
  | "world"
  | "dead"
  | "suicide"
  | "botDies"
  | "kills"
  | "plants"
  | "defuses"
  | "flash"
  | "flashMates"
  | "flashToo"
  | "selfFlash"
  | "selfFlashToo"
  | "toKiller"
  | "state"
  | "from"
  | "slid"
  | "stays"
  | "goesOn"
  | "continues"
  | "opensOnDeath"
  | "opensOnKill";
/** Those that speak of nobody in particular: `viewer.page.answer.all.*`. */
export type SaidOfAll =
  | "other"
  | "dies"
  | "otherDead"
  | "plant"
  | "defuse"
  | "blast"
  | "blastKills"
  | "teamFrom"
  | "teamSlid"
  | "teamStays"
  | "opensOnAction"
  | "opensOnStart"
  | "opensAt";

export type AnswerWords = Record<"you" | "them", Record<Said, string>> & {
  /** `bot`: what a bot is called, inside a sentence. */
  all: Record<SaidOfAll | "bot", string>;
};

export interface Part {
  key: Said | SaidOfAll;
  /** What fills the sentence; null: a bot, which has no name. */
  values: Record<string, string | null>;
}

export interface RoundAnswer {
  /** The answer, sentence by sentence. */
  parts: Part[];
  /** What it cost (or gave) the player's side, in points of chance; null when the round has none. */
  points: number | null;
  shot: {
    weapon: string;
    metres: number | null;
    headshot: boolean;
    /** Who shot, when the sentence is about the teammate, or about two kills. */
    by?: string;
  } | null;
  /** What is left of the round after it. */
  after: Part | null;
}

export interface Question {
  /** The page was opened on a moment to review (`?t=`); else the sentence only says where the
   * round opens. */
  proof: boolean;
  blinds?: Replay["blinds"];
  /** The side whose chance the page writes, for a player who is not in the round. */
  team?: { side: Side; name: string } | undefined;
}

const part = (key: Part["key"], values: Record<string, string | number | null> = {}): Part => ({
  key,
  values: Object.fromEntries(
    Object.entries(values).map(([k, v]) => [k, v === null ? null : String(v)]),
  ),
});

const nameOf = (person: Person) => (person.bot ? null : (person.name ?? "?"));

const whole = (metres: number) => Math.floor(metres);

/** What the page says of an action chosen in the round: who, whom, with what, and what it changed. */
export const answerTo = (round: ReliefRound, moment: Moment, question: Omit<Question, "proof">) =>
  answerOf({ ...round, moment: { ...moment, asked: true } }, { ...question, proof: true });

/** What the page answers at its moment. */
export function answerOf(round: ReliefRound, { proof, blinds = [], team }: Question): RoundAnswer {
  const { moment } = round;
  const none: RoundAnswer = { parts: [], points: null, shot: null, after: null };
  const time = clockAt(round, moment.tick).text;
  if (!proof || !moment.asked) return { ...none, parts: [neutral(round, time)] };

  const mine = round.players.find((p) => p.mine);
  const side = mine?.side ?? null;
  // The moment says which action it is about: the plant chosen in the list stays the plant, even
  // when someone falls on its tick.
  const bomb = moment.kill
    ? undefined
    : round.bomb.events.find(({ tick, type }) => tick === moment.tick && type in DONE);
  const kill =
    moment.kill ?? (bomb ? null : (round.kills.find((k) => k.tick === moment.tick) ?? null));
  const acted = kill !== null || bomb !== undefined;
  const whose = side ?? team?.side ?? null;
  const chances = whose && chancesOf(round, whose, moment.tick, kill);
  const odds: Part[] = [];
  if (chances) {
    const moved = acted && chances.before !== chances.after;
    const early = moved && !(kill && isBlown(kill)) ? secondBefore(round, whose) : null;
    const slid = early !== null && Math.abs(early - chances.before) >= SLID;
    const [own, others] = slid
      ? (["slid", "teamSlid"] as const)
      : moved
        ? (["from", "teamFrom"] as const)
        : (["stays", "teamStays"] as const);
    odds.push(part(side ? own : others, { ...chances, early, team: team?.name ?? "" }));
  }
  const points = chances && acted ? chances.after - chances.before : null;

  if (side && kill && moment.kind === "death") {
    const foe = kill.attacker?.side === other(side) ? kill.attacker : null;
    const trader = traderOf(round, kill, side);
    const together = foe !== null && round.kills.some((k) => isAnswerTo(k, kill));
    const said = deathOf(round, kill, side, trader);
    const parts = together ? [part("mutual", { killer: foe.name ?? "?" })] : [];
    // Killing each other says who killed: only where the teammate was is left to add.
    if (!together || "mate" in said.values) parts.push(said);
    const shot = foe || kill.attacker?.bot ? shotOf(kill) : null;
    const twoShot = together || said.key === "avenged" || said.key === "avengedAsBot";
    return {
      parts: [...parts, ...odds],
      points,
      shot:
        shot && foe && (twoShot || "mate" in said.values) ? { ...shot, by: foe.name ?? "?" } : shot,
      after: foe && goesOn(round, side, isDown(round, foe, kill.tick) ? null : (foe.name ?? "?")),
    };
  }
  if (side && kill && isOwnBot(kill, round.me)) {
    return { ...none, parts: [part("botDies"), ...odds], points };
  }
  if (side && kill && kill.attacker?.id === mine?.id) {
    return {
      parts: [part("kills", { victim: nameOf(kill.victim) }), ...odds],
      points,
      shot: shotOf(kill),
      after: goesOn(round, side, null),
    };
  }
  const parts = kill
    ? othersKill(round, kill, side)
    : bomb
      ? bombSaid(round, bomb)
      : flashOf(round, blinds);
  if (parts.length === 0) {
    if (!side) return { ...none, parts: [part("opensAt", { time })] };
    const alive = countOf(round, moment.tick);
    parts.push(
      alive
        ? part("state", { time, mine: alive[side], theirs: alive[other(side)] })
        : part("opensAt", { time }),
    );
  }
  // What a teammate or an opponent killed with; nobody shot a player who fell or was blown up.
  const shot = kill?.attacker ? shotOf(kill) : null;
  return { ...none, parts: [...parts, ...odds], points: points || null, shot };
}

/** From this many points, what the chance lost or won in the second before the moment is said too:
 * the shots of a duel move it before its kill does, and the gauge showed it then. */
const SLID = 2;

/** The chance the page showed a second before the moment, in whole points. */
const secondBefore = (round: ReliefRound, side: Side): number | null =>
  chancesFor(round, side, round.moment.tick - round.tickrate)?.after ?? null;

/** What the bomb did, and in which words when it is not the player's doing. */
const DONE: Partial<Record<BombEventType, SaidOfAll>> = {
  planted: "plant",
  defused: "defuse",
  exploded: "blast",
};

function bombSaid(round: ReliefRound, { type, player }: Replay["bomb"]["events"][number]): Part[] {
  const key = DONE[type];
  if (!key) return [];
  if (type === "exploded") return [part(key)];
  // Someone did it: without a SteamID, a bot.
  if (player === null) return [part(key, { player })];
  const by = round.players.find((p) => p.id === player);
  if (!by) return [];
  return [
    by.mine ? part(type === "planted" ? "plants" : "defuses") : part(key, { player: by.name }),
  ];
}

function shotOf(kill: ReliefKill): RoundAnswer["shot"] {
  // A grenade's kill has no distance that means something, nor a head.
  const gun = weaponKind(kill.weapon) === null && kill.weapon !== "world";
  return {
    weapon: kill.weapon,
    metres: gun && kill.from && kill.at ? whole(metresBetween(kill.from, kill.at)) : null,
    headshot: gun && kill.headshot,
  };
}

/** Whether a victim is this player, or the bot they had taken over. */
const isOf = (victim: Person, player: Person | null) =>
  player !== null && (victim.id === player.id || victim.driver === player.id);

const windowOf = (round: ReliefRound, tick: number) => tick + TRADE_WINDOW * round.tickrate;

/** The kill that trades a death, as `trade.untraded_deaths` counts it: the killer killed by the
 * victim's team within the window, both ends included. The victim's own grenade counts, or the bot
 * they took over, but not on the same tick. The death of a bot the killer had taken over is
 * nobody's: it trades nothing. */
function traderOf(round: ReliefRound, kill: ReliefKill, side: Side): ReliefKill | null {
  return (
    round.kills.find(
      (k) =>
        k.victim.id === kill.attacker?.id &&
        k.tick >= kill.tick &&
        k.tick <= windowOf(round, kill.tick) &&
        k.attacker?.side === side &&
        (k.attacker.id !== kill.victim.id || k.tick > kill.tick),
    ) ?? null
  );
}

/** Whether the killer is dead by the end of the window, whoever or whatever killed them, and even
 * before (a grenade outlives who threw it): the page does not say they live. */
const isDown = (round: ReliefRound, killer: Person, tick: number): boolean =>
  round.kills.some((k) => isOf(k.victim, killer) && k.tick <= windowOf(round, tick));

/** Whether the killer falls in time without a trade the metric counts: to a bot, of which team the
 * replay does not say, or in the place of a bot. That nobody trades would then read as wrong. */
const isUnclear = (round: ReliefRound, { tick, attacker }: ReliefKill): boolean =>
  round.kills.some(
    (k) =>
      isOf(k.victim, attacker) &&
      (k.attacker?.bot || k.victim.bot) &&
      k.attacker?.id !== k.victim.id &&
      k.tick >= tick &&
      k.tick <= windowOf(round, tick),
  );

/** What to say of a death nobody is named for. */
const LONE = { bomb: "bomb", world: "world", bot: "dead", unknown: "dead" } as const;

/** How the player died, and who could answer. */
function deathOf(
  round: ReliefRound,
  kill: ReliefKill,
  side: Side,
  trader: ReliefKill | null,
): Part {
  const { attacker, victim, from } = kill;
  if (!attacker) return part(LONE[killerless(kill.weapon)]);
  // Of which team, and who was near to answer: the replay does not say.
  if (attacker.bot) return part("killed", { killer: null });
  if (attacker.id === victim.id) return part("suicide");
  const killer = attacker.name ?? "?";
  if (attacker.side === side) return part("teamKilled", { killer });
  const seconds = trader && Math.max(1, Math.ceil((trader.tick - kill.tick) / round.tickrate));
  if (trader?.attacker?.id === victim.id) {
    // Dead, the player only kills with what they had thrown, or with a bot they took over.
    const thrown = weaponKind(trader.weapon) !== null && weaponKind(trader.weapon) !== "knife";
    return part(thrown ? "avenged" : "avengedAsBot", { killer, seconds });
  }
  if (round.death?.why === "alone") return part("alone", { killer });
  const mate = round.death?.mate;
  if (!mate || (!trader && isUnclear(round, kill))) return part("killed", { killer });
  const values = { mate: mate.name, metres: whole(mate.metres) };
  // Close enough to the player and yet much farther from the killer: both distances are said, which
  // alone tell why nobody trades. That nobody could, the replay does not say.
  const apart = from && metresBetween(mate.at, from);
  const gap = apart === null ? 0 : whole(apart) - values.metres;
  if (
    !trader &&
    apart !== null &&
    apart > TRADE_REACH &&
    mate.metres <= TRADE_REACH &&
    gap >= FAR_GAP
  ) {
    return part("far", { ...values, killer: whole(apart) });
  }
  // Without the whole team, a bot may have been nearer: where the mate is, not that they are the
  // closest.
  const known = round.death?.full === true;
  if (trader) {
    return part(known ? "traded" : "mateTraded", {
      ...values,
      trader: trader.attacker?.name ?? "?",
      seconds,
    });
  }
  const why = mate.metres <= BESIDE ? besideOf(round, kill, mate.id) : null;
  return why
    ? part(why.key, { ...values, killer, seconds: why.seconds })
    : part(known ? "near" : "mateNear", values);
}

/** What became of a teammate who was beside the player and did not trade: they die in the time of a
 * trade, or live through it without killing the killer. Null when the replay does not make it
 * certain. */
function besideOf(
  round: ReliefRound,
  { tick, attacker }: ReliefKill,
  mate: string,
): { key: "closeDies" | "closeFalls" | "closeLives"; seconds: number } | null {
  const until = Math.min(windowOf(round, tick), round.end);
  const fell = round.kills.find((k) => k.victim.id === mate && k.tick >= tick);
  if (fell && fell.tick <= until) {
    const seconds = Math.floor((fell.tick - tick) / round.tickrate);
    return { key: seconds < 1 ? "closeFalls" : "closeDies", seconds };
  }
  const gone = round.players.find((p) => p.id === mate)?.goneAt ?? null;
  const seen = !round.truncated || (round.ticks.at(-1) ?? 0) >= until;
  const lives = attacker !== null && !isDown(round, attacker, tick);
  return seen && lives && (gone === null || gone > until)
    ? { key: "closeLives", seconds: 0 }
    : null;
}

/** Someone else's kill; when a teammate falls, how far the player was from the killer. */
function othersKill(round: ReliefRound, kill: ReliefKill, side: Side | null): Part[] {
  const { attacker, victim, from } = kill;
  if (!attacker) {
    const falls = killerless(kill.weapon) === "world" ? "dies" : "otherDead";
    return [part(isBlown(kill) ? "blastKills" : falls, { victim: nameOf(victim) })];
  }
  if (attacker.id === victim.id) return [part("otherDead", { victim: nameOf(victim) })];
  const said = [part("other", { attacker: nameOf(attacker), victim: nameOf(victim) })];
  const me = playersAt(round, kill.tick).find((p) => p.player.mine);
  if (from && side && victim.side === side && attacker.side !== side && me?.state === "alive") {
    said.push(part("toKiller", { metres: whole(metresBetween(me, from)) }));
  }
  return said;
}

/** Who the player's flash blinded at the moment: what it cost first, their teammates then
 * themselves, before the opponents. */
function flashOf(round: ReliefRound, blinds: Replay["blinds"]): Part[] {
  const hit = blinds.filter(
    ({ flasher, tick }) =>
      flasher !== null && flasher === round.me && Math.abs(tick - round.moment.tick) <= 1,
  );
  const side = round.players.find((p) => p.mine)?.side;
  const said = (who: (player: ReliefRound["players"][number]) => boolean) => {
    const list = hit.flatMap(({ victim, duration }) => {
      const found = round.players.find((p) => p.id === victim);
      return found && who(found) ? [{ name: found.name, duration }] : [];
    });
    if (list.length === 0) return null;
    return {
      names: list.map(({ name }) => name).join(", "),
      seconds: Math.max(1, Math.round(Math.max(...list.map((b) => b.duration)))),
    };
  };
  const mates = said((p) => !p.mine && p.side === side);
  const self = said((p) => p.mine);
  const foes = said((p) => p.side !== side);
  const parts: Part[] = [];
  if (mates) parts.push(part("flashMates", mates));
  if (self) parts.push(part(mates ? "selfFlashToo" : "selfFlash", { seconds: self.seconds }));
  if (foes) parts.push(part(parts.length > 0 ? "flashToo" : "flash", foes));
  return parts;
}

const other = (side: Side): Side => (side === "CT" ? "T" : "CT");

/** How many are left on each side; null when a side may count a bot, which the replay leaves out. */
const countOf = (round: ReliefRound, tick: number) =>
  isFull(round, "CT", tick) && isFull(round, "T", tick) ? aliveAt(round, tick) : null;

/** Who is left once it is done, and the killer if they still stand; nothing when a side has nobody,
 * or an unknown number, nor once the round is over (the time, the explosion, the defusal). */
function goesOn(round: ReliefRound, side: Side, killer: string | null): Part | null {
  if (round.moment.tick >= round.ended) return null;
  const alive = countOf(round, round.moment.tick);
  if (!alive) return null;
  const [mine, theirs] = [alive[side], alive[other(side)]];
  if (mine === 0 || theirs === 0) return null;
  return killer === null
    ? part("continues", { mine, theirs })
    : part("goesOn", { killer, mine, theirs });
}

/** Without a proof: where the round opens, and nothing about it. */
function neutral(round: ReliefRound, time: string): Part {
  const { moment, me } = round;
  if (moment.asked) return part("opensAt", { time });
  if (moment.kind === "death") return part("opensOnDeath", { time });
  if (moment.kind === "kill" && me !== null && moment.kill?.attacker?.id === me) {
    return part("opensOnKill", { time });
  }
  return moment.kind === "tick" && moment.tick <= round.freezeEnd
    ? part("opensOnStart")
    : part("opensOnAction", { time });
}

export const fill = (template: string, values: Record<string, string>) =>
  template.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? "");

export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** `fill`, where null is a bot: its words take a capital at the start of the sentence. */
export const fillWho = (template: string, values: Record<string, string | null>, bot: string) =>
  template.replace(/\{(\w+)\}/g, (_, key: string, at: number) =>
    values[key] === null ? (at === 0 ? capital(bot) : bot) : (values[key] ?? ""),
  );

/** A part in words: to the player when `name` is null, else of the player it names. */
export function sayPart({ key, values }: Part, words: AnswerWords, name: string | null): string {
  const said: Record<string, string> = {
    ...words.all,
    ...(name === null ? words.you : words.them),
  };
  return fillWho(said[key] ?? "", { name: name ?? "", ...values }, words.all.bot);
}

export const sayAnswer = (answer: RoundAnswer, words: AnswerWords, name: string | null) =>
  answer.parts.map((one) => sayPart(one, words, name)).join(" ");
