// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The background script: it may be stopped and started again at any time. Listeners are set
// synchronously, and nothing lives in its memory but the queue below, and what waits in it.

import { DEFAULT_INSTANCE, instancePattern, isPlainHttp, isToken, Refused } from "./api";
import { roomMatch } from "./faceit";
import { isMark } from "./mark";
import type {
  BoxAnswer,
  FaceitRequest,
  Failure,
  InstanceRequest,
  PopupRequest,
  StartAnswer,
} from "./messages";
import * as run from "./run";
import {
  asTheme,
  type Local,
  listensTo,
  load,
  runTab,
  runTabMatch,
  save,
  setRunTab,
  update,
} from "./state";
import {
  badge,
  offerView,
  PAGES,
  type Page,
  plural,
  popupState,
  privateView,
  runView,
  singleView,
  t,
  type View,
} from "./view";
import { EVERY, isOffered, list, look, RECENT, WAITING_ALARM, waitingCount } from "./waiting";

/** True in the Firefox build: there, the player may refuse FACEIT's pages too. */
declare const FIREFOX: boolean;

const FACEIT = "https://www.faceit.com";
const ENDED_SHOWN = 10 * 60_000;
const SINGLE_SHOWN = 60_000;

/** What changes the state runs one at a time: two downloads, or a click and a tick, never mix. */
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const result = queue.then(work);
  queue = result.catch((error: unknown) => {
    if (!(error instanceof Refused)) console.error(error);
  });
  return result;
}

/** For what nobody waits for: its failure is logged by `inTurn`. */
function later(work: () => Promise<unknown>): void {
  inTurn(work).catch(() => {});
}

// The content scripts have no business reading the token (Chrome; Firefox has no such setting).
chrome.storage.local.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" })?.catch(() => {});

async function missingAccess(instance: string): Promise<string[]> {
  const wanted = [instancePattern(instance), ...(FIREFOX ? [`${FACEIT}/*`] : [])];
  const missing: string[] = [];
  for (const origin of wanted) {
    if (!(await chrome.permissions.contains({ origins: [origin] }))) missing.push(origin);
  }
  return missing;
}

/** The "Link" button of the instance's pages: our script must be there. The manifest puts it on
 * the public instance's, a self-hosted one's comes from here. */
async function syncLinkScript(): Promise<void> {
  const { instance } = await load();
  const origins = [instancePattern(instance)];
  await chrome.scripting.unregisterContentScripts({ ids: ["link"] }).catch(() => {});
  if (!(await chrome.permissions.contains({ origins }))) return;
  if (instance !== DEFAULT_INSTANCE) {
    await chrome.scripting
      .registerContentScripts([
        { id: "link", matches: origins, js: ["link.js"], runAt: "document_start" },
      ])
      .catch(console.error);
  }
  // The settings page may well be open already: it waits for the extension to be installed.
  for (const tab of await chrome.tabs.query({ url: origins })) {
    if (tab.id === undefined) continue;
    const target = { tabId: tab.id };
    await chrome.scripting.executeScript({ target, files: ["link.js"] }).catch(() => {});
  }
}

/** Links, or unlinks. Not in turn: a call in progress may hold the queue for 10 s, and a page waits
 * 3 s for the answer. So it is one change of the state, and what is in progress finds out that its
 * link is gone. `from`: the page that asked, if it is still one to listen to. */
async function link(instance: string, token: string | null, from?: string): Promise<boolean> {
  const before = instancePattern((await load()).instance);
  if (!(await run.setLink(instance, token, from))) return false;
  later(syncLinkScript);
  look(0).catch(console.error);
  // An address no longer used is no longer allowed.
  const used = [instancePattern(instance), instancePattern(DEFAULT_INSTANCE)];
  if (!used.includes(before)) await chrome.permissions.remove({ origins: [before] });
  return true;
}

/** What the icon says when the mouse is over it. */
function iconTitle(state: Local, view: View | null): string {
  if (state.run && view) {
    return ["Untraded", view.progress, view.title, view.note].filter(Boolean).join("\n");
  }
  const count = waitingCount(state);
  return count > 0 ? `Untraded\n${count} ${plural("to_import", count)}` : t("name");
}

