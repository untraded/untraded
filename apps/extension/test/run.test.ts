// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The background script, whole, from its listeners: what it does to downloads and tabs.

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { markOf } from "../src/mark";
import type { BoxAnswer } from "../src/messages";
import type { Run } from "../src/state";
import type { PopupState, View } from "../src/view";
import { demo, fakeBrowser, fakeInstance, id, mapDemo, room, TOKEN } from "./fake";

const INSTANCE = "https://app.untraded.gg";
const POPUP = { id: "extension", url: "chrome-extension://extension/popup.html" };

let browser: ReturnType<typeof fakeBrowser>;
let instance: ReturnType<typeof fakeInstance>;
let downloadId = 0;

/** Loads the background script afresh, as a browser does after it stopped it. */
async function wake(): Promise<void> {
  vi.resetModules();
  const old = browser;
  browser = fakeBrowser();
  if (old) {
    Object.assign(browser.local, old.local);
    Object.assign(browser.session, old.session);
    for (const [tab, url] of old.tabs) browser.tabs.set(tab + 100, url);
    if (typeof old.session.tab === "number") browser.session.tab = old.session.tab + 100;
  }
  vi.stubGlobal("chrome", browser.chrome);
  await import("../src/background");
}

async function settle(): Promise<void> {
  for (let i = 0; i < 100; i++) await new Promise((resolve) => setImmediate(resolve));
}

function ask(message: unknown, sender: object = POPUP): Promise<unknown> {
  return new Promise((resolve) => {
    browser.chrome.runtime.onMessage.emit(message, sender, resolve);
  });
}

const faceit = (tab: number, url: string, incognito = false) => ({
  id: "extension",
  url,
  frameId: 0,
  tab: { id: tab, incognito },
});

const answerTo = async (sender: { url: string }) =>
  (await ask({ type: "box", url: sender.url, opened: true }, sender)) as BoxAnswer;
const boxOf = async (sender: { url: string }) => (await answerTo(sender)).view;

/** From FACEIT's pages, unless `more` says otherwise. */
async function download(url: string, more: object = {}): Promise<number> {
  downloadId += 1;
  const startTime = new Date().toISOString();
  const usual = { state: "in_progress", incognito: false, referrer: "https://www.faceit.com/" };
  const item = { id: downloadId, url, startTime, ...usual, ...more };
  browser.downloads.set(downloadId, item);
  browser.chrome.downloads.onCreated.emit(item);
  await settle();
  return downloadId;
}

async function tick(): Promise<void> {
  browser.chrome.alarms.onAlarm.emit({ name: "untraded" });
  await settle();
}

/** A moment later: not a double click. */
const later = () => vi.setSystemTime(Date.now() + 5000);

async function startRun(count = 20): Promise<void> {
  await ask({ type: "start", count });
  await settle();
  later();
}

async function setRestart(): Promise<void> {
  Object.assign(browser.session, { tab: null, match: "" });
  browser.chrome.runtime.onStartup.emit();
  await settle();
}

