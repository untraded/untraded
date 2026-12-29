// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// What happened in a round, action by action, and how much each one moved the chance of winning it:
// the list beside the model, the marks on the border, and the figures the page writes. Pure.
import type { Person, ReliefKill, ReliefRound } from "./relief/round";
import { type ReplaySwing, type Side, weaponKind } from "./replay";
import { events, keyMoments, readAt } from "./winprob";

export interface RoundEvent {
  key: string;
  /** `blast`: the bomb exploded, with a row for each player it killed (`kill`), else one alone. */
  kind: "kill" | "plant" | "defuse" | "blast";
  tick: number;
  /** Who did it; null for a death without a killer. */
  by: Person | null;
  kill: ReliefKill | null;
  site: string | null;
  /** The whole points it gave to a side; null when the round has no chance of winning, or when
   * another action of the same instant carries them. */
  move: { side: Side; points: number } | null;
  /** Each player's part in it, in whole points, the largest first: what one side won, or lost, adds
   * up to `move`. */
  credits: { player: string; points: number }[];
  /** One of the three that weighed most on the round. */
  heavy: boolean;
}

/** A chance (0 to 1) as the page writes it: never 0 nor 100 while the round is not decided. */
export function percentOf(chance: number): number {
  if (chance <= 0) return 0;
  if (chance >= 1) return 100;
  return Math.min(99, Math.max(1, Math.round(chance * 100)));
}

/** The same for a side, from the counter-terrorists' chance. It is rounded once, on their side: what
 * one side is written to win, the other is written to lose. */
export function percentFor(side: Side, ct: number): number {
  const percent = percentOf(ct);
  return side === "CT" ? percent : 100 - percent;
}

/** A side's chance just before and just after what happens at a tick, in whole points; null without
 * a model. */
export function chancesFor(
  { winprob, odds }: Pick<ReliefRound, "winprob" | "odds">,
  side: Side,
  tick: number,
): { before: number; after: number } | null {
  if (!winprob) return null;
  const { before, after } = readAt(odds, tick);
  return { before: percentFor(side, before), after: percentFor(side, after) };
}

/** The chances before and after an action, for a side: all that happens on its tick is in them. The
 * explosion decides the round a moment before the deaths it causes: theirs are counted from it. */
export function chancesOf(
  round: Pick<ReliefRound, "winprob" | "odds" | "exploded">,
  side: Side,
  tick: number,
  kill: ReliefKill | null,
): { before: number; after: number } | null {
  const { exploded } = round;
  const here = chancesFor(round, side, tick);
  const from =
    kill && isBlown(kill) && exploded !== null && exploded < tick
      ? chancesFor(round, side, exploded)
      : here;
  return here && from && { before: from.before, after: here.after };
}

/** Killed by the explosion: nobody shot. */
export const isBlown = (kill: ReliefKill) => !kill.attacker && weaponKind(kill.weapon) === "c4";

/** Where a chance stands among the words that say it, from "lost" (0) to "won" (6). */
export function oddsStep(percent: number): number {
  return [1, 10, 35, 66, 91, 100].filter((limit) => percent >= limit).length;
}

/** The kills, the plant, the defuse and the explosion, in order. */
export function roundEvents(round: ReliefRound): RoundEvent[] {
  const { winprob, bomb, players, exploded } = round;
  /** Who planted or defused: someone did, so without a SteamID it is a bot. */
  const person = (id: string | null): Person => {
    if (id === null) return { id: "bot", name: null, side: null, bot: true };
    const found = players.find((p) => p.id === id);
    return { id, name: found?.name ?? null, side: found?.side ?? null };
  };
  const alone = exploded !== null && !round.kills.some(isBlown);
  const bare = [
    ...round.kills.map((kill) => ({
      kind: isBlown(kill) ? ("blast" as const) : ("kill" as const),
      tick: kill.tick,
      by: kill.attacker,
      kill,
      site: null,
    })),
    ...(alone
      ? [{ kind: "blast" as const, tick: exploded, by: null, kill: null, site: null }]
      : []),
    ...bomb.events.flatMap((event) =>
      event.type === "planted" || event.type === "defused"
        ? [
            {
              kind: event.type === "planted" ? ("plant" as const) : ("defuse" as const),
              tick: event.tick,
              by: person(event.player),
              kill: null,
              site: event.site,
            },
          ]
        : [],
    ),
  ].sort((a, b) => a.tick - b.tick);
  const moved = winprob ? events(winprob) : [];
  const heavy = new Set(keyMoments(moved).map((e) => `${e.tick}-${e.event}`));
  const blast = bare.find((event) => event.kind === "blast");
  const shares = winprob ? creditsByKill(round.kills, winprob.swings) : new Map();
  return bare.map((event, i) => {
    // The points of an instant are on its last row. The first deaths of the explosion carry what it
    // decided.
    const chances =
      bare[i + 1]?.tick === event.tick
        ? null
        : chancesOf(round, "CT", event.tick, event.tick === blast?.tick ? blast.kill : null);
    const gain = chances ? chances.after - chances.before : 0;
    const as = event.kind === "blast" ? "kill" : event.kind;
    const helped = moved.find((e) => e.tick === event.tick && e.event === as);
    const side = gain === 0 ? (helped?.gainer ?? event.by?.side ?? "CT") : gain > 0 ? "CT" : "T";
    return {
      ...event,
      key: `${event.tick}-${event.kind}-${event.kill?.victim.id ?? event.by?.id ?? ""}`,
      move: chances && { side, points: Math.abs(gain) },
      credits: sharesOf(
        (event.kill ? shares.get(event.kill) : helped?.credits) ?? [],
        chances && Math.abs(gain),
      ),
      heavy: heavy.has(`${event.tick}-${as}`),
    };
  });
}

