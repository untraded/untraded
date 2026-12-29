// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import type { Replay, ReplayWinProb } from "../src/lib/replay";
import { chanceAt, curve, events, keyMoments, points, stepAt } from "../src/lib/winprob";

// A round: the freeze ends at 100; a kill at 300 helps the CT (0.5 → 0.7), a small one at 400
// helps the T (0.7 → 0.65), the bomb is planted at 500 (0.65 → 0.4), the T win at 800.
const winprob: ReplayWinProb = {
  model: "1.0",
  ticks: [100, 200, 300, 300, 400, 400, 500, 500, 600, 800],
  p_ct: [0.5, 0.5, 0.5, 0.7, 0.7, 0.65, 0.65, 0.4, 0.38, 0],
  swings: [
    { tick: 300, event: "kill", player: "1", side: "CT", swing: 0.2 },
    { tick: 300, event: "kill", player: "6", side: "T", swing: -0.2 },
    { tick: 400, event: "kill", player: "7", side: "T", swing: 0.04 },
    { tick: 400, event: "kill", player: "8", side: "T", swing: 0.01 },
    { tick: 400, event: "kill", player: "2", side: "CT", swing: -0.05 },
    { tick: 500, event: "plant", player: "7", side: "T", swing: 0.25 },
  ],
};
const replay = { start_tick: 0, freeze_end_tick: 100, end_tick: 800 } as Replay;

