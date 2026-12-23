// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import vm from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  discordLinkHref,
  discordOutcome,
  LATER_DAYS,
  laterFrom,
  NO_OFFER_MEMORY,
  type Notifications,
  offerIsDue,
  offersNotifications,
  parseOfferMemory,
} from "../src/lib/notifications";
import {
  answerWorker,
  decodeKey,
  enablePush,
  forgetDevice,
  madeWith,
  pushSupport,
  removeDevice,
  thisDevice,
} from "../src/lib/push";
import { serviceWorkerSource } from "../src/lib/service-worker";

const KEY =
  "BAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0-P0A";

describe("push support", () => {
  const ready = {
    secure: true,
    capable: true,
    ios: false,
    standalone: false,
    permission: "default",
  } as const;

  it("asks for the app first on an iPhone, where only an installed app is notified", () => {
    expect(pushSupport({ ...ready, capable: false, ios: true })).toBe("ios");
    expect(pushSupport({ ...ready, ios: true, standalone: true })).toBe("ready");
    expect(pushSupport({ ...ready, capable: false, ios: true, standalone: true })).toBe(
      "unsupported",
    );
  });

  it("tells a browser that cannot from one that was told no", () => {
    expect(pushSupport(ready)).toBe("ready");
    expect(pushSupport({ ...ready, permission: "granted" })).toBe("ready");
    expect(pushSupport({ ...ready, permission: "denied" })).toBe("blocked");
    expect(pushSupport({ ...ready, capable: false, permission: null })).toBe("unsupported");
  });

  it("blames the address, not the browser, on a site without HTTPS", () => {
    expect(pushSupport({ ...ready, secure: false, capable: false })).toBe("insecure");
    expect(pushSupport({ ...ready, secure: false, capable: false, ios: true })).toBe("insecure");
  });

  it("decodes the server's key, and knows a subscription made with another", () => {
    const key = decodeKey(KEY);
    expect(key).toHaveLength(65);
    expect([key[0], key[1], key[64]]).toEqual([4, 1, 64]);
    expect(madeWith(key.slice().buffer, key)).toBe(true);
    expect(madeWith(key.slice().fill(9).buffer, key)).toBe(false);
    expect(madeWith(null, key)).toBe(false);
  });
});

/** A browser with push, a relay that records what it is asked, and this device's memory. */
function browser({
  permission = "granted",
  existing = null as null | { key: Uint8Array },
  answers = {} as Record<string, number>,
  stored = null as string | null,
} = {}) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const storage = new Map<string, string>(stored ? [["untraded_push_device", stored]] : []);
  const make = (key: Uint8Array) => ({
    options: { applicationServerKey: key.slice().buffer },
    toJSON: () => ({ endpoint: "https://push.example/1", keys: { p256dh: "p", auth: "a" } }),
    unsubscribe: vi.fn(async () => {
      current = null;
      return true;
    }),
  });
  let current = existing ? make(existing.key) : null;
  const subscribe = vi.fn(async (options: { applicationServerKey: Uint8Array }) => {
    current = make(options.applicationServerKey);
    return current;
  });
  const shown = { close: vi.fn() };
  const registration = {
    pushManager: { getSubscription: async () => current, subscribe },
    getNotifications: async () => [shown],
  };
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
    setTimeout,
  });
  vi.stubGlobal("Notification", { requestPermission: async () => permission });
  vi.stubGlobal("navigator", {
    serviceWorker: {
      register: async () => registration,
      ready: Promise.resolve(registration),
      getRegistration: async () => registration,
    },
  });
  vi.stubGlobal("fetch", async (url: string, init: { method: string; body?: string }) => {
    const path = url.replace("/api/me/notifications", "");
    calls.push({ method: init.method, path, body: init.body ? JSON.parse(init.body) : null });
    if (answers[`${init.method} ${path}`] === 0) throw new TypeError("network");
    const status = answers[`${init.method} ${path}`] ?? (init.method === "POST" ? 201 : 204);
    return new Response(init.method === "POST" ? '{"id":"new"}' : null, { status });
  });
  return { calls, storage, subscribe, shown, current: () => current };
}

