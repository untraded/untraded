// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { createController } from "../src/lib/relief/controller";
import { DEATH, kill, player, RATE, roundOf } from "./relief-fixture";

/** A controller on a clock moved by hand. */
function bench(calm = false, round = roundOf()) {
  let next: ((now: number) => void) | null = null;
  let now = 0;
  const controller = createController(round, {
    ask: (run) => {
      next = run;
      return 1;
    },
    drop: () => {
      next = null;
    },
    calm: () => calm,
  });
  const pass = (ms: number) => {
    for (const until = now + ms; now < until; ) {
      now += 16;
      const run = next;
      next = null;
      run?.(now);
    }
  };
  return { controller, round, pass, asks: () => next !== null };
}

describe("relief controller", () => {
  it("opens still, and asks for no frame", () => {
    const { controller, round, asks } = bench();
    expect(controller.getState()).toMatchObject({ playing: false, view: "moment" });
    expect(controller.tick()).toBe(round.moment.shown);
    expect(asks()).toBe(false);
  });

  it("plays at the speed asked, and stops when paused", () => {
    const { controller, pass, asks } = bench();
    controller.seek(100);
    controller.setSpeed(2);
    controller.play();
    pass(1016);
    expect(controller.tick()).toBeCloseTo(100 + 2 * RATE, -1);
    expect(controller.getState().view).toBe("follow");
    controller.pause();
    const held = controller.tick();
    pass(500);
    expect(controller.tick()).toBe(held);
    expect(asks()).toBe(false);
  });

  it("stops at the end, and starts again from the beginning", () => {
    const { controller, round, pass } = bench();
    controller.seek(round.end - 10);
    controller.play();
    pass(1000);
    expect(controller.getState().playing).toBe(false);
    expect(controller.tick()).toBe(round.end);
    controller.play();
    pass(100);
    expect(controller.tick()).toBeLessThan(100);
  });

  it("jumps by seconds, inside the round", () => {
    const { controller, round } = bench();
    controller.seek(1000);
    controller.jump(-5);
    expect(controller.tick()).toBe(1000 - 5 * RATE);
    controller.jump(-60);
    expect(controller.tick()).toBe(round.start);
    controller.jump(600);
    expect(controller.tick()).toBe(round.end);
  });

  it("plays the moment, then holds it", () => {
    const { controller, round, pass } = bench();
    controller.playMoment();
    expect(controller.tick()).toBe(round.moment.from);
    pass(20000);
    expect(controller.getState().playing).toBe(false);
    expect(controller.tick()).toBe(round.moment.until);
  });

  it("ends on the view it shows, and follows again when played again", () => {
    const { controller, round, pass } = bench();
    controller.playMoment();
    expect(controller.getState().view).toBe("follow");
    pass(20000);
    // The camera is on the death: so is the name of the view, and the page's still is back.
    expect(controller.getState()).toMatchObject({ view: "moment", moment: round.moment });
    controller.play();
    expect(controller.getState().view).toBe("follow");
    expect(controller.tick()).toBe(round.moment.from);
    // To the end of the round, long after the death: the whole map is what is seen.
    pass(120000);
    expect(controller.getState()).toMatchObject({ playing: false, view: "map" });
    controller.play();
    expect(controller.getState().view).toBe("follow");
    // Paused by hand, or on a view the reader chose, it stays.
    controller.pause();
    expect(controller.getState().view).toBe("follow");
    controller.look("map");
    controller.playMoment();
    pass(20000);
    expect(controller.getState().view).toBe("map");
    controller.play();
    expect(controller.getState().view).toBe("map");
  });

  it("stays with a player who is alive at the end", () => {
    const round = roundOf({ kills: [kill(DEATH, "t1", "near", [30, 0, 400])] }, { me: "far" });
    const { controller, pass } = bench(false, round);
    controller.play();
    pass(120000);
    expect(controller.getState()).toMatchObject({ playing: false, view: "follow" });
  });

  it("shows how the moment came about when played from its still, then runs through it", () => {
    const round = roundOf({}, { me: "me", start: DEATH - 4 * RATE, event: DEATH });
    const { controller, pass } = bench(false, round);
    controller.play();
    expect(controller.tick()).toBe(DEATH - 4 * RATE);
    pass(1000);
    controller.pause();
    const paused = controller.tick();
    controller.play();
    expect(controller.tick()).toBe(paused);
    pass(20000);
    expect(controller.tick()).toBeGreaterThan(round.moment.until);
    // Its still again, then moved by hand: played from there.
    controller.back();
    controller.seek(DEATH);
    controller.play();
    expect(controller.tick()).toBe(DEATH);
  });

  it("plays the event the link names, and stops before the player's own death", () => {
    const kills = [kill(DEATH - 20, "t1", "far", [100, 0, 0]), kill(DEATH, "t1", "me", [0, 0, 0])];
    const round = roundOf({ kills }, { me: "me", start: 900, event: DEATH - 20 });
    expect(round.moment).toMatchObject({ kind: "kill", tick: DEATH - 20, from: 900 });
    expect(round.moment.kill?.victim.id).toBe("far");
    expect(round.moment.shown).toBeLessThan(DEATH);
    const { controller, pass } = bench(false, round);
    controller.playMoment();
    expect(controller.tick()).toBe(900);
    pass(20000);
    expect(controller.tick()).toBe(DEATH - 1);
    expect(controller.players().find((p) => p.player.mine)?.state).toBe("alive");
  });

  it("plays an action chosen in the round from before it, a bare instant from there", () => {
    const round = roundOf({
      kills: [kill(DEATH, "t1", "me", [0, 0, 0]), kill(1800, "far", "t1", [500, 0, 0])],
    });
    const { controller } = bench(false, round);
    const other = round.kills[1];
    if (!other) throw new Error("two kills");
    controller.showKill(other);
    controller.play();
    expect(controller.tick()).toBe(1800 - 5 * RATE);
    const { controller: comment } = bench(false, roundOf({}, { me: "me", start: null, at: 900 }));
    comment.play();
    expect(comment.tick()).toBe(900);
  });

  it("steps from kill to kill", () => {
    const round = roundOf({
      kills: [
        kill(700, "near", "x", [1, 1, 0]),
        kill(DEATH, "t1", "me", [0, 0, 0]),
        kill(1800, "far", "t1", [500, 0, 0]),
      ],
    });
    const { controller } = bench(false, round);
    expect(controller.stepKill(1)).toBe(true);
    expect(controller.getState()).toMatchObject({ view: null, moment: { tick: 1800 } });
    expect(controller.stepKill(1)).toBe(false);
    controller.stepKill(-1);
    controller.stepKill(-1);
    expect(controller.getState().moment.tick).toBe(700);
    controller.look("moment");
    expect(controller.tick()).toBe(round.moment.shown);
  });

  it("follows the storey of what is shown, unless one is chosen", () => {
    const radar = { pos_x: -3453, pos_y: 2887, scale: 7, lower_below: -495 };
    const round = roundOf({
      map: "de_nuke",
      radar,
      players: [player("me", "CT", (t) => [0, 0, t < 900 ? 0 : -600], DEATH)],
      kills: [kill(DEATH, null, "me", [0, 0, -600], null)],
    });
    const { controller } = bench(false, round);
    expect(controller.getState().storey).toBe("lower");
    controller.seek(500);
    expect(controller.getState().storey).toBe("upper");
    controller.setStorey("lower");
    expect(controller.getState().storey).toBe("lower");
    controller.setStorey(null);
    expect(controller.getState().storey).toBe("upper");
  });

  it("opens the playback on the whole map with reduced motion", () => {
    const { controller } = bench(true);
    controller.play();
    expect(controller.getState().view).toBe("map");
  });

  it("stops the time out of sight", () => {
    const { controller, pass } = bench();
    controller.seek(100);
    controller.play();
    controller.setVisible(false);
    pass(1000);
    expect(controller.tick()).toBe(100);
    controller.setVisible(true);
    pass(200);
    expect(controller.tick()).toBeGreaterThan(100);
  });

  it("tells the page when something happens only, the stage at every frame", () => {
    const { controller, pass } = bench();
    controller.seek(100);
    controller.play();
    const seen = { told: 0, ticked: 0 };
    controller.subscribe(() => seen.told++);
    controller.onTick(() => seen.ticked++);
    pass(1000);
    expect(seen.told).toBe(0);
    expect(seen.ticked).toBeGreaterThan(50);
    expect(controller.getState()).not.toHaveProperty("tick");
    controller.pause();
    expect(seen.told).toBe(1);
  });

  it("opens on the view the player chose last time, still on the moment", () => {
    const round = roundOf();
    const controller = createController(round, { view: "flat" });
    expect(controller.getState()).toMatchObject({ view: "flat", playing: false });
    expect(controller.tick()).toBe(round.moment.shown);
    controller.showTick(700);
    expect(controller.getState()).toMatchObject({ view: "flat", moment: { tick: 700 } });
  });

  it("lays the map flat and stands it up again without moving the time nor the action", () => {
    const kills = [kill(DEATH, "t1", "me", [0, 0, 0]), kill(1600, "far", "t1", [500, 0, 0])];
    const round = roundOf({ kills });
    const work = { calm: () => false, ask: () => 1, drop: () => {} };
    const controller = createController(round, work);
    const twice = () => {
      const [tick, { view, moment }] = [controller.tick(), controller.getState()];
      controller.flip();
      expect(controller.getState().view).toBe("flat");
      controller.flip();
      expect(controller.tick()).toBe(tick);
      expect(controller.getState()).toMatchObject({ view });
      expect(controller.getState().moment).toBe(moment);
      return view;
    };
    expect(twice()).toBe("moment");
    controller.showKill(round.kills[1] as (typeof round.kills)[number]);
    expect(twice()).toBeNull();
    controller.look("map");
    expect(twice()).toBe("map");
    controller.look("follow");
    controller.seek(1000);
    expect(twice()).toBe("follow");
    // Chosen while it was flat: it is what is shown then.
    controller.look("moment");
    controller.flip();
    controller.showKill(round.kills[1] as (typeof round.kills)[number]);
    controller.flip();
    expect(controller.getState()).toMatchObject({ view: null, moment: { tick: 1600 } });
    // Played flat: the camera is with the player, where they are by now.
    controller.look("moment");
    controller.flip();
    controller.play();
    controller.flip();
    expect(controller.getState()).toMatchObject({ view: "follow", playing: true });
    controller.pause();
    // Played flat, then stopped: the camera does not go back to where they died.
    controller.look("moment");
    controller.flip();
    controller.play();
    controller.pause();
    controller.seek(round.moment.shown + 40);
    controller.flip();
    expect(controller.getState()).toMatchObject({ view: "follow", playing: false });
    controller.destroy();
    // Opened flat.
    const flat = createController(round, { ...work, view: "flat" });
    flat.flip();
    expect(flat.getState()).toMatchObject({ view: "moment", moment: round.moment });
  });

  it("goes back to the page's own moment from an action chosen in the round", () => {
    const kills = [kill(DEATH, "t1", "me", [0, 0, 0]), kill(1800, "far", "t1", [500, 0, 0])];
    const round = roundOf({ kills });
    const { controller } = bench(false, round);
    const [mine, other] = round.kills;
    if (!mine || !other) throw new Error("two kills");
    controller.showKill(other);
    expect(controller.getState()).toMatchObject({ view: null, moment: { tick: 1800 } });
    controller.back();
    expect(controller.getState().moment).toBe(round.moment);
    expect(controller.getState().view).toBe("moment");
    expect(controller.tick()).toBe(round.moment.shown);
    // Its own row in the list is the same way back.
    controller.showKill(other);
    controller.showKill(mine);
    expect(controller.getState().moment).toBe(round.moment);
    // The whole map stays the whole map.
    controller.look("map");
    controller.showKill(other);
    controller.back();
    expect(controller.getState()).toMatchObject({ view: "map", playing: false });
  });

  it("stops on the plant and on the defuse, before the next kill", () => {
    const round = roundOf({
      kills: [kill(DEATH, "t1", "me", [0, 0, 0]), kill(1510, "far", "t1", [500, 0, 0])],
      bomb: {
        events: [
          { tick: 1500, type: "planted", player: "t1", site: "A" },
          { tick: 2000, type: "defused", player: "far", site: "A" },
        ],
        planted_at: [500, 0, 0],
      },
    });
    const { controller } = bench(false, round);
    controller.showTick(1500);
    expect(controller.getState()).toMatchObject({ view: null, moment: { kind: "tick" } });
    expect(controller.tick()).toBe(1509);
    controller.showTick(2000);
    expect(controller.tick()).toBeGreaterThan(2000);
  });
});