const run = () => browser.local.run as Run | null;
const ended = () => browser.local.ended as { why: string; sent: number } | null;
const kept = (download: number) =>
  browser.downloads.get(download)?.state === "in_progress" &&
  browser.chrome.downloads.cancel.mock.calls.every(([cancelled]) => cancelled !== download);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubGlobal("FIREFOX", true);
  instance = fakeInstance(3);
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => instance.fetch(url, init));
  browser = undefined as never;
  await wake();
  Object.assign(browser.local, { instance: INSTANCE, token: TOKEN });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("an import", () => {
  test("sends each demo, cancels its download and opens the next match in a new tab", async () => {
    await startRun();
    expect([...browser.tabs.values()]).toEqual([room(1)]);
    for (const n of [1, 2, 3]) {
      const started = await download(demo(n));
      expect(browser.erased).toContain(started);
      expect([...browser.tabs.values()]).toEqual([room(Math.min(n + 1, 3))]);
    }
    expect(instance.links).toEqual([demo(1), demo(2), demo(3)]);
    expect(run()).toBeNull();
    expect(ended()).toMatchObject({ why: "done", sent: 3 });
    expect(JSON.stringify(browser.local)).not.toContain("Signature"); // the link is a secret
  });

  test("sends the token to the instance only, without cookies or redirects", async () => {
    await startRun();
    await download(demo(1));
    for (const { url, init } of instance.calls) {
      expect(new URL(url).origin).toBe(INSTANCE);
      expect(init).toMatchObject({ credentials: "omit", redirect: "error" });
      expect(init.headers).toMatchObject({ Authorization: `Bearer ${TOKEN}` });
    }
  });

  test("cancels nothing before the instance accepted", async () => {
    await startRun();
    instance.during = async () => {
      expect(browser.chrome.downloads.cancel).not.toHaveBeenCalled();
      expect(run()?.phase).toBe("sending");
    };
    await download(demo(1));
    expect(browser.chrome.downloads.cancel).toHaveBeenCalledOnce();
  });

  test("leaves a file already complete, a private window's download and any other file", async () => {
    await startRun();
    await download(demo(1), { incognito: true });
    await download("https://example.com/setup.exe");
    expect(instance.links).toEqual([]);
    const complete = await download(demo(1), { state: "complete" });
    expect(instance.links).toHaveLength(1);
    expect(browser.downloads.has(complete)).toBe(true);
    expect(browser.chrome.downloads.cancel).not.toHaveBeenCalled();
  });

  test("leaves the demo of another match alone, and says so", async () => {
    await startRun();
    expect(kept(await download(demo(9)))).toBe(true);
    expect(instance.links).toEqual([]);
    expect(run()).toMatchObject({ notice: "other_match", sent: 0 });
  });

  test("drops the second download of a double click", async () => {
    await startRun();
    await download(demo(1));
    const second = await download(demo(1));
    expect(browser.erased).toContain(second);
    expect(instance.links).toHaveLength(1);
    expect(run()).toMatchObject({ notice: "sent", sent: 1 });
  });

  test("leaves the demo alone when it is downloaded again after a stop", async () => {
    await startRun();
    await download(demo(1));
    await ask({ type: "stop" });
    expect(kept(await download(demo(1)))).toBe(true);
  });

  test("leaves what it did not send: another map, a history, another site's file", async () => {
    await ask({ type: "always", on: true });
    await startRun();
    await download(demo(1));
    const second = demo(1).replace("-1-1.dem", "-2-1.dem");
    await download(second);
    expect(instance.links).toEqual([demo(1), second]);
    const old = { startTime: new Date(Date.now() - 3_600_000).toISOString() };
    expect(kept(await download(demo(2), old))).toBe(true);
    expect(kept(await download(demo(2), { referrer: "https://evil.example/" }))).toBe(true);
    expect(instance.links).toHaveLength(2);
    await download(demo(2), { referrer: "https://www.faceit.com/" });
    expect(instance.links).toHaveLength(3);
  });

  describe("a download the browser does not say the origin of", () => {
    const unknown = { referrer: "" };
    const elsewhere = (n: number) => demo(n).replace("europe-central", "oceania");
    const single = () => (browser.local.single as { what: string } | null)?.what;

    test("is sent for the match asked for", async () => {
      await startRun();
      expect(kept(await download(demo(1), unknown))).toBe(false);
      expect(instance.links).toEqual([demo(1)]);
    });

    test("is not from a host we do not know, and the player is told", async () => {
      await startRun();
      expect(kept(await download(elsewhere(1), unknown))).toBe(true);
      expect(instance.links).toEqual([]);
      expect(run()).toMatchObject({ notice: "origin", phase: "click", sent: 0 });
      expect((await boxOf(faceit(1, room(1))))?.note).toContain("send its file");
    });

    test("is not outside an import, unless the instance waits for the match", async () => {
      await ask({ type: "always", on: true });
      expect(kept(await download(demo(2), unknown))).toBe(true);
      expect(single()).toBe("origin");
      // Whoever's file it is, the box does not lead to where it could be sent.
      expect(await boxOf(faceit(5, room(2)))).toMatchObject({ buttons: ["open", "close"] });
      await ask({ type: "matches" }); // the list, of matches 1 to 3
      expect(kept(await download(demo(4), unknown))).toBe(true);
      expect(kept(await download(elsewhere(2), unknown))).toBe(true);
      expect(single()).toBe("origin");
      expect(instance.links).toEqual([]);
      expect(kept(await download(demo(2), unknown))).toBe(false);
      expect(instance.links).toEqual([demo(2)]);
      expect(single()).toBe("sent");
    });

    test("already sent, or with nothing to be sent for now: that is what is said", async () => {
      await ask({ type: "always", on: true });
      await ask({ type: "matches" });
      await download(demo(2), unknown);
      vi.setSystemTime(Date.now() + 60_000); // not a double click
      expect(kept(await download(demo(2), unknown))).toBe(true);
      expect(single()).toBe("already");
      instance.refusal = "consent";
      await ask({ type: "matches" });
      expect(kept(await download(elsewhere(3), unknown))).toBe(true);
      expect(single()).toBe("origin"); // whoever's it is
      expect(kept(await download(demo(4), unknown))).toBe(true);
      expect(single()).toBe("consent");
      vi.setSystemTime(Date.now() + 31 * 60_000); // old news
      expect(kept(await download(demo(4), unknown))).toBe(true);
      expect(single()).toBe("origin");
      expect(instance.links).toEqual([demo(2)]);
    });

    test("is not outside an import without encryption", async () => {
      browser.local.instance = "http://untraded.home:3000";
      await ask({ type: "always", on: true });
      await ask({ type: "matches" });
      expect(kept(await download(demo(2), unknown))).toBe(true);
      expect(instance.links).toEqual([]);
      await startRun();
      expect(kept(await download(demo(1), unknown))).toBe(false);
    });

    test("is not during an import of other matches", async () => {
      await ask({ type: "always", on: true });
      await startRun();
      expect(kept(await download(demo(4), unknown))).toBe(true);
      expect(instance.links).toEqual([]);
      expect(run()).toMatchObject({ notice: "origin" });
    });

    test("says nothing when nothing was to be sent", async () => {
      await download(demo(1), unknown);
      expect(single()).toBeUndefined();
      expect(instance.links).toEqual([]);
    });
  });

  test("from FACEIT, a host we do not know is the instance's to judge", async () => {
    await startRun();
    instance.refuse = [422, "bad_link"];
    const url = demo(1).replace("europe-central", "oceania");
    expect(kept(await download(url))).toBe(true);
    expect(instance.calls.some(({ init }) => String(init.body).includes("oceania"))).toBe(true);
    expect(run()).toMatchObject({ notice: "bad_link" });
    await ask({ type: "stop" });
    await ask({ type: "always", on: true });
    later();
    await download(url);
    expect(await boxOf(faceit(1, room(1)))).toMatchObject({ buttons: ["upload", "close"] });
  });

  test("skips one match at a double click", async () => {
    await startRun();
    const first = ask({ type: "skip" });
    await new Promise((resolve) => setImmediate(resolve));
    await Promise.all([first, ask({ type: "skip" })]);
    expect(run()?.todo[0]?.id).toBe(id(2));
    later();
    await ask({ type: "skip" });
    expect(run()?.todo[0]?.id).toBe(id(3));
  });

  test("keeps the tab the player took to another FACEIT page", async () => {
    await startRun();
    browser.tabs.set(1, "https://www.faceit.com/fr/matchmaking");
    await download(demo(1));
    expect(browser.tabs.size).toBe(2);
  });

  test("keeps the tab the player took elsewhere", async () => {
    await startRun();
    browser.tabs.set(1, "https://example.com/");
    await download(demo(1));
    expect([...browser.tabs.values()]).toEqual(["https://example.com/", room(2)]);
  });

  test("skips a match, and leaves out one imported by another way", async () => {
    await startRun();
    instance.items = [1, 3];
    await ask({ type: "skip" });
    await settle();
    expect(run()?.todo.map((match) => match.id)).toEqual([id(3)]);
  });

  test("stops at once, even while a link is on its way", async () => {
    await startRun();
    instance.during = async () => {
      await ask({ type: "stop" });
    };
    const started = await download(demo(1));
    expect(run()).toBeNull();
    expect(ended()?.why).toBe("stopped");
    expect(browser.erased).toContain(started); // the instance has it
    expect(browser.tabs.size).toBe(1); // no next match
    expect(await boxOf(faceit(1, room(1)))).toMatchObject({ tone: "ok" }); // and it is told
  });
});

const ids = (...numbers: number[]) => numbers.map(id);

