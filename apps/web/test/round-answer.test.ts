// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import english from "../messages/en.json";
import french from "../messages/fr.json";
import { METRE, momentOf, type Opening } from "../src/lib/relief/round";
import type { Replay, ReplayKill } from "../src/lib/replay";
import {
  type AnswerWords,
  answerOf,
  answerTo,
  type Question,
  sayAnswer,
  sayPart,
} from "../src/lib/round-answer";
import { DEATH, full, kill, player, RATE, roundOf } from "./relief-fixture";

const FR: AnswerWords = french.viewer.page.answer;
const EN: AnswerWords = english.viewer.page.answer;
/** The chances of a round that turns at the player's death: 17 % before it, 6 % after. */
const winprob: Replay["winprob"] = {
  model: "v1",
  ticks: [640, DEATH - 2 * RATE, DEATH, DEATH, 2560],
  p_ct: [0.5, 0.17, 0.17, 0.06, 0],
  swings: [
    { tick: DEATH, event: "kill", player: "t1", side: "T", swing: 0.11 },
    { tick: DEATH, event: "kill", player: "me", side: "CT", swing: -0.11 },
  ],
};
const PROOF: Opening = { me: "me", start: DEATH - 5 * RATE, event: DEATH };
const me = player("me", "CT", [0, 0, 0], DEATH);
const t1 = player("t1", "T", [500, 0, 0]);
/** 50.8 m from the player, and out of reach of the killer. */
const away = player("Kestrel", "CT", [-2000, 0, 0]);

function answer(
  change: Partial<Replay> = {},
  opening: Opening = PROOF,
  question: Partial<Question> = {},
) {
  // Five on each side, unless the test says who is missing.
  return answerOf(roundOf(full({ winprob, ...change }), opening), { proof: true, ...question });
}
const say = (found: ReturnType<typeof answer>, words = FR, name: string | null = null) =>
  sayAnswer(found, words, name).replaceAll("\u00a0", " ");

