// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The round drawn flat, in SVG: what the stage shows where there is no model (no WebGL2, a map we
// have not drawn), or until it is there (`sketch.ts`). The same moment, the same signature and the same pieces as on the model, a disc
// for a counter-terrorist and a square on its corner for a terrorist. It returns markup made of
// numbers and constants only: no text of the replay goes in. Pure.
import {
  FIRE_RADIUS,
  type Level,
  RADAR_MAPS,
  radarSrc,
  type Side,
  SMOKE_RADIUS,
} from "@/lib/replay";
import type { Pose } from "./camera";
import { lineAt } from "./pace";
import { bombAt, type PlayerNow, type ReliefRound, type Spot, storeyOf } from "./round";

const n = (value: number) => String(Math.round(value * 10) / 10);
const side = (of: Side | null) => (of === "CT" ? "var(--rl-ct)" : "var(--rl-t)");

/** What the picture shows of the radar's frame, for a shot: x, y, width, height. */
export function viewBoxOf(
  shot: Pose,
  [wide, high]: [number, number],
): [number, number, number, number] {
  const aspect = wide / Math.max(1, high);
  // Nothing is turned here: a line framed by its height may lie across, on a narrow picture too.
  const height = Math.max(shot.tall, Math.max(shot.wide, shot.tall) / aspect);
  const width = height * aspect;
  return [
    shot.x - (width * (1 + shot.shift[0])) / 2,
    shot.y - (height * (1 - shot.shift[1])) / 2,
    width,
    height,
  ];
}

/** The map under the round: our radar, in the ink of the page, laid twice: once would be a trace of
 * grey, most of all on a day's pale ground. Empty for a map without one. */
export function flatMap(map: string, storey: Level, id: string): string {
  if (!RADAR_MAPS.has(map)) return "";
  const box = 'x="0" y="0" width="1024" height="1024"';
  return (
    `<mask id="${id}" maskUnits="userSpaceOnUse" ${box}>` +
    `<image href="${radarSrc(map, storey)}" ${box}/></mask>` +
    `<rect ${box} fill="var(--rl-ink)" mask="url(#${id})"/>`.repeat(2)
  );
}

/** How the round falls in the picture. */
export interface Lens {
  /** Where a point of the ground is, in units of the picture; not a number behind the camera: what
   * has a point there is not drawn. */
  at: (spot: { x: number; y: number }) => [number, number];
  /** Units of the picture in a CSS pixel, so that pieces and lines keep their size whatever the
   * zoom. */
  pixel: number;
  /** A circle on the ground, of this radius in the radar's frame: how far it reaches across the
   * picture, and up. */
  spread: (radius: number) => [number, number];
  /** Which way a player looks in the picture, in degrees, clockwise from the right. */
  turn: (player: { x: number; y: number; yaw: number }) => number;
  /** In CSS pixels: the radius of a piece, and half the signature's square. */
  piece: number;
  mark: number;
}

/** The round seen from straight above. */
export const flatLens = ({ frame }: Pick<ReliefRound, "frame">, pixel: number): Lens => ({
  at: ({ x, y }) => frame.toPixel(x, y),
  pixel,
  spread: (radius) => [radius, radius],
  turn: ({ yaw }) => -yaw,
  piece: 7.5,
  mark: 14,
});

