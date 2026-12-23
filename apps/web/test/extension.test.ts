// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from "vitest";
import { extensionMessage, importable, linkError, readToken, safeLink } from "../src/lib/extension";

describe("extensionMessage", () => {
  const here = {};
  const page = { origin: "https://app.test", window: here };
  const from = (data: unknown, origin = page.origin, source: unknown = here) =>
    extensionMessage({ data, origin, source } as MessageEvent, page);

  it("reads the extension's two messages", () => {
    expect(from({ type: "untraded:extension", version: "0.1.0" })).toEqual({
      type: "untraded:extension",
      version: "0.1.0",
    });
    expect(from({ type: "untraded:linked" })).toEqual({ type: "untraded:linked" });
  });

  it("drops another origin, another window and anything else", () => {
    const linked = { type: "untraded:linked" };
    expect(from(linked, "https://evil.test")).toBeNull();
    expect(from(linked, page.origin, {})).toBeNull();
    // The page's own messages come back to it.
    expect(from({ type: "untraded:hello" })).toBeNull();
    expect(from({ type: "untraded:link", token: "utx_x" })).toBeNull();
    for (const data of [null, "untraded:linked", 3, undefined]) expect(from(data)).toBeNull();
  });

  it("keeps only a version that looks like one", () => {
    for (const version of ["<b>", "1.2.3.4.5", "", 7, undefined]) {
      expect(from({ type: "untraded:extension", version })).toEqual({
        type: "untraded:extension",
        version: null,
      });
    }
  });
});

describe("linkError", () => {
  it("reads the API's reason, in either form", () => {
    expect(linkError(503, { detail: { reason: "off" } })).toBe("off");
    expect(linkError(409, { detail: { reason: "consent" } })).toBe("consent");
    expect(linkError(403, { detail: "demo" })).toBe("demo");
  });

  it("falls back on the status", () => {
    expect(linkError(404, null)).toBe("off");
    expect(linkError(401, { detail: "not signed in" })).toBe("signed_out");
    expect(linkError(502, { detail: "the API did not answer" })).toBe("network");
    expect(linkError(500, null)).toBe("unknown");
    expect(linkError(409, { detail: null })).toBe("consent");
  });
});

describe("readToken", () => {
  it("takes a token of the extension only", () => {
    expect(readToken({ token: "utx_abc" })).toBe("utx_abc");
    for (const body of [null, {}, { token: 3 }, { token: "abc" }]) {
      expect(readToken(body)).toBeNull();
    }
  });
});

describe("safeLink", () => {
  it("opens https only, on the host asked for", () => {
    const match = "https://www.faceit.com/en/cs2/room/1-a";
    expect(safeLink(match, "faceit.com")).toBe(match);
    expect(safeLink("https://faceit.com.evil.test/", "faceit.com")).toBeNull();
    expect(safeLink("https://notfaceit.com/", "faceit.com")).toBeNull();
    expect(safeLink("javascript:alert(1)")).toBeNull();
    expect(safeLink("http://addons.mozilla.org/")).toBeNull();
    expect(safeLink("nope")).toBeNull();
    expect(safeLink(null)).toBeNull();
  });
});

describe("importable", () => {
  it("counts the matches FACEIT lists", () => {
    expect(importable({ faceit: "ok", items: [{}, {}] })).toBe(2);
    expect(importable({ faceit: "ok", items: [] })).toBe(0);
  });

  it("does not know when FACEIT did not answer, or the body is not the API's", () => {
    expect(importable({ faceit: "unavailable", items: [] })).toBeNull();
    for (const body of [null, undefined, "", [], { faceit: "ok" }, { faceit: "ok", items: 3 }]) {
      expect(importable(body)).toBeNull();
    }
  });
});
