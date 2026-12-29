// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The one handle on a round on the model: the page's buttons, timeline, lists and shortcuts all go
// through it, and the stage draws what it says. It runs without a stage (the clock and the chance
// answer while the model loads, or if it never comes) and it never plays by itself.
import type { Level } from "@/lib/replay";
import { LINE_END, paceAt } from "./pace";
import type { Turn } from "./rig";
import {
  type Moment,
  momentOf,
  myStorey,
  type PlayerNow,
  playersAt,
  type ReliefKill,
  type ReliefRound,
} from "./round";
import type { ReliefView } from "./shots";

export const SPEEDS = [0.5, 1, 2, 4] as const;
export type Speed = (typeof SPEEDS)[number];

/** The longest stretch of wall time a frame covers, in ms: a busy page does not leap. */
const MAX_STEP = 100;

/** What a page renders from. The time is not in it, on purpose: a component that reads the state is
 * rendered when something happens, never at each frame. The time comes through `onTick`. */
export interface ReliefState {
  playing: boolean;
  speed: Speed;
  /** `null` while a kill chosen in a list is shown. */
  view: ReliefView | null;
  /** What `view: "moment"`, or a kill, shows. */
  moment: Moment;
  /** The storey on the model, and the one chosen by hand (null: it follows the moment, then the
   * player). */
  storey: Level;
  chosenStorey: Level | null;
}

export interface ReliefController {
  readonly round: ReliefRound;
  /** The state, the same object until it changes, and its changes: for `useSyncExternalStore`. */
  getState: () => ReliefState;
  subscribe: (changed: () => void) => () => void;
  /** Every frame that moves the time, without a render: for a timeline's head or a clock. */
  onTick: (run: (tick: number) => void) => () => void;
  /** The exact tick. */
  tick: () => number;
  players: () => PlayerNow[];

  /** Plays on; from a still action, from a few seconds before it. */
  play: () => void;
  pause: () => void;
  toggle: () => void;
  /** Moves to a tick within the round; the playback goes on from there if it was running. */
  seek: (tick: number) => void;
  /** Moves by seconds: −5 and +5 for the buttons, ±1 for the arrows. */
  jump: (seconds: number) => void;
  setSpeed: (speed: Speed) => void;

  /** Changes the view. `moment` also goes back to the page's moment, and stops there. */
  look: (view: ReliefView) => void;
  /** Lays the map flat, or stands it up again as it was: the instant and the action on show stay. */
  flip: () => void;
  /** Stops on a kill: who shot and who fell. The player's own death shows its line. */
  showKill: (kill: ReliefKill) => void;
  /** Stops on an instant without a kill: the plant and the defuse show the bomb. */
  showTick: (tick: number) => void;
  /** Back to the page's moment, still, without leaving the whole map or the flat view. */
  back: () => void;
  /** The kill after (1) or before (−1) the current instant; false when there is none. */
  stepKill: (by: 1 | -1) => boolean;
  /** Plays the page's moment, from a few seconds before it to just after, then stops. */
  playMoment: () => void;
  /** Shows a storey; `null` gives the choice back. */
  setStorey: (storey: Level | null) => void;
  /** Turns and zooms around the view; `null` gives it back. */
  turn: (by: Turn | null) => void;

  /** For the stage. */
  onTurn: (run: (by: Turn | null) => void) => () => void;
  /** Time stops while nobody sees the stage. */
  setVisible: (visible: boolean) => void;
  /** Stops for good. */
  destroy: () => void;
}

export interface Clockwork {
  /** Asks for a frame, as `requestAnimationFrame` (the default). */
  ask?: (run: (now: number) => void) => number;
  drop?: (id: number) => void;
  /** Reduced motion: the playback then opens on the whole map, which does not move. */
  calm?: () => boolean;
}

export interface Setup extends Clockwork {
  /** The view it opens on, still on the moment: the one the player chose last time. */
  view?: ReliefView | undefined;
}

