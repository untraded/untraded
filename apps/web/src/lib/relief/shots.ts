// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// What the camera shows of a round: the moment, the player followed, the whole map, the map seen
// flat. A pure function of the time, so moving back in the round moves the camera back too. In the
// radar's frame.
import { sampleAt } from "@/lib/replay";
import { between, ease, type Pose, pose, type Shot } from "./camera";
import { HOLD } from "./pace";
import { bombDone, type Moment, playersAt, type ReliefRound, type Spot } from "./round";

export type ReliefView = "moment" | "follow" | "map" | "flat";

/** Where the subject sits in the picture, and how much of the map to show. */
export interface Framing {
  shift: [number, number];
  /** Multiplies the sizes: under 1, closer. */
  scale: number;
  /** The picture's height, in lengths of the line to the teammate. */
  line: number;
  /** Every view looks the way the one of the death does: from one to the next, the map never turns
   * under who reads the round. The flat view keeps the north up. */
  steady?: boolean;
  /** The share of the picture's height covered at its foot (the legend of a phone's small picture):
   * the players a shot is about stand above it. */
  foot?: number;
}

export const FRAMING: Framing = { shift: [0, 0.02], scale: 1, line: 1.5 };

/** The model's place in the radar's frame: its box, or the whole frame without a model. */
export type Box = [x0: number, y0: number, x1: number, y1: number];
export const WHOLE: Box = [0, 0, 1024, 1024];

/** Where the camera stands when nothing asks for another side: a little west of the south. */
const FACING = -24;
/** The shortest line framed: closer than this, the picture would lose the map around it. */
const NEAR = 130;
/** Seconds between two places of the path the camera follows. */
const STEP = 0.25;
/** How far the followed player goes before the camera cuts to them, with reduced motion. */
const CUT = 110;

type Place = [x: number, y: number];

export interface Shots {
  /** The shot of a view, the camera moving with the time in `follow`. `calm`: it cuts. */
  of: (view: ReliefView, moment: Moment, tick: number, calm: boolean) => Pose;
}

export function shotsOf(round: ReliefRound, box: Box, framing: Framing = FRAMING): Shots {
  const centre: Place = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
  const size: Place = [box[2] - box[0], box[3] - box[1]];
  const { shift, scale, steady = false, foot = 0 } = framing;
  const place = ({ x, y }: Spot): Place => round.frame.toPixel(x, y);
  const { death } = round;
  const fell = death && place(death.at);
  const mate = death?.mate ? place(death.mate.at) : null;
  /** The line to the teammate falls towards the reader. */
  const along =
    fell && mate ? (Math.atan2(mate[0] - fell[0], mate[1] - fell[1]) * 180) / Math.PI - 7 : null;
  const facing = (steady ? along : null) ?? FACING;
  const at = ([x, y]: Place, wide: number, rest: Partial<Shot> = {}): Pose =>
    pose({
      x,
      y,
      yaw: facing,
      pitch: 44,
      wide: wide * scale,
      tall: wide * 0.62 * scale,
      shift,
      ...rest,
    });

  /** All of `tall` above the foot of the picture. */
  const above = (tall: number): Partial<Shot> => ({
    tall: tall / (1 - foot),
    shift: [shift[0], shift[1] + foot],
  });

  const path = pathOf(round, place);
  const cuts = cutsOf(path);
  // Turned a quarter, the map is as wide as it was deep.
  const across = steady && along !== null ? Math.sin((facing * Math.PI) / 180) ** 2 : 0;
  const [wide, deep] = [
    size[0] + (size[1] - size[0]) * across,
    size[1] + (size[0] - size[1]) * across,
  ];
  const map = at(centre, wide * 1.06, { tall: deep * 1.06 * scale, pool: 460 });
  const flat = at(centre, size[0] * 1.08, {
    tall: size[1] * 1.08 * scale,
    pitch: 88,
    yaw: 0,
    pool: 900,
  });
  const beside = (tick: number, calm: boolean): Pose => {
    const list = calm ? cuts : path;
    const i = Math.max(0, (tick - round.start) / round.tickrate / STEP);
    const a = list[Math.min(list.length - 1, Math.floor(i))];
    const b = list[Math.min(list.length - 1, Math.floor(i) + 1)];
    if (!a || !b) return map;
    const f = calm ? 0 : i - Math.floor(i);
    return at([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], 330, { pitch: 38, pool: 190 });
  };

  /** Two places, both in the picture. */
  const pair = (a: Place, b: Place): Pose => {
    const apart = Math.max(150, Math.hypot(a[0] - b[0], a[1] - b[1]) * 1.9);
    return at([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], apart, {
      ...above(apart * scale),
      pitch: 52,
      pool: Math.max(150, apart * 0.7),
    });
  };

  const body = fell && at(fell, 210, { pitch: 33, yaw: steady ? facing : -34, pool: 120 });
  /** The death and the teammate: the line falls towards the reader, whole in the picture. */
  const gap = (() => {
    if (!death || !fell) return null;
    if (!mate || along === null) {
      return death.kill.from ? pair(fell, place(death.kill.from)) : body;
    }
    const [dx, dy] = [mate[0] - fell[0], mate[1] - fell[1]];
    const long = Math.max(NEAR, Math.hypot(dx, dy));
    return at([(fell[0] + mate[0]) / 2, (fell[1] + mate[1]) / 2], 380, {
      ...above(long * framing.line * scale),
      pitch: 50,
      yaw: along,
      pool: 235,
    });
  })();

  const site = (spot: Place) => at(spot, 400, { pitch: 42, yaw: steady ? facing : 18, pool: 210 });

  const still = (moment: Moment): Pose => {
    if (moment.kind === "death" && gap) return gap;
    if (moment.kill) {
      // Without the place of one of the two, the other's; without either, the whole map.
      const [a, b] = [moment.kill.at ?? moment.kill.from, moment.kill.from ?? moment.kill.at];
      return a && b ? pair(place(a), place(b)) : map;
    }
    const bomb = bombDone(round, moment.tick);
    if (bomb) return site(place(bomb));
    return round.me ? beside(moment.shown, true) : map;
  };

  // The camera of `follow`: with the player, on their death and the line, then over the round
  // they no longer play, and on the bomb.
  const keys: { at: number; shot: (tick: number) => Pose }[] = [];
  const last = (seconds: number) => (death?.tick ?? 0) + seconds * round.tickrate;
  const planted = round.bomb.planted_at;
  if (!round.me) keys.push({ at: round.start, shot: () => map });
  else keys.push({ at: round.start, shot: (tick) => beside(tick, false) });
  if (death && body && gap) {
    keys.push(
      { at: Math.max(round.start, last(-1.5)), shot: (tick) => beside(tick, false) },
      { at: last(0.2), shot: () => body },
      { at: last(HOLD.from), shot: () => body },
      { at: last(HOLD.from + 0.2), shot: () => gap },
      { at: last(3), shot: () => gap },
      { at: last(6), shot: () => map },
    );
    if (planted && round.planted !== null) {
      const [x, y, z] = planted;
      const bomb = site(place({ x, y, z }));
      const from = Math.max(round.planted - 6 * round.tickrate, last(6));
      keys.push({ at: from, shot: () => map }, { at: from + 6 * round.tickrate, shot: () => bomb });
    }
  }
  const follow = (tick: number, calm: boolean): Pose => {
    let i = 0;
    while (i + 1 < keys.length && (keys[i + 1]?.at ?? 0) <= tick) i++;
    const [a, b] = [keys[i], keys[i + 1]];
    if (!a) return map;
    if (calm) return death && tick >= death.tick ? a.shot(tick) : beside(tick, true);
    if (!b || tick <= a.at) return a.shot(tick);
    return between(a.shot(tick), b.shot(tick), ease((tick - a.at) / (b.at - a.at)));
  };

  return {
    of: (view, moment, tick, calm) => {
      if (view === "moment") return still(moment);
      if (view === "map") return map;
      if (view === "flat") return flat;
      return round.me ? follow(tick, calm) : map;
    },
  };
}

