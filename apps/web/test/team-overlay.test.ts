// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import type { RoundFilters } from "@/lib/api";
import { pluralLabel } from "@/lib/format";
import { roundHref } from "@/lib/match";
import {
  busiestLevel,
  type Events,
  elapsedText,
  emptyReason,
  eventsOf,
  handlesOf,
  lastSecond,
  leadTick,
  type Mark,
  marksBefore,
  marksOf,
  marksUpTo,
  nearest,
  type OverlayGrenade,
  type OverlayKill,
  type OverlayRound,
  type OverlayTrack,
  openingAnchor,
  openingLevel,
  openingMemory,
  opensAt,
  overlayPath,
  pick,
  placeAt,
  playedTo,
  readOverlay,
  spotsAt,
  standing,
  stepEvent,
  type Told,
  tellRound,
  tickAt,
  trailOf,
  turnTo,
  WINDOWS,
} from "@/lib/team-overlay";
import en from "../messages/en.json";
import fr from "../messages/fr.json";

const NONE: RoundFilters = {
  map: null,
  days: 30,
  type: "all",
  side: null,
  buy: null,
  enemyBuy: null,
  plant: null,
  situation: null,
  opening: null,
  result: null,
  tag: null,
};
/** A player who goes right, 10 pixels a second, seen alive for `seconds` + 1 seconds. */
const walk = (seconds: number, from = 0, y = 0): OverlayTrack => ({
  from,
  p: Array.from({ length: seconds + 1 }, (_, i) => [i * 10, y]).flat(),
});
const round = (over: Partial<OverlayRound> = {}): OverlayRound => ({
  match_id: "0f8b7c1e-0000-4000-8000-00000000000a",
  round: 14,
  played_at: "2026-12-12T20:00:00Z",
  side: "CT",
  won: false,
  score_us: 8,
  score_them: 5,
  freeze_end_tick: 1000,
  tickrate: 64,
  seconds: 60.4,
  plant: { t: 40.5, at: [1, 2] },
  tracks: { CT: [walk(60)], T: [walk(30, 0, 100)] },
  grenades: [],
  kills: [],
  ...over,
});

describe("what the rounds are lined up on", () => {
  it("is the plant when the filters keep planted rounds only", () => {
    expect(openingAnchor(NONE)).toBe("start");
    expect(openingAnchor({ ...NONE, plant: "none" })).toBe("start");
    for (const plant of ["A", "B", "any", "unknown"] as const) {
      expect(openingAnchor({ ...NONE, plant })).toBe("plant");
    }
    expect(openingAnchor({ ...NONE, situation: "3v2" })).toBe("plant");
  });

  it("puts each round at its own second", () => {
    const planted = round();
    expect(standing(planted, "start", 20)).toEqual({ state: "live", second: 20 });
    expect(standing(planted, "plant", 5)).toEqual({ state: "live", second: 45.5 });
    expect(standing(round({ plant: null }), "plant", 5)).toEqual({ state: "noPlant" });
    expect(standing(round({ plant: null }), "start", 5).state).toBe("live");
  });

  it("knows a round that is over", () => {
    expect(standing(round(), "start", 60.4).state).toBe("live");
    expect(standing(round(), "start", 60.5)).toEqual({ state: "over" });
    expect(standing(round(), "plant", 20)).toEqual({ state: "over" });
  });
});

describe("where a player is", () => {
  it("falls between two positions", () => {
    expect(placeAt(walk(3), 1.25, 60)).toEqual({ x: 12.5, y: 0, low: false });
    expect(placeAt(walk(3), 3, 60)).toEqual({ x: 30, y: 0, low: false });
  });

  it("is unknown before the track and after its last position", () => {
    expect(placeAt(walk(3, 5), 4.9, 60)).toBeNull();
    expect(placeAt(walk(3, 5), 6, 60)?.x).toBe(10);
    expect(placeAt(walk(3), 3.1, 60)).toBeNull();
    expect(placeAt({ from: 0, p: [] }, 0, 60)).toBeNull();
  });

  it("holds to the end of a round they survive", () => {
    expect(placeAt(walk(60), 60.3, 60)?.x).toBe(600);
    expect(placeAt(walk(59), 60.3, 60)).toBeNull();
  });

  it("changes level half way between two positions", () => {
    const track: OverlayTrack = { from: 0, p: [0, 0, 10, 0], low: [0, 1] };
    expect(placeAt(track, 0.4, 60)?.low).toBe(false);
    expect(placeAt(track, 0.5, 60)?.low).toBe(true);
  });

  it("comes with the last five seconds of their way, oldest first", () => {
    const way = trailOf(walk(20), 10.5, 60);
    expect(way.map(({ x }) => x)).toEqual([55, 60, 70, 80, 90, 100, 105]);
    expect(way[0]?.age).toBe(5);
    expect(way.at(-1)?.age).toBe(0);
    // Whole seconds: no position twice.
    expect(trailOf(walk(20), 10, 60).map(({ x }) => x)).toEqual([50, 60, 70, 80, 90, 100]);
    // A track that starts later has no way before it, and one not started none at all.
    expect(trailOf(walk(20, 8), 10, 60).map(({ x }) => x)).toEqual([0, 10, 20]);
    expect(trailOf(walk(20, 8), 8, 60)).toHaveLength(1);
    expect(trailOf(walk(20, 8), 7, 60)).toEqual([]);
  });
});