describe("the sentence of a proof", () => {
  it("names the closest teammate, the distance and the chance before and after", () => {
    const found = answer({ players: [me, away, t1] });
    expect(say(found)).toBe(
      "name of Kestrel, ton coéquipier le plus proche, est à 50 m, et personne ne te trade. Tes chances passent de 17 à 6 %.",
    );
    expect(say(found, EN)).toBe(
      "name of Kestrel, your closest teammate, is 50 m away, and nobody trades you. Your chances go from 17 to 6%.",
    );
    expect(found.points).toBe(-11);
    // The sentence is about the teammate: who shot is said with the weapon.
    expect(found.shot).toEqual({
      weapon: "ak47",
      metres: 12,
      headshot: true,
      by: "name of t1",
    });
    expect(found.after && sayPart(found.after, FR, null)).toBe(
      "name of t1 reste en vie, et ton équipe continue à 1 contre 1.",
    );
  });

  it("says both distances when the mate is beside the player but far from the killer", () => {
    // 2 m from the player, 50 m from the killer: only the second tells why nobody trades.
    const beside = player("Kestrel", "CT", [100, 0, 0]);
    const far = player("t1", "T", [2100, 0, 0]);
    const kills = [kill(DEATH, "t1", "me", [0, 0, 0], [2100, 0, 0])];
    const found = answer({ winprob: null, players: [me, beside, far], kills });
    const all = [say(found), say(found, EN), say(found, FR, "Vireo"), say(found, EN, "Vireo")].map(
      (said) => said.replace("name of ", ""),
    );
    expect(all).toEqual([
      "Kestrel est à 2 m de toi, mais à 50 m de ton tueur, et personne ne te trade.",
      "Kestrel is 2 m from you but 50 m from your killer, and nobody trades you.",
      "Kestrel est à 2 m de Vireo, mais à 50 m du tueur, et personne ne trade.",
      "Kestrel is 2 m from Vireo but 50 m from the killer, and nobody trades.",
    ]);
    // A gap nobody would call one: the plain sentence. 10 m apart as they are read, both are said.
    const apart = (mate: number, killer: number) => {
      const near = player("Kestrel", "CT", [mate / METRE, 0, 0]);
      const shooter = player("t1", "T", [(mate + killer) / METRE, 0, 0]);
      const from: [number, number, number] = [(mate + killer) / METRE, 0, 0];
      const shot = [kill(DEATH, "t1", "me", [0, 0, 0], from)];
      return say(answer({ winprob: null, players: [me, near, shooter], kills: shot }));
    };
    const plain = (metres: number) =>
      `name of Kestrel, ton coéquipier le plus proche, est à ${metres} m, et personne ne te trade.`;
    expect(apart(32.9, 33.9)).toBe(plain(32));
    expect(apart(29.5, 34.5)).toBe(plain(29));
    expect(apart(25.5, 34.5)).toBe(plain(25));
    expect(apart(24.5, 34.5)).toMatch(/est à 24 m de toi, mais à 34 m de ton tueur/);
    // From afar all the same: the trade is what is said.
    const late = kill(DEATH + RATE, "Kestrel", "t1", [2100, 0, 0]);
    const traded = answer({ players: [me, beside, far], kills: [...kills, late] });
    expect(say(traded)).toContain("te trade en 1 s.");
  });

  it("never says that nobody could trade", () => {
    for (const { you, them } of [FR, EN]) {
      for (const said of [...Object.values(you), ...Object.values(them)]) {
        expect(said).not.toMatch(/peut te trader|can trade|possible/);
      }
    }
    expect(say(answer({ players: [me, away, t1] }))).toMatch(
      /est à 50 m, et personne ne te trade\. Tes chances/,
    );
    // Nor when the replay does not say where the shot came from.
    const unseen = [kill(DEATH, "t1", "me", [0, 0, 0], null)];
    const found = answer({ players: [me, away, t1], kills: unseen });
    expect(say(found)).toMatch(/est à 50 m, et personne ne te trade\./);
    expect(found.shot?.metres).toBeNull();
  });

  it("says who traded, and only within the window", () => {
    const traded = (after: number) =>
      answer({
        kills: [
          kill(DEATH, "t1", "me", [0, 0, 0]),
          kill(DEATH + after * RATE, "far", "t1", [500, 0, 0]),
        ],
      });
    expect(say(traded(2))).toContain("name of far te trade en 2 s.");
    expect(traded(2).after?.key).toBe("continues");
    expect(say(traded(6))).toContain("personne ne te trade.");
  });

  it("says what became of a teammate who was close and did not trade", () => {
    const close = player("Kestrel", "CT", [200, 0, 0]);
    const all = (change: Partial<Replay> = {}) => {
      const found = answer({ winprob: null, players: [me, close, t1], ...change });
      return [say(found), say(found, EN), say(found, FR, "Vireo"), say(found, EN, "Vireo")];
    };
    const death = kill(DEATH, "t1", "me", [0, 0, 0]);
    const falls = (after: number) => ({
      kills: [death, kill(DEATH + after * RATE, "t1", "Kestrel", [200, 0, 0])],
    });
    expect(all(falls(1.5))).toEqual([
      "name of Kestrel, à 5 m de toi, meurt 1 s après, et personne ne te trade.",
      "name of Kestrel, 5 m from you, dies 1 s later, and nobody trades you.",
      "name of Kestrel, à 5 m de Vireo, meurt 1 s après, et personne ne trade.",
      "name of Kestrel, 5 m from Vireo, dies 1 s later, and nobody trades.",
    ]);
    expect(all(falls(0.4))).toEqual([
      "name of Kestrel, à 5 m de toi, meurt dans la même seconde, et personne ne te trade.",
      "name of Kestrel, 5 m from you, dies within the same second, and nobody trades you.",
      "name of Kestrel, à 5 m de Vireo, meurt dans la même seconde, et personne ne trade.",
      "name of Kestrel, 5 m from Vireo, dies within the same second, and nobody trades.",
    ]);
    const lives = [
      "name of Kestrel est à 5 m de toi, mais ne tue pas name of t1 à temps : personne ne te trade.",
      "name of Kestrel is 5 m from you but does not kill name of t1 in time: nobody trades you.",
      "name of Kestrel est à 5 m de Vireo, mais ne tue pas name of t1 à temps : personne ne trade.",
      "name of Kestrel is 5 m from Vireo but does not kill name of t1 in time: nobody trades.",
    ];
    expect(all()).toEqual(lives);
    // Dead after the window, or killing the killer after it: too late all the same.
    expect(all(falls(6))).toEqual(lives);
    const late = { kills: [death, kill(DEATH + 6 * RATE, "Kestrel", "t1", [500, 0, 0])] };
    expect(all(late)).toEqual(lives);
  });

  it("does not say what became of them when the replay does not make it certain", () => {
    const plain = /^name of Kestrel(, ton coéquipier le plus proche,)? est à 5 m, et personne/;
    const close = player("Kestrel", "CT", [200, 0, 0]);
    const death = kill(DEATH, "t1", "me", [0, 0, 0]);
    // They leave before the end of the window; the replay stops there; the killer falls by himself.
    const left = player("Kestrel", "CT", (tick) => (tick < DEATH + RATE ? [200, 0, 0] : null));
    expect(say(answer({ winprob: null, players: [me, left, t1] }))).toMatch(plain);
    const long = { end_tick: 9000 };
    const cut = full({ winprob: null, players: [me, close, t1], ...long });
    const ticks = cut.ticks ?? roundOf().ticks;
    const until = ticks.findIndex((tick) => tick >= DEATH + RATE);
    const short = answerOf(roundOf({ ...cut, ticks: ticks.slice(0, until) }, PROOF), {
      proof: true,
    });
    expect(say(short)).toMatch(plain);
    const fell = { ...kill(DEATH + RATE, null, "t1", [500, 0, 0], null), weapon: "world" };
    const gone = answer({ winprob: null, players: [me, close, t1], kills: [death, fell] });
    expect(say(gone)).toMatch(plain);
  });

  it("says what the second before already cost, which the gauge showed", () => {
    const duel = (early: number, before: number) => ({
      model: "v1",
      ticks: [640, DEATH - 2 * RATE, DEATH, DEATH, 2560],
      p_ct: [0.5, early, before, 0.06, 0],
      swings: winprob?.swings ?? [],
    });
    const players = [me, away, t1];
    const found = answer({ winprob: duel(0.25, 0.17), players });
    expect(say(found)).toMatch(
      /Tes chances passent de 25 à 17 % dans la seconde d'avant, puis à 6 %\.$/,
    );
    expect(say(found, EN)).toMatch(
      /Your chances go from 25 to 17% in the second before, then to 6%\.$/,
    );
    expect(say(found, EN, "Vireo")).toMatch(/from 25 to 17% in the second before, then to 6%\.$/);
    // The figure is the death's own.
    expect(found.points).toBe(-11);
    // A point is no more than the clock takes.
    expect(say(answer({ winprob: duel(0.18, 0.17), players }))).toMatch(/passent de 17 à 6 %\.$/);
  });

  it("says that the player's own grenade avenges them, within the window", () => {
    const avenged = (after: number, weapon = "inferno", players = [me, away, t1]) =>
      answer({
        winprob: null,
        players,
        kills: [
          kill(DEATH, "t1", "me", [0, 0, 0]),
          { ...kill(DEATH + after * RATE, "me", "t1", [500, 0, 0], null), weapon },
        ],
      });
    const found = avenged(2);
    expect([say(found), say(found, EN), say(found, FR, "Vireo"), say(found, EN, "Vireo")]).toEqual([
      "name of t1 te tue, et ta propre grenade te venge en 2 s.",
      "name of t1 kills you, and your own grenade avenges you within 2 s.",
      "name of t1 tue Vireo, et une grenade de Vireo venge sa mort en 2 s.",
      "name of t1 kills Vireo, whose own grenade avenges them within 2 s.",
    ]);
    // Two of them shot: the weapon written beside is the killer's.
    expect(found.shot?.by).toBe("name of t1");
    expect(avenged(3, "ak47").shot?.by).toBe("name of t1");
    expect(found.after?.key).toBe("continues");
    expect(say(avenged(5, "hegrenade"))).toContain("te venge en 5 s.");
    expect(say(avenged(5 + 1 / RATE))).toContain("personne ne te trade.");
    // The last one alive too.
    expect(say(avenged(2, "inferno", [me, t1]))).toBe(say(found));
    // A gun, once dead: the bot they took over.
    expect(say(avenged(3, "ak47"))).toBe(
      "name of t1 te tue, et tu te venges en 3 s à la place d'un bot.",
    );
  });

  it("says that the player and their killer kill each other, which trades nothing", () => {
    const death = kill(DEATH, "t1", "me", [0, 0, 0]);
    const back = kill(DEATH, "me", "t1", [500, 0, 0], [0, 0, 0]);
    const t2 = player("t2", "T", [900, 0, 0]);
    // Whichever the replay lists first.
    for (const kills of [
      [death, back],
      [back, death],
    ]) {
      const found = answer({ winprob: null, players: [me, away, t1, t2], kills });
      expect([say(found), say(found, EN), say(found, FR, "Vireo")]).toEqual([
        "name of t1 et toi, vous vous tuez en même temps. name of Kestrel, ton coéquipier le plus proche, est à 50 m, et personne ne te trade.",
        "name of t1 and you kill each other at the same time. name of Kestrel, your closest teammate, is 50 m away, and nobody trades you.",
        "Vireo et name of t1 se tuent en même temps. name of Kestrel, son coéquipier le plus proche, est à 50 m quand Vireo meurt, et personne ne trade.",
      ]);
      expect(found.after && sayPart(found.after, FR, null)).toBe(
        "Ton équipe continue à 1 contre 1.",
      );
      const alone = answer({ winprob: null, players: [me, t1, t2], kills });
      expect(say(alone)).toBe("name of t1 et toi, vous vous tuez en même temps.");
      expect(alone.shot?.by).toBe("name of t1");
    }
    // Their own kill, chosen in the list, stays that kill.
    const round = roundOf(
      full({ winprob: null, players: [me, away, t1, t2], kills: [death, back] }),
    );
    const own = round.kills.find((k) => k.attacker?.id === "me") ?? null;
    expect(say(answerTo(round, momentOf(round, own, DEATH), {}))).toBe("Tu tues name of t1.");
  });

  it("never says that a dead killer lives, whatever killed them", () => {
    const fallen = (tick: number, by: string | null, weapon: string) =>
      answer({
        players: [me, away, t1, player("t2", "T", [900, 0, 0])],
        kills: [
          kill(DEATH, "t1", "me", [0, 0, 0]),
          { ...kill(tick, by, "t1", [500, 0, 0], null), weapon },
        ],
      });
    // A fall, their own teammate, or dead before their grenade killed.
    for (const found of [
      fallen(DEATH + RATE, null, "world"),
      fallen(DEATH + RATE, "t2", "ak47"),
      fallen(DEATH - RATE, "far", "ak47"),
    ]) {
      expect(say(found)).toContain("personne ne te trade.");
      expect(found.after?.key).toBe("continues");
    }
  });

  it("is shorter when the replay says less", () => {
    const bare = answer({ winprob: null, players: [me, away, t1] });
    expect(say(bare)).toBe(
      "name of Kestrel, ton coéquipier le plus proche, est à 50 m, et personne ne te trade.",
    );
    expect(bare.points).toBeNull();
    const ghost = player("ghost", "CT", () => null);
    expect(say(answer({ winprob: null, players: [me, ghost, t1] }))).toBe("name of t1 te tue.");
    const alone = answer({ winprob: null, players: [me, t1] });
    expect(say(alone)).toBe("name of t1 te tue alors que tes coéquipiers sont déjà morts.");
    // Nobody is left to go on.
    expect(alone.after).toBeNull();
  });

  it("leaves the teammate out of a question about something else", () => {
    const found = answer({ players: [me, away, t1] }, { ...PROOF, distance: false });
    expect(say(found)).toBe("name of t1 te tue. Tes chances passent de 17 à 6 %.");
  });

  it("tells the deaths without an opponent", () => {
    const died = (attacker: string | null, weapon: string) =>
      say(
        answer({
          winprob: null,
          kills: [{ ...kill(DEATH, attacker, "me", [0, 0, 0], null), weapon }],
        }),
      );
    expect(died(null, "planted_c4")).toBe("La bombe te tue.");
    expect(died(null, "world")).toBe("Tu meurs d'une chute ou du décor.");
    // Someone without a SteamID held the gun: a bot. A fire may be of a player who left.
    expect(died(null, "ak47")).toBe("Un bot te tue.");
    expect(died(null, "knife_t")).toBe("Un bot te tue.");
    expect(died(null, "inferno")).toBe("Tu meurs.");
    expect(died(null, "a_new_weapon")).toBe("Tu meurs.");
    expect(died("me", "hegrenade")).toBe("Tu te tues.");
    expect(died("far", "ak47")).toBe("name of far, de ton équipe, te tue.");
  });

  it("does not count a side that may have a bot, nor call it dead", () => {
    const short = (missing: string, players = [me, away, t1], more: ReplayKill[] = []) => {
      const change = full({ winprob: null, players });
      return answerOf(
        roundOf(
          {
            ...change,
            players: change.players?.filter((p) => p.steamid !== missing) ?? [],
            kills: [...(change.kills ?? []), ...more],
          },
          PROOF,
        ),
        { proof: true },
      );
    };
    // One of the player's team is missing: a bot may stand nearer. The page says where the mate is,
    // and never that they are the closest.
    expect(say(short("CT 0"))).toBe("name of Kestrel est à 50 m, et personne ne te trade.");
    expect(say(short("CT 0"), EN)).toBe("name of Kestrel is 50 m away, and nobody trades you.");
    expect(say(short("CT 0"), FR, "Vireo")).toBe(
      "name of Kestrel est à 50 m quand Vireo meurt, et personne ne trade.",
    );
    expect(say(short("CT 0"), EN, "Vireo")).toBe(
      "name of Kestrel is 50 m away when Vireo dies, and nobody trades.",
    );
    const traded = [kill(DEATH + RATE, "Kestrel", "t1", [500, 0, 0])];
    expect(say(short("CT 0", [me, away, t1], traded))).toBe(
      "name of Kestrel est à 50 m. name of Kestrel te trade en 1 s.",
    );
    expect(say(short("nobody"))).toContain("ton coéquipier le plus proche");
    expect(say(short("CT 0", [me, t1]))).toBe("name of t1 te tue.");
    // On either side, how many are left is not known.
    for (const id of ["CT 0", "T 0"]) expect(short(id).after).toBeNull();
    expect(short("nobody").after?.key).toBe("goesOn");
    const flash = answerOf(
      roundOf({ winprob: null, kills: [] }, { me: "me", start: 640, event: 960 }),
      { proof: true },
    );
    expect(say(flash)).toBe("Le round s'ouvre à 1:50.");
  });

  it("counts one death a player, and says whose the bot was that they then blew up", () => {
    const kills = [
      kill(900, "t1", "me", [0, 0, 0]),
      { ...kill(DEATH, "me", "me", [90, 0, 0]), weapon: "hegrenade" },
    ];
    const seenBy = (id: string) => roundOf(full({ kills, players: [me, away, t1] }), { me: id });
    const about = (id: string) => {
      const round = seenBy(id);
      return answerTo(round, momentOf(round, round.kills.at(-1) ?? null, DEATH), {});
    };
    expect(say(about("me"))).toBe("Le bot que tu avais repris meurt.");
    expect(say(about("me"), EN)).toBe("The bot you had taken over dies.");
    expect(say(about("me"), FR, "Vireo")).toBe("Le bot que Vireo avait repris meurt.");
    expect(about("me")).toMatchObject({ shot: null, after: null });
    expect(say(about("Kestrel"))).toBe("Un bot meurt.");
    // The page opens on their death, not on the bot's.
    expect(seenBy("me").death?.tick).toBe(900);
    expect(seenBy("me").moment).toMatchObject({ kind: "death", tick: 900 });
    // Without a bot, it is a suicide.
    const own = answer({ winprob: null, kills: [{ ...kill(DEATH, "me", "me", [0, 0, 0]) }] });
    expect(say(own)).toBe("Tu te tues.");
    // A killer whose bot then falls was not traded for it.
    const fallen = [
      kill(700, "far", "t1", [500, 0, 0]),
      kill(DEATH, "t1", "me", [0, 0, 0]),
      kill(DEATH + RATE, "t1", "t1", [500, 0, 0]),
    ];
    expect(say(answer({ winprob: null, kills: fallen, players: [me, away, t1] }))).toContain(
      "personne ne te trade",
    );
  });

  it("says a bot in its place, without a distance to it nor a sentence it cannot prove", () => {
    const shot = answer({ kills: [kill(DEATH, null, "me", [0, 0, 0], null)] });
    expect(say(shot, EN)).toBe("A bot kills you. Your chances go from 17 to 6%.");
    expect(say(shot, FR, "Vireo")).toMatch(/^Un bot tue Vireo\. /);
    expect(shot).toMatchObject({ shot: { weapon: "ak47", metres: null }, after: null });

    const mine = answer({ kills: [kill(DEATH, "me", null, null, [0, 0, 0])] });
    expect(say(mine)).toBe("Tu tues un bot. Tes chances passent de 17 à 6 %.");
    expect(mine.shot?.metres).toBeNull();
    const theirs = answer({ kills: [kill(DEATH, "t1", null, null)], winprob: null });
    expect(say(theirs)).toBe("name of t1 tue un bot.");
    expect(theirs.shot?.metres).toBeNull();
    const burnt = { ...kill(DEATH, null, "far", [100, 0, 0], null), weapon: "inferno" };
    expect(say(answer({ kills: [burnt], winprob: null }))).toBe("name of far meurt.");

    // A bot kills the killer: they did not live, and somebody may have traded.
    const after = kill(DEATH + RATE, null, "t1", [500, 0, 0], null);
    const avenged = answer({ kills: [kill(DEATH, "t1", "me", [0, 0, 0]), after], winprob: null });
    expect(say(avenged)).toBe("name of t1 te tue.");
    expect(avenged.after?.key).toBe("continues");
    // The killer played a bot after their own death: its death is nobody's, and the metric counts
    // no trade. Nor does the page say that nobody trades.
    const second = [
      kill(900, "far", "t1", [500, 0, 0]),
      kill(DEATH, "t1", "me", [0, 0, 0]),
      kill(DEATH + RATE, "far", "t1", [500, 0, 0]),
    ];
    const twice = answer({ kills: second, winprob: null });
    expect(say(twice)).toBe("name of t1 te tue.");
    expect(twice.after?.key).not.toBe("goesOn");
  });

  it("speaks of the player by their name when they are not the reader", () => {
    const found = answer({ players: [me, away, t1] });
    expect(say(found, FR, "Vireo")).toBe(
      "name of Kestrel, son coéquipier le plus proche, est à 50 m quand Vireo meurt, et personne ne trade. Les chances de son équipe passent de 17 à 6 %.",
    );
    const own = answer({}, { ...PROOF, me: "t1" });
    expect(say(own, EN, "Pike")).toBe(
      "Pike kills name of me. Their team's chances go from 83 to 94%.",
    );
    expect(own.points).toBe(11);
  });

  it("says how far the player was when a teammate falls", () => {
    const kills = [kill(1000, "t1", "far", [100, 0, 0]), kill(DEATH, "t1", "me", [0, 0, 0])];
    const found = answer({ kills }, { me: "me", start: 700, event: 1000 });
    expect(say(found)).toBe(
      "name of t1 tue name of far. Tu es à 12 m du tueur. Tes chances sont de 50 %.",
    );
  });

  it("speaks of the event the link names, not of the player's death just after it", () => {
    const last = kill(DEATH - 20, "t1", "far", [100, 0, 0]);
    const kills = [last, kill(DEATH, "t1", "me", [0, 0, 0])];
    const opening = { me: "me", start: 900, event: DEATH - 20 };
    expect(say(answer({ kills, winprob: null }, opening))).toBe(
      "name of t1 tue name of far. Tu es à 12 m du tueur.",
    );
    const blind = { tick: DEATH - 20, victim: "t1", flasher: "me", duration: 2.4 };
    const flash = {
      id: 1,
      type: "flash" as const,
      thrower: "me",
      side: "CT" as const,
      throw_tick: 1100,
      detonate_tick: DEATH - 20,
      end_tick: null,
      detonate: null,
      path: { ticks: [], x: [], y: [], z: [] },
    };
    const flashed = answer({ grenades: [flash], winprob: null }, opening, { blinds: [blind] });
    expect(say(flashed)).toBe("Ta flash aveugle name of t1, jusqu'à 2 s.");
  });

  it("says the plant that was chosen, even when someone falls on its tick", () => {
    const planted = { tick: DEATH, type: "planted" as const, player: "t1", site: "A" };
    const round = roundOf({ winprob: null, bomb: { events: [planted], planted_at: [500, 0, 0] } });
    const found = answerTo(round, momentOf(round, null, DEATH), {});
    expect(say(found)).toBe("name of t1 pose la bombe.");
  });

  it("says who a flash blinded, else who was left", () => {
    const opening = { me: "me", start: 700, event: 1000 };
    const blind = (victim: string) => ({ tick: 1000, victim, flasher: "me", duration: 2.4 });
    const flash = (...victims: string[]) =>
      say(answer({ winprob: null }, opening, { blinds: victims.map(blind) }));
    expect(flash("t1")).toBe("Ta flash aveugle name of t1, jusqu'à 2 s.");
    // What it cost comes first, and each is said for what they are to the player.
    expect(flash("t1", "far")).toBe(
      "Ta flash aveugle name of far, de ton équipe, jusqu'à 2 s. Elle aveugle aussi name of t1, en face, jusqu'à 2 s.",
    );
    expect(flash("t1", "me", "near")).toBe(
      "Ta flash aveugle name of near, de ton équipe, jusqu'à 2 s. Elle t'aveugle aussi pendant 2 s. Elle aveugle aussi name of t1, en face, jusqu'à 2 s.",
    );
    const long = [blind("t1"), { ...blind("me"), duration: 3.1 }];
    expect(say(answer({ winprob: null }, opening, { blinds: long }))).toBe(
      "Ta flash t'aveugle pendant 3 s. Elle aveugle aussi name of t1, en face, jusqu'à 2 s.",
    );
    expect(say(answer({ winprob: null }, opening, { blinds: long }), EN, "Vireo")).toBe(
      "Vireo's own flash blinds them for 3 s. It also blinds name of t1, on the other side, for up to 2 s.",
    );
    expect(flash("me")).toBe("Ta flash t'aveugle pendant 2 s.");
    expect(flash()).toBe("À 1:50, ton équipe est à 3 contre 1.");
  });

  it("does not say that a team goes on once the round is over", () => {
    const fallen = kill(DEATH, "t1", "me", [0, 0, 0]);
    const shot = (tick: number, about: string, change: Partial<Replay> = {}) =>
      answer(
        { winprob: null, kills: [fallen, kill(tick, "t1", "far", [100, 0, 0])], ...change },
        { me: about, start: tick - 100, event: tick },
      ).after?.key ?? null;
    expect(shot(2400, "t1")).toBe("continues");
    expect(shot(2400, "far")).toBe("goesOn");
    expect(shot(2560, "t1")).toBeNull();
    expect(shot(2600, "far")).toBeNull();
    const done = (type: "exploded" | "defused"): Partial<Replay> => ({
      bomb: { events: [{ tick: 2300, type, player: null, site: "A" }], planted_at: [500, 0, 0] },
    });
    expect(shot(2400, "t1", done("exploded"))).toBeNull();
    expect(shot(2400, "far", done("defused"))).toBeNull();
  });

  it("stays neutral without a proof", () => {
    const opened = (opening: Opening, change: Partial<Replay> = {}) => {
      const found = answer(change, opening, { proof: false });
      expect(found).toMatchObject({ points: null, shot: null, after: null });
      return say(found);
    };
    expect(opened({ me: "me" })).toBe("Le round s'ouvre sur ta mort, à 1:45.");
    expect(opened({ me: "t1" })).toBe("Le round s'ouvre sur ton dernier kill, à 1:45.");
    expect(opened({ me: null })).toBe("Le round s'ouvre sur l'action qui a le plus pesé, à 1:45.");
    expect(opened({ me: null }, { kills: [], winprob: null })).toBe(
      "Le round s'ouvre à la fin de l'achat.",
    );
    expect(opened({ me: "me", at: 1280 })).toBe("Le round s'ouvre à 1:45.");
    // A proof the round does not hold is not answered.
    const outside = answer({}, { me: "me", start: 90000, event: 90100 });
    expect(outside.points).toBeNull();
  });

  it("follows the action chosen in the round: who, whom, with what, and what it changed", () => {
    const bomb: Replay["bomb"] = {
      events: [
        { tick: 1500, type: "planted", player: "t1", site: "A" },
        { tick: 2200, type: "exploded", player: null, site: "A" },
      ],
      planted_at: [500, 0, 0],
    };
    const odds: Replay["winprob"] = {
      model: "v1",
      ticks: [640, DEATH, DEATH, 1500, 1500, 1600, 1600, 2200, 2200],
      p_ct: [0.5, 0.5, 0.3, 0.3, 0.2, 0.2, 0.4, 0.4, 0],
      swings: [],
    };
    const blown = { ...kill(2204, null, "near", [30, 0, 400], null), weapon: "planted_c4" };
    const kills = [
      kill(DEATH, "t1", "me", [0, 0, 0]),
      kill(1600, "far", "t2", [500, 0, 0], [100, 0, 0]),
      blown,
    ];
    const players = [me, player("far", "CT", [100, 0, 0]), t1, player("t2", "T", [500, 0, 0])];
    const change = { bomb, kills, winprob: odds, players };
    const to = (index: number | null, tick: number, about = "me") => {
      const round = roundOf(change, { ...PROOF, me: about });
      const which = index === null ? null : (round.kills[index] ?? null);
      return answerTo(round, momentOf(round, which, tick), {
        team: { side: "CT", name: "Ton équipe" },
      });
    };
    const shot = to(1, 1600);
    expect(say(shot)).toBe("name of far tue name of t2. Tes chances passent de 20 à 40 %.");
    expect(shot).toMatchObject({ points: 20, shot: { weapon: "ak47", metres: 10 } });
    expect(say(to(null, 1500))).toBe("name of t1 pose la bombe. Tes chances passent de 30 à 20 %.");
    expect(say(to(null, 1500, "t1"))).toBe("Tu poses la bombe. Tes chances passent de 70 à 80 %.");
    expect(say(to(null, 2200))).toBe("La bombe explose. Tes chances passent de 40 à 0 %.");
    // Killed a moment after the explosion, which decided the round.
    expect(say(to(2, 2204))).toBe(
      "La bombe explose et tue near. Tes chances passent de 40 à 0 %.".replace("near", "?"),
    );
    // Nobody the round knows: the chance is the team's.
    expect(say(to(1, 1600, "coach"))).toBe(
      "name of far tue name of t2. Ton équipe : de 20 à 40 % de chances.",
    );
  });

  it("has every word it uses, in both languages, with nothing left to fill", () => {
    for (const words of [FR, EN]) {
      for (const name of [null, "Vireo"]) {
        for (const opening of [PROOF, { me: "t1", start: 900, event: DEATH }, { me: null }]) {
          const said = say(answer({}, opening), words, name);
          expect(said).not.toMatch(/[{}]|undefined/);
          expect(said.length).toBeGreaterThan(10);
        }
      }
    }
  });
});
