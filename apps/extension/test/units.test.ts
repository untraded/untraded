// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only

import { readdirSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, test, vi } from "vitest";
import { instanceOrigin, instancePattern, isPlainHttp, isToken } from "../src/api";
import { cellsOf } from "../src/cells";
import {
  cameFrom,
  demoFile,
  demoMatch,
  fileMap,
  isKnownHost,
  roomMatch,
  roomUrl,
  STORAGE,
} from "../src/faceit";
import { badge, leftText, readyView } from "../src/view";
import { demo, fakeBrowser, id, room, TOKEN } from "./fake";

describe("a FACEIT demo", () => {
  test.each([
    demo(1),
    `https://demos-eu.faceit-cdn.net/cs2/${id(1)}-1-1.dem.gz`,
    `https://demos-eu.faceit-cdn.net/${id(1)}-2-1.dem.zst`,
  ])("%s", (url) => {
    expect(demoMatch(url)).toBe(id(1));
  });

  test.each([
    demo(1).replace("https:", "http:"),
    demo(1).replace(".com/", ".com:8443/"),
    demo(1).replace("https://", "https://user@"),
    demo(1).replace(".dem.zst", ".dem.exe"),
    demo(1).replace("backblazeb2.com", "backblazeb2.com.evil.example"),
    demo(1).replace("faceit", "other"),
    `https://faceit-cdn.net.evil.example/${id(1)}-1-1.dem.zst`,
    `https://evilfaceit-cdn.net/${id(1)}-1-1.dem.zst`,
    `https://evil.example/?${demo(1)}`,
    "https://demos-eu.faceit-cdn.net/cs2/demo.dem.zst",
    "blob:https://www.faceit.com/1",
    "",
  ])("not %s", (url) => {
    expect(demoMatch(url)).toBeNull();
  });
});

test("the demo hosts we know are whole names", () => {
  const us = "demos-us-east-faceit-cdn.s3.us-east-005.backblazeb2.com";
  expect(isKnownHost(demo(1))).toBe(true);
  expect(isKnownHost(`https://${us}/${id(1)}-1-1.dem.zst`)).toBe(true);
  expect(isKnownHost(`https://demos-eu.faceit-cdn.net/${id(1)}-1-1.dem.zst`)).toBe(true);
  for (const host of [
    `x.${us}`,
    `x${us}`,
    us.replace("us-east-005", "us-west-004"),
    "faceit-cdn.net",
  ]) {
    expect(isKnownHost(`https://${host}/${id(1)}-1-1.dem.zst`)).toBe(false);
  }
});

test("the server has the same list", () => {
  const server = readFileSync(
    new URL("../../api/src/untraded_api/faceit_fetch.py", import.meta.url),
    "utf8",
  );
  const block = /STORAGE_HOSTS = frozenset\(([^)]*)\)/.exec(server)?.[1] ?? "";
  const hosts = [...block.matchAll(/"([^"]+)"/g)].map(([, host]) => host);
  expect(hosts.length).toBeGreaterThan(0);
  expect(new Set(hosts)).toEqual(STORAGE);
});

test("where a download comes from", () => {
  for (const from of ["https://www.faceit.com/", "https://faceit.com/en"]) {
    expect(cameFrom(from)).toBe("faceit");
  }
  for (const from of [
    "https://faceit.com.evil.example/",
    "https://evilfaceit.com/",
    "http://www.faceit.com/",
    "x",
  ]) {
    expect(cameFrom(from)).toBe("other");
  }
  expect([cameFrom(""), cameFrom(undefined)]).toEqual([null, null]);
});

test("which map a demo is, as the server counts them", () => {
  expect(fileMap(demoFile(demo(1)))).toBe(1);
  expect(fileMap(`${id(1)}-2-1.dem.zst`)).toBe(2);
  expect(fileMap(`${id(1)}-12-1.dem.gz`)).toBe(12);
  expect(fileMap(`${id(1)}-final.dem.zst`)).toBe(1);
});

