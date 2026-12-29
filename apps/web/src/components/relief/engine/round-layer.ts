// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// A round played on the model: pieces that walk and fall, arcs, smokes, fires, shots, the bomb, and
// the line from the player's death to the closest teammate. A pure function of the tick: the same
// moment always gives the same picture, so a paused round is still.
//
// Pieces and marks are gathered during the frame and drawn in a few calls, one per shape; lines are
// sent to the graphics card once per round.
import type { Vec3 } from "@/lib/relief/math";
import { lineAt } from "@/lib/relief/pace";
import { linear, type Rgb } from "@/lib/relief/palette";
import { bombAt, type PlayerNow, playersAt, type ReliefRound, storeyOf } from "@/lib/relief/round";
import {
  type Anchors,
  anchorsOf,
  type Beam,
  beamOf,
  groundOf,
  MARK,
  pieceSize,
  spanOf,
} from "@/lib/relief/stand";
import {
  FIRE_RADIUS,
  type Level,
  type ReplayGrenade,
  type Side,
  SMOKE_RADIUS,
  sampleAt,
} from "@/lib/replay";
import {
  type Batch,
  batch,
  LIT,
  type Lines,
  lines,
  type Mesh,
  mesh,
  type Point,
  type Program,
  program,
  SCENE,
} from "./gl";
import { ball, pawn, satchel, spike } from "./pieces";
import type { Relief } from "./relief";

const rgb = (hex: number): Rgb => [(hex >> 16) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];

/** The sides, on every map: their form says them too (a round pawn, a square spike). */
const SIDE: Record<Side, Rgb> = { CT: rgb(0x3f8cff), T: rgb(0xff7a1a) };
const SIDE_LIT: Record<Side, Rgb> = { CT: linear(SIDE.CT), T: linear(SIDE.T) };
const PAPER = linear(rgb(0xfffaf0));
const WHITE: Rgb = [1, 1, 1];
const BOMB = linear(rgb(0x3a2d24));
const BOMB_LIGHT = linear(rgb(0xff4a3a));
const ARC: Record<ReplayGrenade["type"], Rgb> = {
  smoke: rgb(0xf4fbff),
  flash: rgb(0xfff27a),
  he: rgb(0xff6a5a),
  molotov: rgb(0xff9a2e),
  incendiary: rgb(0xff9a2e),
  decoy: rgb(0xd8dde2),
};
/** How much higher than life the grenades fly, to read from above. */
const LOFT = 1.25;
/** Seconds a piece takes to fall, a path to fade, a shot to fade. */
const FALL = 0.45;
const PATH_FADE = 1.6;
const SHOT_FADE = 1.1;

/** What a stamp on the ground draws. */
const STAMP = { shadow: 0, ring: 1, cone: 2, glow: 3, hollow: 4, full: 5 };

const SOLID = `
layout(location=0) in vec3 a_pos;
layout(location=1) in vec3 a_nor;
layout(location=2) in float a_part;
layout(location=3) in vec4 i_at;    // place, size
layout(location=4) in vec4 i_turn;  // yaw, fall (0 to 1), direction of the fall, height rank
layout(location=5) in vec4 i_body;  // colour, glow
layout(location=6) in vec3 i_base;
layout(location=7) in vec3 i_mark;
precision highp sampler2DArray;
uniform sampler2DArray u_light;
${SCENE}
out vec3 v_nor, v_pos, v_ink; out vec2 v_lit;
void main() {
  vec3 p = a_pos * i_at.w, n = a_nor;
  float cy = cos(i_turn.x), sy = sin(i_turn.x);
  mat3 yaw = mat3(cy, 0., -sy, 0., 1., 0., sy, 0., cy);
  p = yaw * p; n = yaw * n;
  float f = i_turn.y * 1.74;  // it rests on its base's edge and its head
  if (f > 0.) {
    vec3 ax = vec3(cos(i_turn.z), 0., -sin(i_turn.z));
    p = p * cos(f) + cross(ax, p) * sin(f) + ax * dot(ax, p) * (1. - cos(f));
    n = n * cos(f) + cross(ax, n) * sin(f) + ax * dot(ax, n) * (1. - cos(f));
    p.y += sin(f) * 5.5 * i_at.w;
  }
  v_nor = n; v_pos = p + i_at.xyz;
  v_ink = a_part > 1.5 ? i_mark : a_part > .5 ? i_base : i_body.rgb;
  v_lit = vec2(textureLod(u_light, vec3(i_at.xz / u_half.xy * .5 + .5, i_turn.w), 0.).r, i_body.a);
  gl_Position = u_view * vec4(v_pos, 1.);
}`;
const SHADE = `
vec3 solid(vec3 body, vec3 n, vec3 e, vec3 pos, float lit, float glow) {
  float reach = max(pool(pos.xz), .35);
  float sun = clamp(dot(n, u_sun.xyz) * .8 + .2, 0., 1.);
  float rim = pow(1. - max(dot(n, e), 0.), 3.);
  return body * (u_lamp.rgb * sun * mix(.35, 1., lit) * 1.7 * reach
      + mix(u_shade.rgb, vec3(.7), .35) * (.55 + .45 * n.y) * .8)
    + body * glow + rim * u_lamp.rgb * .28 * reach;
}`;
const SOLID_OUT = `
in vec3 v_nor, v_pos, v_ink; in vec2 v_lit; out vec4 o;
${LIT}
${SHADE}
void main() {
  vec3 n = normalize(v_nor), e = normalize(u_eye.xyz - v_pos);
  o = vec4(grade(solid(v_ink, n, e, v_pos, v_lit.x, v_lit.y), gl_FragCoord.xy), 1.);
}`;