describe("the most recent first", () => {
  const badge = () => browser.chrome.action.setBadgeText.mock.lastCall as unknown;
  const upTo = (count: number) => Array.from({ length: count }, (_, i) => i + 1);
  const todo = () => run()?.todo.map((match) => match.id);

  const between = (first: number, last: number) =>
    Array.from({ length: last - first + 1 }, (_, i) => first + i);

  test("the ten most recent, in the order they were played, and no other", async () => {
    instance.items = upTo(14);
    await startRun(10);
    expect(todo()).toEqual(between(5, 14).map(id));
    for (const n of between(5, 14)) await download(demo(n));
    expect(ended()).toMatchObject({ why: "done", sent: 10 });
    expect(kept(await download(demo(4)))).toBe(true);
  });

  test("fewer than ten: the oldest of them first", async () => {
    instance.items = upTo(4);
    await startRun(4);
    expect(todo()).toEqual(ids(1, 2, 3, 4));
  });

  test("then the others, from the oldest", async () => {
    instance.items = upTo(14);
    await startRun(14);
    expect(todo()).toEqual([...between(5, 14), ...upTo(4)].map(id));
  });

  test("all of them, however many: none is taken for imported", async () => {
    instance.items = upTo(64);
    await startRun(64);
    const order = [...between(55, 64), ...upTo(54)];
    for (const [behind, n] of order.entries()) {
      expect(todo()).toHaveLength(64 - behind);
      await download(demo(n));
      instance.items = instance.items.filter((other) => other !== n);
    }
    expect(instance.links).toEqual(order.map(demo));
    expect(ended()).toMatchObject({ why: "done", sent: 64 });
  });

  test("stops at the day's limit, and says how many are left", async () => {
    instance.items = upTo(30);
    await startRun(30);
    for (const n of between(21, 27)) {
      instance.items = instance.items.filter((other) => other !== n);
      if (n === 27) instance.refusal = "quota";
      await download(demo(n));
    }
    expect(ended()).toMatchObject({ why: "quota", sent: 7, left: 23 });
    expect(browser.tabs.size).toBe(1); // no match opened for nothing
    const view = await boxOf(faceit(7, room(27)));
    expect(view?.text).toContain("today's limit");
    expect(view?.text).toContain("7 matches sent");
    expect(view?.text).toContain("23 matches left");
    expect(view?.text).not.toContain("download");
  });

  test("a skipped match does not hold the others back at the next import", async () => {
    instance.items = upTo(8);
    await startRun(5);
    await ask({ type: "skip" });
    later();
    await ask({ type: "skip" });
    await ask({ type: "stop" });
    await startRun(5);
    expect(todo()).toEqual(ids(3, 4, 5, 6, 7));
    await ask({ type: "stop" });
    await startRun(8);
    expect(todo()).toEqual(ids(3, 4, 5, 6, 7, 8, 1, 2));
    await ask({ type: "stop" });
    instance.items = upTo(14); // twelve not skipped: the ten most recent of those first
    await startRun(14);
    expect(todo()).toEqual([...between(5, 14), 3, 4, 1, 2].map(id));
    await ask({ type: "stop" });
    // Gone from the list: forgotten. And all of it with the link.
    instance.items = [2, 3];
    await startRun(5);
    expect(browser.local.last).toEqual(ids(2));
    await ask({ type: "unlink" });
    expect(browser.local.last).toEqual([]);
  });

  test("nor does a demo that is no good; one that did not come is tried again", async () => {
    instance.items = upTo(3);
    await startRun(1);
    await download(demo(1));
    instance.upload = { state: "failed", reason: "corrupt" };
    await tick();
    await startRun(1);
    expect(todo()).toEqual(ids(2));
    await download(demo(2));
    instance.upload = { state: "failed", reason: "expired" };
    await tick();
    await startRun(3);
    expect(todo()).toEqual(ids(2, 3, 1));
  });

  test("the badge: where the import stands, then how many wait", async () => {
    await startRun(2);
    expect(badge()).toEqual([{ text: "1/2" }]);
    await download(demo(1));
    expect(badge()).toEqual([{ text: "2/2" }]);
    await setRestart();
    expect(badge()).toEqual([{ text: "2/2" }]); // the import goes on
    await ask({ type: "stop" });
    await settle();
    expect(badge()).toEqual([{ text: "2" }]);
  });

  test("after a restart, an import left too long is over: the badge counts what waits", async () => {
    await startRun();
    vi.setSystemTime(Date.now() + 61 * 60_000);
    await setRestart();
    expect(ended()?.why).toBe("timeout");
    expect(badge()).toEqual([{ text: "3" }]);
    expect(instance.calls).toHaveLength(2); // the list, once more
  });

  test("a demo of the import before is still followed", async () => {
    await startRun(1);
    await download(demo(1));
    await startRun(1);
    expect(browser.local.sent).toHaveLength(1);
    await download(demo(1)); // wanted again: not a double click
    expect(instance.links).toHaveLength(2);
  });

  test("the popup's last screen, until the player leaves it", async () => {
    const end = async () => ((await ask({ type: "state" })) as PopupState).end;
    await startRun(2);
    await download(demo(1));
    later();
    await ask({ type: "skip" });
    await settle();
    expect(await end()).toMatchObject({
      count: 1,
      label: "match sent to Untraded",
      text: "1 match skipped, or already on Untraded.",
    });
    await ask({ type: "dismiss" });
    expect(await end()).toBeNull();
    // Stopped before anything was sent: nothing to say.
    await startRun(2);
    await ask({ type: "stop" });
    expect(await end()).toBeNull();
  });
});

