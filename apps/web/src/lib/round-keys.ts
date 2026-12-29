// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The keys of the playback, from anywhere on a round's page: Space plays and pauses, the arrows move
// in time. The letters are for who is in the player. What has the focus keeps the keys it answers
// to. Pure.

const FIELD =
  'textarea, select, input:not([type="range"], [type="checkbox"], [type="radio"], [type="button"], [type="submit"]), [contenteditable]:not([contenteditable="false"])';
/** They are pressed with Space. A link is not: Space would only scroll the page. */
const PRESSED =
  'button, summary, input:not([type="range"]), [role="button"], [role="checkbox"], [role="switch"], [role="radio"], [role="tab"], audio, video';
/** They are moved with the arrows. Not the playback's own timeline: there too, an arrow is a second. */
const MOVED =
  'input:not([data-timeline]), [role="slider"], [role="tab"], [role="tablist"], [role="radiogroup"], [data-comment-marks], audio, video';
/** What stands over the page has the keyboard for itself. */
const OVER = 'dialog, [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

export interface Pressed {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  target: EventTarget | null;
}

/** What a letter does: plays or pauses, leads to the next proof or round or to the one before, lays
 * the map flat or stands it up again. */
const LETTERS = { k: "toggle", n: "next", p: "previous", f: "flat" } as const;

/** What a key does to the playback: one of `LETTERS`, or the seconds it moves by; null: nothing of
 * ours. `inside`: the focus is in the player, where a letter may be a key of its own. */
export function playbackKey(
  pressed: Pressed,
  inside = false,
): (typeof LETTERS)[keyof typeof LETTERS] | number | null {
  if (pressed.ctrlKey || pressed.metaKey || pressed.altKey) return null;
  const on = pressed.target as Partial<Element> | null;
  const within = (what: string) => on?.closest?.(what) != null;
  if (within(OVER) || within(FIELD)) return null;
  const { key } = pressed;
  const letter = key.toLowerCase();
  if (Object.hasOwn(LETTERS, letter)) {
    return inside && !pressed.shiftKey ? LETTERS[letter as keyof typeof LETTERS] : null;
  }
  if (key === " ") return within(PRESSED) ? null : "toggle";
  if (key !== "ArrowLeft" && key !== "ArrowRight") return null;
  if (within(MOVED)) return null;
  return (key === "ArrowRight" ? 1 : -1) * (pressed.shiftKey ? 5 : 1);
}

/** Where an arrow leads in a group of buttons that is one stop of the Tab key: round and round in a
 * row, from one end to the other in a column. Null: not a key of the group. */
export function rovedTo(
  key: string,
  at: number,
  count: number,
  way: "row" | "column",
): number | null {
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  const [back, on] = way === "row" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
  if (key !== back && key !== on) return null;
  const to = at + (key === on ? 1 : -1);
  return way === "row" ? (to + count) % count : Math.min(count - 1, Math.max(0, to));
}