/** Badge, alarms and boxes follow the state. */
async function refresh(): Promise<void> {
  const state = await load();
  const view = runView(state, "popup");
  const error = state.run !== null && view?.tone === "error";
  await chrome.action.setBadgeText({ text: badge(state) });
  await chrome.action.setBadgeBackgroundColor({ color: error ? "#ff7b6b" : "#d9b44a" });
  await chrome.action.setBadgeTextColor({ color: "#1b1d1e" });
  await chrome.action.setTitle({ title: iconTitle(state, view) });
  if (!(await run.active())) await chrome.alarms.clear(run.ALARM);
  else if (!(await chrome.alarms.get(run.ALARM))) {
    await chrome.alarms.create(run.ALARM, { periodInMinutes: 0.5 });
  }
  if (!state.link) await chrome.alarms.clear(WAITING_ALARM);
  else if (!(await chrome.alarms.get(WAITING_ALARM))) {
    await chrome.alarms.create(WAITING_ALARM, { periodInMinutes: EVERY });
  }
  // Only our own script hears it, on the FACEIT pages.
  for (const tab of await chrome.tabs.query({})) {
    if (tab.id !== undefined) chrome.tabs.sendMessage(tab.id, { type: "changed" }).catch(() => {});
  }
}

/** The box of one FACEIT page: the match being imported, a word about a demo just sent, or a match
 * that waits. `secret`: in a private window, whose downloads are left alone. Nothing of it is
 * kept. */
async function box(
  tab: number,
  { url, opened }: { url: string; opened: boolean },
  secret: boolean,
): Promise<View | null> {
  const state = await load();
  const room = roomMatch(url);
  if (secret) {
    const expected = state.run !== null || state.always;
    return room !== null && state.link && expected ? privateView() : null;
  }
  const match = state.run?.todo[0];
  const ours = tab === (await runTab());
  const onMatch = match !== undefined && url.includes(match.id);
  // Its tab was closed, or the browser restarted: this one takes its place.
  if (onMatch && (await runTab()) === null) await setRunTab(tab, match.id);
  if (state.run) {
    if (onMatch) return runView(state, "match");
    if (!ours) return null;
    const before = await runTabMatch(); // this tab closes by itself if it still shows that match
    return runView(state, before !== "" && url.includes(before) ? "before" : "away");
  }
  // A match just played: the box hears of it if it is there.
  if (opened && room !== null && state.always) look(RECENT).catch(console.error);
  // Without a run: the last thing that happened, for a while.
  const { ended, single } = state;
  const now = Date.now();
  const told = single !== null && now - single.at < SINGLE_SHOWN && single.at >= (ended?.at ?? 0);
  if (told) return singleView(single, state.sent);
  if (ours && ended && now - ended.at < ENDED_SHOWN) return runView(state, "match");
  if (room === null || !state.always) return null; // a click only downloads: nothing to say
  return isOffered(state, room) ? offerView(room) : null;
}

/** The buttons of a run. Stopping never waits for a call in progress. */
async function move(type: string): Promise<void> {
  if (type === "stop") await run.stop();
  else if (type === "skip") {
    const asked = Date.now();
    await inTurn(() => run.skip(asked));
  } else if (type === "resume") await inTurn(run.resume);
}

async function fromPopup(request: PopupRequest): Promise<unknown> {
  switch (request.type) {
    case "state": {
      const state = await load();
      return popupState(state, await missingAccess(state.instance));
    }
    case "matches": {
      const { link } = await load();
      // Elsewhere, an alarm asks.
      if (link && isPlainHttp(link.instance)) run.follow(true).catch(console.error);
      return link && list(link);
    }
    case "start":
      return inTurn(() => run.start(request.count));
    case "dismiss":
      return save({ ended: null });
    case "read":
      return save({ left: null });
    case "always":
      return save({ always: request.on, asked: true });
    case "link":
      return link(request.instance, request.token);
    case "unlink":
      return link(DEFAULT_INSTANCE, null);
    default:
      return move(request.type);
  }
}

const isPage = (type: string): type is Page => Object.hasOwn(PAGES, type);

async function fromFaceit(request: FaceitRequest, tab: chrome.tabs.Tab): Promise<unknown> {
  if (request.type === "box") {
    const view = await box(
      tab.id ?? -1,
      { url: String(request.url), opened: request.opened === true },
      tab.incognito,
    );
    const answer: BoxAnswer = { view, theme: asTheme((await load()).theme) };
    return answer;
  }
  if (isPage(request.type)) {
    await chrome.tabs.create({ url: `${(await load()).instance}${PAGES[request.type]}` });
    return null;
  }
  return move(request.type);
}