describe("a best-of-three", () => {
  const title = async (tab: number, n: number) =>
    ((await boxOf(faceit(tab, room(n))))?.title ?? "").replace(/\s/g, " ");
  const lists = () => instance.calls.filter(({ url }) => url.endsWith("/matches")).length;

  beforeEach(() => {
    instance.maps = { 2: 3 };
  });

  test("goes to its last map, on the same tab, and counts for one match", async () => {
    await startRun();
    await download(demo(1));
    expect(await title(2, 2)).toBe("Click “Watch demo” on this page"); // nobody knows yet
    const first = await download(demo(2));
    expect(browser.erased).toContain(first);
    expect(run()).toMatchObject({ phase: "click", notice: "sent", sent: 2, total: 3 });
    expect([...browser.tabs]).toEqual([[2, room(2)]]);
    expect(await boxOf(faceit(2, room(2)))).toMatchObject({
      progress: "Match 2 of 3",
      tone: "ask",
    });
    expect(await title(2, 2)).toBe("Map 2 of this match: click its “Watch demo”");
    const popup = ((await ask({ type: "state" })) as PopupState).run;
    expect(popup?.title.replace(/\s/g, " ")).toBe("Map 2 of this match: click its “Watch demo”");
    await download(mapDemo(2, 2));
    expect(await title(2, 2)).toContain("Map 3");
    expect(run()).toMatchObject({ sent: 2 });
    expect(browser.tabs.size).toBe(1);
    await download(mapDemo(2, 3));
    expect([...browser.tabs.values()]).toEqual([room(3)]);
    expect(await title(3, 3)).toBe("Click “Watch demo” on this page");
    await download(demo(3));
    expect(ended()).toMatchObject({ why: "done", sent: 3, total: 3 });
    expect(instance.links).toHaveLength(5);
  });

  test("as the last match too; its maps in any order", async () => {
    instance.items = [2];
    await startRun();
    await download(mapDemo(2, 3));
    expect(await title(1, 2)).toContain("Map 1");
    await download(demo(2));
    expect(await title(1, 2)).toContain("Map 2");
    await download(mapDemo(2, 2));
    expect(ended()).toMatchObject({ why: "done", sent: 1, total: 1 });
    expect(browser.chrome.tabs.create).toHaveBeenCalledOnce();
  });

  test("started by another import: the first missing map is named at once", async () => {
    instance.items = [2, 3];
    instance.here = { 2: [1] };
    await startRun();
    expect(await title(1, 2)).toContain("Map 2");
    // The map already there, clicked all the same: the browser keeps its file, and the match stays.
    expect(kept(await download(demo(2)))).toBe(true);
    expect(run()).toMatchObject({ phase: "click", sent: 0, todo: [{ id: id(2) }, { id: id(3) }] });
    expect(await title(1, 2)).toContain("Map 2");
    expect((await boxOf(faceit(1, room(2))))?.note).toContain("That map was already on Untraded");
    expect(browser.tabs.size).toBe(1);
    await download(mapDemo(2, 2));
    expect(run()).toMatchObject({ sent: 1 });
    await download(mapDemo(2, 3));
    expect(run()).toMatchObject({ sent: 1, notice: "sent", todo: [{ id: id(3) }] });
  });

  test("a second click on the map just sent is dropped, as for any match", async () => {
    await startRun();
    await download(demo(1));
    await download(demo(2));
    const second = await download(demo(2));
    expect(browser.erased).toContain(second);
    expect(instance.links).toHaveLength(2);
    expect(await title(2, 2)).toContain("Map 2");
  });

  test("never loops: a map asked for once is not asked for again, whatever the instance says", async () => {
    instance.items = [2, 3];
    instance.here = { 2: [1] };
    await startRun();
    instance.refuse = [409, "already"];
    await download(mapDemo(2, 2)); // the list goes on naming it
    expect(await title(1, 2)).toContain("Map 3");
    await download(mapDemo(2, 2)); // named no more
    expect(await title(1, 2)).toContain("Map 3");
    await download(mapDemo(2, 3));
    expect(run()).toMatchObject({ notice: "already", sent: 0, todo: [{ id: id(3) }] });
    expect((await boxOf(faceit(2, room(3))))?.note).toContain("The previous match was already");
  });

  test("leaves with its first map when FACEIT does not list the others", async () => {
    instance.maps = {};
    await startRun();
    await download(demo(1));
    await download(demo(2));
    expect(run()).toMatchObject({ sent: 2, todo: [{ id: id(3) }] });
    await download(demo(3));
    expect(ended()).toMatchObject({ why: "done", sent: 3 });
  });

  test("a skip leaves it, and it comes last at the next import", async () => {
    instance.items = [2, 3];
    await startRun();
    await download(demo(2));
    later();
    await ask({ type: "skip" });
    expect(run()).toMatchObject({ sent: 1, todo: [{ id: id(3) }] });
    await ask({ type: "stop" });
    await startRun();
    expect(run()?.todo.map((match) => match.id)).toEqual(ids(3, 2));
  });

  test("its tab closed meanwhile: the match opens again", async () => {
    await startRun();
    await download(demo(1));
    instance.during = async () => {
      browser.tabs.delete(2);
      browser.chrome.tabs.onRemoved.emit(2);
    };
    await download(demo(2));
    await ask({ type: "resume" });
    expect([...browser.tabs.values()]).toEqual([room(2)]);
    expect(run()?.phase).toBe("click");
  });

  test("a busy instance: waits on the same tab, then asks for the map", async () => {
    await startRun();
    await download(demo(1));
    instance.refusal = "busy";
    await download(demo(2));
    expect(run()).toMatchObject({ phase: "busy", todo: [{ id: id(2) }, { id: id(3) }] });
    instance.refusal = null;
    await tick();
    expect(await title(2, 2)).toContain("Map 2");
    expect(browser.chrome.tabs.create).toHaveBeenCalledTimes(2);
  });

  test("the day's limit half-way: the import stops, and the match is among those left", async () => {
    await startRun();
    await download(demo(1));
    instance.refusal = "quota";
    await download(demo(2));
    expect(ended()).toMatchObject({ why: "quota", sent: 2, left: 2 });
  });

  test("the limit with the very last map: the import is finished", async () => {
    instance.items = [1];
    await startRun();
    instance.refusal = "quota";
    await download(demo(1));
    expect(ended()).toMatchObject({ why: "done", sent: 1 });
  });

  test("the instance does not answer after a map: the import goes on without the others", async () => {
    await startRun();
    await download(demo(1));
    instance.duringList = async () => {
      throw new TypeError("network");
    };
    await download(demo(2));
    expect(run()).toMatchObject({ phase: "busy", todo: [{ id: id(3) }] });
  });

  test("the background script stopped between two maps: the match is not forgotten", async () => {
    await startRun();
    await download(demo(1));
    await download(demo(2));
    const [match, ...todo] = run()?.todo ?? [];
    browser.local.run = { ...run(), phase: "opening", held: match, todo };
    await wake();
    vi.setSystemTime(Date.now() + 61_000);
    await tick();
    expect(run()).toMatchObject({ phase: "click", todo: [{ id: id(2) }, { id: id(3) }] });
    expect([...browser.tabs.values()]).toEqual([room(2)]);
    await download(mapDemo(2, 2));
    expect(await title(102, 2)).toContain("Map 3");
  });

  describe.each([
    ["at once", 0],
    ["more than a minute ago", 61_000],
  ])("the background script stopped between two maps, %s: the match is first again", (_, ago) => {
    beforeEach(async () => {
      await startRun();
      await download(demo(1));
      await download(demo(2));
      const [match, ...todo] = run()?.todo ?? [];
      browser.local.run = { ...run(), phase: "opening", held: match, todo };
      await wake();
      vi.setSystemTime(Date.now() + ago);
    });

    test("when the player asks for its tab", async () => {
      await ask({ type: "resume" });
      await settle();
      expect(run()).toMatchObject({ phase: "click", todo: [{ id: id(2) }, { id: id(3) }] });
      expect([...browser.tabs.values()]).toEqual([room(2)]);
    });

    test("when a page of the instance starts", async () => {
      const page = { id: "extension", url: `${INSTANCE}/upload`, frameId: 0, tab: { id: 70 } };
      const link = await markOf(TOKEN);
      expect(await ask({ type: "start", link }, page)).toEqual({ ok: true, reason: null });
      expect(run()?.todo[0]?.id).toBe(id(2));
      expect([...browser.tabs.values()]).toEqual([room(2)]);
    });

    test("when they skip, from a view out of date: nothing else is skipped", async () => {
      await ask({ type: "skip" });
      await settle();
      expect(run()?.todo.map((match) => match.id)).toEqual([id(2), id(3)]);
    });

    test("when they click on its next map", async () => {
      await download(mapDemo(2, 2));
      expect(instance.links.at(-1)).toContain(`${id(2)}-2-1.`);
      expect(run()).toMatchObject({ sent: 2, todo: [{ id: id(2), maps: [3] }, { id: id(3) }] });
    });
  });

  test("after its first map, nothing says that the tab closes while the instance is asked", async () => {
    await startRun();
    await download(demo(1));
    const texts: (string | undefined)[] = [];
    instance.duringList = async () => {
      texts.push((await boxOf(faceit(2, room(2))))?.text);
      texts.push(((await ask({ type: "state" })) as PopupState).run?.text);
    };
    await download(demo(2)); // the other maps are not known yet
    expect(texts).toEqual(Array(2).fill("Checking what is left to import."));
    expect([...browser.tabs]).toEqual([[2, room(2)]]);
  });

  test("while it asks, the page does not say that the next match opens", async () => {
    instance.items = [2];
    await startRun();
    const texts: (string | undefined)[] = [];
    instance.duringList = async () => {
      texts.push((await boxOf(faceit(1, room(2))))?.text);
    };
    await download(demo(2));
    await download(mapDemo(2, 2));
    expect(texts).toEqual(Array(2).fill("Checking what is left to import."));
  });

  test("an older instance: a match leaves with its first map, and nothing more is asked", async () => {
    instance.maps = null;
    instance.items = [1, 2];
    await startRun();
    await download(demo(1));
    const before = lists();
    await download(demo(2));
    expect(ended()).toMatchObject({ why: "done", sent: 2 });
    expect(lists()).toBe(before);
  });

  test("numbers that are none are not shown, nor asked for", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({
        faceit: "ok",
        refusal: null,
        items: [
          { faceit_id: id(1), maps_left: ["2", -1, 1.5, 1e9, null, 3, 3, 2] },
          { faceit_id: id(2), maps_left: "all" },
        ],
      }),
    );
    await startRun();
    expect(run()?.todo.map((match) => match.maps)).toEqual([[], [2, 3]]);
  });
});