export function createController(round: ReliefRound, setup: Setup = {}): ReliefController {
  const {
    ask = (run) => requestAnimationFrame(run),
    drop = (id) => cancelAnimationFrame(id),
    calm = () =>
      typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches,
    view: first = "moment",
  } = setup;
  let tick = round.moment.shown;
  let state: ReliefState = {
    playing: false,
    speed: 1,
    view: first,
    moment: round.moment,
    storey: round.moment.storey,
    chosenStorey: null,
  };
  const changed = new Set<() => void>();
  const ticked = new Set<(tick: number) => void>();
  const turned = new Set<(by: Turn | null) => void>();
  let frame: number | null = null;
  let last: number | null = null;
  let visible = true;
  /** Stopped on a moment, as the page opens or as an action was chosen: not played nor moved to. */
  let held = true;
  /** Where "play the moment" stops. */
  let stop: number | null = null;
  /** The view was changed by the end of the playback, not by the reader: played again, the camera
   * follows again. */
  let rested = false;
  /** What the map was looked at from before it was laid flat; null when it opened so. */
  let stood: { view: ReliefView | null; rested: boolean } | null = null;

  /** The storey of what is shown: the moment's while it is held, the player's then. */
  const storeyNow = (next: ReliefState): Level => {
    if (next.chosenStorey) return next.chosenStorey;
    const held = !next.playing && tick === next.moment.shown;
    return held ? next.moment.storey : myStorey(round, tick);
  };
  const set = (part: Partial<ReliefState>) => {
    const next = { ...state, ...part };
    next.storey = storeyNow(next);
    const same = (Object.keys(next) as (keyof ReliefState)[]).every((k) => next[k] === state[k]);
    if (same) return;
    state = next;
    for (const run of changed) run();
  };
  const move = (to: number) => {
    held = false;
    tick = Math.min(round.end, Math.max(round.start, to));
    for (const run of ticked) run(tick);
  };

  const step = (now: number) => {
    frame = null;
    if (!state.playing) return;
    frame = ask(step);
    const ms = last === null || !visible ? 0 : Math.min(MAX_STEP, Math.max(0, now - last));
    last = now;
    if (ms === 0) return;
    let to = tick + (ms / 1000) * round.tickrate * state.speed * paceAt(round, tick);
    const end = Math.min(stop ?? round.end, round.end);
    const over = to >= end;
    if (over) to = end;
    move(to);
    if (over) finish();
    else if (storeyNow(state) !== state.storey) set({});
  };
  const halt = (rest: Partial<ReliefState> = {}) => {
    stop = null;
    last = null;
    if (frame !== null) drop(frame);
    frame = null;
    set({ ...rest, playing: false });
  };
  /** The playback stops by itself. The camera that followed the player ends on their death, or over
   * the map once it has left them: the view then takes the name of what it shows. */
  const finish = () => {
    const { death, moment, tickrate } = round;
    if (state.view !== "follow") return halt();
    const played = stop !== null;
    const own = state.moment === moment && moment.kind === "death";
    const since = death ? (tick - death.tick) / tickrate : Number.NEGATIVE_INFINITY;
    if (played || (own && since >= 0 && since <= LINE_END)) {
      held = tick === moment.shown;
      rested = true;
      halt({ view: "moment", moment });
    } else if (since >= 0) {
      rested = true;
      halt({ view: "map" });
    } else halt();
  };
  const run = () => {
    last = null;
    // Played flat: the round has left the moment, and the model takes up the player as it would have.
    if (state.view === "flat" && stood && stood.view !== "map") {
      stood = { view: "follow", rested: false };
    }
    set({ playing: true });
    frame ??= ask(step);
  };
  const seek = (to: number) => {
    // Moving by hand cancels the stop planned by `playMoment`.
    stop = null;
    move(to);
    set({});
  };
  const hold = (moment: Moment, view: ReliefView | null) => {
    halt();
    move(moment.shown);
    held = true;
    set({ moment, view });
  };
  /** From a moment, the camera goes on with the player; a view chosen for the round stays. */
  const openView = (): ReliefView => {
    if (!rested && state.view !== "moment" && state.view !== null) return state.view;
    rested = false;
    return calm() || !round.me ? "map" : "follow";
  };
  /** The view under the flat one: the one it had, unless the round has moved on since. */
  const upright = (): ReliefView | null => {
    if (stood?.view === "map") return "map";
    if (!held && (state.playing || !stood || stood.view === "follow")) {
      return calm() || !round.me ? "map" : "follow";
    }
    return state.moment === round.moment ? "moment" : null;
  };
  const show = (moment: Moment) => {
    for (const run of turned) run(null);
    rested = false;
    // On the whole map everything is in sight already: only the time moves.
    const wide = state.view === "flat" || state.view === "map";
    if (moment === round.moment) return hold(moment, wide ? state.view : "moment");
    // Two kills close together: this one is shown before the next one happens.
    const next = round.kills.find((k) => k.tick > moment.tick);
    const shown =
      moment.kind === "death" || !next
        ? moment.shown
        : Math.max(moment.tick, Math.min(moment.shown, next.tick - 1));
    hold({ ...moment, shown }, wide ? state.view : null);
  };

  const controller: ReliefController = {
    round,
    getState: () => state,
    subscribe: (run) => {
      changed.add(run);
      return () => changed.delete(run);
    },
    onTick: (run) => {
      ticked.add(run);
      return () => ticked.delete(run);
    },
    onTurn: (run) => {
      turned.add(run);
      return () => turned.delete(run);
    },
    tick: () => tick,
    players: () => playersAt(round, tick),
    play: () => {
      if (state.playing) return;
      stop = null;
      // From a still action, how it came about comes first. A bare instant has nothing before it.
      if (held && tick > state.moment.from && (state.moment.kill || tick > state.moment.tick)) {
        move(state.moment.from);
      } else if (tick >= round.end) move(round.start);
      set({ view: openView() });
      run();
    },
    pause: () => halt(),
    toggle: () => (state.playing ? controller.pause() : controller.play()),
    seek,
    jump: (seconds) => seek(tick + seconds * round.tickrate),
    setSpeed: (speed) => set({ speed }),
    look: (view) => {
      for (const run of turned) run(null);
      if (view === "flat" && state.view !== "flat") stood = { view: state.view, rested };
      rested = false;
      if (view === "moment") hold(round.moment, "moment");
      else set({ view });
    },
    flip: () => {
      if (state.view !== "flat") return controller.look("flat");
      const view = upright();
      for (const run of turned) run(null);
      rested = view === "map" && stood?.rested === true;
      set({ view });
    },
    showKill: (kill) =>
      show(kill === round.moment.kill ? round.moment : momentOf(round, kill, kill.tick)),
    showTick: (at) => show(momentOf(round, null, at)),
    back: () => show(round.moment),
    stepKill: (by) => {
      const held = !state.playing && tick === state.moment.shown ? state.moment.kill : null;
      const kill = held
        ? round.kills[round.kills.indexOf(held) + by]
        : by > 0
          ? round.kills.find((k) => k.tick > tick)
          : round.kills.findLast((k) => k.tick < tick);
      if (!kill) return false;
      controller.showKill(kill);
      return true;
    },
    playMoment: () => {
      const { from, until, tick: event } = round.moment;
      if (tick < from || tick >= event) move(from);
      set({ view: openView(), moment: round.moment });
      run();
      stop = until;
    },
    setStorey: (chosenStorey) => set({ chosenStorey }),
    turn: (by) => {
      for (const run of turned) run(by);
    },
    setVisible: (now) => {
      visible = now;
      last = null;
    },
    destroy: () => {
      halt();
      changed.clear();
      ticked.clear();
      turned.clear();
    },
  };
  return controller;
}
