// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// A page of the instance, its script (link.ts) and the background script, together: what the page
// can start, what it hears back, and which pages hear nothing.

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { markOf } from "../src/mark";
import type { Run } from "../src/state";
import { demo, fakeBrowser, fakeInstance, id, room, TOKEN } from "./fake";

const SITE = "https://app.untraded.gg";
const HOME = "http://localhost:3000";
const POPUP = { id: "extension", url: "chrome-extension://extension/popup.html" };
const OTHER_TOKEN = "utx_of_another_account_0123";
/** What the page of the account linked here says. */
const START = { type: "untraded:start", link: await markOf(TOKEN) };
const OTHER = { type: "untraded:start", link: await markOf(OTHER_TOKEN) };
const refused = (reason: string) => [{ type: "untraded:started", ok: false, reason }];

let browser: ReturnType<typeof fakeBrowser>;
let instance: ReturnType<typeof fakeInstance>;

async function settle(): Promise<void> {
  for (let i = 0; i < 100; i++) await new Promise((resolve) => setImmediate(resolve));
}

/** Loads link.ts as a browser does on a page of `origin`. `frameId`, `incognito`: where. */
async function openPage(
  origin: string,
  { frameId = 0, incognito = false }: { frameId?: number; incognito?: boolean } = {},
) {
  let listener: (event: object) => void = () => {};
  const heard: { message: Record<string, unknown>; to: string }[] = [];
  const page = {
    addEventListener: (_type: string, added: typeof listener) => {
      listener = added;
    },
    removeEventListener: () => {},
    postMessage: (message: Record<string, unknown>, to: string) => void heard.push({ message, to }),
  };
  const activation = { isActive: true };
  const asked: Promise<unknown>[] = [];
  const sender = {
    id: "extension",
    url: `${origin}/upload`,
    frameId,
    tab: { id: 70, incognito },
  };
  vi.stubGlobal("window", page);
  vi.stubGlobal("location", { origin });
  vi.stubGlobal("navigator", { userActivation: activation });
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  // Not a page with a theme to follow: that part has its own tests.
  vi.stubGlobal("document", {
    documentElement: { getAttribute: () => null },
    contentType: "text/plain",
    visibilityState: "visible",
  });
  Object.assign(browser.chrome.runtime, {
    getManifest: () => ({ version: "0.4.0" }),
    sendMessage: (message: unknown) => {
      const answer = new Promise((resolve) => {
        browser.chrome.runtime.onMessage.emit(message, sender, resolve);
      });
      asked.push(answer);
      return answer;
    },
  });
  vi.resetModules();
  Object.assign(globalThis, { untradedLink: undefined });
  await import("../src/link");
  /** Until every question had its answer, or was refused one: a mark's hash takes its own time. */
  const answered = async () => {
    await settle();
    await Promise.all(asked);
    await settle();
  };
  return {
    heard,
    activation,
    answered,
    /** A message as the page's own script sends one, unless told otherwise. */
    say: async (data: unknown, event: object = {}) => {
      heard.length = 0;
      listener({ isTrusted: true, source: page, origin, data, ...event });
      await answered();
      return heard.map(({ message }) => message);
    },
    /** The same, without waiting for the answer. */
    tell: (data: unknown) => listener({ isTrusted: true, source: page, origin, data }),
  };
}

const run = () => (browser.local.run ?? null) as Run | null;
const opened = () => [...browser.tabs.values()];

const fromPopup = (message: object): Promise<unknown> =>
  new Promise((resolve) => {
    browser.chrome.runtime.onMessage.emit(message, POPUP, resolve);
  });
/** Long enough for a page to have another tab opened. */
const later = () => vi.setSystemTime(Date.now() + 6000);

