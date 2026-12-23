// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import type { RoundFilters } from "@/lib/api";
import { roundHref } from "@/lib/match";
import {
  busiestLevel,
  elapsedText,
  lastSecond,
  type OverlayRound,
  type OverlayTrack,
  openingAnchor,
  overlayPath,
  pickRound,
  placeAt,
  playedTo,
  readOverlay,
  roundsNear,
  spotsAt,
  standing,
  tickAt,
  trailOf,
  WINDOWS,
} from "@/lib/team-overlay";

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
    expect(roundsNear(spots, { x: 100, y: 105 }, 12)).toEqual([1, 0]);
    expect(roundsNear(spots, { x: 100, y: 105 }, 30)).toEqual([1, 0, 2]);
    expect(roundsNear(spots, { x: 500, y: 500 }, 12)).toEqual([]);
  });

  it("goes to the next one when repeated at the same place", () => {
    expect(pickRound([1, 0, 2], null, false)).toBe(1);
    expect(pickRound([1, 0, 2], 1, true)).toBe(0);
    expect(pickRound([1, 0, 2], 2, true)).toBe(1);
    // Elsewhere, the nearest, even if the round chosen is there too.
    expect(pickRound([1, 0, 2], 1, false)).toBe(1);
    // The round chosen has moved away since.
    expect(pickRound([1, 0], 7, true)).toBe(1);
    expect(pickRound([], 1, true)).toBeNull();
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