describe("everyone at one instant", () => {
  const rounds = [round(), round({ side: "T", seconds: 25.2 }), round({ plant: null })];

  it("are ours, theirs or both, whatever our side", () => {
    const at = (camp: "us" | "them" | "both") =>
      spotsAt(rounds, { anchor: "start", time: 20, camp }).map((s) => [s.round, s.side, s.ours]);
    expect(at("us")).toEqual([
      [0, "CT", true],
      [1, "T", true],
      [2, "CT", true],
    ]);
    expect(at("them")).toEqual([
      [0, "T", false],
      [1, "CT", false],
      [2, "T", false],
    ]);
    expect(at("both")).toHaveLength(6);
  });

  it("leaves out the rounds over, those without a plant, and the dead", () => {
    const both = { camp: "both" as const };
    expect(spotsAt(rounds, { anchor: "start", time: 26, ...both }).map((s) => s.round)).toEqual([
      0, 0, 2, 2,
    ]);
    // From the plant, at 45.5: the T of the first round died at 30, the second round is over.
    expect(spotsAt(rounds, { anchor: "plant", time: 5, ...both }).map((s) => s.round)).toEqual([0]);
  });

  it("gives the way behind each player only when asked for it", () => {
    const at = { anchor: "start", time: 10, camp: "both" } as const;
    expect(spotsAt(rounds, at).every((spot) => spot.trail.length === 0)).toBe(true);
    expect(spotsAt(rounds, at, true).every((spot) => spot.trail.length === 6)).toBe(true);
  });

  it("keeps the survivors to the end of a round whose length was rounded up", () => {
    // 59.97 s: positions from 0 to 59, a length of 60.
    const tracks = { CT: [walk(59), walk(58)], T: [] };
    const at = (time: number) =>
      spotsAt([round({ seconds: 60, tracks })], { anchor: "start", time, camp: "both" }).length;
    expect([at(58), at(58.5), at(59.9), at(60.1)]).toEqual([2, 1, 1, 0]);
    expect(lastSecond({ seconds: 60, tracks })).toBe(59);
    expect(lastSecond({ seconds: 60, tracks: { CT: [walk(60)], T: [] } })).toBe(60);
    expect(lastSecond({ seconds: 60.4, tracks })).toBe(60);
  });

  it("counts a player who left and came back once", () => {
    const left = round({ tracks: { CT: [walk(10), walk(20, 30)], T: [] } });
    const at = (time: number) => spotsAt([left], { anchor: "start", time, camp: "us" }).length;
    expect([at(5), at(20), at(35)]).toEqual([1, 0, 1]);
  });
});

describe("a map with two levels", () => {
  const place = (low: boolean) => ({ x: 0, y: 0, low });
  it("opens on the level with the most players, the upper one on a tie", () => {
    expect(busiestLevel([place(true), place(true), place(false)])).toBe("lower");
    expect(busiestLevel([place(true), place(false)])).toBe("upper");
    expect(busiestLevel([])).toBe("upper");
  });
});