async function linkTo(origin: string): Promise<void> {
  Object.assign(browser.local, { instance: origin, token: TOKEN });
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubGlobal("FIREFOX", true);
  instance = fakeInstance(12);
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => instance.fetch(url, init));
  browser = fakeBrowser();
  vi.stubGlobal("chrome", browser.chrome);
  vi.resetModules();
  await import("../src/background");
  await linkTo(SITE);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the page's hello", () => {
  test("is answered with the version, and with what the page may ask", async () => {
    const page = await openPage(SITE);
    expect(await page.say({ type: "untraded:hello" })).toEqual([
      { type: "untraded:extension", version: "0.4.0", can: ["start"] },
    ]);
    expect(page.heard.map(({ to }) => to)).toEqual([SITE]);
  });
});

describe.each([
  ["the public site", SITE],
  ["a self-hosted instance, on a port of its own", HOME],
  ["a self-hosted instance, on another host", "https://cs2.home.example"],
])("%s", (_name, origin) => {
  beforeEach(() => linkTo(origin));

  test("starts the import of the popup's main button, and hears no more than that", async () => {
    const page = await openPage(origin);
    const answers = await page.say(START);
    expect(answers).toEqual([{ type: "untraded:started", ok: true, reason: null }]);
    expect(page.heard.map(({ to }) => to)).toEqual([origin]);
    // The ten most recent, in the order they were played.
    expect(run()?.todo.map((match) => match.id)).toEqual(
      Array.from({ length: 10 }, (_, i) => id(i + 3)),
    );
    expect(opened()).toEqual([room(3)]);
    expect(new URL(instance.calls[0]?.url ?? "").origin).toBe(origin);
  });

  test("a page of any other origin gets no answer, and starts nothing", async () => {
    const others = [
      SITE,
      HOME,
      "http://localhost:3001",
      "https://localhost:3000",
      "http://cs2.home.example",
      "https://home.example",
      `${SITE}.evil.example`,
      "https://www.faceit.com",
      "https://evil.example",
    ].filter((other) => other !== origin);
    for (const other of others) {
      const page = await openPage(other);
      expect(await page.say(START), other).toEqual([]);
    }
    expect(run()).toBeNull();
    expect(opened()).toEqual([]);
    expect(instance.calls).toEqual([]);
  });

  test("once unlinked, its page starts nothing", async () => {
    const page = await openPage(origin);
    Object.assign(browser.local, { instance: SITE, token: null });
    expect(await page.say(START)).toEqual(
      // The public site is where a new player links from: it may tell them to.
      origin === SITE ? refused("other_link") : [],
    );
    expect(opened()).toEqual([]);
    expect(instance.calls).toEqual([]);
  });
});

describe("an import already going on", () => {
  test("is shown, not started again; its tab opens again if it was closed", async () => {
    const page = await openPage(SITE);
    await page.say(START);
    const before = instance.calls.length;
    expect(await page.say(START)).toEqual([{ type: "untraded:started", ok: true, reason: null }]);
    expect(opened()).toEqual([room(3)]);
    expect(browser.chrome.tabs.update).toHaveBeenCalledWith(1, { active: true });
    browser.tabs.clear();
    later();
    await page.say(START);
    expect(opened()).toEqual([room(3)]);
    expect(instance.calls).toHaveLength(before);
  });

  test("two presses at once open one page", async () => {
    const page = await openPage(SITE);
    void page.say(START);
    expect(await page.say(START)).toHaveLength(2);
    expect(browser.chrome.tabs.create).toHaveBeenCalledOnce();
  });

  test("one left for an hour gives way to a new one", async () => {
    const page = await openPage(SITE);
    await page.say(START);
    vi.setSystemTime(Date.now() + 61 * 60_000);
    instance.items = [1, 2];
    await page.say(START);
    expect(run()).toMatchObject({ total: 2, sent: 0 });
  });
});

