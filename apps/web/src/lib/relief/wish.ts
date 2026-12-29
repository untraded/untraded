// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only

/** Whether a page may bring the model by itself, over the picture it was sent with: motion is
 * welcome, data is not counted, and the browser can draw it. Where the player opens a round, they
 * have asked for it, and this is not. In the browser only. */
export function modelWanted(): boolean {
  const { connection } = navigator as Navigator & { connection?: { saveData?: boolean } };
  return (
    typeof WebGL2RenderingContext === "function" &&
    !connection?.saveData &&
    !matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}
