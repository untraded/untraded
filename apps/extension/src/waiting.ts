// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The matches that wait to be imported, as the instance last listed them: the icon counts them, and
// the page of one says that a click is enough.

import { getMatches, isPlainHttp, type Link, type Matches, Refused } from "./api";
import { fileMatch } from "./faceit";
import { FINAL, type Local, load, update, type Waiting } from "./state";

export const WAITING_ALARM = "untraded-waiting";
export const EVERY = 30; // minutes
/** An instance asks FACEIT no more often than that. */
export const RECENT = 5 * 60_000;

/** Asks the instance for the list, and remembers what it said. */
export async function list(link: Link): Promise<Matches> {
  const asked = Date.now();
  const keep = (change: (now: Local) => Omit<Waiting, "at" | "changed">) =>
    update((now) => {
      const { at = 0, changed = 0 } = now.waiting ?? {};
      const late = [at, changed].some((time) => time > asked && time <= Date.now());
      return now.token !== link.token || late
        ? null
        : { waiting: { ...change(now), at: asked, changed } };
    });
  try {
    const matches = await getMatches(link);
    await keep((now) => {
      // A demo sent while the instance was answering: its list may not know.
      const sent = now.sent.flatMap(({ file, at }) => (at >= asked ? fileMatch(file) : []));
      // FACEIT not answering takes nothing off the list.
      const ids =
        matches.faceit === "unavailable"
          ? (now.waiting?.ids ?? [])
          : matches.items.map((match) => match.id).filter((id) => !sent.includes(id));
      return { ids, refusal: matches.refusal };
    });
    return matches;
  } catch (error) {
    const refusal = error instanceof Refused ? error.reason : "unreachable";
    await keep(({ waiting }) => ({ ids: waiting?.ids ?? [], refusal }));
    throw error;
  }
}

/** The token of the call under way: a new link does not wait for the one before it. */
let looking: string | null = null;

/** Asks again by itself, unless the list is younger than `age`. An import keeps it up to date.
 * Never without encryption: on another network than the instance's, the token would go in clear to
 * whatever has its address there. The popup still asks then, and so does an import. */
export async function look(age: number): Promise<void> {
  const { link, run, waiting } = await load();
  if (!link || run || looking === link.token || isPlainHttp(link.instance)) return;
  // Until the player links again, or opens the popup, a dead token is not worth a call.
  if (waiting?.refusal === "unauthorized") return;
  if (waiting && Math.abs(Date.now() - waiting.at) < age) return;
  looking = link.token;
  try {
    await list(link);
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
  } finally {
    if (looking === link.token) looking = null;
  }
}

/** The list once a match has left it. */
export const without = ({ waiting }: Local, id: string): Waiting | null =>
  waiting && { ...waiting, ids: waiting.ids.filter((other) => other !== id), changed: Date.now() };

/** The list once the instance said it takes nothing for now. */
export const held = ({ waiting }: Local, refusal: string): Waiting | null =>
  waiting && { ...waiting, refusal, changed: Date.now() };

/** How many the icon counts: none that the player could not import now. */
export const waitingCount = ({ link, waiting }: Local): number =>
  !link || !waiting || FINAL.has(waiting.refusal ?? "") ? 0 : waiting.ids.length;

/** Whether a click on "Watch demo" there would send the demo, outside an import. */
export const isOffered = ({ link, always, waiting }: Local, id: string): boolean =>
  link !== null && always && waiting?.refusal === null && waiting.ids.includes(id);
