// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// A browser and an Untraded instance, as far as the extension sees them.

import { readFileSync } from "node:fs";
import { vi } from "vitest";

type Listener = (...args: never[]) => unknown;

function event() {
  const listeners: Listener[] = [];
  return {
    addListener: (listener: Listener) => void listeners.push(listener),
    emit: (...args: unknown[]) => listeners.map((listener) => listener(...(args as never[]))),
  };
}

type Json = Record<string, unknown>;
const messages = JSON.parse(
  readFileSync(new URL("../public/_locales/en/messages.json", import.meta.url), "utf8"),
) as Record<string, { message: string }>;

export const id = (n: number): string => `1-00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const demo = (n: number): string =>
  `https://demos-europe-central-faceit-cdn.s3.eu-central-003.backblazeb2.com/cs2/${id(n)}-1-1.dem.zst?X-Amz-Signature=secret`;
/** The demo of one map of a best-of-three. */
export const mapDemo = (n: number, map: number): string =>
  demo(n).replace("-1-1.dem", `-${map}-1.dem`);
export const room = (n: number): string => `https://www.faceit.com/fr/cs2/room/${id(n)}`;
export const TOKEN = "utx_0123456789abcdefghij";

export function fakeBrowser() {
  const onChanged = event();
  const area = (name: string) => {
    const data: Json = {};
    return {
      data,
      get: async (defaults: Json) => structuredClone({ ...defaults, ...data }),
      set: async (change: Json) => {
        Object.assign(data, structuredClone(change));
        onChanged.emit(change, name);
      },
    };
  };
  const local = area("local");
  const session = area("session");
  const tabs = new Map<number, string>();
  const downloads = new Map<number, { id: number; url: string; state: string }>();
  const denied = new Set<string>();
  const erased: number[] = [];
  /** Tabs whose page is still on its way: our script is not in them yet. `slow`: so is any new one. */
  const loading = new Set<number>();
  const network = { slow: false };
  const alarms = new Set<string>();
  let lastTab = 0;
  const chrome = {
    storage: { local, session, onChanged },
    alarms: {
      onAlarm: event(),
      get: async (name: string) => (alarms.has(name) ? { name } : undefined),
      create: vi.fn(async (name: string, _info: object) => void alarms.add(name)),
      clear: vi.fn(async (name: string) => alarms.delete(name)),
    },
    action: {
      setBadgeText: vi.fn(async () => {}),
      setBadgeBackgroundColor: async () => {},
      setBadgeTextColor: async () => {},
      setTitle: async () => {},
    },
    downloads: {
      onCreated: event(),
      search: async ({ id: wanted }: { id: number }) =>
        [downloads.get(wanted)].filter((item) => item !== undefined),
      cancel: vi.fn(async (wanted: number) => {
        const item = downloads.get(wanted);
        if (item) item.state = "interrupted";
      }),
      erase: vi.fn(async ({ id: wanted }: { id: number }) => {
        downloads.delete(wanted);
        erased.push(wanted);
        return [wanted];
      }),
    },
    tabs: {
      onRemoved: event(),
      query: async ({ url }: { url?: string[] }) =>
        [...tabs]
          .filter(([, at]) => !url || at.startsWith(url[0]?.slice(0, -1) ?? ""))
          .map(([tab]) => ({ id: tab })),
      create: vi.fn(async ({ url }: { url: string }) => {
        lastTab += 1;
        tabs.set(lastTab, url);
        if (network.slow) loading.add(lastTab);
        return { id: lastTab, windowId: 1 };
      }),
      get: async (tab: number) => {
        if (!tabs.has(tab)) throw new Error("no tab");
        return { id: tab, windowId: 1, status: loading.has(tab) ? "loading" : "complete" };
      },
      update: vi.fn(async (tab: number, { url }: { url?: string }) => {
        if (url) tabs.set(tab, url);
        return { id: tab, windowId: 1 };
      }),
      remove: vi.fn(async (tab: number) => {
        tabs.delete(tab);
      }),
      // Our script is on FACEIT only.
      sendMessage: async (tab: number, message: { type: string }) => {
        const url = new URL(tabs.get(tab) ?? "about:blank");
        if (url.hostname !== "www.faceit.com" || loading.has(tab)) throw new Error("no receiver");
        return message.type === "ping" ? url.pathname : undefined;
      },
    },
    windows: { update: async () => {} },
    permissions: {
      onAdded: event(),
      onRemoved: event(),
      contains: async ({ origins }: { origins: string[] }) =>
        origins.every((origin) => !denied.has(origin)),
      remove: vi.fn(async () => true),
    },
    scripting: {
      executeScript: vi.fn(async () => []),
      registerContentScripts: vi.fn(async () => {}),
      unregisterContentScripts: vi.fn(async () => {}),
    },
    runtime: {
      id: "extension",
      onMessage: event(),
      onStartup: event(),
      onInstalled: event(),
      getURL: (path: string) => `chrome-extension://extension/${path}`,
    },
    i18n: {
      getUILanguage: () => "en",
      getMessage: (key: string, values: string[] = []) =>
        (messages[key]?.message ?? "").replace(/\$(\d)/g, (_, n) => values[Number(n) - 1] ?? ""),
    },
  };
  return {
    chrome,
    local: local.data,
    session: session.data,
    tabs,
    loading,
    network,
    downloads,
    denied,
    erased,
  };
}