/** Smokes and fires: one ball, many times, placed by the shader. */
const PUFF = `
layout(location=0) in vec3 a_pos;
layout(location=1) in vec3 a_nor;
precision highp sampler2DArray;
uniform sampler2DArray u_light;
uniform vec3 u_at;
uniform vec4 u_puff;  // radius, height, growth, clock
uniform float u_fire;
uniform float u_count;
${SCENE}
out vec3 v_nor, v_pos; out float v_sun, v_h;
float h(float n) { return fract(sin(n * 78.233) * 43758.5453); }
void main() {
  vec3 p = a_pos, n = a_nor;
  float i = float(gl_InstanceID);
  float a = i * 2.39996, r = sqrt((i + .5) / u_count);
  float up = u_fire > 0. ? 0. : h(i + 3.) * sqrt(max(1. - r * r, 0.));
  vec3 c = vec3(cos(a) * r * u_puff.x, up * u_puff.y, sin(a) * r * u_puff.x) * u_puff.z;
  float beat = sin(u_puff.w * (2. + h(i) * 2.) + i);
  if (u_fire > 0.) {
    float s = (2. + 2. * h(i + 9.)) * u_puff.z;
    float tall = (3.4 + beat) * (1.3 - r);
    vec3 q = vec3(p.xz * (.62 - .5 * p.y), p.y * tall + tall * .8).xzy;
    p = c + q * s;
  } else {
    float s = (7.2 + 4.2 * h(i + 9.) + beat * .35) * (.35 + .65 * u_puff.z);
    p = c + p * s + vec3(0., s * .55, 0.);
    n = normalize(mix(n, normalize(c + vec3(0., 3., 0.)), .72));
  }
  v_h = p.y; v_nor = n; v_pos = p + u_at;
  v_sun = textureLod(u_light, vec3(u_at.xz / u_half.xy * .5 + .5, 5.), 0.).r;
  gl_Position = u_view * vec4(v_pos, 1.);
}`;
const PUFF_OUT = `
in vec3 v_nor, v_pos; in float v_sun, v_h; out vec4 o;
uniform vec3 u_body; uniform float u_fire;
${LIT}
${SHADE}
void main() {
  vec3 n = normalize(v_nor), e = normalize(u_eye.xyz - v_pos);
  if (u_fire > 0.) {
    float hot = clamp(1.1 - v_h / 15., 0., 1.);
    vec3 c = mix(vec3(1., .13, .02), vec3(1., .72, .2), hot * dot(n, e));
    o = vec4(grade(c * 1.5, gl_FragCoord.xy), 1.); return;
  }
  o = vec4(grade(solid(u_body, n, e, v_pos, v_sun, .06), gl_FragCoord.xy), 1.);
}`;
/** How many balls make a smoke, and a fire. */
const PUFFS = { smoke: 44, fire: 32 };