describe("a refusal", () => {
  test.each(["off", "consent", "quota", "disk_full"])("%s ends the run", async (reason) => {
    await startRun();
    instance.refuse = [429, reason];
    expect(kept(await download(demo(1)))).toBe(true);
    expect(ended()?.why).toBe(reason);
  });

  test("a token no longer valid ends the run", async () => {
    await startRun();
    instance.refuse = [401, "whatever"];
    expect(kept(await download(demo(1)))).toBe(true);
    expect(ended()?.why).toBe("unauthorized");
  });

  test("already: the next match", async () => {
    await startRun();
    instance.refuse = [409, "already"];
    expect(kept(await download(demo(1)))).toBe(true);
    expect(run()).toMatchObject({ notice: "already", sent: 0, phase: "click" });
    expect(run()?.todo[0]?.id).toBe(id(2));
  });

  test.each([
    [422, "bad_link"],
    [500, "unreachable"],
  ])("%s lets the player try again", async (status, reason) => {
    await startRun();
    instance.refuse = [status, reason];
    expect(kept(await download(demo(1)))).toBe(true);
    expect(run()).toMatchObject({ notice: reason, phase: "click" });
    instance.refuse = null;
    await download(demo(1));
    expect(run()).toMatchObject({ sent: 1 });
  });

  test("busy before a click: waits, then asks", async () => {
    await startRun();
    instance.refusal = "busy";
    await download(demo(1));
    expect(run()).toMatchObject({ phase: "busy", sent: 1 });
    await tick();
    expect(run()?.phase).toBe("busy");
    instance.refusal = null;
    await tick();
    expect(run()?.phase).toBe("click");
    expect(browser.tabs.size).toBe(1);
  });

  test("busy after a click: the download goes on, and the run waits", async () => {
    await startRun();
    instance.refuse = [429, "busy"];
    expect(kept(await download(demo(1)))).toBe(true);
    expect(run()).toMatchObject({ phase: "busy", notice: "busy_kept" });
  });

  test("an instance that goes down: the run waits for it", async () => {
    await startRun();
    instance.down = true;
    expect(kept(await download(demo(1)))).toBe(true);
    expect(run()).toMatchObject({ phase: "click", notice: "unreachable" });
    later();
    await ask({ type: "skip" });
    expect(run()).toMatchObject({ phase: "busy", notice: "unreachable" });
    instance.down = false;
    await tick();
    expect(run()).toMatchObject({ phase: "click", notice: null });
  });

  test("a final refusal, or no access to the address, starts nothing", async () => {
    instance.refusal = "quota";
    expect(await ask({ type: "start", count: 20 })).toEqual({ error: "quota" });
    browser.denied.add(`${INSTANCE}/*`);
    expect(await ask({ type: "start", count: 20 })).toEqual({ error: "no_access" });
    expect(await ask({ type: "state" })).toMatchObject({ missing: [`${INSTANCE}/*`] });
    expect(run()).toBeFalsy();
    expect(browser.tabs.size).toBe(0);
  });

  test("a page that is not Untraded's answer accepts nothing", async () => {
    await startRun();
    vi.stubGlobal("fetch", async () => new Response("<html>", { status: 200 }));
    expect(kept(await download(demo(1)))).toBe(true);
  });

  test("a demo the instance could not fetch afterwards is told", async () => {
    await startRun();
    await download(demo(1));
    instance.upload = { state: "failed", reason: "expired" };
    await tick();
    const view = (await boxOf(faceit(2, room(2)))) as View;
    expect(view.note).toContain("could not take it");
  });
});

describe("outside an import", () => {
  test("downloads are left alone", async () => {
    expect(kept(await download(demo(1)))).toBe(true);
    expect(instance.calls).toEqual([]);
  });

  test("unless the player chose to always send", async () => {
    await ask({ type: "always", on: true });
    const started = await download(demo(9));
    expect(browser.erased).toContain(started);
    expect(await boxOf(faceit(5, room(9)))).toMatchObject({ tone: "ok" });
    instance.refuse = [429, "quota"];
    expect(kept(await download(demo(8)))).toBe(true);
    expect(await boxOf(faceit(5, room(9)))).toMatchObject({ tone: "error" });
  });

  test("always send, during an import: the other match goes too, the import stays put", async () => {
    await ask({ type: "always", on: true });
    await startRun();
    await download(demo(2));
    expect(instance.links).toEqual([demo(2)]);
    expect(run()?.todo.map((match) => match.id)).toEqual([id(1), id(3)]);
    expect(browser.tabs.size).toBe(1);
  });

  test("a demo that fails afterwards is told, on the page and in the popup", async () => {
    await ask({ type: "always", on: true });
    await download(demo(9));
    instance.upload = { state: "failed", reason: "expired" };
    await tick();
    expect(await boxOf(faceit(5, room(9)))).toMatchObject({ tone: "error" });
    expect(await ask({ type: "state" })).toMatchObject({
      failures: expect.stringContaining("could not take it"),
    });
  });

  test("nothing is sent once unlinked", async () => {
    await ask({ type: "always", on: true });
    await ask({ type: "unlink" });
    expect(kept(await download(demo(1)))).toBe(true);
    expect(instance.calls).toEqual([]);
    expect(browser.local).toMatchObject({ token: null, always: false, asked: false });
  });
});

/** Time for another look at the list. */
async function look(): Promise<void> {
  browser.chrome.alarms.onAlarm.emit({ name: "untraded-waiting" });
  await settle();
}
const waiting = () => browser.local.waiting as { ids: string[]; refusal: string | null } | null;

