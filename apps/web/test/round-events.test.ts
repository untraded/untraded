// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import english from "../messages/en.json";
import french from "../messages/fr.json";
import { eventText } from "../src/components/replay/event-list";
import type { RoundLabels } from "../src/components/replay/round-labels";
import { chanceFor } from "../src/lib/relief/round";
import type { Replay } from "../src/lib/replay";
import {
  chancesFor,
  oddsStep,
  ownSide,
  percentFor,
  percentOf,
  roundEvents,
} from "../src/lib/round-events";
import { DEATH, kill, player, roundOf } from "./relief-fixture";

const bomb: Replay["bomb"] = {
  events: [
    { tick: 1400, type: "plant_begin", player: "t1", site: "A" },
    { tick: 1500, type: "planted", player: "t1", site: "A" },
    { tick: 2000, type: "defused", player: "far", site: "A" },
  ],
  planted_at: [500, 0, 0],
};
const winprob: Replay["winprob"] = {
  model: "v1",
  ticks: [640, DEATH, DEATH, DEATH, 1500, 1500, 2000, 2000],
  // A sample that falls on the kill's tick already sees the victim dead: it is not the "before".
  p_ct: [0.5, 0.31, 0.5, 0.3, 0.3, 0.2, 0.2, 1],
  swings: [
    { tick: DEATH, event: "kill", player: "me", side: "CT", swing: -0.2 },
    { tick: DEATH, event: "kill", player: "t1", side: "T", swing: 0.2 },
    { tick: 1500, event: "plant", player: "t1", side: "T", swing: 0.1 },
    { tick: 2000, event: "defuse", player: "far", side: "CT", swing: 0.8 },
  ],
};

