// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The relief engine: a map as a lit scale model on the page's own background, and the round played
// on it. It draws when asked, never on its own: a round that is still costs nothing.
import { type Pose, pixelOf, type View, viewOf } from "@/lib/relief/camera";
import { unit, type Vec3 } from "@/lib/relief/math";
import { floorFor, type ModelData, modelMesh } from "@/lib/relief/model";
import { isDay, linear, type Palette } from "@/lib/relief/palette";
import { Rig, type Turn } from "@/lib/relief/rig";
import type { ReliefRound } from "@/lib/relief/round";
import type { Box } from "@/lib/relief/shots";
import { type Anchors, projectOf } from "@/lib/relief/stand";
import type { Level } from "@/lib/replay";
import type { Surface } from "../surface";
import { openContext, releaseContext } from "./context";
import { LIT, type Mesh, mesh, type Program, program, SCENE, SCENE_SIZE } from "./gl";
import { type BakedLight, bakeLight } from "./light";
import { RoundLayer } from "./round-layer";

const SUN: Vec3 = unit([-0.78, 0.62, -0.5]);
/** The most pixels drawn for one of the page: phones have small screens and small cards. */
const SHARP = { small: 1.5, large: 2, width: 600 };

const MODEL = `
layout(location=0) in vec3 a_pos;
layout(location=1) in vec3 a_nor;
layout(location=2) in float a_layer;
${SCENE}
out vec3 v_pos, v_nor; out float v_layer;
void main() { v_pos = a_pos; v_nor = a_nor; v_layer = a_layer; gl_Position = u_view * vec4(a_pos, 1.); }`;
const MODEL_OUT = `
precision highp sampler2DArray;
in vec3 v_pos, v_nor; in float v_layer; out vec4 o;
uniform sampler2DArray u_light;
${LIT}
void main() {
  vec3 n = normalize(v_nor);
  float top = step(.5, n.y);
  vec2 uv = (v_pos.xz + n.xz * 1.6) / u_half.xy * .5 + .5;
  float y = v_pos.y;
  // The height as a rank (HEIGHTS): the light is kept per rank.
  float layer = y < 5. ? y / 5. : y < 18.5 ? 1. + (y - 5.) / 4.5 : 4. + (y - 18.5) / 8.5;
  if (top > .5) layer = v_layer;
  float low = floor(layer);
  vec4 l = mix(texture(u_light, vec3(uv, low)), texture(u_light, vec3(uv, min(low + 1., 5.))), layer - low);
  float reach = pool(v_pos.xz);
  float sun = max(dot(n, u_sun.xyz), 0.);
  vec3 plaster = mix(u_low.rgb, u_high.rgb, clamp((layer - 1.) / 3., 0., 1.));
  plaster = mix(plaster, u_wall.rgb, top * step(4.5, v_layer));
  vec3 light = u_lamp.rgb * sun * l.r * mix(.12, 1., reach) * 1.75
    + u_shade.rgb * (.55 + .45 * n.y) * mix(.35, 1., l.g) * l.g * mix(.45, 1., reach)
    + u_lamp.rgb * .10 * l.g * reach;
  vec3 c = plaster * light;
  c += u_lamp.rgb * top * l.b * l.r * reach * .10;
  o = vec4(grade(c, gl_FragCoord.xy), 1.);
}`;

const TABLE = `
layout(location=0) in vec2 a_pos;
${SCENE}
out vec2 v_pos;
void main() { v_pos = a_pos * u_half.xy * 3.; gl_Position = u_view * vec4(v_pos.x, 0., v_pos.y, 1.); }`;
const TABLE_OUT = `
precision highp sampler2DArray;
in vec2 v_pos; out vec4 o;
uniform sampler2DArray u_light; uniform vec3 u_dusk;
${LIT}
void main() {
  vec2 uv = v_pos / u_half.xy * .5 + .5;
  vec2 e = max(abs(v_pos) - u_half.xy + 14., 0.);
  float in_ = 1. - smoothstep(0., 14., max(e.x, e.y));
  vec4 l = mix(vec4(1., 1., 0., 1.), texture(u_light, vec3(clamp(uv, 0., 1.), 0.)), in_);
  float reach = pool(v_pos);
  float dark = (1. - l.r) * .62 * reach + (1. - l.g) * .7;
  vec3 glow = u_lamp.rgb * reach * l.r * (1. - u_sun.w) * .055 * u_shade.rgb * 3.;
  float grain = (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - .5) / 200. * u_eye.w;
  float a = clamp(dark + grain, 0., 1.);
  o = vec4(u_dusk * a + pow(glow, vec3(1. / 2.2)) * .35 * (1. - a) , a);
}`;