describe("the account", () => {
  test("another one's extension: nothing is opened, nor asked, and the page hears no more", async () => {
    instance.refusal = "quota"; // the other account's own reason
    const page = await openPage(SITE);
    expect(await page.say(OTHER)).toEqual(refused("other_link"));
    expect(opened()).toEqual([]);
    expect(instance.calls).toEqual([]);
    expect(run()).toBeNull();
  });

  test("another one's import going on is neither shown nor touched", async () => {
    const page = await openPage(SITE);
    await fromPopup({ type: "start", count: 10 });
    const [before, calls] = [structuredClone(run()), instance.calls.length];
    later();
    browser.chrome.tabs.update.mockClear();
    expect(await page.say(OTHER)).toEqual(refused("other_link"));
    expect(run()).toEqual(before);
    expect(browser.chrome.tabs.update).not.toHaveBeenCalled();
    expect(opened()).toEqual([room(3)]);
    expect(instance.calls).toHaveLength(calls);
  });

  test("no mark, or one that is none: nothing, whether the extension is linked or not", async () => {
    const { link } = START;
    const marks = [
      undefined,
      null,
      "",
      0,
      {},
      [link],
      link.slice(1),
      `${link}0`,
      `${link} `,
      TOKEN,
    ];
    const page = await openPage(SITE);
    for (const token of [TOKEN, null]) {
      Object.assign(browser.local, { token });
      for (const mark of marks) {
        const said = await page.say({ type: "untraded:start", link: mark });
        expect(said, String(mark)).toEqual(refused("other_link"));
      }
      // As a page of before the marks.
      expect(await page.say({ type: "untraded:start" })).toEqual(refused("other_link"));
    }
    expect(opened()).toEqual([]);
    expect(instance.calls).toEqual([]);
  });

  test("linked again meanwhile, here: the page's old mark is no good, its new one is", async () => {
    const page = await openPage(SITE);
    expect(await page.say({ type: "untraded:link", token: OTHER_TOKEN })).toEqual([
      { type: "untraded:linked" },
    ]);
    expect(await page.say(START)).toEqual(refused("other_link"));
    expect(opened()).toEqual([]);
    expect(await page.say(OTHER)).toMatchObject([{ ok: true }]);
  });

  test("linked again in another browser: this one's is the old one", async () => {
    const page = await openPage(SITE);
    expect(await page.say(OTHER)).toEqual(refused("other_link"));
  });
});

describe("the tabs a page can have opened", () => {
  test("200 messages while FACEIT's page is on its way: one tab", async () => {
    browser.network.slow = true;
    const page = await openPage(SITE);
    for (let i = 0; i < 200; i++) page.tell(START);
    await page.say(START);
    for (let i = 0; i < 5; i++) expect(await page.say(START)).toMatchObject([{ ok: true }]);
    vi.setSystemTime(Date.now() + 30_000); // a very slow page
    expect(await page.say(START)).toMatchObject([{ ok: true }]);
    expect(browser.chrome.tabs.create).toHaveBeenCalledOnce();
  });

  test("the popup's button either: a tab on its way is shown", async () => {
    browser.network.slow = true;
    await fromPopup({ type: "start", count: 3 });
    await fromPopup({ type: "resume" });
    await fromPopup({ type: "resume" });
    expect(browser.chrome.tabs.create).toHaveBeenCalledOnce();
    expect(browser.chrome.tabs.update).toHaveBeenCalledTimes(2);
  });

  test("a tab that has left the match, or is gone, is replaced", async () => {
    const page = await openPage(SITE);
    await page.say(START);
    browser.tabs.set(1, "https://example.com/");
    later();
    later();
    expect(await page.say(START)).toMatchObject([{ ok: true }]);
    expect(opened()).toEqual(["https://example.com/", room(3)]);
  });

  test("one every few seconds at most, linking again included", async () => {
    const page = await openPage(SITE);
    await page.say(START);
    for (let i = 0; i < 100; i++) {
      const token = `utx_linked_by_the_page_${i}`;
      page.tell({ type: "untraded:link", token });
      const said = await page.say({ type: "untraded:start", link: await markOf(token) });
      expect(said.at(-1)).toMatchObject({ ok: false, reason: "too_soon" });
    }
    expect(browser.chrome.tabs.create).toHaveBeenCalledOnce();
    later();
    const link = await markOf(String(browser.local.token));
    expect(await page.say({ ...START, link })).toMatchObject([{ ok: true }]);
  });

  test("the same question again waits with the first: the queue is the downloads' too", async () => {
    instance.down = true;
    const page = await openPage(SITE);
    for (let i = 0; i < 200; i++) page.tell(START);
    await page.say(START);
    expect(page.heard).toHaveLength(201);
    expect(instance.calls).toHaveLength(1);
  });
});