describe("turning the app notifications on and off", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("subscribes, gives the device to the API, then turns the switch on in the site's language", async () => {
    const { calls, storage, subscribe } = browser();
    expect(await enablePush(KEY, "fr")).toBe("on");
    expect(subscribe.mock.calls[0]?.[0]).toMatchObject({ userVisibleOnly: true });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /push", "PUT "]);
    expect(calls[1]?.body).toEqual({ push: true, locale: "fr" });
    expect(storage.get("untraded_push_device")).toBe("new");
  });

  it("asks nothing of the API when the player refuses, or closes the question", async () => {
    const refused = browser({ permission: "denied" });
    expect(await enablePush(KEY, "fr")).toBe("denied");
    expect(refused.calls).toEqual([]);
    browser({ permission: "default" });
    expect(await enablePush(KEY, "fr")).toBe("dismissed");
  });

  it("leaves no subscription behind when the API refuses it", async () => {
    const { calls, current, storage } = browser({ answers: { "POST /push": 422 } });
    expect(await enablePush(KEY, "fr")).toBe("refused");
    expect(calls).toHaveLength(1);
    expect(current()).toBeNull();
    expect(storage.size).toBe(0);
  });

  it("tells a site that does not answer from one that refuses", async () => {
    browser({ answers: { "POST /push": 0 } });
    expect(await enablePush(KEY, "fr")).toBe("offline");
    browser({ answers: { "PUT ": 0 } });
    expect(await enablePush(KEY, "fr")).toBe("offline");
    browser({ answers: { "PUT ": 502 } });
    expect(await enablePush(KEY, "fr")).toBe("refused");
  });

  it("keeps a subscription made with the same key, and renews one made with another", async () => {
    const same = browser({ existing: { key: decodeKey(KEY) } });
    await enablePush(KEY, "fr");
    expect(same.subscribe).not.toHaveBeenCalled();
    const old = browser({ existing: { key: new Uint8Array(65) }, stored: "old" });
    expect(await enablePush(KEY, "fr")).toBe("on");
    expect(old.subscribe).toHaveBeenCalledOnce();
    // The device of the dead subscription leaves the account.
    expect(old.calls.map((c) => `${c.method} ${c.path}`)).toContain("DELETE /push/old");
  });

  it("knows this device only while the browser is subscribed, on this account", async () => {
    browser({ existing: { key: decodeKey(KEY) }, stored: "mine" });
    expect(await thisDevice([{ id: "mine" }], KEY)).toBe("mine");
    expect(await thisDevice([{ id: "someone-else" }], KEY)).toBeNull();
    browser({ stored: "mine" });
    expect(await thisDevice([{ id: "mine" }], KEY)).toBeNull();
    // The instance changed its keys: nothing reaches this subscription any more.
    browser({ existing: { key: new Uint8Array(65) }, stored: "mine" });
    expect(await thisDevice([{ id: "mine" }], KEY)).toBeNull();
  });

  it("drops the browser's subscription with this device, not with another", async () => {
    const { current, storage } = browser({ existing: { key: decodeKey(KEY) }, stored: "mine" });
    expect(await removeDevice("other")).toBe("saved");
    expect(current()).not.toBeNull();
    expect(await removeDevice("mine")).toBe("saved");
    expect(current()).toBeNull();
    expect(storage.size).toBe(0);
  });

  it("counts a device already gone as removed, and a failure as one", async () => {
    browser({
      answers: { "DELETE /push/gone": 404, "DELETE /push/down": 502, "DELETE /push/far": 0 },
    });
    expect(await removeDevice("gone")).toBe("saved");
    expect(await removeDevice("down")).toBe("refused");
    expect(await removeDevice("far")).toBe("offline");
  });

  it("silences this browser at sign-out, and names the device for the server to remove", async () => {
    const { calls, current, storage, shown } = browser({
      existing: { key: decodeKey(KEY) },
      stored: "mine",
    });
    expect(forgetDevice()).toBe("mine");
    expect(storage.size).toBe(0);
    await vi.waitFor(() => expect(current()).toBeNull());
    // A report still on display would be read by the next person at the computer.
    expect(shown.close).toHaveBeenCalledOnce();
    expect(calls).toEqual([]);
  });

  it("silences a browser whose device it does not know, or that has no service worker", async () => {
    const unknown = browser({ existing: { key: decodeKey(KEY) } });
    expect(forgetDevice()).toBeNull();
    await vi.waitFor(() => expect(unknown.current()).toBeNull());
    browser({ stored: "mine" });
    vi.stubGlobal("navigator", {});
    expect(forgetDevice()).toBe("mine");
  });
});

