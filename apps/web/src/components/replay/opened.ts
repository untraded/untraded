// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// What a round's page was opened on, kept while its address or its comments change around it. Pure.

export interface Opened {
  /** The round and the moment its address asks for: another one is another opening. */
  place: string;
  /** The comment its address names (`?c=`). */
  comment: string | null;
  /** The tick the playback opens on, null for the round's own moment. */
  at: number | null;
}

/** What the page stays opened on. The playback is made again when `at` changes: once the replay is
 * there (`loaded`), only another place changes it. Another comment is gone to in the round that
 * plays, and a comment deleted leaves the playback where it is. The same object when nothing
 * changes. */
export function stayOpened(was: Opened, now: Opened, loaded: boolean): Opened {
  if (was.place !== now.place) return now;
  if (was.comment === now.comment) return was;
  return { ...now, at: loaded ? was.at : now.at };
}
