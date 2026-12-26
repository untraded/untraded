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

/** A match of a run. */
export interface Todo extends Match {
  /** The numbers of its maps sent in this run, or found to be on the instance already: none is
   * asked for again. */
  did?: number[];
  /** Whether `sent` counts it: once, however many maps it has. */
  counted?: boolean;
}

export interface Run {
  /** Still to import, the match on screen first. */
  todo: Todo[];
  /** The match a map of which was just dealt with, until the instance said whether others are
   * missing: it then stays, first. Not in older versions' data. */
  held?: Todo | null;
  /** Matches in all, and those a demo of which was sent. */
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

/** The matches still to import, by id, as the instance last listed them, and why it would refuse
 * one. */
export interface Waiting {
  ids: string[];
  refusal: string | null;
  /** When the list was asked for. */
  at: number;
  /** When a demo sent or refused last changed it: a list asked for before is out of date. */
  changed: number;
}

/** Nothing more can be sent for now: a run ends. Any other refusal lets the player try again. */
export const FINAL: ReadonlySet<string> = new Set([
  "off",
  "consent",
  "quota",
  "disk_full",
  "unauthorized",
  "no_access",
]);

/** How many matches the popup's main button imports: the most recent ones. */
export const BATCH = 10;

interface Stored {
  /** The address of the instance, an origin. Its token, once linked. */
  instance: string;
  token: string | null;
  always: boolean;
  /** Whether the player was offered `always`, and answered. */
  asked: boolean;
  run: Run | null;
  ended: Ended | null;
  sent: Sent[];
  single: Single | null;
  theme: Theme | null;
  /** Matches to leave for last, by id: the player skipped them, or their demo is no good. */
  last: string[];
  waiting: Waiting | null;
  /** The instance last unlinked here, which still shows the extension as linked: until the player
   * has read so. */
  left: string | null;
}

export interface Local extends Stored {
  link: Link | null;
}

const EMPTY: Stored = {
  instance: DEFAULT_INSTANCE,
  token: null,
  always: false,
  asked: false,
  run: null,
  ended: null,
  sent: [],
  single: null,
  theme: null,
  last: [],
  waiting: null,
  left: null,
};

export async function load(): Promise<Local> {
  const stored = (await chrome.storage.local.get({ ...EMPTY })) as unknown as Stored;
  const { instance, token } = stored;
  return { ...stored, link: token === null ? null : { instance, token } };
}

/** Whether a page of `origin` may ask for something. Once linked, another instance does not take the
 * player's place there by itself; until then, the public one may. */
export const listensTo = ({ instance, token }: Local, origin: string): boolean =>
  origin === instance || (token === null && origin === DEFAULT_INSTANCE);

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

/** When that was, in ms. */
export async function runTabSince(): Promise<number> {
  const { since } = await chrome.storage.session.get({ since: 0 });
  return Number(since);
}

export const setRunTab = (tab: number | null, match = ""): Promise<void> =>
  chrome.storage.session.set({ tab, match, since: Date.now() });

/** When a page of the instance last had a tab opened, whatever the link then. */
export async function pageOpenedAt(): Promise<number> {
  const { paged } = await chrome.storage.session.get({ paged: 0 });
  return Number(paged);
}

export const setPageOpened = (paged: number): Promise<void> =>
  chrome.storage.session.set({ paged });