/** Everything that moves, at a tick. */
export function flatRound(
  round: ReliefRound,
  tick: number,
  players: readonly PlayerNow[],
  storey: Level,
  lens: Lens,
): string {
  const { frame, tickrate } = round;
  const { at, pixel } = lens;
  const since = (from: number) => (tick - from) / tickrate;
  const px = (size: number) => n(size * pixel);
  const other = (z: number) => round.storeys && storeyOf(round, z) !== storey;
  const dim = (z: number) => (other(z) ? 0.35 : 1);
  const line = (a: Spot, b: Spot, stroke: string, width: number, opacity: number, rest = "") => {
    const [[xa, ya], [xb, yb]] = [at(a), at(b)];
    return (
      `<path d="M${n(xa)} ${n(ya)}L${n(xb)} ${n(yb)}" stroke="${stroke}" ` +
      `stroke-width="${px(width)}" opacity="${n(opacity)}" ${rest}/>`
    );
  };
  const disc = ([x, y]: [number, number], r: number, rest: string) =>
    `<circle cx="${n(x)}" cy="${n(y)}" r="${n(r)}" ${rest}/>`;
  const cloud = ([x, y]: [number, number], radius: number, rest: string) => {
    const [rx, ry] = lens.spread(radius * frame.scale);
    return `<ellipse cx="${n(x)}" cy="${n(y)}" rx="${n(rx)}" ry="${n(ry)}" ${rest}/>`;
  };
  const out: string[] = [];

  for (const g of round.grenades) {
    if (g.detonate && g.detonate_tick !== null && tick >= g.detonate_tick) {
      const [x, y, z] = g.detonate;
      const place = at({ x, y });
      const lasting = g.end_tick !== null && tick < g.end_tick;
      const age = since(g.detonate_tick);
      if (g.type === "smoke" && lasting) {
        const look = `fill="var(--rl-ink)" opacity="${n(0.4 * dim(z))}"`;
        out.push(cloud(place, SMOKE_RADIUS, look));
      } else if ((g.type === "molotov" || g.type === "incendiary") && lasting) {
        const look = `fill="var(--rl-t)" opacity="${n(0.4 * dim(z))}"`;
        out.push(cloud(place, FIRE_RADIUS, look));
      } else if ((g.type === "flash" || g.type === "he") && age < 0.6) {
        const look = `fill="none" stroke="var(--rl-ink)" stroke-width="${px(2)}"`;
        out.push(disc(place, (6 + 40 * age) * pixel, `${look} opacity="${n(1 - age / 0.6)}"`));
      }
      continue;
    }
    // Without the place it went off at, its path is known until then, or until it is lost.
    const last = g.detonate_tick ?? g.path.ticks.at(-1) ?? 0;
    if (tick < g.throw_tick || tick >= last) continue;
    const seen = g.path.ticks.findLastIndex((t) => t <= tick);
    if (seen < 0) continue;
    const points = g.path.ticks.slice(0, seen + 1).map((_, i) => {
      const [x, y] = at({ x: g.path.x[i] ?? 0, y: g.path.y[i] ?? 0 });
      return `${n(x)} ${n(y)}`;
    });
    const [x = 0, y = 0] = [g.path.x[seen], g.path.y[seen]];
    const ink = side(g.side);
    const faded = dim(g.path.z[seen] ?? 0);
    out.push(
      `<path d="M${points.join("L")}" fill="none" stroke="${ink}" stroke-width="${px(1.5)}" ` +
        `stroke-dasharray="${px(2)} ${px(4)}" opacity="${n(0.8 * faded)}"/>`,
      disc(at({ x, y }), 3 * pixel, `fill="${ink}" opacity="${faded}"`),
    );
  }

  for (const kill of round.kills) {
    const age = since(kill.tick);
    if (age < 0 || age > 1.1 || !kill.from || !kill.at) continue;
    out.push(line(kill.from, kill.at, side(kill.attacker?.side ?? null), 3, 1 - age / 1.1));
  }

  const bomb = bombAt(round, tick);
  if (bomb?.at) {
    const [x, y] = at(bomb.at);
    const r = 7 * pixel;
    const look =
      bomb.state === "dropped"
        ? "var(--rl-ink)"
        : bomb.state === "defused"
          ? side("CT")
          : side("T");
    out.push(
      `<rect x="${n(x - r)}" y="${n(y - r * 0.7)}" width="${n(2 * r)}" height="${n(1.4 * r)}" ` +
        `fill="none" stroke="${look}" stroke-width="${px(2.5)}" opacity="${dim(bomb.at.z)}"/>` +
        disc([x, y], 2 * pixel, `fill="${look}"`),
    );
  }

  const { death } = round;
  const beam = lineAt(round, tick);
  const ink = "var(--rl-ink)";
  if (death && beam) {
    const [x, y] = at(death.at);
    const half = lens.mark * pixel;
    const box = (cx: number, cy: number, rest: string) =>
      `<rect x="${n(cx - half)}" y="${n(cy - half)}" width="${n(2 * half)}" ` +
      `height="${n(2 * half)}" ${rest}/>`;
    if (death.mate) {
      const [mx, my] = at(death.mate.at);
      out.push(line(death.at, death.mate.at, ink, 3, beam.ink));
      out.push(box(mx, my, `fill="${ink}" opacity="${n(beam.ink)}"`));
    }
    const hollow = `fill="var(--rl-ground)" stroke="${ink}" stroke-width="${px(5)}"`;
    out.push(box(x, y, `${hollow} opacity="${n(beam.ink)}"`));
  }

  // The fallen under the living, the player of the page on top.
  const rank = (p: PlayerNow) => (p.state === "dead" ? 0 : 1) + (p.player.mine ? 2 : 0);
  for (const now of [...players].sort((a, b) => rank(a) - rank(b))) {
    if (now.state === "away") continue;
    const [x, y] = at(now);
    const colour = side(now.player.side);
    const away = other(now.z);
    if (now.state === "dead") {
      const r = 5 * pixel;
      const ring = 9 * pixel;
      const around =
        now.player.side === "CT"
          ? `<circle cx="${n(x)}" cy="${n(y)}" r="${n(ring)}"`
          : `<path d="M${n(x)} ${n(y - ring * 1.25)}l${n(ring * 1.25)} ${n(ring * 1.25)}l${n(-ring * 1.25)} ${n(ring * 1.25)}l${n(-ring * 1.25)} ${n(-ring * 1.25)}Z"`;
      out.push(
        // Their side's form: the colour is not alone to say it.
        `${around} fill="none" stroke="${colour}" stroke-width="${px(1.25)}" opacity="${away ? 0.35 : 0.8}"/>`,
        `<path d="M${n(x - r)} ${n(y - r)}l${n(2 * r)} ${n(2 * r)}m0 ${n(-2 * r)}l${n(-2 * r)} ${n(2 * r)}" ` +
          `stroke="${colour}" stroke-width="${px(2.5)}" opacity="${away ? 0.35 : 0.8}"/>`,
      );
      continue;
    }
    const r = lens.piece * (now.player.mine ? 1.2 : 1) * pixel;
    const turn = n(lens.turn(now));
    const place = `transform="translate(${n(x)} ${n(y)})"`;
    const paint = away
      ? `fill="var(--rl-ground)" stroke="${colour}" stroke-width="${px(2)}" opacity="0.6"`
      : now.player.mine
        ? `fill="${ink}" stroke="${colour}" stroke-width="${px(4)}"`
        : `fill="${colour}" stroke="var(--rl-ground)" stroke-width="${px(1.5)}"`;
    const body =
      now.player.side === "CT"
        ? `<circle r="${n(r)}" ${paint}/>`
        : `<path d="M0 ${n(-r * 1.25)}L${n(r * 1.25)} 0L0 ${n(r * 1.25)}L${n(-r * 1.25)} 0Z" ${paint}/>`;
    const nose = `<path d="M${n(r * 1.3)} ${n(-r * 0.55)}L${n(r * 2.1)} 0L${n(r * 1.3)} ${n(r * 0.55)}Z" fill="${colour}" transform="rotate(${turn})"/>`;
    const blind =
      now.flash > 0.3 ? `<circle r="${n(r * 0.5)}" fill="${now.player.mine ? colour : ink}"/>` : "";
    const holds =
      bomb?.state === "carried" && bomb.by === now.player.id
        ? `<rect x="${n(r)}" y="${n(-r * 1.8)}" width="${px(6)}" height="${px(6)}" fill="${ink}"/>`
        : "";
    out.push(`<g ${place}>${nose}${body}${blind}${holds}</g>`);
  }
  return out.filter((mark) => !mark.includes("NaN")).join("");
}