describe("the actions of a round", () => {
  it("lists the kills, the plant and the defuse in order, with their points", () => {
    const list = roundEvents(roundOf({ bomb, winprob }));
    expect(list.map(({ kind, tick, by }) => [kind, tick, by?.id])).toEqual([
      ["kill", DEATH, "t1"],
      ["plant", 1500, "t1"],
      ["defuse", 2000, "far"],
    ]);
    expect(list.map((event) => event.move)).toEqual([
      { side: "T", points: 20 },
      { side: "T", points: 10 },
      { side: "CT", points: 80 },
    ]);
    expect(list[0]?.credits.map((c) => c.player)).toEqual(["t1", "me"]);
  });

  it("shares the points of an action so that they add up to its move", () => {
    // 93 to 83 %: ten points on the page, though the shares are 7, 2.5 and 9.5.
    const uneven = {
      model: "v1",
      ticks: [640, DEATH, DEATH, 2560],
      p_ct: [0.94, 0.928, 0.833, 0],
      swings: [
        { tick: DEATH, event: "kill" as const, player: "t1", side: "T" as const, swing: 0.07 },
        { tick: DEATH, event: "kill" as const, player: "t2", side: "T" as const, swing: 0.025 },
        { tick: DEATH, event: "kill" as const, player: "me", side: "CT" as const, swing: -0.095 },
      ],
    };
    const [action] = roundEvents(roundOf({ winprob: uneven }));
    expect(action?.move).toEqual({ side: "T", points: 10 });
    expect(action?.credits).toEqual([
      { player: "t1", points: 7 },
      { player: "t2", points: 3 },
      { player: "me", points: -10 },
    ]);
  });

  it("gives the points of one instant once", () => {
    const kills = [
      kill(DEATH, "t1", "me", [0, 0, 0]),
      kill(DEATH, "far", "t1", [500, 0, 0]),
      { ...kill(1500, null, "near", [30, 0, 400], null), weapon: "world" },
    ];
    const list = roundEvents(roundOf({ kills, winprob }));
    expect(list.map((event) => event.move?.points ?? null)).toEqual([null, 20, 10]);
    expect(list[2]?.by).toBeNull();
  });

  it("counts everything that happens on a tick in its last action", () => {
    const kills = [kill(DEATH, "t1", "me", [0, 0, 0]), kill(DEATH, "t1", "far", [100, 0, 0])];
    const odds: Replay["winprob"] = {
      model: "v1",
      ticks: [640, DEATH, DEATH, DEATH + 64, 2560],
      p_ct: [0.5, 0.5, 0.3, 0.1, 0],
      swings: [{ tick: DEATH, event: "kill", player: "t1", side: "T", swing: 0.2 }],
    };
    const list = roundEvents(roundOf({ kills, winprob: odds }));
    expect(list.map((event) => event.move)).toEqual([null, { side: "T", points: 40 }]);
  });

  it("reads one chance for the sentence, the figure and the marks when actions share a tick", () => {
    const kills = [kill(DEATH, "t1", "me", [0, 0, 0])];
    const odds: Replay["winprob"] = {
      model: "v1",
      // A sample that already sees the victim dead, then the kill's step and the plant's.
      ticks: [640, DEATH, DEATH, DEATH, DEATH, DEATH, DEATH + 64, 2560],
      p_ct: [0.5, 0.35, 0.5, 0.35, 0.5, 0.4, 0.3, 0],
      swings: [
        { tick: DEATH, event: "kill", player: "t1", side: "T", swing: 0.15 },
        { tick: DEATH, event: "plant", player: "t1", side: "T", swing: 0.1 },
      ],
    };
    const round = roundOf({ kills, winprob: odds });
    expect(chancesFor(round, "CT", DEATH)).toEqual({ before: 50, after: 30 });
    expect(chanceFor(round, "CT", DEATH)).toBe(0.3);
    expect(round.odds.filter((p) => p.tick === DEATH).map((p) => p.p)).toEqual([0.5, 0.3]);
  });

  it("gives the round's result to the last kills only when they ended it", () => {
    const kills = [kill(2540, "t1", "far", [100, 0, 0]), kill(2540, "t1", "near", [30, 0, 400])];
    const odds: Replay["winprob"] = {
      model: "v1",
      ticks: [640, 2540, 2540, 2560],
      p_ct: [0.5, 0.5, 0.4, 0],
      swings: [{ tick: 2540, event: "kill", player: "t1", side: "T", swing: 0.1 }],
    };
    const left = (reason: string) =>
      chancesFor(roundOf({ kills, winprob: odds, reason }), "CT", 2540)?.after;
    expect(left("time_ran_out")).toBe(40);
    expect(left("elimination")).toBe(0);
  });

  it("says that the bomb exploded, with who it killed", () => {
    const exploded: Replay["bomb"] = {
      events: [
        { tick: 1500, type: "planted", player: "t1", site: "A" },
        { tick: 2200, type: "exploded", player: null, site: "A" },
      ],
      planted_at: [500, 0, 0],
    };
    const lost = { ...winprob, ticks: [640, 1500, 2200, 2200], p_ct: [0.5, 0.4, 0.3, 0] };
    const alone = roundEvents(roundOf({ bomb: exploded, kills: [], winprob: lost }));
    expect(alone.map(({ kind, tick, kill: who }) => [kind, tick, who])).toEqual([
      ["plant", 1500, null],
      ["blast", 2200, null],
    ]);
    expect(alone[1]?.move).toEqual({ side: "T", points: 30 });
    // The deaths come a moment later: the first one carries what the explosion decided.
    const killed = (tick: number, victim: string) => ({
      ...kill(tick, null, victim, [500, 0, 0], null),
      weapon: "planted_c4",
    });
    const kills = [killed(2204, "far"), killed(2208, "near")];
    const list = roundEvents(roundOf({ bomb: exploded, kills, winprob: lost }));
    expect(list.map(({ kind, kill: who }) => [kind, who?.victim.id])).toEqual([
      ["plant", undefined],
      ["blast", "far"],
      ["blast", "near"],
    ]);
    expect(list.slice(1).map((event) => event.move?.points)).toEqual([30, 0]);
  });

  it("keeps the points of the explosion when two die of it at once", () => {
    const exploded: Replay["bomb"] = {
      events: [{ tick: 2200, type: "exploded", player: null, site: "A" }],
      planted_at: [500, 0, 0],
    };
    const lost = { ...winprob, ticks: [640, 2200, 2200], p_ct: [0.5, 0.4, 0], swings: [] };
    const killed = (victim: string) => ({
      ...kill(2204, null, victim, [500, 0, 0], null),
      weapon: "planted_c4",
    });
    const kills = [killed("far"), killed("near")];
    const list = roundEvents(roundOf({ bomb: exploded, kills, winprob: lost }));
    expect(list.map((event) => event.move?.points ?? null)).toEqual([null, 40]);
  });

  it("gives each kill of an instant its own credits", () => {
    const swing = (player: string, side: "CT" | "T", points: number) => ({
      tick: DEATH,
      event: "kill" as const,
      player,
      side,
      swing: points / 100,
    });
    const of = (kills: Replay["kills"], swings: ReturnType<typeof swing>[]) =>
      roundEvents(
        roundOf({
          kills,
          winprob: {
            model: "v1",
            ticks: [640, DEATH, DEATH, DEATH + 64],
            p_ct: [0.5, 0.5, 0.3, 0.1],
            swings,
          },
        }),
      ).map((event) => event.credits.map((c) => `${c.player} ${c.points}`));
    const both = [kill(DEATH, "t1", "far", [100, 0, 0]), kill(DEATH, "t1", "near", [30, 0, 400])];
    expect(
      of(both, [
        swing("far", "CT", -20),
        swing("t1", "T", 20),
        swing("near", "CT", -20),
        swing("t1", "T", 20),
      ]),
    ).toEqual([
      ["t1 20", "far -20"],
      ["t1 20", "near -20"],
    ]);
    // One helped by another's damage: what each kill gives adds up to what it took.
    expect(
      of(both, [
        swing("t2", "T", 12),
        swing("near", "CT", -30),
        swing("t1", "T", 30),
        swing("t1", "T", 3),
        swing("far", "CT", -15),
      ]),
    ).toEqual([
      ["t2 12", "t1 3", "far -15"],
      ["t1 30", "near -30"],
    ]);
    // They kill each other: each is debited for their own death.
    const mutual = [kill(DEATH, "t1", "me", [0, 0, 0]), kill(DEATH, "me", "t1", [500, 0, 0])];
    expect(
      of(mutual, [
        swing("me", "CT", -10),
        swing("t1", "T", 10),
        swing("t1", "T", -25),
        swing("me", "CT", 25),
      ]),
    ).toEqual([
      ["t1 10", "me -10"],
      ["me 25", "t1 -25"],
    ]);
  });

  it("writes the same move for both sides, however it is rounded", () => {
    const half = { ...winprob, ticks: [640, DEATH, DEATH], p_ct: [0.5, 0.505, 0.702], swings: [] };
    const round = roundOf({ winprob: half });
    const move = (side: "CT" | "T") => {
      const found = chancesFor(round, side, DEATH);
      return found && found.after - found.before;
    };
    expect([move("CT"), move("T")]).toEqual([19, -19]);
    expect(roundEvents(round)[0]?.move).toEqual({ side: "CT", points: 19 });
    expect([0, 0.001, 0.505, 0.999, 1].map((p) => percentFor("T", p))).toEqual([100, 99, 49, 1, 0]);
  });

  it("speaks to the reader by their id, whatever the others are called", () => {
    const { page } = french.viewer;
    const labels = { ...page, headshot: "hs", world: "?", weapons: {} } as unknown as RoundLabels;
    const [event] = roundEvents(roundOf());
    if (!event) throw new Error("no event");
    const all = () => page.you;
    expect(eventText(event, labels, all, "somebody")).toBe("Toi tue Toi (AK-47, hs)");
    expect(eventText(event, labels, all, "me")).toBe("Toi te tue (AK-47, hs)");
    // The bot they had taken over, by its own hand: a bot's death, theirs to the reader alone.
    const kills = [kill(DEATH, "t1", "me", [0, 0, 0]), kill(1500, "me", "me", [90, 0, 0])];
    const bot = roundEvents(roundOf({ kills }))[1];
    if (!bot) throw new Error("no event");
    expect(eventText(bot, labels, all, "me")).toBe("Le bot que tu avais repris meurt");
    expect(eventText(bot, labels, all, "somebody")).toBe("Un bot meurt");
  });

  it("names a bot, and never the scenery in its place", () => {
    const place: [number, number, number] = [0, 0, 0];
    const kills = [
      kill(700, null, "far", place, null),
      kill(800, "t1", null, null),
      { ...kill(900, null, null, null, null), weapon: "knife" },
      { ...kill(1000, null, "me", place, null), weapon: "inferno" },
      { ...kill(1100, null, "near", place, null), weapon: "world" },
      { ...kill(1200, null, null, null, null), weapon: "planted_c4" },
    ];
    const planted = { tick: 1300, type: "planted" as const, player: null, site: "A" };
    const list = roundEvents(
      roundOf({ kills, bomb: { events: [planted], planted_at: [0, 0, 0] } }),
    );
    const said = (messages: typeof french) => {
      const { page } = messages.viewer;
      const labels = { ...page, headshot: "hs", world: "SCENERY", weapons: { knife: "knife" } };
      return list.map((event) =>
        eventText(
          event,
          labels as unknown as RoundLabels,
          (person) => person?.id ?? "SCENERY",
          null,
        ),
      );
    };
    expect(said(french)).toEqual([
      "Un bot tue far (AK-47, hs)",
      "t1 tue un bot (AK-47, hs)",
      "Un bot tue un bot (knife, hs)",
      "me meurt",
      "near meurt",
      "La bombe explose et tue un bot",
      "Un bot pose en A",
    ]);
    expect(said(english as unknown as typeof french).slice(0, 2)).toEqual([
      "A bot kills far (AK-47, hs)",
      "t1 kills a bot (AK-47, hs)",
    ]);
    expect(new Set(list.map(({ key }) => key)).size).toBe(list.length);
  });

  it("says the player's own actions to them", () => {
    const place: [number, number, number] = [0, 0, 0];
    const kills = [
      kill(700, "me", "t1", place),
      kill(800, "t1", "me", place),
      kill(900, null, "me", place, null),
      kill(1000, "me", "me", place),
      { ...kill(1100, null, "me", place, null), weapon: "planted_c4" },
    ];
    const events: Replay["bomb"]["events"] = [
      { tick: 1200, type: "planted", player: "me", site: "A" },
      { tick: 1300, type: "planted", player: "me", site: null },
      { tick: 1400, type: "defused", player: "me", site: "A" },
    ];
    // Each action alone: nobody dies twice in a round.
    const rounds = [
      ...kills.map((one) => roundOf({ kills: [one] })),
      ...events.map((one) => roundOf({ kills: [], bomb: { events: [one], planted_at: place } })),
    ];
    const said = (messages: typeof french) => {
      const { page } = messages.viewer;
      const labels = { ...page, headshot: "hs", world: "?", weapons: {} };
      return rounds.map((round) => {
        const [event] = roundEvents(round);
        if (!event) throw new Error("no event");
        return eventText(
          event,
          labels as unknown as RoundLabels,
          (person) => (person?.id === "me" ? page.you : (person?.id ?? "?")),
          "me",
        );
      });
    };
    expect(said(french)).toEqual([
      "Tu tues t1 (AK-47, hs)",
      "t1 te tue (AK-47, hs)",
      "Un bot te tue (AK-47, hs)",
      "Tu meurs",
      "La bombe explose et te tue",
      "Tu poses en A",
      "Tu poses la bombe",
      "Tu désamorces",
    ]);
    expect(said(english as unknown as typeof french)).toEqual([
      "You kill t1 (AK-47, hs)",
      "t1 kills you (AK-47, hs)",
      "A bot kills you (AK-47, hs)",
      "You die",
      "The bomb explodes and kills you",
      "You plant on A",
      "You plant the bomb",
      "You defuse",
    ]);
  });

  it("has no points without a model", () => {
    const list = roundEvents(roundOf({ bomb }));
    expect(list.every((event) => event.move === null && !event.heavy)).toBe(true);
    expect(chancesFor({ winprob: null, odds: [] }, "CT", DEATH)).toBeNull();
  });

  it("writes a chance as decided only when it is", () => {
    expect([0, 0.001, 0.5, 0.999, 1].map(percentOf)).toEqual([0, 1, 50, 99, 100]);
    expect([0, 1, 10, 50, 66, 99, 100].map(oddsStep)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(chancesFor(roundOf({ winprob }), "T", DEATH)).toEqual({ before: 50, after: 70 });
  });

  it("knows whose side the page is on", () => {
    const round = roundOf({
      players: [player("me", "CT", [0, 0, 0]), player("t1", "T", [1, 1, 0])],
    });
    expect(ownSide(round, "B", "me")).toBe("T");
    expect(ownSide(round, null, "me")).toBe("CT");
    expect(ownSide(round, null, "stranger")).toBeNull();
  });
});