function channels(change: {
  push?: Partial<Notifications["push"]>;
  discord?: Partial<Notifications["discord"]>;
}): Notifications {
  return {
    locale: "fr",
    push: { available: true, enabled: false, public_key: KEY, devices: [], ...change.push },
    discord: {
      available: true,
      enabled: false,
      linked: false,
      linked_at: null,
      unreachable: false,
      server_url: null,
      ...change.discord,
    },
  };
}

describe("the offer in the report", () => {
  const none = { available: false, public_key: null };
  const device = { id: "d", label: "", created_at: "2026-12-01T00:00:00Z", last_ok_at: null };

  it("shows while a channel is there and none was ever set up", () => {
    expect(offersNotifications(channels({}))).toBe(true);
    expect(offersNotifications(channels({ push: none }))).toBe(true);
    expect(offersNotifications(channels({ discord: { available: false } }))).toBe(true);
    expect(offersNotifications(channels({ push: none, discord: { available: false } }))).toBe(
      false,
    );
  });

  it("leaves alone a player who has a channel set up, on or off", () => {
    expect(offersNotifications(channels({ push: { enabled: true, devices: [device] } }))).toBe(
      false,
    );
    expect(offersNotifications(channels({ discord: { enabled: true, linked: true } }))).toBe(false);
    expect(offersNotifications(channels({ push: { devices: [device] } }))).toBe(false);
    expect(offersNotifications(channels({ discord: { linked: true } }))).toBe(false);
  });

  it("offers again a player whose browser left the account when they signed out", () => {
    expect(offersNotifications(channels({ push: { enabled: true } }))).toBe(true);
    expect(
      offersNotifications(channels({ push: { enabled: true }, discord: { linked: true } })),
    ).toBe(false);
  });

  it("comes back 30 days after Later, never after No thanks", () => {
    const now = Date.UTC(2026, 11, 23);
    const day = 24 * 60 * 60 * 1000;
    expect(offerIsDue(NO_OFFER_MEMORY, now)).toBe(true);
    expect(offerIsDue(laterFrom(now), now + (LATER_DAYS - 1) * day)).toBe(false);
    expect(offerIsDue(laterFrom(now), now + LATER_DAYS * day)).toBe(true);
    expect(offerIsDue({ until: null, never: true }, now + 1000 * day)).toBe(false);
  });

  it("reads back only what it wrote", () => {
    expect(parseOfferMemory(JSON.stringify(laterFrom(5)))).toEqual(laterFrom(5));
    for (const raw of [null, "{", "null", "[]", '{"until":"x","never":"yes"}']) {
      expect(parseOfferMemory(raw)).toEqual(NO_OFFER_MEMORY);
    }
  });
});

describe("linking Discord", () => {
  it("names the language of the messages", () => {
    expect(discordLinkHref("fr")).toBe("/api/me/notifications/discord/link?locale=fr");
  });

  it("shows a known outcome, and success only while it holds", () => {
    expect(discordOutcome("linked", true)).toBe("linked");
    expect(discordOutcome("linked", false)).toBeNull();
    expect(discordOutcome("denied", false)).toBe("denied");
    expect(discordOutcome("<b>", false)).toBeNull();
    expect(discordOutcome(["linked"], true)).toBeNull();
  });
});