describe("the matches that wait", () => {
  const badge = () => (browser.chrome.action.setBadgeText.mock.lastCall as unknown[])[0];
  const lists = () => instance.calls.filter(({ url }) => url.endsWith("/matches")).length;

  test("are counted on the icon, and again from time to time", async () => {
    await look();
    expect(badge()).toEqual({ text: "3" });
    instance.items = [1, 2, 3, 4];
    await look();
    expect(lists()).toBe(1); // asked a moment ago
    vi.setSystemTime(Date.now() + 30 * 60_000);
    await look();
    expect(badge()).toEqual({ text: "4" });
    // Set once: again at each change, it would never go off.
    expect(browser.chrome.alarms.create.mock.calls).toEqual([
      ["untraded-waiting", { periodInMinutes: 30 }],
    ]);
  });

  test("are not asked for during an import, nor unlinked, nor with a dead token", async () => {
    await startRun();
    const before = lists();
    vi.setSystemTime(Date.now() + 31 * 60_000);
    await look();
    expect(lists()).toBe(before);
    expect(badge()).toEqual({ text: "1/3" });
    await ask({ type: "stop" });
    await settle();
    expect(badge()).toEqual({ text: "3" });
    vi.stubGlobal("fetch", async () => Response.json({ detail: "no" }, { status: 401 }));
    await look();
    expect(waiting()?.refusal).toBe("unauthorized");
    expect(badge()).toEqual({ text: "" });
    const dead = vi.fn();
    vi.stubGlobal("fetch", dead);
    vi.setSystemTime(Date.now() + 31 * 60_000);
    await look();
    await ask({ type: "unlink" });
    await look();
    expect(dead).not.toHaveBeenCalled();
    expect(waiting()).toBeNull();
    expect(browser.chrome.alarms.clear).toHaveBeenCalledWith("untraded-waiting");
  });

  test("stay counted when the instance or FACEIT does not answer", async () => {
    await look();
    instance.down = true;
    vi.setSystemTime(Date.now() + 31 * 60_000);
    await look();
    expect(waiting()).toMatchObject({ ids: ids(3, 2, 1), refusal: "unreachable" });
    expect(badge()).toEqual({ text: "3" });
    Object.assign(instance, { down: false, faceit: "unavailable", items: [] });
    vi.setSystemTime(Date.now() + 31 * 60_000);
    await look();
    expect(waiting()).toMatchObject({ ids: ids(3, 2, 1), refusal: null });
    instance.faceit = "ok";
    vi.setSystemTime(Date.now() + 31 * 60_000);
    await look();
    expect(badge()).toEqual({ text: "" });
  });

  test("an answer asked for before the last change is out of date", async () => {
    await ask({ type: "always", on: true });
    await look();
    vi.setSystemTime(Date.now() + 31 * 60_000);
    instance.duringList = async () => {
      later();
      instance.refuse = [429, "quota"];
      await download(demo(1));
    };
    await look();
    await settle();
    expect(waiting()?.refusal).toBe("quota");
  });

  test("a call that never got its answer does not undo a later one that did", async () => {
    await ask({ type: "always", on: true });
    const { duringList } = instance;
    instance.duringList = async () => {
      instance.duringList = duringList;
      later();
      await ask({ type: "matches" });
      later();
      throw new TypeError("network");
    };
    await look();
    await settle();
    expect(waiting()).toMatchObject({ ids: ids(3, 2, 1), refusal: null });
  });

  test("a demo sent does not make an old list a new one", async () => {
    await ask({ type: "always", on: true });
    await look();
    vi.setSystemTime(Date.now() + 28 * 60_000);
    await download(demo(1));
    vi.setSystemTime(Date.now() + 2 * 60_000);
    await look();
    expect(lists()).toBe(2);
  });

  test("a failure is forgotten after a day, the browser left open", async () => {
    await ask({ type: "always", on: true });
    await download(demo(1));
    instance.upload = { state: "failed", reason: "expired" };
    await tick();
    expect(browser.local.sent).toHaveLength(1);
    vi.setSystemTime(Date.now() + 25 * 60 * 60_000);
    await look();
    expect(browser.local.sent).toEqual([]);
  });

  test("an address allowed after the link: the list comes at once", async () => {
    browser.denied.add(`${INSTANCE}/*`);
    await look();
    expect(waiting()).toMatchObject({ ids: [], refusal: "no_access" });
    browser.denied.clear();
    browser.chrome.permissions.onAdded.emit();
    await settle();
    expect(badge()).toEqual({ text: "3" });
  });

  test("a demo sent while the list was on its way is not counted again", async () => {
    await ask({ type: "always", on: true });
    instance.duringList = async () => {
      instance.duringList = async () => {};
      await download(demo(3));
    };
    await look();
    await settle(); // the download took its own time
    expect(instance.links).toEqual([demo(3)]);
    expect(waiting()?.ids).toEqual(ids(2, 1));
  });

  test("on the page of one, a click is enough, when the player chose so", async () => {
    await look();
    const page = faceit(5, room(2));
    expect(await boxOf(page)).toBeNull(); // off: it would only download
    await ask({ type: "always", on: true });
    const view = (await boxOf(page)) as View;
    expect(view).toMatchObject({ id: id(2), tone: "ask", buttons: ["close"] });
    expect(view.title).toMatch(/You can click “Watch\sdemo”/);
    // Another match, or no match.
    expect(await boxOf(faceit(5, room(9)))).toBeNull();
    expect(await boxOf(faceit(5, "https://www.faceit.com/fr/home"))).toBeNull();
    // Sent: told, then not offered again.
    await download(demo(2));
    expect(await boxOf(page)).toMatchObject({ title: "Demo sent" });
    vi.setSystemTime(Date.now() + 61_000);
    expect(await boxOf(page)).toBeNull();
    expect(badge()).toEqual({ text: "2" });
  });

  test("a match just played, opened while the last demo is still told", async () => {
    await ask({ type: "always", on: true });
    await look();
    vi.setSystemTime(Date.now() + 6 * 60_000);
    await download(demo(2));
    instance.items = [1, 3, 4];
    expect(await boxOf(faceit(6, room(4)))).toMatchObject({ title: "Demo sent" });
    await settle();
    expect(waiting()?.ids).toEqual(ids(4, 3, 1));
  });

  test("no page promises what the instance would refuse", async () => {
    await ask({ type: "always", on: true });
    await look();
    instance.refuse = [429, "quota"];
    expect(kept(await download(demo(1)))).toBe(true);
    vi.setSystemTime(Date.now() + 61_000);
    expect(await boxOf(faceit(5, room(1)))).toBeNull();
    instance.refuse = null;
    for (const refusal of ["busy", "consent"]) {
      instance.refusal = refusal;
      vi.setSystemTime(Date.now() + 31 * 60_000);
      await look();
      expect(await boxOf(faceit(5, room(1)))).toBeNull();
    }
  });

  test("are never asked for in the background without encryption, only from the popup", async () => {
    browser.local.instance = "http://192.168.1.10:3000";
    await ask({ type: "always", on: true });
    await look();
    browser.chrome.runtime.onStartup.emit();
    await boxOf(faceit(5, room(1)));
    await settle();
    expect(instance.calls).toEqual([]);
    await ask({ type: "matches" });
    expect(waiting()?.ids).toHaveLength(3);
  });

  test("nor is what became of a demo, without encryption", async () => {
    browser.local.instance = "http://untraded.home:3000";
    await ask({ type: "always", on: true });
    await download(demo(1));
    instance.calls.length = 0;
    browser.chrome.runtime.onStartup.emit();
    await tick();
    await look();
    vi.setSystemTime(Date.now() + 60 * 60_000);
    await look();
    expect(instance.calls).toEqual([]);
    expect(await browser.chrome.alarms.get("untraded")).toBeUndefined();
    instance.down = true;
    await ask({ type: "matches" });
    await settle();
    expect(browser.local.sent).toHaveLength(1); // out of reach is not old news
    instance.down = false;
    instance.upload = { state: "failed", reason: "expired" };
    await ask({ type: "matches" });
    await settle();
    expect(browser.local.sent).toMatchObject([{ failed: "expired" }]);
    vi.setSystemTime(Date.now() + 25 * 60 * 60_000);
    await look();
    expect(browser.local.sent).toEqual([]);
  });

  test("an import asks for both, without encryption", async () => {
    browser.local.instance = "http://untraded.home:3000";
    await startRun();
    await download(demo(1));
    instance.calls.length = 0;
    await tick();
    expect(instance.calls.map(({ url }) => new URL(url).pathname)).toContain("/api/faceit/links/1");
  });

  test("a refusal is kept as a code, not as whatever text comes", async () => {
    instance.refusal = "x".repeat(100_000);
    await look();
    expect(waiting()?.refusal).toBe("unknown");
  });

  test("a match already there leaves the list", async () => {
    await ask({ type: "always", on: true });
    await look();
    instance.refuse = [409, "already"];
    expect(kept(await download(demo(1)))).toBe(true);
    expect(waiting()?.ids).toEqual(ids(3, 2));
  });

  test("a match just played: its page asks for the list, but not at each look", async () => {
    await ask({ type: "always", on: true });
    await look();
    instance.items = [1, 2, 3, 4];
    vi.setSystemTime(Date.now() + 6 * 60_000);
    expect(await boxOf(faceit(5, room(4)))).toBeNull();
    await settle();
    expect(await boxOf(faceit(5, room(4)))).toMatchObject({ id: id(4) });
    for (let i = 0; i < 5; i++) await boxOf(faceit(5, room(9)));
    await settle();
    expect(lists()).toBe(2);
    // A page left open asks for nothing.
    vi.setSystemTime(Date.now() + 6 * 60_000);
    await ask({ type: "box", url: room(4), opened: false }, faceit(5, room(4)));
    await settle();
    expect(lists()).toBe(2);
  });
});