/** A storey of the map, on the graphics card. */
interface Storey {
  model: Mesh;
  light: BakedLight;
  floor: (x: number, z: number) => number;
}

export type Models = Partial<Record<Level, ModelData>>;

/** The next frame, or soon after in a hidden tab, which has none. */
const breath = () =>
  new Promise<void>((done) => {
    const timer = setTimeout(done, 60);
    requestAnimationFrame(() => {
      clearTimeout(timer);
      done();
    });
  });

export class Relief implements Surface {
  readonly kind = "model";
  readonly sun = SUN;
  readonly box: Box;
  /** The model's centre in the radar's frame: the origin of what is drawn. */
  readonly centre: [number, number];
  private readonly size: [number, number];
  private readonly storeys = new Map<Level, Storey>();
  private storey: Storey | null = null;
  private level: Level = "upper";
  private readonly table: Mesh;
  private readonly modelProgram: Program;
  private readonly tableProgram: Program;
  private readonly scene = new Float32Array(SCENE_SIZE);
  private readonly layer: RoundLayer;
  private readonly rig: Rig;
  private frame = 0;
  private gone = false;
  palette: Palette;
  day: boolean;
  private dusk: Vec3 = [0, 0, 0];
  view: View;
  /** Where the camera looks from in the last frame, the hand included. */
  eye: Pose;
  /** A grain finer than a shade, against bands in the gradients; 0 for a picture to compress. */
  grain = 1;
  /** The canvas in CSS pixels. */
  width = 1;
  height = 1;
  after: Surface["after"] = null;

  static readonly context = openContext;
  static readonly release = releaseContext;

  /** Makes the engine and the storey it opens on. The heavy part is spread over some frames; null
   * when `cancelled` meanwhile, or when the context was lost. */
  static async create(
    canvas: HTMLCanvasElement,
    gl: WebGL2RenderingContext,
    models: Models,
    first: { palette: Palette; storey: Level; pose: Pose },
    cancelled: () => boolean = () => false,
  ): Promise<Relief | null> {
    const relief = new Relief(canvas, gl, models, first);
    const steps = relief.build(first.storey);
    while (!steps.next().done) {
      await breath();
      if (cancelled() || gl.isContextLost()) {
        relief.destroy();
        return null;
      }
    }
    relief.setStorey(first.storey);
    if (!gl.isContextLost()) return relief;
    relief.destroy();
    return null;
  }

