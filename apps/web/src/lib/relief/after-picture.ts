// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only

/** How long the model waits for the picture under it, in milliseconds: past it, a picture that
 * never answers would leave the page without the round. */
const PICTURE_LIMIT = 5000;

/** Calls `run` once the picture in `box` is there, or will not come: what it fetches then does not
 * share the line with it. At once without a picture still on its way. Returns how to give up. */
export function afterPicture(box: ParentNode, run: () => void, limit = PICTURE_LIMIT): () => void {
  const picture = box.querySelector("img");
  if (!picture || picture.complete) {
    run();
    return () => {};
  }
  const stop = () => {
    clearTimeout(timer);
    picture.removeEventListener("load", go);
    picture.removeEventListener("error", go);
  };
  const go = () => {
    stop();
    run();
  };
  const timer = setTimeout(go, limit);
  picture.addEventListener("load", go);
  picture.addEventListener("error", go);
  return stop;
}