describe("a private window", () => {
  const secret = faceit(5, room(1), true);

  test("says why nothing happens, and keeps nothing of it", async () => {
    await look();
    expect(await boxOf(secret)).toBeNull(); // nothing was promised
    await ask({ type: "always", on: true });
    const before = JSON.stringify([browser.local, browser.session]);
    expect(await boxOf(secret)).toMatchObject({ id: "private", buttons: ["close"] });
    expect(await boxOf(faceit(5, "https://www.faceit.com/fr/home", true))).toBeNull();
    expect(kept(await download(demo(1), { incognito: true }))).toBe(true);
    expect(JSON.stringify([browser.local, browser.session])).toBe(before);
    expect(instance.links).toEqual([]);
  });

  test("during an import too: it never asks for a click that leads nowhere", async () => {
    await startRun();
    await setRestart();
    expect((await boxOf(secret))?.title).toContain("private window");
    expect(browser.session.tab).toBeNull(); // nor does it become the import's tab
  });
});

describe("linking", () => {
  const popup = async () => (await ask({ type: "state" })) as PopupState;
  const site = faceit(7, `${INSTANCE}/settings`);

  test("offers to always send, once, and decides nothing for the player", async () => {
    await ask({ type: "unlink" });
    expect(await popup()).toMatchObject({ linked: false, offer: false });
    await ask({ type: "link", token: TOKEN }, site);
    await settle();
    expect(await popup()).toMatchObject({ offer: true, always: false });
    expect(waiting()?.ids).toHaveLength(3); // counted at once
    await ask({ type: "always", on: false });
    expect(await popup()).toMatchObject({ offer: false, always: false });
    // A new link may be another account's: its player decides.
    await ask({ type: "always", on: true });
    await ask({ type: "link", token: `${TOKEN}x` }, site);
    expect(await popup()).toMatchObject({ offer: true, always: false });
  });

  test("a player who already always sends is not asked", async () => {
    browser.local.always = true; // version 0.2.2's data
    expect(await popup()).toMatchObject({ offer: false, always: true });
  });
});

describe("unlinking", () => {
  const left = async () => ((await ask({ type: "state" })) as PopupState).left;
  const home = "https://home.example";

  test("the instance left is named, until the player has read it", async () => {
    expect(await left()).toBeNull();
    await ask({ type: "unlink" });
    expect(await left()).toBe(INSTANCE);
    await ask({ type: "read" });
    expect(await left()).toBeNull();
  });

  test("for another instance too; linking again there settles it", async () => {
    await ask({ type: "link", instance: home, token: TOKEN });
    expect(await left()).toBe(INSTANCE);
    await ask({ type: "link", instance: INSTANCE, token: TOKEN });
    expect(await left()).toBe(home);
    await ask({ type: "link", instance: INSTANCE, token: `${TOKEN}x` });
    expect(await left()).toBe(home);
    await ask({ type: "link", instance: home, token: TOKEN });
    expect(await left()).toBe(INSTANCE);
  });

  test("nothing to do on an instance that ended the link itself", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ detail: "no" }, { status: 401 }));
    await look();
    await ask({ type: "unlink" });
    expect(await left()).toBeNull();
  });
});

describe("the site's pages", () => {
  const opened = () => [...browser.tabs.values()].at(-1);

  test("the reports, the consent, the extension's settings: on the linked instance", async () => {
    Object.assign(browser.local, { instance: "https://home.example" });
    for (const [type, path] of [
      ["open", "/sessions"],
      ["consent", "/welcome"],
      ["settings", "/settings#extension"],
      ["upload", "/upload"],
    ]) {
      await ask({ type }, faceit(1, room(1)));
      expect(opened()).toBe(`https://home.example${path}`);
    }
    const before = browser.tabs.size;
    for (const type of ["toString", "/admin", "https://evil.example"]) {
      await ask({ type }, faceit(1, room(1)));
    }
    expect(browser.tabs.size).toBe(before);
  });

  test.each([
    ["consent", 409, "consent"],
    ["unauthorized", 401, "settings"],
    ["quota", 429, "open"],
  ])("after %s, the button that helps", async (reason, status, button) => {
    await startRun();
    instance.refuse = [status, reason];
    await download(demo(1));
    expect((await boxOf(faceit(1, room(1))))?.buttons).toEqual([button, "close"]);
    expect(((await ask({ type: "state" })) as PopupState).end?.page).toBe(button);
  });
});

describe("what survives", () => {
  test("a background script stopped between two matches", async () => {
    await startRun();
    await download(demo(1));
    await wake();
    await download(demo(2));
    expect(instance.links).toEqual([demo(1), demo(2)]);
    expect([...browser.tabs.values()]).toEqual([room(3)]);
  });

  test("a background script stopped while sending", async () => {
    await startRun();
    browser.local.run = { ...run(), phase: "sending" };
    await wake();
    vi.setSystemTime(Date.now() + 61_000);
    await tick();
    expect(run()).toMatchObject({ phase: "click", notice: "interrupted" });
    instance.refuse = [409, "already"];
    await download(demo(1));
    expect(run()?.todo[0]?.id).toBe(id(2));
  });

  test("a closed tab, and a browser restarted: the match opens again", async () => {
    await startRun();
    browser.tabs.delete(1);
    browser.chrome.tabs.onRemoved.emit(1);
    await settle();
    expect(browser.session.tab).toBeNull();
    await ask({ type: "resume" });
    expect([...browser.tabs.values()]).toEqual([room(1)]);
    browser.session = {};
    browser.chrome.runtime.onStartup.emit();
    await settle();
    expect(run()?.todo).toHaveLength(3);
  });

  test("a restart: the match's tab is the import's again, and shows its end", async () => {
    instance.items = [1];
    await startRun();
    await setRestart();
    expect(await boxOf(faceit(42, room(1)))).toMatchObject({ tone: "ask" });
    await download(demo(1));
    expect(await boxOf(faceit(42, room(1)))).toMatchObject({ tone: "ok" });
  });

  test("not a run left for an hour", async () => {
    await startRun();
    vi.setSystemTime(Date.now() + 61 * 60_000);
    expect(kept(await download(demo(1)))).toBe(true);
    expect(ended()?.why).toBe("timeout");
    expect(instance.links).toEqual([]);
  });
});

describe("version 0.1.0's data", () => {
  test("is read as it is", async () => {
    await startRun();
    delete browser.local.theme;
    browser.local.ended = { why: "done", sent: 1, total: 1, at: Date.now() - 7_200_000 };
    await wake();
    expect(await ask({ type: "state" })).toMatchObject({ linked: true, end: null });
    expect(await answerTo(faceit(101, room(1)))).toMatchObject({
      theme: null,
      view: { tone: "ask" },
    });
    await download(demo(1));
    expect(run()).toMatchObject({ sent: 1 });
  });
});

describe("version 0.3.0's data", () => {
  test("an import under way goes on, with what it knows of its matches", async () => {
    await startRun();
    const todo = [1, 2].map((n) => ({ id: id(n), url: room(n), map: null, finished: null }));
    browser.local.run = {
      ...{ todo, total: 3, sent: 1, phase: "click", notice: "sent", touched: Date.now() },
    };
    instance.maps = { 1: 3 }; // on an instance that names the maps
    await wake();
    expect(await boxOf(faceit(101, room(1)))).toMatchObject({ progress: "Match 2 of 3" });
    await download(demo(1));
    expect(run()).toMatchObject({ sent: 2, todo: [{ id: id(2) }] });
    await download(demo(2));
    expect(ended()).toMatchObject({ why: "done", sent: 3 });
  });
});

