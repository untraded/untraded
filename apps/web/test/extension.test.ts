// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { StartState } from "@/components/extension/use-start-import";
import { StartImport } from "@/components/upload/import-steps";
import messages from "../messages/en.json";
import french from "../messages/fr.json";
import type { ExtensionState, UploadRefusal } from "../src/lib/api";
import type { Browser } from "../src/lib/browser";
import {
  asksAgain,
  EXTENSION_SITE,
  extensionMessage,
  faceitWay,
  importable,
  isExtensionSite,
  isMissing,
  linkError,
  linksByHand,
  listKey,
  readToken,
  reloadsOnReturn,
  START_COUNT,
  safeInstall,
  safeLink,
  setUp,
  someCame,
  startMessage,
  startProblem,
  startWay,
} from "../src/lib/extension";

describe("extensionMessage", () => {
  const here = {};
  const page = { origin: "https://app.test", window: here };
  const from = (data: unknown, origin = page.origin, source: unknown = here) =>
    extensionMessage({ data, origin, source } as MessageEvent, page);

  it("reads the extension's messages", () => {
    expect(from({ type: "untraded:extension", version: "0.1.0" })).toEqual({
      type: "untraded:extension",
      version: "0.1.0",
      starts: false,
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
        starts: false,
      });
    }
  });

  it("offers to start only with a version that says it can", () => {
    // What each version published really answers, its version and nothing else.
    for (const version of ["0.1.0", "0.2.0", "0.2.1", "0.2.2", "0.3.0"]) {
      expect(from({ type: "untraded:extension", version })).toMatchObject({ starts: false });
    }
    const said = (can: unknown) => from({ type: "untraded:extension", version: "0.4.0", can });
    expect(said(["start"])).toMatchObject({ version: "0.4.0", starts: true });
    expect(said(["later", "start"])).toMatchObject({ starts: true });
    // A recent version alone proves nothing.
    for (const can of [undefined, null, "start", { start: true }, [], ["stop"]]) {
      expect(said(can)).toMatchObject({ starts: false });
    }
  });

  it("reads whether the import started, and keeps no more than a code", () => {
    const started = { type: "untraded:started", ok: true, reason: null };
    expect(from(started)).toEqual(started);
    expect(from({ ...started, ok: false, reason: "quota" })).toMatchObject({ reason: "quota" });
    for (const reason of ["<b>no</b>", "x".repeat(41), "", 3, undefined]) {
      expect(from({ type: "untraded:started", ok: "yes", reason, token: "utx_x" })).toEqual({
        type: "untraded:started",
        ok: false,
        reason: null,
      });
    }
    // On a self-hosted site, from that very origin alone.
    const home = { origin: "http://localhost:3000", window: here };
    const at = (origin: string) =>
      extensionMessage({ data: started, origin, source: here } as MessageEvent, home);
    expect(at("http://localhost:3000")).toEqual(started);
    for (const other of ["http://localhost:3001", "https://localhost:3000", EXTENSION_SITE]) {
      expect(at(other)).toBeNull();
    }
    // The page's own question comes back to it.
    expect(from({ type: "untraded:start" })).toBeNull();
  });
});

describe("startProblem", () => {
  it("puts the extension's refusals in the words of the list of matches", () => {
    for (const key of ["off", "consent", "quota", "busy", "disk_full"] as const) {
      expect(startProblem(key)).toEqual({ kind: "refusal", key });
    }
    for (const key of ["off", "not_found", "unavailable"] as const) {
      expect(startProblem(`faceit_${key}`)).toEqual({ kind: "answer", key });
    }
    expect(startProblem("nothing")).toEqual({ kind: "nothing" });
    expect(startProblem("private")).toEqual({ kind: "private" });
  });

  it("leads to linking when the extension has not this account's link, or a dead one", () => {
    for (const reason of ["other_link", "unauthorized"]) {
      expect(startProblem(reason)).toEqual({ kind: "unlinked" });
    }
    expect(startProblem("too_soon")).toEqual({ kind: "soon" });
  });

  it("falls back on the extension's icon for anything else, no answer included", () => {
    for (const reason of [null, "unreachable", "no_access", "unknown", "toString", "new_code"]) {
      expect(startProblem(reason)).toEqual({ kind: "failed" });
    }
  });

  it("knows how many matches one press takes", () => {
    const source = readFileSync(new URL("../../extension/src/state.ts", import.meta.url), "utf8");
    expect(source).toContain(`export const BATCH = ${START_COUNT};`);
  });
});

describe("startMessage", () => {
  it("holds the mark of the account's link, and nothing else", () => {
    const link = "acace68be9a7c9c1";
    expect(startMessage(link)).toEqual({ type: "untraded:start", link });
  });

  it("is none without a readable mark: not linked, or an older API", () => {
    for (const mark of [null, undefined, "", "acace68be9a7c9c", "ACACE68BE9A7C9C1", 3]) {
      expect(startMessage(mark)).toBeNull();
    }
  });

  it("is what the extension reads", () => {
    const source = readFileSync(new URL("../../extension/src/mark.ts", import.meta.url), "utf8");
    expect(source).toContain("const MARK = /^[0-9a-f]{16}$/;");
  });
});

describe("the list of matches, asked for again", () => {
  const item = (n: number, maps_left: number[] | null = null) => ({
    faceit_id: `1-${n}`,
    url: "",
    finished_at: "",
    map: null,
    maps_left,
  });

  it("changed when a match left it, and when a map of a best-of-three did", () => {
    const before = listKey([item(1), item(2)]);
    expect(listKey([item(1), item(2)])).toBe(before);
    expect(listKey([item(2)])).not.toBe(before);
    expect(listKey([item(1), item(2, [2, 3])])).not.toBe(before);
    expect(listKey([item(1, [3])])).not.toBe(listKey([item(1, [2, 3])]));
  });

  it("does not wait 30 s once an import was started here", () => {
    expect(asksAgain(8000, true)).toBe(true);
    expect(asksAgain(8000, false)).toBe(false);
    expect(asksAgain(31_000, false)).toBe(true);
    expect(asksAgain(200, true)).toBe(false); // the same return, told twice
  });
});