describe("the service worker's notifications", () => {
  const ORIGIN = "https://untraded.example";
  const BLOB = `blob:${ORIGIN}/1`;
  type Tab = { focus: () => Promise<void>; postMessage: (data: unknown, ports: unknown[]) => void };

  /** The worker's code in a sandbox: what it shows for a message, what it opens for a click. */
  function worker(tabs: Tab[] = []) {
    const handlers = new Map<string, (event: unknown) => void>();
    const showNotification = vi.fn(async (_title: string, _options: object) => {});
    const openWindow = vi.fn(async (_url: string) => {});
    const self = {
      location: { origin: ORIGIN },
      registration: { showNotification },
      clients: { matchAll: async () => tabs, openWindow },
      addEventListener: (type: string, handler: (event: unknown) => void) =>
        handlers.set(type, handler),
    };
    vm.runInNewContext(serviceWorkerSource("v"), { self, URL, MessageChannel, setTimeout });
    const fire = async (type: string, event: object) => {
      const waits: Promise<unknown>[] = [];
      handlers.get(type)?.({ ...event, waitUntil: (p: Promise<unknown>) => waits.push(p) });
      await Promise.all(waits);
    };
    return {
      showNotification,
      openWindow,
      push: (text: string | null) =>
        fire("push", { data: text === null ? null : { json: () => JSON.parse(text) } }),
      click: (data: unknown) => fire("notificationclick", { notification: { data, close() {} } }),
    };
  }
  const message = {
    kind: "session",
    title: "Session analysée",
    body: "Session de 3 matchs analysée.",
    url: "/sessions/abc",
    tag: "session-abc",
  };

  it("shows the session's message", async () => {
    const w = worker();
    await w.push(JSON.stringify(message));
    expect(w.showNotification).toHaveBeenCalledWith("Session analysée", {
      body: message.body,
      icon: "/icons/icon-192.png",
      tag: "session-abc",
      data: { url: `${ORIGIN}/sessions/abc` },
    });
  });

  it("ignores what is not a message, and shows a kind that a later server may send", async () => {
    const w = worker();
    for (const text of [null, "{", "null", '"x"', '{"kind":"session"}']) await w.push(text);
    expect(w.showNotification).not.toHaveBeenCalled();
    await w.push('{"kind":"other","title":"x"}');
    expect(w.showNotification).toHaveBeenCalledOnce();
  });

  it("never leads out of the site", async () => {
    const w = worker();
    for (const url of [
      "https://evil.example/",
      "//evil.example/",
      "javascript:alert(1)",
      BLOB,
      3,
    ]) {
      await w.push(JSON.stringify({ ...message, url }));
      expect(w.showNotification.mock.lastCall?.[1]).toMatchObject({
        data: { url: `${ORIGIN}/sessions` },
      });
    }
    await w.click({ url: "https://evil.example/" });
    expect(w.openWindow).toHaveBeenLastCalledWith(`${ORIGIN}/`);
  });

  it("brings the tab that shows the report to the front, else opens it in a new one", async () => {
    /** A tab of the site, on this page now, that runs the site's own answer. */
    const tab = (pathname: string) => ({
      focus: vi.fn(async () => {}),
      postMessage: (data: unknown, ports: unknown[]) =>
        answerWorker({ data, ports } as unknown as MessageEvent, { origin: ORIGIN, pathname }),
    });
    const silent = { focus: vi.fn(async () => {}), postMessage: () => {} };
    const upload = tab("/upload");
    const alone = worker([silent, upload]);
    await alone.click({ url: `${ORIGIN}/sessions/abc` });
    expect(alone.openWindow).toHaveBeenCalledWith(`${ORIGIN}/sessions/abc`);
    expect(upload.focus).not.toHaveBeenCalled();
    expect(silent.focus).not.toHaveBeenCalled();
    const report = tab("/sessions/abc");
    const open = worker([silent, upload, report]);
    await open.click({ url: `${ORIGIN}/sessions/abc` });
    expect(report.focus).toHaveBeenCalledOnce();
    expect(open.openWindow).not.toHaveBeenCalled();
  });
});