  private constructor(
    readonly canvas: HTMLCanvasElement,
    readonly gl: WebGL2RenderingContext,
    private readonly models: Models,
    { palette, pose }: { palette: Palette; pose: Pose },
  ) {
    const data = models.upper ?? models.lower;
    if (!data) throw new Error("relief: no model");
    const [x0, y0, x1, y1] = data.box;
    this.box = data.box;
    this.centre = [(x0 + x1) / 2, (y0 + y1) / 2];
    this.size = [x1 - x0, y1 - y0];
    this.table = mesh(gl, new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]), [2]);
    this.modelProgram = program(gl, MODEL, MODEL_OUT);
    this.tableProgram = program(gl, TABLE, TABLE_OUT);
    const scene = gl.createBuffer();
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, scene);
    gl.bufferData(gl.UNIFORM_BUFFER, this.scene, gl.DYNAMIC_DRAW);
    this.layer = new RoundLayer(this);
    this.palette = palette;
    this.day = isDay(palette);
    this.rig = new Rig(pose);
    this.eye = pose;
    this.view = viewOf(pose, 1, this.centre);
    this.paint(palette);
    this.resize();
  }

  /** A storey's geometry and light, made once. */
  private *build(level: Level): Generator<void, void> {
    const data = this.models[level];
    if (!data || this.storeys.has(level)) return;
    const { gl } = this;
    const shape = modelMesh(data);
    const model = mesh(gl, shape.data, [3, 3, 1], shape.index);
    const floor = floorFor(data, shape);
    const small = Math.min(screen.width, screen.height) < SHARP.width;
    const light = yield* bakeLight(gl, model, this.size, SUN, small ? 1024 : 1536);
    this.storeys.set(level, { model, light, floor });
  }

  setStorey(level: Level) {
    const known = this.models[level] ? level : "upper";
    if (this.storey && this.level === known) return;
    if (!this.storeys.has(known)) for (const _ of this.build(known));
    this.level = known;
    this.storey = this.storeys.get(known) ?? null;
    this.layer.stand(level);
    this.ask();
  }

  /** The floor's height under a point around the centre. */
  floor(x: number, z: number): number {
    return this.storey?.floor(x, z) ?? 0;
  }

  show(round: ReliefRound) {
    this.layer.show(round);
    this.ask();
  }

  seek(tick: number) {
    this.layer.tick = tick;
    this.ask();
  }

  setWide(wide: boolean) {
    this.layer.wide = wide;
    this.ask();
  }

  resize() {
    // Read here only: asked for in every frame, it would lay the page out again each time.
    this.width = Math.max(1, this.canvas.clientWidth);
    this.height = Math.max(1, this.canvas.clientHeight);
    const most = this.width < SHARP.width ? SHARP.small : SHARP.large;
    const ratio = Math.min(most, devicePixelRatio || 1);
    const w = Math.max(1, Math.round(this.width * ratio));
    const h = Math.max(1, Math.round(this.height * ratio));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
      // The canvas is empty now: it is drawn again before the page shows it.
      this.draw();
    }
  }

  paint(palette: Palette) {
    this.palette = palette;
    this.day = isDay(palette);
    const [lamp, shade, low, high, wall] = (["lamp", "shade", "low", "high", "wall"] as const).map(
      (key) => linear(palette[key]),
    );
    const deep = this.day ? 0.34 : 0.03;
    if (shade) this.dusk = shade.map((v) => (v * deep) ** (1 / 2.2)) as Vec3;
    [lamp, shade, low, high, wall].forEach((colour, i) => {
      if (colour) this.scene.set(colour, 24 + i * 4);
    });
    this.scene.set([...SUN, this.day ? 1 : 0], 20);
    this.layer.paint();
    this.ask();
  }

  go(shot: () => Pose, ms: number) {
    this.rig.go(shot, ms, performance.now());
    this.ask();
  }

  turn(by: Turn | null) {
    this.rig.turn(by);
    this.ask();
  }

  ask() {
    if (!this.frame && !this.gone) this.frame = requestAnimationFrame(() => this.draw());
  }

  draw() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    const { gl, canvas, storey } = this;
    if (this.gone || !storey || gl.isContextLost()) return;
    const now = performance.now();
    const at = this.rig.at(now);
    this.eye = at;
    this.view = viewOf(at, canvas.width / canvas.height, this.centre);

    const { scene } = this;
    scene.set(this.view.matrix, 0);
    scene.set(this.view.eye, 16);
    scene[19] = this.grain;
    scene[44] = at.lamp[0] - this.centre[0];
    scene[45] = at.lamp[1] - this.centre[1];
    scene[46] = at.pool;
    scene[47] = this.day ? 0.55 : 0;
    scene.set(storey.light.half, 48);
    scene[50] = canvas.width;
    scene[51] = canvas.height;
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, scene);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, storey.light.texture);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    this.modelProgram.use();
    storey.model.draw();

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    this.tableProgram.use();
    this.tableProgram.set("u_dusk", this.dusk);
    this.table.draw();
    gl.depthMask(true);
    const anchors: Anchors = this.layer.draw();
    const travelling = this.rig.moving(now);
    this.after?.(anchors, travelling);
    if (travelling) this.ask();
  }

  /** World units in a CSS pixel, where the camera looks. */
  get pixel(): number {
    return pixelOf(this.view.far, this.height);
  }

  /** Where a point of the model falls on the canvas, in CSS pixels; null behind the camera. */
  project(x: number, y: number, z: number): [number, number] | null {
    return projectOf(this.view, [this.width, this.height])(x, y, z);
  }

  /** Frees the graphics card at once: a page may open many rounds. */
  destroy() {
    this.gone = true;
    cancelAnimationFrame(this.frame);
    this.after = null;
    releaseContext(this.gl);
  }
}