/** The starts a page asked for that are not answered yet. */
const starting = new Map<string, Promise<StartAnswer | null>>();

/** The page's "Import my matches": the popup's main button. From a private window, the matches could
 * open there too, where no demo is ever sent. The same question again shares the answer of the one
 * before: a page that keeps asking does not fill the queue, where the downloads wait too. */
function startFrom(
  origin: string,
  mark: unknown,
  tab: chrome.tabs.Tab,
): Promise<StartAnswer | null> {
  if (tab.incognito) return Promise.resolve({ ok: false, reason: "private" });
  const key = JSON.stringify([origin, isMark(mark) ? mark : null]);
  const before = starting.get(key);
  if (before) return before;
  const answer = inTurn(() => run.startFromPage(origin, mark))
    .then(
      (reason) => (reason === undefined ? null : { ok: reason === null, reason }),
      (error: unknown) => ({
        ok: false,
        reason: error instanceof Refused ? error.reason : "unknown",
      }),
    )
    .finally(() => starting.delete(key));
  starting.set(key, answer);
  return answer;
}

async function fromInstance(
  request: InstanceRequest,
  origin: string,
  tab: chrome.tabs.Tab,
): Promise<boolean | StartAnswer | null> {
  if (request.type === "start") return startFrom(origin, request.link, tab);
  if (request.type === "theme") {
    const theme = asTheme(request.theme);
    await update((now) =>
      theme === null || now.token === null || now.instance !== origin || now.theme === theme
        ? null
        : { theme },
    );
    return true;
  }
  if (request.type !== "link" || !isToken(request.token)) return false;
  return link(origin, request.token, origin);
}

/** Each place may ask only what it is for, whatever runs in it: a FACEIT page cannot link, the
 * instance's page can link and start an import, not follow or stop it. */
async function answer(request: unknown, sender: chrome.runtime.MessageSender): Promise<unknown> {
  const url = sender.url ?? "";
  if (sender.id !== chrome.runtime.id || !URL.canParse(url)) return null;
  if (url.startsWith(chrome.runtime.getURL(""))) return fromPopup(request as PopupRequest);
  const { tab } = sender;
  if (tab?.id === undefined || sender.frameId !== 0) return null;
  const { origin } = new URL(url);
  if (origin === FACEIT) return fromFaceit(request as FaceitRequest, tab);
  // Said again where it counts: the player may link elsewhere before its turn comes.
  if (!listensTo(await load(), origin)) return null;
  return fromInstance(request as InstanceRequest, origin, tab);
}

chrome.runtime.onMessage.addListener((request: unknown, sender, respond) => {
  answer(request, sender).then(respond, (error: unknown) => {
    if (!(error instanceof Refused)) console.error(error);
    const failure: Failure = { error: error instanceof Refused ? error.reason : "unknown" };
    respond(failure);
  });
  return true;
});

chrome.downloads.onCreated.addListener((item) => {
  if (run.isNew(item)) later(() => run.onDownload(item));
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === WAITING_ALARM) {
    look(RECENT).catch(console.error);
    run.follow().catch(console.error); // forgets the failures that are old news
  }
  if (alarm.name !== run.ALARM) return;
  later(run.tick);
  later(refresh);
  run.follow().catch(console.error); // out of the queue: a slow answer holds no download back
});

chrome.tabs.onRemoved.addListener((tab) => {
  later(async () => {
    if (tab === (await runTab())) await setRunTab(null);
  });
});

chrome.storage.onChanged.addListener((_changes, area) => {
  if (area === "local") refresh().catch(console.error);
});

function onStart(): void {
  later(syncLinkScript);
  run.follow().catch(console.error);
  // Once an import left too long has ended. Out of the queue too.
  inTurn(run.tick)
    .then(() => look(RECENT))
    .catch(console.error);
  later(refresh);
}
chrome.runtime.onStartup.addListener(onStart);
chrome.runtime.onInstalled.addListener(onStart);
chrome.permissions.onAdded.addListener(() => {
  later(syncLinkScript);
  look(0).catch(console.error); // it may have been the instance's
});
chrome.permissions.onRemoved.addListener(() => later(syncLinkScript));