describe("a click on the radar", () => {
  const spots = spotsAt(
    [100, 104, 130].map((y) => round({ tracks: { CT: [walk(60, 0, y), walk(60, 0, y)], T: [] } })),
    { anchor: "start", time: 10, camp: "us" },
  );

  it("finds the rounds within reach, the nearest first, each once", () => {
    const near = (x: number, y: number, radius: number) =>
      nearest(spots, { x, y }, radius, (spot) => spot.round);
    expect(near(100, 105, 12)).toEqual([1, 0]);
    expect(near(100, 105, 30)).toEqual([1, 0, 2]);
    expect(near(500, 500, 12)).toEqual([]);
  });

  it("goes to the next one when repeated at the same place", () => {
    expect(pick([1, 0, 2], null, false)).toBe(1);
    expect(pick([1, 0, 2], 1, true)).toBe(0);
    expect(pick([1, 0, 2], 2, true)).toBe(1);
    // Elsewhere, the nearest, even if the round chosen is there too.
    expect(pick([1, 0, 2], 1, false)).toBe(1);
    // The round chosen has moved away since.
    expect(pick([1, 0], 7, true)).toBe(1);
    expect(pick([], 1, true)).toBeNull();
  });
});

const smoke = (over: Partial<OverlayGrenade> = {}): OverlayGrenade => ({
  t: 12.3,
  side: "CT",
  type: "smoke",
  p: [10, 10, 20, 15, 40, 30],
  ...over,
});
const kill = (over: Partial<OverlayKill> = {}): OverlayKill => ({
  t: 30,
  killer: "CT",
  victim: "T",
  from: [100, 100],
  at: [200, 100],
  ...over,
});
const both = { anchor: "start", camp: "both" } as const;
const shapes = (marks: readonly Mark[]) => marks.map((m) => `${m.side} ${m.shape} ${m.x}`);

describe("the grenades", () => {
  const thrown = [
    round({
      grenades: [
        smoke(),
        smoke({ side: "T", p: [500, 500, 600, 600] }),
        smoke({ type: "flash" }),
        smoke({ type: "fire", t: 50 }),
      ],
    }),
  ];

  it("are of one kind at a time, from a side or both", () => {
    const of = (events: Events, camp: "us" | "them" | "both") =>
      shapes(marksOf(thrown, events, { anchor: "start", camp }));
    expect(of("smoke", "both")).toEqual(["CT landing 40", "T landing 600"]);
    expect(of("smoke", "us")).toEqual(["CT landing 40"]);
    expect(of("smoke", "them")).toEqual(["T landing 600"]);
    expect(of("flash", "us")).toHaveLength(1);
    expect(of("he", "both")).toEqual([]);
  });

  it("fly from the throw to where they go off", () => {
    const [mark] = marksOf(thrown, "smoke", both);
    expect(mark?.way.map(({ x, y }) => [x, y])).toEqual([
      [10, 10],
      [20, 15],
      [40, 30],
    ]);
    expect([mark?.story, mark?.t, mark?.ours]).toEqual(["ours", 12.3, true]);
    // Without a single point, there is nothing to draw.
    expect(marksOf([round({ grenades: [smoke({ p: [] })] })], "smoke", both)).toEqual([]);
  });

  it("answer a click where they are thrown as where they go off", () => {
    const handles = handlesOf(marksOf(thrown, "smoke", { ...both, camp: "us" }));
    expect(handles.map(({ x }) => x)).toEqual([40, 10]);
    expect(nearest(handles, { x: 11, y: 11 }, 12, (h) => h.event)).toEqual([handles[0]?.event]);
    // Both ends within reach: one grenade, not two.
    expect(nearest(handles, { x: 25, y: 20 }, 40, (h) => h.event)).toHaveLength(1);
  });
});

describe("the kills and the deaths", () => {
  const marks = (one: Partial<OverlayKill>, camp: "us" | "them" | "both" = "both") =>
    marksOf([round({ kills: [kill(one)] })], "kills", { anchor: "start", camp });

  it("are where the side shown kills, and where it dies", () => {
    expect(shapes(marks({}))).toEqual(["CT kill 100", "T death 200"]);
    expect(shapes(marks({}, "us"))).toEqual(["CT kill 100"]);
    expect(shapes(marks({}, "them"))).toEqual(["T death 200"]);
    const [ours, theirs] = marks({});
    // One kill: one click, one line.
    expect(ours?.event).toBe(theirs?.event);
    expect(ours?.way).toHaveLength(2);
    expect(ours?.story).toBe("ourKill");
  });

  it("are told from our side", () => {
    expect(marks({ killer: "T", victim: "CT" }, "them")[0]?.story).toBe("ourDeath");
    expect(marks({ killer: "T", victim: null })[0]?.story).toBe("theirKill");
    expect(marks({ killer: null, from: null })[0]?.story).toBe("theirDeath");
  });

  it("without a place are not drawn, and leave no line", () => {
    expect(shapes(marks({ from: null }))).toEqual(["T death 200"]);
    expect(shapes(marks({ at: null }))).toEqual(["CT kill 100"]);
    expect(marks({ at: null })[0]?.way).toEqual([]);
    expect(marks({ from: null, at: null })).toEqual([]);
    expect(shapes(marks({ victim: null }))).toEqual(["CT kill 100"]);
  });

  it("do not count a suicide, the map or a teammate as a kill", () => {
    expect(shapes(marks({ killer: null, from: null }))).toEqual(["T death 200"]);
    const teammate = marks({ killer: "CT", victim: "CT" });
    expect(shapes(teammate)).toEqual(["CT death 200"]);
    expect(teammate[0]?.way).toEqual([]);
    expect(marks({ killer: null, victim: null, from: null })).toEqual([]);
  });
});

