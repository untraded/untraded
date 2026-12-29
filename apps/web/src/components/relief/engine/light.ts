// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The model's light, computed once on the graphics card when it loads: its height seen from above,
// then for each terrace what the lamp reaches (soft shadow) and what the crevices keep (occlusion).
// Every frame then only reads it. The work is cut in steps, one a terrace, so that a phone lays the
// page out between two of them.
import type { Vec3 } from "@/lib/relief/math";
import { HEIGHTS } from "@/lib/relief/model";
import { type Mesh, program } from "./gl";

/** Radar pixels of table around the model that still receive its shadow. */
export const MARGIN = 60;
const TOP = 64;

const FLAT = `
layout(location=0) in vec3 a_pos;
uniform vec2 u_half;
out float v_y;
void main() { v_y = a_pos.y; gl_Position = vec4(a_pos.xz / u_half, .5 - a_pos.y / 128., 1.); }`;
const FLAT_OUT = `in float v_y; out vec4 o; void main() { o = vec4(v_y / ${TOP}.); }`;

const FULL = `
out vec2 v_uv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  v_uv = p; gl_Position = vec4(p * 2. - 1., 0., 1.);
}`;
const BAKE = `
in vec2 v_uv; out vec4 o;
uniform sampler2D u_map;
uniform vec2 u_size;
uniform vec3 u_sun;
uniform float u_y;
float at(vec2 d) { return texture(u_map, v_uv + d / u_size).r * ${TOP}.; }
void main() {
  // Inside something higher: never seen, but its neighbours blend with it.
  float low = 99.;
  for (int i = 0; i < 8; i++) { float a = float(i) * .7854; low = min(low, at(vec2(cos(a), sin(a)) * 2.5)); }
  if (min(low, at(vec2(0))) > u_y + .6) { o = vec4(.5, .6, 0., 1.); return; }
  vec2 dir = normalize(u_sun.xz);
  float rise = u_sun.y / length(u_sun.xz);
  float seen = 1.;
  for (int i = 0; i < 96; i++) {
    float t = .9 + float(i) * .43;
    float gap = u_y + t * rise - at(dir * t);
    seen = min(seen, .5 + gap / (.2 * t + .9));
  }
  float shut = 0.;
  for (int i = 0; i < 14; i++) {
    float a = float(i) * .4488 + .2;
    vec2 d = vec2(cos(a), sin(a));
    float high = 0.;
    for (int j = 1; j < 9; j++) {
      float t = float(j * j) * .42 + .4;
      float up = at(d * t) - u_y;
      high = max(high, up / sqrt(up * up + t * t) * (1. - t / 34.));
    }
    shut += high;
  }
  // The edge the lamp catches: the ground falls away towards it.
  float edge = 0.;
  for (int i = -2; i < 3; i++) {
    float a = float(i) * .5; vec2 d = mat2(cos(a), sin(a), -sin(a), cos(a)) * dir;
    edge += step(at(d * 1.1), u_y - 1.) * .2;
  }
  o = vec4(smoothstep(0., 1., seen), 1. - shut / 14., edge, 1.);
}`;

export interface BakedLight {
  texture: WebGLTexture;
  /** Half size, in radar pixels, of what the texture covers around the model's centre. */
  half: [number, number];
}

export function* bakeLight(
  gl: WebGL2RenderingContext,
  model: Mesh,
  size: [number, number],
  sun: Vec3,
  most: number,
): Generator<void, BakedLight> {
  const half: [number, number] = [size[0] / 2 + MARGIN, size[1] / 2 + MARGIN];
  const scale = most / Math.max(...half);
  const [w, h] = [Math.round(half[0] * scale), Math.round(half[1] * scale)];
  const frame = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, frame);

  const map = heightMap(gl, model, half, [w * 2, h * 2], frame, 4);

  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
  gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, w, h, HEIGHTS.length);
  smooth(gl, gl.TEXTURE_2D_ARRAY);
  const bake = program(gl, FULL, BAKE);
  const blank = gl.createVertexArray();
  for (const [layer, y] of HEIGHTS.entries()) {
    yield;
    if (gl.isContextLost()) break;
    // Everything is set again: a frame may have been drawn since the last step.
    bake.use();
    bake.unit("u_map", 0);
    bake.set("u_size", [half[0] * 2, half[1] * 2]);
    bake.set("u_sun", sun);
    bake.set("u_y", y);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, map);
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, texture, 0, layer);
    gl.viewport(0, 0, w, h);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.bindVertexArray(blank);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.deleteFramebuffer(frame);
  gl.deleteTexture(map);
  gl.deleteVertexArray(blank);
  return { texture, half };
}

function heightMap(
  gl: WebGL2RenderingContext,
  model: Mesh,
  half: [number, number],
  [w, h]: [number, number],
  target: WebGLFramebuffer | null,
  samples: number,
): WebGLTexture {
  const map = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, map);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
  smooth(gl, gl.TEXTURE_2D);
  // Smoothed edges (four samples): the shadows' outlines are read from them.
  const frame = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
  const buffers = [gl.RGBA8, gl.DEPTH_COMPONENT16].map((format, i) => {
    const buffer = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, w, h);
    const place = i ? gl.DEPTH_ATTACHMENT : gl.COLOR_ATTACHMENT0;
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, place, gl.RENDERBUFFER, buffer);
    return buffer;
  });
  gl.viewport(0, 0, w, h);
  gl.disable(gl.BLEND);
  gl.depthMask(true);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST);
  const flat = program(gl, FLAT, FLAT_OUT);
  flat.use();
  flat.set("u_half", half);
  model.draw();
  gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, target);
  gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, map, 0);
  gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
  gl.bindFramebuffer(gl.FRAMEBUFFER, target);
  gl.deleteFramebuffer(frame);
  for (const buffer of buffers) gl.deleteRenderbuffer(buffer);
  return map;
}

function smooth(gl: WebGL2RenderingContext, target: number) {
  gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
}
