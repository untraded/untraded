// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// What the extension remembers. The background script may be stopped at any time, so everything
// lives in the browser's storage: `local` survives a restart, `session` (tab numbers, which mean
// nothing after one) does not. A demo's signed link is never stored.

import { DEFAULT_INSTANCE, type Link, type Match } from "./api";

/** Where a run stands. `click`: the player must click "Watch demo". `sending`: a link is on its
 * way. `opening`: the match before is done with, the next one is about to open. `busy`: the instance
 * takes no link for now, the player waits. */
export type Phase = "click" | "sending" | "opening" | "busy";

/** The theme Untraded last showed. Until it has, the browser's. */
export type Theme = "light" | "dark";

export const asTheme = (value: unknown): Theme | null =>
  value === "light" || value === "dark" ? value : null;

export interface Run {
  /** Still to import, the match on screen first. */
  todo: Match[];
  total: number;
  sent: number;
  phase: Phase;
  /** Why the last try failed, or what happened to the match before. */
  notice: string | null;
  /** When the player or a demo last moved it, in ms: a run left for long ends by itself. */
  touched: number;
}

export interface Ended {
  /** `done`, `stopped`, `timeout`, or the refusal that ended the run. */
  why: string;
  sent: number;
  total: number;
  at: number;
  /** Matches left to import, when the instance had just listed them. Not in older versions' data. */
  left?: number | null;
}

/** A demo the server took: followed until it is fetched, to say so when that fails. */
export interface Sent {
  upload: string;
  file: string;
  at: number;
  failed: string | null;
}

/** What happened to a demo sent outside a run ("always send"). */
export interface Single {
  what: string;
  at: number;
}

interface Stored {
  /** The address of the instance, an origin. Its token, once linked. */
  instance: string;
  token: string | null;
  always: boolean;
  run: Run | null;
  ended: Ended | null;
  sent: Sent[];
  single: Single | null;
  theme: Theme | null;
  /** Matches to leave for last, by id: the player skipped them, or their demo is no good. */
  last: string[];
}

export interface Local extends Stored {
  link: Link | null;
}

const EMPTY: Stored = {
  instance: DEFAULT_INSTANCE,
  token: null,
  always: false,
  run: null,
  ended: null,
  sent: [],
  single: null,
  theme: null,
  last: [],
};

export async function load(): Promise<Local> {
  const stored = (await chrome.storage.local.get({ ...EMPTY })) as unknown as Stored;
  const { instance, token } = stored;
  return { ...stored, link: token === null ? null : { instance, token } };
}

export const save = (change: Partial<Stored>): Promise<void> => chrome.storage.local.set(change);

let lock: Promise<unknown> = Promise.resolve();

/** Changes what the last change left: two of them at once never overwrite each other. Gives back
 * whether there was something to change. */
export function update(change: (now: Local) => Partial<Stored> | null): Promise<boolean> {
  const result = lock.then(async () => {
    const changed = change(await load());
    if (changed) await save(changed);
    return changed !== null;
  });
  lock = result.catch(() => {});
  return result;
}

/** The tab the extension opened for the current match. */
export async function runTab(): Promise<number | null> {
  const { tab } = await chrome.storage.session.get({ tab: null });
  return typeof tab === "number" ? tab : null;
}

/** The match that tab was opened for. */
export async function runTabMatch(): Promise<string> {
  const { match } = await chrome.storage.session.get({ match: "" });
  return String(match);
}

export const setRunTab = (tab: number | null, match = ""): Promise<void> =>
  chrome.storage.session.set({ tab, match });