describe("from what the rounds are lined up on to an instant", () => {
  const rounds = [
    round({ seconds: 130, kills: [10, 40.4, 40.5, 45.7, 128].map((t) => kill({ t })) }),
    round({ plant: null, kills: [kill({ t: 50 })] }),
  ];
  const at = (anchor: "start" | "plant", time: number) =>
    marksUpTo(marksOf(rounds, "kills", { anchor, camp: "us" }), anchor, time).map((m) => m.t);

  it("grows with the time", () => {
    expect(at("start", 9.9)).toEqual([]);
    expect(at("start", 10)).toEqual([10]);
    expect(at("start", 45)).toEqual([10, 40.4, 40.5]);
  });

  it("starts at the plant, without the rounds that have none", () => {
    expect(at("plant", 0)).toEqual([40.5]);
    // 45.7 - 40.5 is a hair more than 5.2 for a computer.
    expect(at("plant", 5.2)).toEqual([40.5, 45.7]);
    const marks = marksOf(rounds, "kills", { anchor: "plant", camp: "us" });
    expect(marksBefore(marks).map((m) => m.t)).toEqual([10, 40.4]);
    expect(marks.every((m) => m.round === 0)).toBe(true);
  });

  it("is the whole round at the end, even past the slider's last second", () => {
    expect(at("start", WINDOWS.start.length - 0.1)).toEqual([10, 40.4, 40.5, 45.7, 50]);
    expect(at("start", WINDOWS.start.length)).toEqual([10, 40.4, 40.5, 45.7, 128, 50]);
    expect(at("plant", WINDOWS.plant.length)).toEqual([40.5, 45.7, 128]);
  });

  it("opens at the end, the positions at their usual instant", () => {
    expect([opensAt("start", "positions"), opensAt("plant", "positions")]).toEqual([20, 5]);
    expect([opensAt("start", "smoke"), opensAt("plant", "kills")]).toEqual([115, 40]);
  });

  it("says why there is nothing to see", () => {
    const why = (all: Mark[], anchor: "start" | "plant", time: number) => {
      const upTo = marksUpTo(all, anchor, time);
      return emptyReason(
        anchor,
        all,
        upTo,
        upTo.filter((m) => !m.low),
      );
    };
    const early = marksOf([round({ kills: [kill({ t: 10 })] })], "kills", {
      anchor: "plant",
      camp: "us",
    });
    const all = marksOf(rounds, "kills", { anchor: "start", camp: "us" });
    expect(why([], "start", 115)).toBe("never");
    expect(why(early, "plant", 40)).toBe("sincePlant");
    // Lined up on the plant, there may be some before it, or in the rounds without one.
    expect(why([], "plant", 40)).toBe("neverPlanted");
    const late = early.map((m) => ({ ...m, since: 10 }));
    expect(why([...early, ...late], "plant", 5)).toBe("yetSincePlant");
    expect(
      why(
        late.map((m) => ({ ...m, low: true })),
        "plant",
        40,
      ),
    ).toBe("levelSincePlant");
    expect(why(all, "start", 5)).toBe("yet");
    expect(
      why(
        all.map((m) => ({ ...m, low: true })),
        "start",
        115,
      ),
    ).toBe("level");
    expect(why(all, "start", 115)).toBeNull();
  });
});