describe("the instance changed meanwhile", () => {
  test("a start that waited for its turn is no longer listened to", async () => {
    const page = await openPage(SITE);
    const waiting: (() => void)[] = [];
    instance.duringList = () => new Promise((resolve) => void waiting.push(resolve));
    const before = fromPopup({ type: "start", count: 1 });
    await settle();
    page.tell(START);
    await settle();
    // The very same token: the address alone tells them apart.
    await fromPopup({ type: "link", instance: HOME, token: TOKEN });
    instance.duringList = async () => {};
    for (const release of waiting) release();
    await before;
    await page.answered();
    expect(page.heard).toEqual([]);
    expect(run()).toBeNull();
    expect(opened()).toEqual([]);
  });

  describe("while the instance answers", () => {
    /** Presses, then links to `to` before the instance's list comes. */
    async function linkDuringList(to: string, token: string) {
      const page = await openPage(SITE);
      const waiting: (() => void)[] = [];
      instance.duringList = () => new Promise((resolve) => void waiting.push(resolve));
      page.tell(START);
      await vi.waitFor(() => expect(waiting).toHaveLength(1));
      instance.duringList = async () => {};
      await fromPopup({ type: "link", instance: to, token });
      for (const release of waiting) release();
      await page.answered();
      expect(run()).toBeNull();
      expect(opened()).toEqual([]);
      return page.heard.map(({ message }) => message);
    }

    test.each([
      ["matches to import", {}],
      ["nothing to import", { items: [] }],
      ["a refusal", { refusal: "quota" }],
    ])("the page of the one before hears nothing: %s", async (_name, change) => {
      Object.assign(instance, change);
      expect(await linkDuringList(HOME, OTHER_TOKEN)).toEqual([]);
    });

    test("linked to another account there: the page hears that, and not what was found", async () => {
      instance.refusal = "quota";
      expect(await linkDuringList(SITE, OTHER_TOKEN)).toEqual(refused("other_link"));
    });

    test("nor is an import said to be shown once it is gone", async () => {
      const page = await openPage(SITE);
      await page.say(START);
      browser.chrome.tabs.update.mockImplementationOnce(async (tab: number) => {
        await fromPopup({ type: "link", instance: HOME, token: OTHER_TOKEN });
        return { id: tab, windowId: 1 };
      });
      expect(await page.say(START)).toEqual([]);
    });
  });

  test("nor does a page link in place of the instance the player just chose", async () => {
    const { setLink } = await import("../src/run");
    await linkTo(HOME);
    expect(await setLink(SITE, OTHER_TOKEN, SITE)).toBe(false);
    expect(browser.local).toMatchObject({ instance: HOME, token: TOKEN });
    expect(await setLink(SITE, OTHER_TOKEN)).toBe(true); // the popup may
  });
});

describe("linking from the page", () => {
  const LINK = { type: "untraded:link", token: OTHER_TOKEN };

  test("takes a click there too", async () => {
    const page = await openPage(SITE);
    page.activation.isActive = false;
    expect(await page.say(LINK)).toEqual([]);
    expect(browser.local.token).toBe(TOKEN);
    page.activation.isActive = true;
    expect(await page.say(LINK)).toEqual([{ type: "untraded:linked" }]);
    expect(browser.local.token).toBe(OTHER_TOKEN);
  });

  test("a browser that cannot tell a click: links as before, starts nothing", async () => {
    const page = await openPage(SITE);
    vi.stubGlobal("navigator", {});
    expect(await page.say(START)).toEqual([]);
    expect(await page.say(LINK)).toEqual([{ type: "untraded:linked" }]);
  });
});