describe("the button that starts the import", () => {
  const text = messages.faceit.start;
  const labels = { ...text, account: "To your account, Nico", link: "Link the extension" };
  const show = (
    state: StartState,
    refused: boolean,
    problem: string | null = null,
    resume = false,
  ) =>
    renderToStaticMarkup(
      createElement(StartImport, {
        state,
        refused,
        problem,
        resume,
        labels,
        more: true,
        variant: "default",
        begin: () => {},
      }),
    );

  it("names the account the matches go to", () => {
    expect(show("idle", false)).toContain("To your account, Nico");
    expect(show("idle", true)).toContain("To your account, Nico");
  });

  it("stays over the matches whatever the server refuses for now, instead of their links", () => {
    const items = [{ faceit_id: "1-1", url: "", finished_at: "", map: null }];
    const way = (refusal: UploadRefusal | null, failed = false, canStart = true) =>
      startWay(canStart, { faceit: "ok", refusal, items }, failed);
    for (const refusal of [null, "busy", "quota", "disk_full"] as const) {
      expect(way(refusal), String(refusal)).toEqual({ button: true, links: false });
      expect(way(refusal, true)).toEqual({ button: true, links: true });
      expect(way(refusal, false, false)).toEqual({ button: false, links: true });
    }
    for (const refusal of ["off", "consent"] as const) expect(way(refusal).button).toBe(false);
    expect(startWay(true, { faceit: "ok", refusal: null, items: [] }, false).button).toBe(false);
  });

  it("promises nothing while the server takes no match", () => {
    const html = show("started", true);
    expect(html).toContain(text.button);
    expect(html).toContain(text.shows);
    for (const untrue of [text.next, text.recent, text.started]) expect(html).not.toContain(untrue);
  });

  it("announces the steps only where they are shown", () => {
    const failed = { kind: "failed" } as const;
    expect(show(failed, false, text.failed)).toContain(text.failed);
    const html = show(failed, true, text.failed);
    expect(html).toContain(text.failedAlone);
    expect(html).not.toContain(text.failed);
    for (const { faceit } of [messages, french]) expect(faceit.start.failedAlone).not.toMatch(/:/);
  });

  it("never says that an import is going on: the page cannot know", () => {
    expect(show("started", false)).toContain(text.started);
    for (const said of [messages, french].map((all) => all.faceit.start.started)) {
      expect(said).not.toMatch(
        /import (is |has )?(started|running)|import (est )?(lancé|en cours)/i,
      );
    }
  });

  it("says how to go on once matches came, unless there is more recent to say", () => {
    expect(show("idle", false)).not.toContain(text.resume);
    expect(show("idle", false, null, true)).toContain(text.resume);
    expect(show("idle", true, null, true)).not.toContain(text.resume); // nothing would come now
    expect(show("starting", false, null, true)).not.toContain(text.resume);
    expect(show("started", false, null, true)).not.toContain(text.resume);
    expect(show({ kind: "soon" }, false, text.soon, true)).not.toContain(text.resume);
    // The page cannot know whether the import still runs: it asks.
    for (const said of [text.resume, french.faceit.start.resume]) expect(said).toContain("?");
  });

  it("takes only a shorter list for matches that came", () => {
    const item = (id: string, maps_left?: number[]) => ({
      faceit_id: id,
      url: "",
      finished_at: "",
      map: null,
      ...(maps_left && { maps_left }),
    });
    const before = [item("1-a"), item("1-b", [2, 3])];
    expect(someCame(before, before)).toBe(false);
    expect(someCame(before, [item("1-b", [2, 3])])).toBe(true);
    expect(someCame(before, [item("1-a"), item("1-b", [3])])).toBe(true);
    expect(someCame(before, [])).toBe(true);
    expect(someCame([item("1-a")], [item("1-a", [2, 3])])).toBe(true);
    // A map whose download failed is back.
    expect(someCame([item("1-b", [3])], before.slice(1))).toBe(false);
    expect(someCame(before, [item("1-b")])).toBe(false);
    expect(someCame(before, [item("1-new"), ...before])).toBe(false);
    expect(someCame(before, [item("1-theirs")])).toBe(false);
  });

  it("leads to linking when the extension is not linked to this account, only then", () => {
    expect(show({ kind: "unlinked" }, false, text.unlinked)).toContain("/settings#extension");
    expect(show({ kind: "soon" }, false, text.soon)).not.toContain("/settings#extension");
  });

  it("the way to link says what it undoes", () => {
    expect(messages.extension.relinkAsk).toMatch(
      /other browsers.*stops an import.*another account.*link it to use it again/,
    );
    expect(messages.extension.codeAsk).toMatch(/other browsers.*stops an import/);
    expect(messages.extension.linkHint).toMatch(/another account.*stops an import/);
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
    expect(isMissing({ version: null, starts: false }, install)).toBe(false);
  });

  it("does not wait in a browser that has no link while another has one", () => {
    expect(isMissing("checking", { kind: "elsewhere", shops: ["firefox"] })).toBe(true);
    // It answered all the same.
    const there = { version: "0.3.0", starts: false };
    expect(isMissing(there, { kind: "elsewhere", shops: ["firefox"] })).toBe(false);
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