describe("what is told of the round chosen", () => {
  const paused: Told = { text: "2 kills", steps: 0, reached: null };
  const now = { text: "3 kills", event: null as string | null, steps: 0, playing: true };
  const stepped = { text: "one dies", event: "a", steps: 1, playing: true };

  it("is nothing while playing, and right again when paused", () => {
    const quiet = tellRound(paused, now);
    expect(quiet.text).toBe("");
    // The same object: nothing to tell, nothing to render.
    expect(tellRound(quiet, { ...now, text: "4 kills" })).toBe(quiet);
    expect(tellRound(quiet, { ...now, event: "a", text: "one kills" }).text).toBe("");
    expect(tellRound(quiet, { ...now, text: "5 kills", playing: false }).text).toBe("5 kills");
  });

  it("is what was just reached while playing, until another is chosen", () => {
    const reached = tellRound(tellRound(paused, now), stepped);
    expect(reached.text).toBe("one dies");
    // Its place in the round changes as others come: not told again.
    expect(tellRound(reached, { ...stepped, text: "one dies, 1 of 5" })).toBe(reached);
    expect(tellRound(reached, { ...stepped, event: "b", text: "other" }).text).toBe("");
    expect(tellRound(reached, { ...stepped, event: null, text: "" }).text).toBe("");
  });

  it("is not told again when the playback starts after it", () => {
    const reached = tellRound(paused, { ...stepped, playing: false });
    expect(reached.text).toBe("one dies");
    expect(tellRound(reached, stepped).text).toBe("");
  });
});

describe("another view", () => {
  const start = (time: number) => ({ anchor: "start", time }) as const;

  it("opens at the end, and the positions where they were left", () => {
    const kills = turnTo(openingMemory("positions"), "kills", start(20));
    expect(kills?.time).toBe(115);
    // The way back, as the button.
    const back = kills && turnTo(kills.memory, "positions", start(115));
    expect(back?.time).toBe(20);
    expect(back && turnTo(back.memory, "kills", start(20))?.time).toBe(115);
  });

  it("is set once, whoever asked for it", () => {
    const kills = turnTo(openingMemory("positions"), "kills", start(20));
    expect(kills && turnTo(kills.memory, "kills", start(60))).toBeNull();
  });

  it("keeps the time between the kills and the grenades, and the kind last shown", () => {
    const flash = turnTo(openingMemory("kills"), "flash", start(42));
    expect(flash?.time).toBe(42);
    const kills = flash && turnTo(flash.memory, "kills", start(42));
    expect(kills?.memory.kind).toBe("flash");
    expect(openingMemory("fire").kind).toBe("fire");
    expect(openingMemory("positions").kind).toBe("smoke");
  });

  it("opens the positions afresh when never left, or lined up on something else", () => {
    expect(turnTo(openingMemory("kills"), "positions", start(115))?.time).toBe(20);
    const kills = turnTo(openingMemory("positions"), "kills", start(33));
    const planted = { anchor: "plant", time: 40 } as const;
    expect(kills && turnTo(kills.memory, "positions", planted)?.time).toBe(5);
  });
});

describe("the kills of the round chosen", () => {
  const kills = [kill({ t: 40 }), kill({ t: 20 }), kill({ t: 30, killer: null, from: null })];
  const events = eventsOf(marksOf([round(), round({ kills })], "kills", both), 1);
  const ids = events.map(({ event }) => event);

  it("come in time, each once", () => {
    expect(events.map(({ t }) => t)).toEqual([20, 30, 40]);
    expect(eventsOf(events, 0)).toEqual([]);
  });

  it("are gone through both ways, around", () => {
    const step = (from: string | null, by: 1 | -1) => stepEvent(events, from, by)?.event;
    expect(step(null, 1)).toBe(ids[0]);
    expect(step(null, -1)).toBe(ids[2]);
    expect(step(ids[0] ?? "", 1)).toBe(ids[1]);
    expect(step(ids[2] ?? "", 1)).toBe(ids[0]);
    expect(step(ids[0] ?? "", -1)).toBe(ids[2]);
    expect(stepEvent([], null, 1)).toBeNull();
    expect(stepEvent([], null, -1)).toBeNull();
  });

  it("go from one to the next when clicked again at the same place", () => {
    const near = nearest(events, { x: 100, y: 100 }, 200, ({ event }) => event);
    const first = pick(near, null, false);
    const second = pick(near, first, true);
    expect(new Set([first, second, pick(near, second, true)]).size).toBe(3);
  });

  it("open the viewer five seconds before, never before the demo", () => {
    expect(leadTick(round(), 40.5)).toBe(1000 + 35.5 * 64);
    expect(leadTick(round(), 2)).toBe(1000 - 3 * 64);
    expect(leadTick(round({ freeze_end_tick: 100 }), 0)).toBe(0);
  });
});

