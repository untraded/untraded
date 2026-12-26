// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ExtensionState } from "../src/lib/api";
import type { Browser } from "../src/lib/browser";
import {
  EXTENSION_SITE,
  extensionMessage,
  faceitWay,
  importable,
  isExtensionSite,
  isMissing,
  linkError,
  linksByHand,
  readToken,
  reloadsOnReturn,
  safeInstall,
  safeLink,
  setUp,
} from "../src/lib/extension";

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

const FIREFOX_SHOP = "https://addons.mozilla.org/";
const CHROME_SHOP = "https://chromewebstore.google.com/";
const both = { firefox: FIREFOX_SHOP, chrome: CHROME_SHOP };
const firefoxOnly = { firefox: FIREFOX_SHOP, chrome: null };
const neither = { firefox: null, chrome: null };

describe("setUp", () => {
  const firefox: Browser = { family: "firefox", name: "Firefox", mobile: false };
  const chrome: Browser = { family: "chromium", name: "Chrome", mobile: false };
  const safari: Browser = { family: "other", name: null, mobile: false };

  it("offers this browser's shop, the other one beside it", () => {
    expect(setUp(firefox, both)).toEqual({ kind: "install", shop: "firefox", other: "chrome" });
    expect(setUp(chrome, both)).toEqual({ kind: "install", shop: "chrome", other: "firefox" });
    expect(setUp(firefox, firefoxOnly)).toEqual({ kind: "install", shop: "firefox", other: null });
  });

  it("never offers an install this browser cannot do", () => {
    const elsewhere = { kind: "elsewhere", shops: ["firefox"] };
    expect(setUp(chrome, firefoxOnly)).toEqual(elsewhere);
    expect(setUp({ ...chrome, name: "Edge" }, firefoxOnly)).toEqual(elsewhere);
    expect(setUp(firefox, { firefox: null, chrome: CHROME_SHOP })).toEqual({
      kind: "elsewhere",
      shops: ["chrome"],
    });
    expect(setUp(safari, both)).toEqual({ kind: "elsewhere", shops: ["firefox", "chrome"] });
    expect(setUp(chrome, neither)).toEqual({ kind: "elsewhere", shops: [] });
  });

  it("sends a phone or a tablet to a computer, whatever its browser", () => {
    for (const browser of [firefox, chrome, safari]) {
      expect(setUp({ ...browser, mobile: true }, both)).toEqual({ kind: "computer" });
    }
  });
});

describe("safeInstall", () => {
  it("drops what is not an https address", () => {
    expect(safeInstall({ firefox: "javascript:alert(1)", chrome: CHROME_SHOP })).toEqual({
      firefox: null,
      chrome: CHROME_SHOP,
    });
  });
});

describe("isMissing", () => {
  const install = { kind: "install", shop: "firefox", other: null } as const;

  it("waits for the extension's answer where it can be installed", () => {
    expect(isMissing("checking", install)).toBe(false);
    expect(isMissing("checking", null)).toBe(false);
    expect(isMissing("absent", install)).toBe(true);
    expect(isMissing({ version: null }, install)).toBe(false);
  });

  it("does not wait in a browser that has no link while another has one", () => {
    expect(isMissing("checking", { kind: "elsewhere", shops: ["firefox"] })).toBe(true);
    // It answered all the same.
    expect(isMissing({ version: "0.3.0" }, { kind: "elsewhere", shops: ["firefox"] })).toBe(false);
    // Nobody has a link: the extension came from elsewhere, if at all.
    expect(isMissing("checking", { kind: "elsewhere", shops: [] })).toBe(false);
  });
});

describe("the site the extension knows", () => {
  it("is the extension's own default", () => {
    const source = readFileSync(new URL("../../extension/src/api.ts", import.meta.url), "utf8");
    expect(source).toContain(`DEFAULT_INSTANCE = "${EXTENSION_SITE}"`);
  });

  it("is told from any other instance", () => {
    expect(isExtensionSite(EXTENSION_SITE)).toBe(true);
    for (const site of ["http://localhost:3000", "https://untraded.example.com"]) {
      expect(isExtensionSite(site)).toBe(false);
    }
  });

  it("elsewhere, an extension installed here is linked by hand", () => {
    const install = { kind: "install", shop: "firefox", other: null } as const;
    expect(linksByHand(install, false)).toBe(true);
    expect(linksByHand(install, true)).toBe(false);
    // No link at all: it may have been found without the site.
    expect(linksByHand({ kind: "elsewhere", shops: [] }, false)).toBe(true);
    // Only for another browser, or on a phone: not here.
    expect(linksByHand({ kind: "elsewhere", shops: ["firefox"] }, false)).toBe(false);
    expect(linksByHand({ kind: "computer" }, false)).toBe(false);
    expect(linksByHand(null, false)).toBe(false);
  });
});

describe("reloadsOnReturn", () => {
  const back = { leftAt: 1_000, now: 20_000, answered: false, busy: false, alone: true };

  it("reloads for a player back from the shop, when the extension keeps quiet", () => {
    expect(reloadsOnReturn(back)).toBe(true);
  });

  it("never without an install button clicked, as after the reload itself", () => {
    expect(reloadsOnReturn({ ...back, leftAt: null })).toBe(false);
  });

  it("never once the extension answered, nor over a code or a call", () => {
    expect(reloadsOnReturn({ ...back, answered: true })).toBe(false);
    expect(reloadsOnReturn({ ...back, busy: true })).toBe(false);
  });

  it("never beside another form, whose text it would drop", () => {
    expect(reloadsOnReturn({ ...back, alone: false })).toBe(false);
  });

  it("waits for a player who only had a look at the shop", () => {
    expect(reloadsOnReturn({ ...back, now: 3_000 })).toBe(false);
  });
});

describe("faceitWay", () => {
  const extension: ExtensionState = {
    enabled: true,
    linked_at: null,
    last_used_at: null,
    install: both,
  };
  const linked_at = "2026-12-20T10:00:00Z";

  it("starts the import only with an extension that was used", () => {
    expect(faceitWay({ ...extension, linked_at, last_used_at: linked_at }, false)).toBe("import");
    // A code alone installs nothing.
    expect(faceitWay({ ...extension, linked_at }, false)).toBe("unused");
  });

  it("speaks of installing alone only where every browser has a link", () => {
    expect(faceitWay(extension, false)).toBe("install");
    expect(faceitWay({ ...extension, install: firefoxOnly }, false)).toBe("either");
    expect(faceitWay({ ...extension, install: firefoxOnly }, true)).toBe("only");
  });

  it("falls back on the file, or says there is no way", () => {
    expect(faceitWay({ ...extension, install: neither }, false)).toBe("file");
    expect(faceitWay({ ...extension, install: neither }, true)).toBe("ask");
    for (const off of [null, { ...extension, enabled: false, linked_at }]) {
      expect(faceitWay(off, false)).toBe("file");
      expect(faceitWay(off, true)).toBe("none");
    }
  });
});