/** Where the player of the page goes until they die, averaged over a second and a half: a dolly,
 * not a shoulder camera. One place every `STEP` seconds. */
function pathOf(round: ReliefRound, place: (spot: Spot) => Place): Place[] {
  const mine = round.players.find((p) => p.mine);
  if (!mine) return [];
  const until = Math.min(mine.fell?.tick ?? round.end, mine.goneAt ?? round.end);
  const count = Math.max(1, Math.ceil((round.end - round.start) / round.tickrate / STEP) + 1);
  const known: (Place | null)[] = [];
  let held: Place | null = null;
  for (let i = 0; i < count; i++) {
    const tick = Math.min(until, round.start + i * STEP * round.tickrate);
    const { i0 } = sampleAt(round.ticks, tick);
    const [x, y] = [mine.states.x[i0], mine.states.y[i0]];
    if (x != null && y != null && mine.states.alive[i0] !== 0) held = place({ x, y, z: 0 });
    known.push(held);
  }
  const first = known.find((p) => p !== null);
  if (!first) return [];
  return known.map((_, i) => {
    let [x, y, n] = [0, 0, 0];
    for (let k = i - 3; k <= i + 3; k++) {
      const p = known[Math.min(count - 1, Math.max(0, k))] ?? first;
      x += p[0];
      y += p[1];
      n++;
    }
    return [x / n, y / n];
  });
}

/** The same path in cuts: the camera stays until the player is far, then is on them at once. */
function cutsOf(path: Place[]): Place[] {
  let held = path[0];
  return path.map((p) => {
    if (!held || Math.hypot(p[0] - held[0], p[1] - held[1]) > CUT) held = p;
    return held;
  });
}

/** The players the picture is about at a moment, the most important first: they keep their name
 * whatever the crowd. */
export function castOf(round: ReliefRound, moment: Moment): string[] {
  const names = [
    round.me,
    moment.kind === "death" ? round.death?.mate?.id : null,
    moment.kill?.victim.id,
    moment.kill?.attacker?.id,
  ];
  const here = new Set(playersAt(round, moment.shown).map((p) => p.player.id));
  return [...new Set(names)].filter((id): id is string => id != null && here.has(id));
}