/** An instance with matches 1, the oldest, to `count`, listed newest first as the real one does. Set `refuse` (status, reason) or `down`. */
export function fakeInstance(count: number) {
  const calls: { url: string; init: RequestInit }[] = [];
  const instance = {
    calls,
    links: [] as string[],
    items: Array.from({ length: count }, (_, i) => i + 1),
    refusal: null as string | null,
    refuse: null as [number, string] | null,
    down: false,
    faceit: "ok",
    upload: { state: "fetching", reason: null as string | null },
    /** How many maps the matches have, 1 for those not named: the list then says which are missing,
     * and a match leaves it with its last one. Null: an older instance, which says nothing. */
    maps: null as Record<number, number> | null,
    /** The maps already there. */
    here: {} as Record<number, number[]>,
    /** Run while a link is on its way, and while the list is. */
    during: async () => {},
    duringList: async () => {},
    fetch: async (url: string, init: RequestInit): Promise<Response> => {
      calls.push({ url, init });
      if (instance.down) throw new TypeError("network");
      const { pathname } = new URL(url);
      if (pathname === "/api/faceit/matches") {
        await instance.duringList();
        return Response.json({
          faceit: instance.faceit,
          refusal: instance.refusal,
          items: instance.items.toReversed().flatMap((n) => {
            const item = {
              faceit_id: id(n),
              url: room(n),
              finished_at: "2026-12-07T10:00:00Z",
              map: "de_mirage",
            };
            if (!instance.maps) return [item];
            const here = instance.here[n];
            const all = Array.from({ length: instance.maps[n] ?? 1 }, (_, i) => i + 1);
            const left = here ? all.filter((map) => !here.includes(map)) : null;
            return left?.length === 0 ? [] : [{ ...item, maps_left: left }];
          }),
        });
      }
      if (init.method !== "POST") return Response.json({ ...instance.upload, match_id: null });
      await instance.during();
      if (instance.refuse) {
        const [status, reason] = instance.refuse;
        return Response.json({ detail: { reason } }, { status });
      }
      const { url: link } = JSON.parse(String(init.body)) as { url: string };
      const [, match, map] = (/-(\d{12})-(\d)-1\.dem/.exec(link) ?? []).map(Number);
      if (instance.maps && match && map) {
        const here = instance.here[match] ?? [];
        if (here.includes(map)) {
          return Response.json({ detail: { reason: "already" } }, { status: 409 });
        }
        instance.here[match] = [...here, map];
      }
      instance.links.push(link);
      return Response.json({ upload_id: String(instance.links.length) }, { status: 202 });
    },
  };
  return instance;
}