const DECAL = `
layout(location=0) in vec2 a_pos;
layout(location=1) in vec4 i_at;    // place, size
layout(location=2) in vec3 i_dir;   // direction, stretch
layout(location=3) in vec4 i_ink;
layout(location=4) in vec2 i_kind;  // what it draws, how much it covers
${SCENE}
out vec2 v_p; flat out vec4 v_ink; flat out vec2 v_kind;
void main() {
  v_p = a_pos; v_ink = i_ink; v_kind = i_kind;
  vec2 q = a_pos * i_at.w * vec2(1., i_dir.z);
  q = vec2(q.x * i_dir.y + q.y * i_dir.x, -q.x * i_dir.x + q.y * i_dir.y);
  gl_Position = u_view * vec4(i_at.x + q.x, i_at.y + .35, i_at.z + q.y, 1.);
}`;
const DECAL_OUT = `
in vec2 v_p; flat in vec4 v_ink; flat in vec2 v_kind; out vec4 o;
void main() {
  float d = length(v_p), a = 0.;
  float w = fwidth(d) * 1.2;
  float s = max(abs(v_p.x), abs(v_p.y)), sw = fwidth(s);
  float kind = v_kind.x, cover = v_kind.y;
  if (kind < .5) {            // a piece's shadow, thrown along +y
    float t = clamp(v_p.y, 0., .72);
    a = 1. - smoothstep(.06, .17 + t * .11, length(vec2(v_p.x, v_p.y - t)));
    a *= 1. - t * .75;
  } else if (kind < 1.5) {    // a ring, as thick as it covers
    a = smoothstep(1., 1. - w, d) * smoothstep(1. - cover - w, 1. - cover, d);
    cover = 1.;
  } else if (kind < 2.5) {    // what a player sees
    float side = abs(atan(v_p.x, v_p.y));
    a = (1. - smoothstep(.56, .66, side)) * pow(1. - min(d, 1.), 1.4) * smoothstep(.05, .2, d);
  } else if (kind < 3.5) {
    a = pow(1. - min(d, 1.), 2.);  // a glow
  } else {                    // the mark: a full square, or an empty one with a thick border
    a = 1. - smoothstep(1. - sw, 1., s);
    if (kind < 4.5) a *= smoothstep(cover - sw, cover, s);
    cover = 1.;
  }
  a *= v_ink.a;
  o = vec4(v_ink.rgb * a, a * cover);
}`;

const LINE = `
layout(location=0) in vec3 a_from;
layout(location=1) in vec3 a_to;
layout(location=2) in vec2 a_end;
layout(location=3) in vec2 a_u;
uniform float u_px;
${SCENE}
out float v_u, v_s;
void main() {
  vec4 a = u_view * vec4(a_from, 1.), b = u_view * vec4(a_to, 1.);
  vec2 d = (b.xy / b.w - a.xy / a.w) * u_half.zw;
  d = length(d) > .001 ? normalize(d) : vec2(1., 0.);
  vec4 p = a_end.x < .5 ? a : b;
  p.xy += (vec2(-d.y, d.x) * a_end.y + d * (a_end.x * 2. - 1.) * .25) * u_px / u_half.zw * 2. * p.w;
  v_u = mix(a_u.x, a_u.y, a_end.x); v_s = a_end.y;
  gl_Position = p;
}`;
const LINE_OUT = `
in float v_u, v_s; out vec4 o;
uniform vec4 u_ink; uniform vec3 u_span; // tail, head, 1 for a plain line (else it fades to its tail)
void main() {
  float a = v_u > u_span.y || v_u < u_span.x ? 0. : 1.;
  if (u_span.z < .5) a *= mix(.12, 1., clamp((v_u - u_span.x) / max(u_span.y - u_span.x, .001), 0., 1.));
  a *= smoothstep(1., .35, abs(v_s)) * u_ink.a;
  if (a < .01) discard;
  o = vec4(u_ink.rgb * a, a);
}`;

/** The light kept for a height: the terrace a piece stands on. */
const rank = (y: number) => Math.max(1, Math.min(4, Math.round(1 + (y - 5) / 4.5)));

