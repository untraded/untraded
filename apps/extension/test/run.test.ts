// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The background script, whole, from its listeners: what it does to downloads and tabs.

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { BoxAnswer } from "../src/messages";
import type { Run } from "../src/state";
import type { PopupState, View } from "../src/view";
import { demo, fakeBrowser, fakeInstance, id, room, TOKEN } from "./fake";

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

const faceit = (tab: number, url: string) => ({
  id: "extension",
  url,
  frameId: 0,
  tab: { id: tab },
});

const answerTo = async (sender: { url: string }) =>
  (await ask({ type: "box", url: sender.url }, sender)) as BoxAnswer;
const boxOf = async (sender: { url: string }) => (await answerTo(sender)).view;

async function download(url: string, more: object = {}): Promise<number> {
  downloadId += 1;
  const startTime = new Date().toISOString();
  const item = { id: downloadId, url, state: "in_progress", incognito: false, startTime, ...more };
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

describe("the oldest first", () => {
  const badge = () => browser.chrome.action.setBadgeText.mock.lastCall as unknown;
  const upTo = (count: number) => Array.from({ length: count }, (_, i) => i + 1);
  const todo = () => run()?.todo.map((match) => match.id);

  test("the five oldest, and no other", async () => {
    instance.items = upTo(8);
    await startRun(5);
    expect(todo()).toEqual(ids(1, 2, 3, 4, 5));
    for (const n of upTo(5)) await download(demo(n));
    expect(ended()).toMatchObject({ why: "done", sent: 5 });
    expect(kept(await download(demo(6)))).toBe(true);
  });

  test("all of them, however many: none is taken for imported", async () => {
    instance.items = upTo(64);
    await startRun(64);
    for (const n of upTo(64)) {
      expect(todo()).toHaveLength(65 - n);
      await download(demo(n));
      instance.items = instance.items.filter((other) => other !== n);
    }
    expect(instance.links).toEqual(upTo(64).map(demo));
    expect(ended()).toMatchObject({ why: "done", sent: 64 });
  });

  test("stops at the day's limit, and says how many are left", async () => {
    instance.items = upTo(30);
    await startRun(30);
    for (const n of upTo(7)) {
      instance.items = instance.items.filter((other) => other !== n);
      if (n === 7) instance.refusal = "quota";
      await download(demo(n));
    }
    expect(ended()).toMatchObject({ why: "quota", sent: 7, left: 23 });
    expect(browser.tabs.size).toBe(1); // no match opened for nothing
    const view = (await boxOf(faceit(107, room(7)))) ?? (await boxOf(faceit(7, room(7))));
    expect(view?.text).toContain("today's limit");
    expect(view?.text).toContain("7 demos sent");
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

  test("the badge: where the import stands, then nothing", async () => {
    await startRun(2);
    expect(badge()).toEqual([{ text: "1/2" }]);
    await download(demo(1));
    expect(badge()).toEqual([{ text: "2/2" }]);
    await setRestart();
    expect(badge()).toEqual([{ text: "2/2" }]); // the import goes on
    await ask({ type: "stop" });
    await settle();
    expect(badge()).toEqual([{ text: "" }]);
  });

  test("no badge after a restart when the import is over", async () => {
    await startRun();
    vi.setSystemTime(Date.now() + 61 * 60_000);
    await setRestart();
    expect(badge()).toEqual([{ text: "" }]);
    expect(instance.calls).toHaveLength(1); // and no call for it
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
      label: "demo sent to Untraded",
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
    expect(browser.local).toMatchObject({ token: null, always: false });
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

  test("the instance's page only links", async () => {
    await startRun();
    for (const type of ["stop", "state", "unlink"]) {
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
      text: "1 demo sent to Untraded. You can close this tab.",
    });
  });
});
