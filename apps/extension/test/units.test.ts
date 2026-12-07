// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only

import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { instanceOrigin, instancePattern, isPlainHttp, isToken } from "../src/api";
import { demoMatch, roomUrl } from "../src/faceit";
import { demo, id, room } from "./fake";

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

test("an instance's address", () => {
  expect(instanceOrigin(" app.untraded.gg/settings ")).toBe("https://app.untraded.gg");
  expect(instanceOrigin("http://localhost:3000/")).toBe("http://localhost:3000");
  for (const typed of ["", "file:///etc", "javascript:alert(1)", "https://a@b.example", "a b"]) {
    expect(instanceOrigin(typed)).toBeNull();
  }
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
