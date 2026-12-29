// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The graphics card's side of a canvas: asked for, and given back.

/** A context to draw a model in, null when there is none worth having: a browser that would draw it
 * without a graphics card says no, unless `anyway` (a picture taken once, where time is no matter). */
export function openContext(
  canvas: HTMLCanvasElement,
  { anyway = false }: { anyway?: boolean } = {},
): WebGL2RenderingContext | null {
  return canvas.getContext("webgl2", {
    alpha: true,
    antialias: true,
    premultipliedAlpha: true,
    powerPreference: "high-performance",
    failIfMajorPerformanceCaveat: !anyway,
  });
}

/** Gives the graphics card back at once, rather than when the canvas is collected: a browser allows
 * few contexts. A context the card lost by itself is left alone: the browser may bring it back, and
 * would not bring back one we gave up. */
export function releaseContext(gl: WebGL2RenderingContext | null) {
  if (!gl || gl.isContextLost()) return;
  gl.getExtension("WEBGL_lose_context")?.loseContext();
}