describe("winprob", () => {
  it("draws the curve from the round's start", () => {
    const points = curve(replay, winprob);
    expect(points[0]).toEqual({ tick: 0, p: 0.5 });
    expect(points.at(-1)).toEqual({ tick: 800, p: 0 });
  });

  it("reads the chance at a tick, after the step on an event's tick", () => {
    expect(chanceAt(winprob, 50)).toBe(0.5);
    expect(chanceAt(winprob, 300)).toBe(0.7);
    expect(chanceAt(winprob, 450)).toBe(0.65);
  });

  it("groups the swings by action and reads the move on the curve", () => {
    const list = events(winprob);
    expect(list.map((e) => [e.tick, e.event, Number(e.ct.toFixed(2)), e.gainer])).toEqual([
      [300, "kill", 0.2, "CT"],
      [400, "kill", -0.05, "T"],
      [500, "plant", -0.25, "T"],
    ]);
    expect(list[1]?.credits.map((c) => c.player)).toEqual(["7", "8", "2"]);
  });

  it("reads the move between the last two points of the tick, past a sample on the same tick", () => {
    const sampled: ReplayWinProb = {
      model: "1.0",
      ticks: [100, 200, 200, 200],
      p_ct: [0.5, 0.3, 0.5, 0.3],
      swings: [
        { tick: 200, event: "kill", player: "6", side: "T", swing: 0.2 },
        { tick: 200, event: "kill", player: "1", side: "CT", swing: -0.2 },
      ],
    };
    const [kill] = events(sampled);
    expect(kill?.ct).toBeCloseTo(-0.2);
    expect(kill?.gainer).toBe("T");
  });

  it("falls back on the swings when the curve has no step on the tick", () => {
    const flat: ReplayWinProb = {
      model: "1.0",
      ticks: [100, 300],
      p_ct: [0.5, 0.6],
      swings: [{ tick: 200, event: "kill", player: "1", side: "CT", swing: 0.15 }],
    };
    expect(events(flat)[0]?.ct).toBeCloseTo(0.15);
  });

  it("counts the action that decides the round, whose tick has the result too", () => {
    const won: ReplayWinProb = {
      model: "1.0",
      ticks: [100, 200, 200, 200],
      p_ct: [0.6, 0.575, 1, 1],
      swings: [{ tick: 200, event: "defuse", player: "6", side: "CT", swing: 0.425 }],
    };
    expect(events(won)[0]?.ct).toBeCloseTo(0.425);
    expect(stepAt(won, 200)).toEqual({ before: 0.575, after: 1 });
  });

  it("tells apart two actions of one tick, and covers both when asked for the tick", () => {
    // Each step is counted from the state before the tick; the next point has seen both.
    const both: ReplayWinProb = {
      model: "1.0",
      ticks: [100, 200, 200, 200, 200, 200, 264],
      p_ct: [0.5, 0.31, 0.5, 0.35, 0.5, 0.4, 0.27],
      swings: [
        { tick: 200, event: "kill", player: "7", side: "T", swing: 0.15 },
        { tick: 200, event: "plant", player: "8", side: "T", swing: 0.1 },
      ],
    };
    expect(events(both).map((e) => [e.event, Number(e.ct.toFixed(2))])).toEqual([
      ["kill", -0.15],
      ["plant", -0.1],
    ]);
    expect(stepAt(both, 200)).toEqual({ before: 0.5, after: 0.27 });
  });

  it("covers two kills of one tick, which share a step", () => {
    const pair: ReplayWinProb = {
      model: "1.0",
      ticks: [100, 200, 200, 264, 264, 264],
      p_ct: [0.5, 0.5, 0.4, 0.1, 0.3, 0.1],
      swings: [
        { tick: 200, event: "kill", player: "7", side: "T", swing: 0.1 },
        { tick: 264, event: "kill", player: "7", side: "T", swing: 0.2 },
      ],
    };
    expect(stepAt(pair, 200)).toEqual({ before: 0.5, after: 0.4 });
    // Past the sample that has seen the next kill already.
    expect(stepAt(pair, 200, 2)).toEqual({ before: 0.5, after: 0.3 });
  });

  it("does not credit two kills with a round that ends on its own a moment later", () => {
    const late: ReplayWinProb = {
      model: "1.0",
      ticks: [100, 200, 200, 230],
      p_ct: [0.6, 0.6, 0.7, 1],
      swings: [{ tick: 200, event: "kill", player: "7", side: "CT", swing: 0.1 }],
    };
    expect(stepAt(late, 200, 2)).toEqual({ before: 0.6, after: 0.7 });
    // They were the last of their side: the result is theirs.
    expect(stepAt(late, 200, 2, true)).toEqual({ before: 0.6, after: 1 });
  });

  it("finds the actions that weighed most", () => {
    const list = events(winprob);
    expect(keyMoments(list, 2).map((e) => e.tick)).toEqual([500, 300]);
  });

  it("writes shares as signed points", () => {
    expect(points(0.349)).toBe("+35");
    expect(points(-0.08)).toBe("−8");
    expect(points(0.001)).toBe("0");
  });

  it("keeps the move of the action that ends the round, whose tick also holds the result", () => {
    const defused: ReplayWinProb = {
      model: "1.1",
      ticks: [100, 300, 300, 500, 500, 500],
      p_ct: [0.5, 0.5, 0.65, 0.784, 1, 1],
      swings: [
        { tick: 300, event: "kill", player: "1", side: "CT", swing: 0.15 },
        { tick: 300, event: "kill", player: "6", side: "T", swing: -0.15 },
        { tick: 500, event: "defuse", player: "1", side: "CT", swing: 0.216 },
      ],
    };
    const list = events(defused);
    expect(list.map((e) => [e.event, Number(e.ct.toFixed(3)), e.gainer])).toEqual([
      ["kill", 0.15, "CT"],
      ["defuse", 0.216, "CT"],
    ]);
    expect(keyMoments(list, 1).map((e) => e.event)).toEqual(["defuse"]);

    const eliminated: ReplayWinProb = {
      model: "1.1",
      ticks: [100, 400, 400, 400, 400],
      p_ct: [0.5, 0, 0.2, 0, 0], // a sample first, which sees the last CT dead
      swings: [
        { tick: 400, event: "kill", player: "6", side: "T", swing: 0.14 },
        { tick: 400, event: "kill", player: "7", side: "T", swing: 0.06 },
        { tick: 400, event: "kill", player: "1", side: "CT", swing: -0.2 },
      ],
    };
    const [last] = events(eliminated);
    expect(last?.ct).toBeCloseTo(-0.2);
    expect(last?.gainer).toBe("T");
  });

  it("does not take the result for a move when the last kill leaves the round open", () => {
    // The clock runs out on the tick of a kill: the CT win, though that kill cost them.
    const timeout: ReplayWinProb = {
      model: "1.1",
      ticks: [100, 400, 400, 400],
      p_ct: [0.9, 0.95, 0.8, 1],
      swings: [
        { tick: 400, event: "kill", player: "6", side: "T", swing: 0.15 },
        { tick: 400, event: "kill", player: "1", side: "CT", swing: -0.15 },
      ],
    };
    const [kill] = events(timeout);
    expect(kill?.ct).toBeCloseTo(-0.15);
    expect(kill?.gainer).toBe("T");
  });

  it("tells apart two actions on one tick", () => {
    // A kill and the plant on tick 300, then a trade on tick 500: one step each for the first two,
    // a single one for the two kills.
    const shared: ReplayWinProb = {
      model: "1.1",
      ticks: [100, 300, 300, 300, 300, 500, 500, 800],
      p_ct: [0.5, 0.5, 0.7, 0.7, 0.66, 0.66, 0.86, 1],
      swings: [
        { tick: 300, event: "kill", player: "1", side: "CT", swing: 0.2 },
        { tick: 300, event: "kill", player: "6", side: "T", swing: -0.2 },
        { tick: 300, event: "plant", player: "7", side: "T", swing: 0.04 },
        { tick: 500, event: "kill", player: "2", side: "CT", swing: 0.2 },
        { tick: 500, event: "kill", player: "7", side: "T", swing: -0.2 },
        { tick: 500, event: "kill", player: "8", side: "T", swing: 0.12 },
        { tick: 500, event: "kill", player: "2", side: "CT", swing: -0.12 },
      ],
    };
    expect(events(shared).map((e) => [e.tick, e.event, Number(e.ct.toFixed(2)), e.gainer])).toEqual(
      [
        [300, "kill", 0.2, "CT"],
        [300, "plant", -0.04, "T"],
        [500, "kill", 0.08, "CT"],
      ],
    );
  });

  it("gives a suicide its cost, on the last tick too", () => {
    const fallen: ReplayWinProb = {
      model: "1.1",
      ticks: [100, 400, 400, 400],
      p_ct: [0.9, 0.9, 1, 1],
      swings: [{ tick: 400, event: "kill", player: "6", side: "T", swing: -0.1 }],
    };
    expect(events(fallen)[0]?.ct).toBeCloseTo(0.1);
  });
});