test("an instance can only open the match's FACEIT page", () => {
  expect(roomUrl(id(1), room(1))).toBe(room(1));
  const ours = `https://www.faceit.com/en/cs2/room/${id(1)}`;
  for (const given of [
    room(2),
    "javascript:alert(1)",
    `https://evil.example/fr/cs2/room/${id(1)}`,
    `https://www.faceit.com@evil.example/fr/cs2/room/${id(1)}`,
    null,
  ]) {
    expect(roomUrl(id(1), given)).toBe(ours);
  }
});

test("the match a page is about comes from its address alone", () => {
  expect(roomMatch(room(1))).toBe(id(1));
  expect(roomMatch(`${room(1)}/scoreboard?from=x`)).toBe(id(1));
  for (const url of [
    "https://www.faceit.com/fr/home",
    `https://www.faceit.com/fr/home?next=/fr/cs2/room/${id(1)}`,
    `${room(1)}0`,
    `https://evil.example/fr/cs2/room/${id(1)}`,
    "",
  ]) {
    expect(roomMatch(url)).toBeNull();
  }
});

describe("the manifests, as built", () => {
  const MANIFEST = "../manifest.mjs"; // plain JavaScript, without types
  /** What version 0.3.0 asks for, in full: published, and accepted by the players who have it. */
  const asked = {
    permissions: ["alarms", "downloads", "scripting", "storage"],
    optional_permissions: undefined,
    host_permissions: ["https://app.untraded.gg/*"],
    optional_host_permissions: ["https://*/*", "http://*/*"],
    content_scripts: [
      { matches: ["https://www.faceit.com/*"], js: ["box.js"], run_at: "document_idle" },
      { matches: ["https://app.untraded.gg/*"], js: ["link.js"], run_at: "document_start" },
    ],
    externally_connectable: undefined,
    web_accessible_resources: undefined,
  };

  test.each(["firefox", "chrome"])(
    "%s: no permission more, a new one turns the extension off until the player accepts it",
    async (target) => {
      const { manifest } = (await import(MANIFEST)) as {
        manifest: (target: string, version: string) => Record<string, unknown>;
      };
      const built = manifest(target, "0.4.0");
      for (const [key, value] of Object.entries(asked)) expect(built[key], key).toEqual(value);
      const gecko = (built.browser_specific_settings as { gecko?: object } | undefined)?.gecko;
      expect(gecko).toEqual(
        target === "firefox"
          ? {
              id: "faceit@untraded.gg",
              strict_min_version: "140.0",
              data_collection_permissions: { required: ["authenticationInfo", "websiteContent"] },
            }
          : undefined,
      );
    },
  );
});

test("an instance's address", () => {
  expect(instanceOrigin(" app.untraded.gg/settings ")).toBe("https://app.untraded.gg");
  expect(instanceOrigin("http://localhost:3000/")).toBe("http://localhost:3000");
  for (const typed of ["", "file:///etc", "javascript:alert(1)", "https://a@b.example", "a b"]) {
    expect(instanceOrigin(typed)).toBeNull();
  }
  // An instance is a whole origin: a path typed after it is dropped, its API is at /api.
  expect(instanceOrigin("https://home.example/untraded/")).toBe("https://home.example");
  expect(instancePattern("http://localhost:3000")).toBe("http://localhost/*");
  expect(isPlainHttp("http://192.168.1.10:3000")).toBe(true);
  expect(isPlainHttp("http://localhost:3000")).toBe(false);
});

test("a token", () => {
  expect(isToken("utx_0123456789abcdef-_AZ")).toBe(true);
  for (const text of ["utx_short", "abc_0123456789abcdefgh", "utx_0123456789abcdef\r\nX: y", 1]) {
    expect(isToken(text)).toBe(false);
  }
});