/** Beyond this many ways to share the credits of one instant, each goes to its own killer. */
const WAYS = 4096;

/** Whose credits are those of each kill. The replay has them by tick and by player: of several kills
 * on one tick, each is debited to its victim (or to the teammate who killed them), and what the
 * others won adds up to what that victim lost. */
function creditsByKill(kills: ReliefKill[], swings: ReplaySwing[]): Map<ReliefKill, ReplaySwing[]> {
  const found = new Map<ReliefKill, ReplaySwing[]>();
  const all = swings.filter((s) => s.event === "kill");
  for (const tick of new Set(all.map((s) => s.tick))) {
    const here = kills.filter((k) => k.tick === tick);
    const left = all.filter((s) => s.tick === tick).sort((a, b) => a.swing - b.swing);
    const [only] = here;
    if (only && here.length === 1) {
      found.set(only, left.reverse());
      continue;
    }
    const lost = here.flatMap((kill) => {
      const payer = kill.teamKill ? kill.attacker?.id : kill.victim.id;
      const at = left.findIndex((s) => s.player === payer);
      const [debit] = at < 0 ? [] : left.splice(at, 1);
      return debit ? [{ kill, debit }] : [];
    });
    // Each of the others: the kills it may be for, on the other side of the victim.
    const open = left.map((s) => lost.filter(({ debit }) => debit.side !== s.side));
    const given = shareOut(left, open, lost);
    for (const { kill, debit } of lost) {
      const won = left.filter((_, i) => given[i]?.kill === kill);
      found.set(kill, [...won.sort((a, b) => b.swing - a.swing), debit]);
    }
  }
  return found;
}

interface Lost {
  kill: ReliefKill;
  debit: ReplaySwing;
}

/** Which kill each credit is for: the choice where every kill gives what it took. */
function shareOut(credits: ReplaySwing[], open: Lost[][], lost: Lost[]): (Lost | undefined)[] {
  const own = credits.map(
    ({ player }, i) => open[i]?.find(({ kill }) => kill.attacker?.id === player) ?? open[i]?.[0],
  );
  if (open.reduce((ways, some) => ways * Math.max(1, some.length), 1) > WAYS) return own;
  let best = { gap: Number.POSITIVE_INFINITY, given: own };
  const go = (i: number, given: (Lost | undefined)[]) => {
    const credit = credits[i];
    if (credit) {
      const some = open[i] ?? [];
      for (const one of some.length > 0 ? some : [undefined]) go(i + 1, [...given, one]);
      return;
    }
    let gap = 0;
    for (const { kill, debit } of lost) {
      const won = credits.reduce((sum, c, j) => sum + (given[j]?.kill === kill ? c.swing : 0), 0);
      // A suicide gives nothing to anyone.
      const paid = kill.attacker && kill.attacker.id !== debit.player ? -debit.swing : 0;
      gap += Math.abs(won - paid);
    }
    // Two ways that add up as well: a killer has their own kill rather than another's.
    credits.forEach(({ player }, j) => {
      const killer = lost.some(({ kill }) => kill.attacker?.id === player);
      if (killer && given[j]?.kill.attacker?.id !== player) gap += 0.001;
    });
    if (gap < best.gap - 1e-9) best = { gap, given };
  };
  go(0, []);
  return best.given;
}

/** The parts of an action in whole points. Rounded one by one they may add up to another figure than
 * the move written beside them, itself the difference of two whole chances: the points left over go
 * to the parts that rounding cut most. `total` null, or far from the parts (another action shares the
 * instant): each is rounded by itself. */
function sharesOf(swings: ReplaySwing[], total: number | null): RoundEvent["credits"] {
  const share = (side: ReplaySwing[]) => {
    const exact = side.map((c) => Math.abs(c.swing) * 100);
    const sum = exact.reduce((a, b) => a + b, 0);
    if (total === null || Math.abs(sum - total) > 1.5) return exact.map(Math.round);
    const whole = exact.map(Math.floor);
    let left = total - whole.reduce((a, b) => a + b, 0);
    const byCut = exact
      .map((value, i) => ({ i, cut: value - Math.floor(value) }))
      .sort((a, b) => b.cut - a.cut);
    for (const { i } of byCut) {
      if (left <= 0) break;
      whole[i] = (whole[i] ?? 0) + 1;
      left--;
    }
    // Still a point over or under: the largest part has it.
    if (left !== 0 && whole.length > 0) whole[0] = Math.max(0, (whole[0] ?? 0) + left);
    return whole;
  };
  const [won, lost] = [swings.filter((c) => c.swing > 0), swings.filter((c) => c.swing <= 0)];
  const [up, down] = [share(won), share(lost)];
  return [
    ...won.map(({ player }, i) => ({ player, points: up[i] ?? 0 })),
    ...lost.map(({ player }, i) => ({ player, points: -(down[i] ?? 0) })),
  ].filter(({ points }) => points !== 0);
}

/** The side the page calls "your team": the team's own on its pages, else the player's; null when
 * neither is in the round. */
export function ownSide(
  round: Pick<ReliefRound, "players">,
  team: "A" | "B" | null,
  player: string | null,
): Side | null {
  const mine = team && round.players.find((p) => p.states.team === team);
  return (mine || round.players.find((p) => p.id === player))?.side ?? null;
}