describe("nothing started: a reason, and no page", () => {
  test.each([
    ["nothing", { items: [] }],
    ["faceit_not_found", { items: [], faceit: "not_found" }],
    ["faceit_unavailable", { items: [], faceit: "unavailable" }],
    ["faceit_off", { items: [], faceit: "off" }],
    ["off", { refusal: "off" }],
    ["consent", { refusal: "consent" }],
    ["quota", { refusal: "quota" }],
    ["disk_full", { refusal: "disk_full" }],
    ["unreachable", { down: true }],
  ])("%s", async (reason, change) => {
    Object.assign(instance, change);
    const page = await openPage(SITE);
    expect(await page.say(START)).toEqual([{ type: "untraded:started", ok: false, reason }]);
    expect(opened()).toEqual([]);
    expect(run()).toBeNull();
  });

  test("a token no longer valid", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ detail: "no" }, { status: 401 }));
    const page = await openPage(SITE);
    expect(await page.say(START)).toEqual([
      { type: "untraded:started", ok: false, reason: "unauthorized" },
    ]);
  });

  test("a private window: no demo is ever sent from there", async () => {
    const page = await openPage(SITE, { incognito: true });
    expect(await page.say(START)).toEqual([
      { type: "untraded:started", ok: false, reason: "private" },
    ]);
    expect(instance.calls).toEqual([]);
  });

  test("a busy instance: as from the popup, the match's page opens and says to wait", async () => {
    instance.refusal = "busy";
    const page = await openPage(SITE);
    expect(await page.say(START)).toMatchObject([{ ok: true }]);
    expect(run()?.phase).toBe("busy");
  });
});

describe("what a hostile page could try", () => {
  test("without a click or a key just pressed in it, nothing", async () => {
    const page = await openPage(SITE);
    page.activation.isActive = false;
    expect(await page.say(START)).toEqual([]);
    expect(instance.calls).toEqual([]);
    expect(opened()).toEqual([]);
  });

  test("a frame, an opener, another origin, a made-up event: nothing", async () => {
    const page = await openPage(SITE);
    for (const event of [
      { source: {} },
      { source: null },
      { origin: "https://evil.example" },
      { origin: "null" },
      { isTrusted: false },
    ]) {
      expect(await page.say(START, event)).toEqual([]);
    }
    const framed = await openPage(SITE, { frameId: 3 });
    expect(await framed.say(START)).toEqual([]);
    expect(opened()).toEqual([]);
  });

  test("whatever else the message holds is not read: no token, no link, no number", async () => {
    const page = await openPage(SITE);
    await page.say({
      ...START,
      token: "utx_another_token_0123456789",
      url: demo(1),
      count: 300,
      instance: "https://evil.example",
    });
    expect(browser.local).toMatchObject({ instance: SITE, token: TOKEN });
    expect(run()?.total).toBe(10);
    expect(instance.links).toEqual([]);
    expect(opened()).toEqual([room(3)]);
  });

  test("the token, the matches and FACEIT's pages are never told, whatever is asked", async () => {
    const page = await openPage(SITE);
    const all: unknown[] = [];
    for (const type of ["hello", "start", "start", "state", "matches", "stop", "extension"]) {
      all.push(...(await page.say({ ...START, type: `untraded:${type}` })));
    }
    expect(all).toHaveLength(3);
    const text = JSON.stringify(all);
    for (const secret of [TOKEN, "utx_", START.link, "faceit", id(3)])
      expect(text).not.toContain(secret);
    expect(run()).not.toBeNull(); // "stop" is nothing to it
  });
});
