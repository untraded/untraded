// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The background script: it may be stopped and started again at any time. Listeners are set
// synchronously, and nothing lives in its memory but the queue below.

import { DEFAULT_INSTANCE, getMatches, instancePattern, isToken, Refused } from "./api";
import type { BoxAnswer, FaceitRequest, Failure, InstanceRequest, PopupRequest } from "./messages";
import * as run from "./run";
import { asTheme, load, runTab, runTabMatch, save, setRunTab, update } from "./state";
import { badge, popupState, runView, singleView, t, type View } from "./view";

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

async function link(instance: string, token: string | null): Promise<void> {
  const before = instancePattern((await load()).instance);
  await run.setLink(instance, token);
  later(syncLinkScript);
  // An address no longer used is no longer allowed.
  const used = [instancePattern(instance), instancePattern(DEFAULT_INSTANCE)];
  if (!used.includes(before)) await chrome.permissions.remove({ origins: [before] });
}

/** Badge, alarm and boxes follow the state. */
async function refresh(): Promise<void> {
  const state = await load();
  const view = runView(state, "popup");
  const error = state.run !== null && view?.tone === "error";
  await chrome.action.setBadgeText({ text: badge(state.run) });
  await chrome.action.setBadgeBackgroundColor({ color: error ? "#ff7b6b" : "#d9b44a" });
  await chrome.action.setBadgeTextColor({ color: "#1b1d1e" });
  const told = view && [view.progress, view.title, view.note].filter(Boolean).join("\n");
  const title = state.run && told ? `Untraded\n${told}` : t("name");
  await chrome.action.setTitle({ title });
  if (!(await run.active())) await chrome.alarms.clear(run.ALARM);
  else if (!(await chrome.alarms.get(run.ALARM))) {
    await chrome.alarms.create(run.ALARM, { periodInMinutes: 0.5 });
  }
  // Only our own script hears it, on the FACEIT pages.
  for (const tab of await chrome.tabs.query({})) {
    if (tab.id !== undefined) chrome.tabs.sendMessage(tab.id, { type: "changed" }).catch(() => {});
  }
}

/** The box of one FACEIT page: the match being imported, or a word about a demo just sent. */
async function box(tab: number, url: string): Promise<View | null> {
  const state = await load();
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
  // Without a run: the last thing that happened, for a while.
  const { ended, single } = state;
  const now = Date.now();
  const told = single !== null && now - single.at < SINGLE_SHOWN && single.at >= (ended?.at ?? 0);
  if (told) return singleView(single, state.sent);
  return ours && ended && now - ended.at < ENDED_SHOWN ? runView(state, "match") : null;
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
      const state = await load();
      return state.link && getMatches(state.link);
    }
    case "start":
      return inTurn(() => run.start(request.count));
    case "dismiss":
      return save({ ended: null });
    case "always":
      return save({ always: request.on });
    case "link":
      return link(request.instance, request.token);
    case "unlink":
      return link(DEFAULT_INSTANCE, null);
    default:
      return move(request.type);
  }
}

async function fromFaceit(request: FaceitRequest, tab: number): Promise<unknown> {
  if (request.type === "box") {
    const view = await box(tab, String(request.url));
    const answer: BoxAnswer = { view, theme: asTheme((await load()).theme) };
    return answer;
  }
  if (request.type === "open") {
    await chrome.tabs.create({ url: `${(await load()).instance}/matches` });
    return null;
  }
  return move(request.type);
}

async function fromInstance(request: InstanceRequest, origin: string): Promise<boolean> {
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
  await link(origin, request.token);
  return true;
}

/** Each place may ask only what it is for, whatever runs in it: a FACEIT page cannot link, the
 * instance's page cannot start anything. */
async function answer(request: unknown, sender: chrome.runtime.MessageSender): Promise<unknown> {
  const url = sender.url ?? "";
  if (sender.id !== chrome.runtime.id || !URL.canParse(url)) return null;
  if (url.startsWith(chrome.runtime.getURL(""))) return fromPopup(request as PopupRequest);
  const tab = sender.tab?.id;
  if (tab === undefined || sender.frameId !== 0) return null;
  const { origin } = new URL(url);
  if (origin === FACEIT) return fromFaceit(request as FaceitRequest, tab);
  const { instance, token } = await load();
  // Once linked, another instance does not take the player's place there by itself.
  if (origin === instance || (token === null && origin === DEFAULT_INSTANCE)) {
    return fromInstance(request as InstanceRequest, origin);
  }
  return null;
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
  later(run.tick);
  later(refresh);
}
chrome.runtime.onStartup.addListener(onStart);
chrome.runtime.onInstalled.addListener(onStart);
chrome.permissions.onAdded.addListener(() => later(syncLinkScript));
chrome.permissions.onRemoved.addListener(() => later(syncLinkScript));