describe("the texts", () => {
  type Texts = Record<string, { message: string }>;
  const read = (language: string) =>
    JSON.parse(
      readFileSync(
        new URL(`../public/_locales/${language}/messages.json`, import.meta.url),
        "utf8",
      ),
    ) as Texts;
  const en = read("en");
  const fr = read("fr");

  test("are the same in both languages, with the same values", () => {
    expect(Object.keys(fr)).toEqual(Object.keys(en));
    for (const [key, { message }] of Object.entries(en)) {
      const values = (text = "") => text.match(/\$\d/g)?.sort() ?? [];
      expect(values(fr[key]?.message), key).toEqual(values(message));
    }
    // The stores' limits.
    for (const texts of [en, fr]) {
      expect(texts.name?.message.length).toBeLessThanOrEqual(45);
      expect(texts.description?.message.length).toBeLessThanOrEqual(132);
    }
  });

  test("are all there", () => {
    const folder = new URL("../src/", import.meta.url);
    for (const file of readdirSync(folder)) {
      const source = readFileSync(new URL(file, folder), "utf8");
      for (const [, key] of source.matchAll(/(?:\bt\(\s*|data-t=)"(\w+)"/g)) {
        expect(en, `${file}: ${key}`).toHaveProperty(key ?? "");
      }
      for (const [, key] of source.matchAll(/plural\("(\w+)"/g)) {
        expect(en).toHaveProperty(`${key}_one`);
        expect(en).toHaveProperty(`${key}_other`);
      }
    }
  });
});

test("the source never acts on FACEIT's page, and never calls FACEIT", () => {
  const folder = new URL("../src/", import.meta.url);
  const sources = readdirSync(folder).map((file) => readFileSync(new URL(file, folder), "utf8"));
  const all = sources.join("\n");
  // The box looks for nothing in the page, and only the instance is ever fetched.
  const box = readFileSync(new URL("box.ts", folder), "utf8");
  expect(box).not.toMatch(/querySelector|getElement|\.click\(|dispatchEvent|cookie|localStorage/);
  expect(all.match(/\bfetch\(/g)).toHaveLength(1);
  expect(all.match(/executeScript\(.*/g)).toEqual([expect.stringContaining('files: ["link.js"]')]);
  expect(all).not.toMatch(/chrome\.cookies|webRequest|XMLHttpRequest/);
});

describe("what is ready", () => {
  afterEach(() => vi.unstubAllGlobals());
  const list = (count: number, more: object = {}) => {
    vi.stubGlobal("chrome", fakeBrowser().chrome);
    const item = { id: id(1), url: room(1), map: null, finished: null };
    const matches = { faceit: "ok", refusal: null, items: Array(count).fill(item), ...more };
    return readyView(matches as never);
  };

  test("the ten most recent or all, and a single choice up to ten", () => {
    expect(list(11)).toMatchObject({ count: 11, actions: ["recent", "all"] });
    expect(list(11).text).toContain("10 most recent come first");
    expect(list(10)).toMatchObject({ count: 10, actions: ["all"] });
    expect(list(10).text).not.toContain("most recent");
    expect(list(1)).toMatchObject({ title: "FACEIT match to import", actions: ["all"] });
    expect(list(11, { refusal: "busy" })).toMatchObject({ actions: ["recent", "all"] });
  });

  test("what is left after an import, and why it has to wait", () => {
    const left = (text: string, more: object) => {
      list(0);
      const items = Array(23).fill({ id: id(1), url: room(1), map: null, finished: null });
      const matches = { faceit: "ok", refusal: null, items, ...more };
      return leftText(
        { title: "", count: 5, label: "", text, note: "", page: "open" } as const,
        matches as never,
      );
    };
    expect(left("", {})).toBe("23 matches left to import.");
    // The limit came with the last demo of a batch: the import itself ended well.
    const limit = "You reached today's limit. Come back tomorrow.";
    expect(left("", { refusal: "quota" })).toBe(`23 matches left to import. ${limit}`);
    expect(left(limit, { refusal: "quota" })).toBe("23 matches left to import.");
    expect(left("", { refusal: "busy" })).toBe("23 matches left to import.");
    expect(left("", { items: [] })).toBe("");
  });

  test("or why nothing is, and what to do", () => {
    expect(list(0)).toMatchObject({ count: null, actions: ["open"] });
    expect(list(64, { refusal: "quota" })).toMatchObject({
      count: 64, // how many are left for tomorrow
      text: expect.stringContaining("today's limit"),
      actions: [],
    });
    expect(list(6, { refusal: "consent" })).toMatchObject({ actions: ["consent"] });
    expect(list(0, { faceit: "unavailable" })).toMatchObject({ actions: ["retry"] });
    expect(list(0, { faceit: "not_found" })).toMatchObject({ actions: [] });
    expect(readyView("unreachable")).toMatchObject({ actions: ["retry"] });
    expect(readyView("unauthorized")).toMatchObject({ actions: ["settings"] });
    for (const refusal of ["off", "new_code"]) expect(list(0, { refusal }).title).not.toBe("");
  });
});

test("the cells: one per match, or a bar when they are many", () => {
  expect(cellsOf(1, 3).map(({ look }) => look)).toEqual(["done", "now", ""]);
  expect(cellsOf(5, 5)).toHaveLength(5);
  expect(cellsOf(10, 64).map(({ size }) => size)).toEqual([10, 1, 53]);
  expect(cellsOf(0, 64).map(({ size }) => size)).toEqual([1, 63]);
  expect(cellsOf(63, 64).map(({ size }) => size)).toEqual([63, 1]);
});

test("the badge fits", () => {
  const at = (todo: number, total: number) =>
    badge({ run: { todo: Array(todo), total }, waiting: listed(7) } as never);
  expect([at(5, 5), at(4, 5), at(20, 20), at(11, 20)]).toEqual(["1/5", "2/5", "1/20", "10"]);
  expect(at(0, 5)).toBe(""); // about to end: the import has the badge to itself
});

const link = { instance: "https://app.untraded.gg", token: TOKEN };
function listed(count: number, refusal: string | null = null) {
  return { ids: Array.from({ length: count }, (_, i) => id(i)), refusal, at: 0, changed: 0 };
}

test("the badge without an import: the matches that wait, if they can be imported", () => {
  const at = (state: object) => badge({ run: null, link, waiting: null, ...state } as never);
  expect(at({ waiting: listed(7) })).toBe("7");
  expect(at({ waiting: listed(300) })).toBe("300");
  expect(at({ waiting: listed(0) })).toBe("");
  expect(at({})).toBe("");
  expect(at({ link: null, waiting: listed(7) })).toBe("");
  for (const refusal of ["busy", "unreachable"])
    expect(at({ waiting: listed(7, refusal) })).toBe("7");
  for (const refusal of ["quota", "off", "consent", "unauthorized"]) {
    expect(at({ waiting: listed(7, refusal) })).toBe("");
  }
});

describe("the colours", () => {
  type Colours = Record<string, string>;
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const ui = read("../src/ui.css");
  const block = (text: string): Colours =>
    Object.fromEntries(
      [...text.matchAll(/--([\w-]+):\s*(#[0-9a-f]{6});/g)].map(([, name, value]) => [name, value]),
    );
  const [light = {}, system = {}, dark = {}] = ui
    .split(/\n(?=\.ui|@media)/)
    .slice(1, 4)
    .map((text) => block(text));

  test("are the same, chosen dark or by the system", () => {
    expect(Object.keys(light).length).toBeGreaterThan(10);
    expect(Object.keys(dark)).toEqual(Object.keys(light));
    expect(system).toEqual(dark);
  });

  const luminance = (colour: string) => {
    const [r = 0, g = 0, b = 0] = [1, 3, 5]
      .map((at) => Number.parseInt(colour.slice(at, at + 2), 16) / 255)
      .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };

  test.each([
    ["foreground", "card", 4.5],
    ["foreground", "background", 4.5],
    ["foreground", "panel-head", 4.5],
    ["muted-foreground", "card", 4.5],
    ["muted-foreground", "background", 4.5],
    ["loss", "card", 4.5],
    ["loss", "background", 4.5],
    ["primary-foreground", "primary", 4.5],
    ["primary-foreground", "primary-hover", 4.5],
    ["chrome-muted", "chrome", 4.5],
    ["ring", "card", 3],
    ["ring", "background", 3],
    ["highlight", "card", 3],
  ])("%s on %s: at least %s", (text, ground, least) => {
    for (const colours of [light, dark]) {
      const [a = 0, b = 0] = [text, ground].map((name) => luminance(colours[name] ?? "")).sort();
      expect((b + 0.05) / (a + 0.05)).toBeGreaterThanOrEqual(least);
    }
  });
});