describe("the theme", () => {
  const site = faceit(7, `${INSTANCE}/`);
  const tell = (theme: unknown, sender: object = site) => ask({ type: "theme", theme }, sender);

  test("is the one the linked instance last showed", async () => {
    for (const [told, theme] of [
      ["light", "light"],
      ["dark", "dark"],
      ["neon", "dark"],
      ["light", "light"],
      [{ toString: "dark" }, "light"],
      [null, "light"],
    ]) {
      await tell(told);
      expect(browser.local.theme).toBe(theme);
      expect((await answerTo(faceit(1, room(1)))).theme).toBe(theme);
    }
  });

  test("no other page has a say", async () => {
    for (const sender of [
      faceit(7, room(1)),
      faceit(7, "https://evil.example/"),
      { ...site, frameId: 3 },
    ]) {
      await tell("light", sender);
      expect(browser.local.theme ?? null).toBeNull();
    }
    await ask({ type: "link", instance: "https://home.example", token: TOKEN });
    await tell("light");
    expect(browser.local.theme).toBeNull();
  });

  test("is nothing before the link, and forgotten with it", async () => {
    await tell("dark");
    await ask({ type: "unlink" });
    expect(browser.local.theme).toBeNull();
    await tell("dark");
    expect(browser.local.theme).toBeNull();
  });
});

describe("linking to another account while a demo is on its way", () => {
  const relink = (reason: [number, string] | null) => async () => {
    instance.refuse = reason;
    await ask({ type: "link", instance: INSTANCE, token: "utx_of_another_account_0123" });
  };

  test.each([
    ["taken", null],
    ["refused", [422, "bad_link"] as [number, string]],
  ])("%s: the new account hears nothing of it", async (_name, reason) => {
    await startRun();
    instance.during = relink(reason);
    await download(demo(1));
    expect(run()).toBeNull();
    expect(browser.local).toMatchObject({ single: null, sent: [], ended: null });
    expect([...browser.tabs.values()]).toEqual([room(1)]);
  });
});

describe("who may ask what", () => {
  const link = (token: string) => ({ type: "link", token });
  const other = "utx_another_token_0123456789";

  test("the instance's page links", async () => {
    const sender = faceit(7, `${INSTANCE}/settings`);
    expect(await ask(link("nope"), sender)).toBe(false);
    expect(await ask(link(other), sender)).toBe(true);
    expect(browser.local).toMatchObject({ instance: INSTANCE, token: other });
  });

  test("no other page does, nor a frame, nor another extension", async () => {
    for (const sender of [
      faceit(7, room(1)),
      faceit(7, "https://evil.example/settings"),
      faceit(7, "https://app.untraded.gg.evil.example/settings"),
      { ...faceit(7, `${INSTANCE}/settings`), frameId: 3 },
      { ...faceit(7, `${INSTANCE}/settings`), id: "other" },
    ]) {
      expect(await ask(link(other), sender)).not.toBe(true);
    }
    expect(browser.local.token).toBe(TOKEN);
  });

  test("a FACEIT page cannot start an import, read the state or unlink", async () => {
    for (const type of ["start", "state", "matches", "unlink", "always"]) {
      expect((await ask({ type, on: true }, faceit(7, room(1)))) ?? null).toBeNull();
    }
    expect(browser.local).toMatchObject({ token: TOKEN });
    expect(run()).toBeFalsy();
  });

  test("the instance's page links and starts an import, nothing else", async () => {
    await startRun();
    for (const type of ["stop", "skip", "resume", "state", "matches", "always", "unlink"]) {
      expect(await ask({ type }, faceit(7, `${INSTANCE}/`))).toBe(false);
    }
    expect(run()).not.toBeNull();
  });

  test("the popup never gets the token", async () => {
    expect(JSON.stringify(await ask({ type: "state" }))).not.toContain(TOKEN);
  });

  test("a self-hosted instance: its own address, page and permission", async () => {
    const home = "http://192.168.1.10:3000";
    await ask({ type: "link", instance: home, token: null });
    await settle();
    expect(browser.chrome.scripting.registerContentScripts).toHaveBeenCalledWith([
      expect.objectContaining({ matches: ["http://192.168.1.10/*"], js: ["link.js"] }),
    ]);
    expect(await ask(link(other), faceit(7, "http://192.168.1.10:8080/"))).toBeNull();
    expect(await ask(link(other), faceit(7, `${home}/settings`))).toBe(true);
    // The public instance does not take its place by itself.
    expect(await ask(link(TOKEN), faceit(7, `${INSTANCE}/settings`))).toBeNull();
    await startRun();
    expect(instance.calls[0]?.url).toBe(`${home}/api/faceit/matches`);
    await ask({ type: "unlink" });
    expect(browser.chrome.permissions.remove).toHaveBeenCalledWith({
      origins: ["http://192.168.1.10/*"],
    });
  });
});

describe("the box", () => {
  test("shows on the match's page and the import's tab, nowhere else", async () => {
    await startRun();
    const ours = (await boxOf(faceit(1, room(1)))) as View;
    expect(ours).toMatchObject({
      tone: "ask",
      progress: "Match 1 of 3",
      buttons: ["stop", "skip"],
    });
    expect(ours.title).toMatch(/Watch\sdemo/);
    expect(await boxOf(faceit(8, room(1)))).toMatchObject({ tone: "ask" });
    const away = await boxOf(faceit(1, "https://www.faceit.com/fr/home"));
    expect(away).toMatchObject({ buttons: ["resume", "stop", "skip"] });
    expect(await boxOf(faceit(9, "https://www.faceit.com/fr/home"))).toBeNull();
  });

  test("between two matches: the tab that closes says so, and no other", async () => {
    await startRun();
    const views: (View | null)[] = [];
    instance.duringList = async () => {
      views.push(await boxOf(faceit(1, room(1))));
      views.push(await boxOf(faceit(1, "https://www.faceit.com/fr/home")));
      views.push(await boxOf(faceit(8, room(1))));
    };
    await download(demo(1));
    const [closing, away, another] = views;
    expect(closing).toMatchObject({ tone: "ok", title: "Demo sent", buttons: ["stop"] });
    expect(closing?.text).toContain("closes by itself");
    expect(away?.text).not.toContain("closes");
    expect(another).toBeNull();
    expect(run()?.phase).toBe("click");
    expect([...browser.tabs.values()]).toEqual([room(2)]);
  });

  test("between two matches, the background script stopped: the next one is a button away", async () => {
    await startRun();
    await download(demo(1));
    browser.local.run = { ...run(), phase: "opening" };
    await wake();
    vi.setSystemTime(Date.now() + 61_000);
    await tick();
    expect(run()?.phase).toBe("click");
    instance.refusal = "busy"; // it would not ask for a click that leads nowhere
    browser.local.run = { ...run(), phase: "opening" };
    await tick();
    expect(run()?.phase).toBe("busy");
  });

  test("says when it is finished", async () => {
    instance.items = [1];
    await startRun();
    await download(demo(1));
    expect(await boxOf(faceit(1, room(1)))).toMatchObject({
      tone: "ok",
      text: "1 match sent to Untraded. You can close this tab.",
    });
  });
});