export class RoundLayer {
  tick = 0;
  /** A picture of the whole map: the pieces shrink to their smallest size. */
  wide = false;
  private round: ReliefRound | null = null;
  private storey: Level = "upper";
  private readonly solid: Program;
  private readonly puff: Program;
  private readonly decal: Program;
  private readonly line: Program;
  private readonly shapes: Record<Side | "ball" | "bomb", Batch>;
  private readonly cloud: Mesh;
  private readonly stamps: Batch;
  /** The round's lines: the grenades' paths, then the shots, then the line to the teammate. */
  private strokes: Lines | null = null;
  private paths: Point[][] = [];
  private beam: Beam | null = null;
  /** The size of the pieces in the frame being drawn. */
  private drawn = 1;
  private mark: Rgb = WHITE;
  private pale: Rgb = WHITE;

  constructor(private readonly relief: Relief) {
    const { gl } = relief;
    this.solid = program(gl, SOLID, SOLID_OUT);
    this.puff = program(gl, PUFF, PUFF_OUT);
    this.decal = program(gl, DECAL, DECAL_OUT);
    this.line = program(gl, LINE, LINE_OUT);
    const turned = (data: Float32Array) => batch(gl, data, [3, 3, 1], [4, 4, 4, 3, 3]);
    this.shapes = {
      CT: turned(pawn()),
      T: turned(spike()),
      ball: turned(ball()),
      bomb: turned(satchel()),
    };
    this.cloud = mesh(gl, ball(9, 6), [3, 3, 1]);
    const quad = new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]);
    this.stamps = batch(gl, quad, [2], [4, 3, 4, 2]);
  }

  show(round: ReliefRound) {
    this.round = round;
    this.tick = round.moment.shown;
    this.lay();
  }

  /** The storey under the pieces: what stands on another is only outlined. */
  stand(storey: Level) {
    this.storey = storey;
    this.lay();
  }

  paint() {
    const { day, palette } = this.relief;
    this.mark = day ? palette.ink : WHITE;
    this.pale = linear(palette.high);
  }

  /** Sends the round's lines, laid on the storey's floor. */
  private lay() {
    const { round, relief } = this;
    this.strokes?.free();
    this.strokes = null;
    if (!round) return;
    this.paths = round.grenades.map((g) => this.pathOf(g));
    const shots = round.kills.map(({ from, at }): Point[] => {
      if (!from || !at) return [];
      const [a, b] = [this.ground(from), this.ground(at)];
      return [
        [a[0], a[1] + 11, a[2], 0],
        [b[0], b[1] + 11, b[2], 1],
      ];
    });
    this.beam = beamOf(round, (spot) => this.ground(spot));
    this.strokes = lines(relief.gl, [...this.paths, ...shots, this.beam?.points ?? []]);
  }

  /** A world point on the model: its place around the centre, and the floor under it. */
  private ground(spot: { x: number; y: number }): Vec3 {
    const { relief, round } = this;
    if (!round) return [0, 0, 0];
    return groundOf(round, relief.centre, (x, z) => relief.floor(x, z))(spot);
  }

  /** A grenade's flight on the model: it leaves and lands on the terraces, and flies as thrown. */
  private pathOf(g: ReplayGrenade): Point[] {
    const { ticks, x, y, z } = g.path;
    const last = ticks.length - 1;
    if (last < 0) return [];
    const from = this.ground({ x: x[0] ?? 0, y: y[0] ?? 0 })[1];
    const to = this.ground({ x: x[last] ?? 0, y: y[last] ?? 0 })[1];
    const [z0, z1] = [z[0] ?? 0, z[last] ?? 0];
    const scale = (this.round?.frame.scale ?? 1) * LOFT;
    return ticks.map((tick, i): Point => {
      const share = last ? i / last : 0;
      const at = this.ground({ x: x[i] ?? 0, y: y[i] ?? 0 });
      const rise = Math.max(0, (z[i] ?? 0) - (z0 + (z1 - z0) * share)) * scale;
      return [at[0], from + 11 * (1 - share) + (to + 2 - from) * share + rise, at[2], tick];
    });
  }

  private other(z: number): boolean {
    const { round } = this;
    return round?.storeys === true && storeyOf(round, z) !== this.storey;
  }

  draw(): Anchors {
    const { relief, round } = this;
    if (!round || !this.strokes) return { players: new Map(), line: null };
    const { gl } = relief;
    this.drawn = pieceSize(this.wide, relief.pixel);
    const now = playersAt(round, this.tick);
    const signature = lineAt(round, this.tick);

    // The two squares lie under the pieces.
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    this.squares(round, signature);
    this.decal.use();
    this.stamps.draw();

    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    for (const one of now) this.piece(one);
    this.things(round, now);
    this.solid.use();
    for (const shape of Object.values(this.shapes)) shape.draw();
    this.clouds(round);

    gl.enable(gl.BLEND);
    gl.depthMask(false);
    this.glows(round);
    this.decal.use();
    this.stamps.draw();
    this.drawLines(round, signature);
    gl.depthMask(true);

    return anchorsOf(round, this.tick, now, {
      ground: (spot) => this.ground(spot),
      project: (x, y, z) => relief.project(x, y, z),
      beam: this.beam,
      pixel: relief.pixel,
      drawn: this.drawn,
      storey: this.storey,
    });
  }

  /** The player's empty square and the teammate's full one, turned to the reader so that they stay
   * square. */
  private squares(round: ReliefRound, signature: ReturnType<typeof lineAt>) {
    const { death } = round;
    if (!death || !signature) return;
    const { yaw, pitch } = this.relief.eye;
    const turn = (yaw * Math.PI) / 180;
    const dir: [number, number] = [Math.sin(turn), Math.cos(turn)];
    const long = 1 / Math.max(0.4, Math.sin((pitch * Math.PI) / 180));
    const half = MARK.half * this.relief.pixel;
    const { ink, reach } = signature;
    const from = this.beam?.from ?? this.ground(death.at);
    this.stamp(from, half, dir, this.mark, ink, STAMP.hollow, MARK.hole, long);
    if (this.beam) {
      this.stamp(this.beam.to, half, dir, this.mark, ink * reach, STAMP.full, 1, long);
    }
  }

  /** A player's piece, with its shadow; nothing while they are away. */
  private piece(now: PlayerNow) {
    const { relief } = this;
    const { player, down } = now;
    if (now.state === "away") return;
    const at = this.ground(now);
    const side = SIDE_LIT[player.side];
    const dead = now.state === "dead";
    // The fallen take less room: the empty square around the player shows.
    const size = this.drawn * (dead ? 1 - 0.3 * Math.min(1, down / FALL) : player.mine ? 1.2 : 1);
    if (this.other(now.z)) {
      // On the other storey: the outline of its base, a ring or a square on its corner.
      const ink = dead ? 0.25 : 0.7;
      const round = player.side === "CT";
      this.stamp(
        at,
        6 * size,
        round ? [0, 1] : [Math.SQRT1_2, Math.SQRT1_2],
        SIDE[player.side],
        ink,
        round ? STAMP.ring : STAMP.hollow,
        round ? 0.22 : 0.74,
      );
      return;
    }
    const yaw = ((now.yaw + 90) * Math.PI) / 180;
    const t = Math.min(1, Math.max(0, down / FALL));
    const settling = 0.12 * Math.sin((down - FALL) * 14) * Math.exp(-(down - FALL) * 7);
    const fall = !dead ? 0 : t < 1 ? t * t : 1 - Math.max(0, settling);
    const grey = dead ? Math.min(0.72, down * 1.4) * (player.mine ? 0.35 : 1) : 0;
    const blind = Math.min(0.85, now.flash / 2);
    const tint = (c: Rgb): Rgb => {
      const one = (i: 0 | 1 | 2) =>
        (c[i] * (1 - grey) + this.pale[i] * 0.45 * grey) * (1 - blind) + blind;
      return [one(0), one(1), one(2)];
    };
    const from = player.fell?.from;
    const push = dead && from ? Math.atan2(now.x - from.x, -(now.y - from.y)) : 0;
    const glow = (dead ? (player.mine ? 0.12 : 0) : player.mine ? 0.3 : 0.22) + blind;
    const body = tint(player.mine ? PAPER : side);
    const mark = tint(player.mine ? side : PAPER);
    this.shapes[player.side].push(
      ...at,
      size,
      yaw,
      fall,
      push,
      rank(at[1]),
      ...body,
      glow,
      ...tint(side),
      ...mark,
    );
    const [sx, , sz] = relief.sun;
    const flat = Math.hypot(sx, sz);
    const dir: [number, number] = [-sx / flat, -sz / flat];
    const shade = dead ? 0.4 : 0.62;
    this.stamp(at, (dead ? 16 : 27) * size, dir, [0, 0.03, 0.04], shade, STAMP.shadow, 1);
    if (player.mine && !dead) {
      const { day, palette } = relief;
      this.stamp(at, 10.5 * size, [0, 1], SIDE[player.side], 1, STAMP.ring, 0.13);
      const sight: [number, number] = [Math.sin(yaw), Math.cos(yaw)];
      const cover = day ? 0.9 : 0.35;
      this.stamp(at, 74, sight, palette.lamp, day ? 0.75 : 0.5, STAMP.cone, cover);
    }
  }

  private since(tick: number) {
    return (this.tick - tick) / (this.round?.tickrate ?? 1);
  }

  /** The grenades in the air, and the bomb. */
  private things(round: ReliefRound, players: readonly PlayerNow[]) {
    round.grenades.forEach((g, i) => {
      const path = this.paths[i] ?? [];
      const end = g.detonate_tick ?? g.path.ticks.at(-1) ?? 0;
      if (!path.length || this.tick < g.throw_tick || this.tick >= end) return;
      const s = sampleAt(g.path.ticks, this.tick);
      const [a, b] = [path[s.i0], path[s.i1]];
      if (!a || !b) return;
      const at = [0, 1, 2].map((k) => (a[k] ?? 0) + ((b[k] ?? 0) - (a[k] ?? 0)) * s.f);
      const body = linear(ARC[g.type]);
      const size = 2.1 * this.drawn;
      this.shapes.ball.push(...at, size, 0, 0, 0, 5, ...body, 0.5, ...body, ...body);
    });
    const bomb = bombAt(round, this.tick);
    if (!bomb) return;
    const lamp = bomb.state === "planted" ? 0.4 + 2 * (1 - this.pulse(round)) : 0.4;
    const put = (at: Vec3, size: number, glow: number) =>
      this.shapes.bomb.push(...at, size, 0.5, 0, 0, 5, ...BOMB, glow, ...BOMB, ...BOMB_LIGHT);
    if (bomb.at) {
      if (!this.other(bomb.at.z)) put(this.ground(bomb.at), 1.1 * this.drawn, lamp);
      return;
    }
    const by = players.find((p) => p.player.id === bomb.by);
    if (by?.state !== "alive" || this.other(by.z)) return;
    // On its carrier's back.
    const [x, y, z] = this.ground(by);
    const yaw = ((by.yaw + 90) * Math.PI) / 180;
    const back = 5 * this.drawn;
    const at: Vec3 = [x - Math.sin(yaw) * back, y + 4 * this.drawn, z - Math.cos(yaw) * back];
    put(at, 0.6 * this.drawn, lamp);
  }

  /** 0 to 1 at each beep of the bomb. */
  private pulse(round: ReliefRound) {
    return (this.since(round.planted ?? 0) * 1.1) % 1;
  }

  /** What still burns or smokes. */
  private clouds(round: ReliefRound) {
    const { puff } = this;
    let ready = false;
    for (const g of round.grenades) {
      if (!g.detonate || !g.end_tick || !g.detonate_tick || this.tick < g.detonate_tick) continue;
      const left = -this.since(g.end_tick);
      if (left <= 0 || this.other(g.detonate[2])) continue;
      if (!ready) {
        puff.use();
        puff.set("u_body", linear(this.relief.day ? WHITE : [0.91, 0.95, 0.96]));
        ready = true;
      }
      const age = this.since(g.detonate_tick);
      const fire = g.type !== "smoke";
      const grow = (1 - (1 - Math.min(1, age / 0.9)) ** 3) * Math.min(1, left / 1.2);
      const radius = (fire ? FIRE_RADIUS : SMOKE_RADIUS) * round.frame.scale;
      const count = fire ? PUFFS.fire : PUFFS.smoke;
      const [x, y] = g.detonate;
      puff.set("u_at", this.ground({ x, y }));
      puff.set("u_puff", [radius * (fire ? 1 : 0.8), 20, grow, this.tick / round.tickrate]);
      puff.set("u_fire", fire ? 1 : 0);
      puff.set("u_count", count);
      this.cloud.draw(count);
    }
  }

  private glows(round: ReliefRound) {
    const day = this.relief.day ? 0.8 : 0;
    for (const g of round.grenades) {
      if (!g.detonate || !g.detonate_tick || this.other(g.detonate[2])) continue;
      const age = this.since(g.detonate_tick);
      if (age < 0) continue;
      const lasting = g.end_tick !== null && this.tick < g.end_tick;
      if (!lasting && (g.end_tick !== null || age >= 0.6)) continue;
      const at = this.ground({ x: g.detonate[0], y: g.detonate[1] });
      if (g.type === "molotov" || g.type === "incendiary") {
        if (!lasting) continue;
        const flicker = 0.75 + 0.15 * Math.sin(this.tick * 0.31) * Math.sin(this.tick * 0.17);
        this.stamp(at, 62, [0, 1], [1, 0.42, 0.1], flicker, STAMP.glow, 0.25 + day * 0.6);
      } else if (g.type === "smoke") {
        const ink = 0.5 * Math.min(1, age);
        if (lasting) this.stamp(at, 40, [0, 1], [0, 0.03, 0.04], ink, STAMP.glow, 1);
      } else if (age < 0.6) {
        const cover = 0.3 + day * 0.6;
        this.stamp(at, 30 + 60 * age, [0, 1], ARC[g.type], 1 - age / 0.6, STAMP.glow, cover);
      }
    }
    const bomb = bombAt(round, this.tick);
    if (!bomb?.at || bomb.state === "dropped" || this.other(bomb.at.z)) return;
    const at = this.ground(bomb.at);
    if (bomb.state === "defused") {
      this.stamp(at, 34, [0, 1], SIDE.CT, 1, STAMP.ring, 0.1);
    } else if (bomb.state === "exploded") {
      const age = Math.max(0, this.since(round.exploded ?? 0));
      const ink = Math.max(0.35, 1 - age / 1.5);
      this.stamp(at, 40 + 130 * Math.min(1, age), [0, 1], [1, 0.42, 0.1], ink, STAMP.glow, 0.5);
    } else {
      const beat = this.pulse(round);
      this.stamp(at, 10 + 26 * beat, [0, 1], [1, 0.27, 0.2], 1 - beat, STAMP.ring, 0.1);
    }
  }

  private stamp(
    at: Vec3,
    size: number,
    dir: [number, number],
    ink: Rgb,
    alpha: number,
    kind: number,
    cover: number,
    long = 1,
  ) {
    this.stamps.push(...at, size, ...dir, long, ...ink, alpha, kind, cover);
  }

  private drawLines(round: ReliefRound, signature: ReturnType<typeof lineAt>) {
    const { line, strokes, relief } = this;
    if (!strokes) return;
    const { gl, canvas } = relief;
    const ratio = canvas.width / relief.width;
    line.use();
    const draw = (
      i: number,
      ink: Rgb,
      alpha: number,
      span: [number, number, number],
      px: number,
    ) => {
      line.set("u_ink", [...ink, alpha]);
      line.set("u_span", span);
      line.set("u_px", px * ratio);
      strokes.draw(i);
    };
    round.grenades.forEach((g, i) => {
      const end = g.detonate_tick ?? g.path.ticks.at(-1) ?? 0;
      const after = this.since(end);
      if (this.tick < g.throw_tick || after > PATH_FADE) return;
      const ink = 0.95 * (1 - Math.max(0, after) / PATH_FADE);
      draw(i, ARC[g.type], ink, [g.throw_tick - 1, Math.min(this.tick, end), 0], 2.6);
    });
    round.kills.forEach((kill, i) => {
      const age = this.since(kill.tick);
      if (age < 0 || age > SHOT_FADE || !kill.from || !kill.at) return;
      const ink = SIDE[kill.attacker?.side ?? "T"];
      draw(round.grenades.length + i, ink, (1 - age / SHOT_FADE) ** 1.5, [0, 1, 0], 4.5);
    });
    if (!this.beam || !signature) return;
    gl.disable(gl.DEPTH_TEST);
    const [from, head] = spanOf(this.beam, signature.reach, relief.pixel);
    const i = round.grenades.length + round.kills.length;
    draw(i, this.mark, signature.ink, [from, head, 1], MARK.line * 0.72);
    gl.enable(gl.DEPTH_TEST);
  }
}