describe("the level a map opens on", () => {
  it("is the busiest for what is shown", () => {
    const low: [number, number, 1] = [1, 1, 1];
    const rounds = [
      round({
        grenades: [smoke({ low: [0, 1, 1] }), smoke({ type: "flash", low: [1, 1, 0] })],
        kills: [kill({ from: low }), kill({ from: low, t: 50 }), kill({ t: 60 })],
      }),
    ];
    const opens = (show: Events | "positions", time = 115) =>
      openingLevel(rounds, show, { anchor: "start", time, camp: "us" });
    expect(["positions", "smoke", "flash", "kills"].map((s) => opens(s as Events))).toEqual([
      "upper",
      "lower",
      "upper",
      "lower",
    ]);
    // None yet.
    expect(opens("kills", 10)).toBe("upper");
  });
});

describe("the words", () => {
  const said = (messages: typeof en | typeof fr, locale: "en" | "fr") => {
    const { teamOverlay: t } = messages;
    return {
      counts: (["smoke", "flash", "he", "fire", "kill", "death"] as const).map((what) =>
        [0, 1, 2].map((n) => pluralLabel(t.counts[what], n, locale)),
      ),
      empty: t.empty.yet.replace("{none}", t.noneOf.flash).replace("{camp}", t.ofCamp.us),
    };
  };

  it("count and say what is missing in both languages", () => {
    const english = said(en, "en");
    const french = said(fr, "fr");
    expect(english.counts[0]).toEqual(["0 smokes", "1 smoke", "2 smokes"]);
    expect(french.counts[0]).toEqual(["0 fumigène", "1 fumigène", "2 fumigènes"]);
    expect(french.counts[3]).toEqual(["0 feu", "1 feu", "2 feux"]);
    expect(english.empty).toBe("No flash of ours in these rounds before this moment.");
    expect(french.empty).toBe("Aucune flash de notre côté dans ces rounds avant cet instant.");
  });
});

describe("the time", () => {
  it("plays at four times the speed, to the end of the window", () => {
    expect(playedTo("start", 20, 50)).toBeCloseTo(20.2);
    // After a pause in the frames, it goes on from where it was.
    expect(playedTo("start", 20, 60_000)).toBeCloseTo(20.4);
    expect(playedTo("plant", WINDOWS.plant.length - 0.01, 50)).toBe(WINDOWS.plant.length);
    expect(playedTo("start", 20, -5)).toBe(20);
  });

  it("reads as whole seconds gone by", () => {
    expect(["0:00", "0:05", "1:55"]).toEqual([0.9, 5, 115].map(elapsedText));
    expect(elapsedText(0.1 + 0.2 + 4.7)).toBe("0:05");
  });

  it("opens the viewer on the same instant, a whole tick", () => {
    const at = standing(round(), "plant", 5);
    const tick = at.state === "live" ? tickAt(round(), at.second) : null;
    expect(tick).toBe(1000 + 45.5 * 64);
    expect(roundHref(round().match_id, 14, { team: "crew", at: tick })).toBe(
      `/teams/crew/matches/${round().match_id}/rounds/14?at=3912`,
    );
    expect(Number.isInteger(tickAt({ freeze_end_tick: 7, tickrate: 63.9 }, 10.3))).toBe(true);
  });
});

describe("the API's answer", () => {
  it("is asked for with the filters of the list, and the map", () => {
    const filters = { ...NONE, side: "CT" as const, enemyBuy: "eco" as const, tag: "B & more" };
    expect(overlayPath("north wind", "de_nuke", filters)).toBe(
      "/teams/north%20wind/rounds/overlay?days=30&type=all&map=de_nuke&side=CT&enemy_buy=eco&tag=B+%26+more",
    );
  });

  it("is read, or says why not", async () => {
    const answer = { map: "de_nuke", rounds: [] };
    expect(await readOverlay(Response.json(answer))).toEqual(answer);
    expect(await readOverlay(Response.json({ detail: "busy" }, { status: 503 }))).toBe("busy");
    // A proxy's 503: the API is down.
    expect(await readOverlay(new Response("<html>", { status: 503 }))).toBe("failed");
    expect(await readOverlay(Response.json({ detail: "forbidden" }, { status: 403 }))).toBe(
      "failed",
    );
    expect(await readOverlay(new Response("not json"))).toBe("failed");
    expect(await readOverlay(Response.json(null))).toBe("failed");
  });
});
