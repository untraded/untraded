// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The little WebGL2 the relief engine needs, no library. What is created here is freed with the
// context, when the stage leaves the page (`Relief.destroy`), but for the few things replaced on
// the way, which have a `free`.

export interface Program {
  use: () => void;
  /** Sets a uniform by name: a number, or a vector of 2 to 4. */
  set: (name: string, value: number | ArrayLike<number>) => void;
  /** Sets a sampler to a texture unit. */
  unit: (name: string, index: number) => void;
}

/** What every program of a frame reads, sent once a frame: the camera and the light. */
export const SCENE = `
layout(std140) uniform Scene {
  mat4 u_view;
  vec4 u_eye;    // place, then the grain
  vec4 u_sun;    // direction, then 1 by day
  vec4 u_lamp, u_shade, u_low, u_high, u_wall;
  vec4 u_pool;   // the lamp's place, its reach, what it leaves lit beyond
  vec4 u_half;   // half the size the light covers, then the canvas in pixels
};`;
/** Floats in `Scene`. */
export const SCENE_SIZE = 16 + 9 * 4;

/** `Scene`, the lamp's pool and the last touch on a colour, for what is lit. */
export const LIT = `
${SCENE}
float pool(vec2 p) {
  float d = length(p - u_pool.xy) / u_pool.z;
  return mix(exp(-d * d * 1.1), 1., u_pool.w);
}
vec3 grade(vec3 c, vec2 at) {
  c = c / (1. + max(c - .6, 0.) * .55);
  c = pow(c, vec3(1. / 2.2));
  return c + (fract(sin(dot(at, vec2(12.9898, 78.233))) * 43758.5453) - .5) / 180. * u_eye.w;
}`;

export function program(gl: WebGL2RenderingContext, vertex: string, fragment: string): Program {
  const id = gl.createProgram();
  const shaders = (
    [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const
  ).map(([type, source]) => {
    const shader = gl.createShader(type);
    if (!shader) throw new Error("relief: no shader");
    gl.shaderSource(shader, `#version 300 es\nprecision highp float;\n${source}`);
    gl.compileShader(shader);
    gl.attachShader(id, shader);
    return shader;
  });
  gl.linkProgram(id);
  if (!gl.getProgramParameter(id, gl.LINK_STATUS) && !gl.isContextLost()) {
    const said = shaders.map((shader) => gl.getShaderInfoLog(shader)).join("");
    throw new Error(`relief: ${said}${gl.getProgramInfoLog(id)}`);
  }
  for (const shader of shaders) gl.deleteShader(shader);
  const block = gl.getUniformBlockIndex(id, "Scene");
  if (block !== gl.INVALID_INDEX) gl.uniformBlockBinding(id, block, 0);
  const places = new Map<string, WebGLUniformLocation | null>();
  const at = (name: string) => {
    let place = places.get(name);
    if (place === undefined) {
      place = gl.getUniformLocation(id, name);
      places.set(name, place);
    }
    return place;
  };
  return {
    use: () => gl.useProgram(id),
    set: (name, value) => {
      const place = at(name);
      if (typeof value === "number") gl.uniform1f(place, value);
      else if (value.length === 4) gl.uniform4fv(place, value as number[]);
      else if (value.length === 3) gl.uniform3fv(place, value as number[]);
      else gl.uniform2fv(place, value as number[]);
    },
    unit: (name, index) => gl.uniform1i(at(name), index),
  };
}

/** Interleaved floats on the attributes from `first`; `sizes` are their widths, in order. */
function attributes(gl: WebGL2RenderingContext, sizes: number[], first = 0, divisor = 0): number {
  const stride = sizes.reduce((a, b) => a + b, 0);
  sizes.reduce((offset, size, i) => {
    gl.enableVertexAttribArray(first + i);
    gl.vertexAttribPointer(first + i, size, gl.FLOAT, false, stride * 4, offset * 4);
    gl.vertexAttribDivisor(first + i, divisor);
    return offset + size;
  }, 0);
  return stride;
}

export interface Mesh {
  draw: (instances?: number) => void;
}

/** An indexed or plain mesh of interleaved floats. */
export function mesh(
  gl: WebGL2RenderingContext,
  data: Float32Array,
  sizes: number[],
  index?: Uint32Array,
): Mesh {
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  const stride = attributes(gl, sizes);
  if (index) {
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, index, gl.STATIC_DRAW);
  }
  gl.bindVertexArray(null);
  const count = index ? index.length : data.length / stride;
  return {
    draw: (instances = 1) => {
      gl.bindVertexArray(vao);
      if (index) gl.drawElementsInstanced(gl.TRIANGLES, count, gl.UNSIGNED_INT, 0, instances);
      else gl.drawArraysInstanced(gl.TRIANGLES, 0, count, instances);
    },
  };
}

/** A shape drawn several times in one call: each copy is a row of floats, pushed for the frame. */
export interface Batch {
  push: (...row: number[]) => void;
  /** Draws what was pushed, and empties it. */
  draw: () => void;
}

export function batch(
  gl: WebGL2RenderingContext,
  shape: Float32Array,
  sizes: number[],
  row: number[],
): Batch {
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, shape, gl.STATIC_DRAW);
  const count = shape.length / attributes(gl, sizes);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  const wide = attributes(gl, row, sizes.length, 1);
  gl.bindVertexArray(null);
  let data = new Float32Array(wide * 16);
  let used = 0;
  return {
    push: (...values) => {
      if (used + wide > data.length) {
        const more = new Float32Array(data.length * 2);
        more.set(data);
        data = more;
      }
      data.set(values, used);
      used += wide;
    },
    draw: () => {
      if (!used) return;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, used), gl.STREAM_DRAW);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, count, used / wide);
      used = 0;
    },
  };
}

/** A point of a line on the model, and how far along the line it is. */
export type Point = [x: number, y: number, z: number, u: number];

/** Every line of a round, sent once: a frame only says which part of one to draw. */
export interface Lines {
  /** Draws a line by its place in the list. */
  draw: (line: number) => void;
  free: () => void;
}

export function lines(gl: WebGL2RenderingContext, list: Point[][]): Lines {
  const data: number[] = [];
  const parts = list.map((points) => {
    const first = data.length / 10;
    for (let i = 0; i + 1 < points.length; i++) {
      const [a, b] = [points[i], points[i + 1]] as [Point, Point];
      for (const [end, side] of [
        [0, -1],
        [1, -1],
        [1, 1],
        [0, -1],
        [1, 1],
        [0, 1],
      ] as const) {
        data.push(a[0], a[1], a[2], b[0], b[1], b[2], end, side, a[3], b[3]);
      }
    }
    return { first, count: data.length / 10 - first };
  });
  const vao = gl.createVertexArray();
  const buffer = gl.createBuffer();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
  attributes(gl, [3, 3, 2, 2]);
  gl.bindVertexArray(null);
  return {
    draw: (line) => {
      const part = parts[line];
      if (!part?.count) return;
      gl.bindVertexArray(vao);
      gl.drawArrays(gl.TRIANGLES, part.first, part.count);
    },
    free: () => {
      gl.deleteVertexArray(vao);
      gl.deleteBuffer(buffer);
    },
  };
}
