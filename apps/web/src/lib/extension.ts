// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The FACEIT extension, the parts that do not need a browser (tested): the messages it exchanges
// with the site, what a refused link means, the addresses the site may open, and how a player can
// bring their FACEIT matches in from the browser they are in.

import type { ExtensionState } from "./api";
import type { Browser } from "./browser";

/** What the extension says to the page. */
export type ExtensionMessage =
  | { type: "untraded:extension"; version: string | null }
  | { type: "untraded:linked" };

/**
 * A message of the extension, whose script runs in this very page: same window, same origin.
 * `null` for anything else (another window, a frame, the page's own messages).
 */
export function extensionMessage(
  event: Pick<MessageEvent, "data" | "origin" | "source">,
  page: { origin: string; window: unknown },
): ExtensionMessage | null {
  if (event.origin !== page.origin || event.source !== page.window) return null;
  if (typeof event.data !== "object" || event.data === null) return null;
  const { type, version } = event.data as { type?: unknown; version?: unknown };
  if (type === "untraded:linked") return { type };
  if (type !== "untraded:extension") return null;
  const known = typeof version === "string" && /^\d{1,5}(\.\d{1,5}){0,3}$/.test(version);
  return { type, version: known ? version : null };
}

export const LINK_ERRORS = ["off", "consent", "demo", "signed_out", "network", "unknown"] as const;
/** Why the extension could not be linked or unlinked, as a message key. */
export type LinkError = (typeof LINK_ERRORS)[number];

/** The failure of `POST` or `DELETE /api/extension/token`, from its status and parsed body. */
export function linkError(status: number, body: unknown): LinkError {
  const detail = (body as { detail?: unknown } | null)?.detail;
  const reason = (detail as { reason?: unknown } | null | undefined)?.reason ?? detail;
  if (reason === "off" || reason === "consent" || reason === "demo") return reason;
  if (status === 401) return "signed_out";
  if (status === 403) return "demo";
  if (status === 409) return "consent";
  if (status === 404 || status === 503) return "off";
  if (status === 502 || status === 504) return "network";
  return "unknown";
}

/** The token of a `POST /api/extension/token` answer; `null` when there is none. */
export function readToken(body: unknown): string | null {
  const token = (body as { token?: unknown } | null)?.token;
  return typeof token === "string" && token.startsWith("utx_") ? token : null;
}

/** How many matches a `GET /api/faceit/matches` answer leaves to import; `null` when FACEIT did not
 * say (no key, no answer, or nothing readable). */
export function importable(body: unknown): number | null {
  const { faceit, items } = (body ?? {}) as { faceit?: unknown; items?: unknown };
  return faceit === "ok" && Array.isArray(items) ? items.length : null;
}

/** An address as a link may open it: `https` only, on `host` when one is given. */
export function safeLink(address: string | null, host?: string): string | null {
  if (!address || !URL.canParse(address)) return null;
  const url = new URL(address);
  if (url.protocol !== "https:") return null;
  if (host && url.hostname !== host && !url.hostname.endsWith(`.${host}`)) return null;
  return url.href;
}

/** The one site the extension answers without being told of it (`DEFAULT_INSTANCE` in
 * `apps/extension/src/api.ts`, which a test compares). On any other, the player types the site's
 * address in the extension first: until then, it cannot be seen from the page. */
export const EXTENSION_SITE = "https://app.untraded.gg";

/** Whether the page is on that one: by its own address in the browser, as the extension judges, and
 * not by what the server was told of it. */
export function isExtensionSite(origin: string): boolean {
  return origin === EXTENSION_SITE;
}

export type Shop = "firefox" | "chrome";
/** Where this instance says to install the extension from; `null` for a shop it does not name. */
export type Install = Record<Shop, string | null>;

/** The browser each shop is named after, for the players of any other. */
export const SHOP_NAMES: Record<Shop, string> = { firefox: "Firefox", chrome: "Chrome" };

/** The install links the site may open. */
export function safeInstall(install: Install): Install {
  return { firefox: safeLink(install.firefox), chrome: safeLink(install.chrome) };
}

export function shopsOf(install: Install): Shop[] {
  return (["firefox", "chrome"] as const).filter((shop) => install[shop] !== null);
}

/**
 * What a player without the extension can do in `browser`:
 * - `computer`: nothing here, a phone or a tablet does not run it;
 * - `install`: install it from `shop`; `other` is the shop of the other browsers;
 * - `elsewhere`: no link for this browser. `shops`: those of the browsers that have one, if any.
 */
export type SetUp =
  | { kind: "computer" }
  | { kind: "install"; shop: Shop; other: Shop | null }
  | { kind: "elsewhere"; shops: Shop[] };

export function setUp(browser: Browser, install: Install): SetUp {
  if (browser.mobile) return { kind: "computer" };
  const shops = shopsOf(install);
  const own = { firefox: "firefox", chromium: "chrome", other: null } as const;
  const shop = own[browser.family];
  if (!shop || !shops.includes(shop)) return { kind: "elsewhere", shops };
  return { kind: "install", shop, other: shops.find((s) => s !== shop) ?? null };
}

/** Whether the extension can be in this browser without the page seeing it: on a site it was not
 * told of, unless it can only be installed in another browser. */
export function linksByHand(way: SetUp | null, knownSite: boolean): boolean {
  if (knownSite || !way) return false;
  return way.kind === "install" || (way.kind === "elsewhere" && way.shops.length === 0);
}

/** Whether the extension is in this browser: `absent` when it did not answer in time. */
export type Found = "checking" | "absent" | { version: string | null };

/**
 * Whether to treat the extension as missing. Without a link for this browser, while others have
 * one, nobody waits for the answer: it is almost surely not there, and what to do instead comes
 * first. If it answers after all, the page follows.
 */
export function isMissing(found: Found, way: SetUp | null): boolean {
  if (found !== "checking") return found === "absent";
  return way?.kind === "elsewhere" && way.shops.length > 0;
}

/** Back sooner than this, the player had no time to install anything. */
const INSTALL_MS = 4000;

/**
 * Whether a player who comes back to the page has it reloaded: a browser may not run an extension
 * just installed in the tabs already open. Only after they left by an install button (`leftAt`),
 * when the extension still does not answer, and never over a code to copy or a call under way
 * (`busy`). Only where nothing else is on the page (`alone`): elsewhere it could drop what the
 * player typed in another form, and they reload themselves. The reloaded page has forgotten the click, so it never reloads in a loop.
 */
export function reloadsOnReturn({
  leftAt,
  now,
  answered,
  busy,
  alone,
}: {
  leftAt: number | null;
  now: number;
  answered: boolean;
  busy: boolean;
  alone: boolean;
}): boolean {
  return alone && leftAt !== null && now - leftAt >= INSTALL_MS && !answered && !busy;
}

/**
 * How a player's FACEIT matches can come in, as far as the server knows (not the browser):
 * - `import`: the extension is linked and was used; `unused`: linked, but it never asked for
 *   anything, so it may not even be installed;
 * - `install`: it can be installed in every browser that runs it;
 * - `either`: in the browsers of one shop only, or the file; `only`: the same, without the file;
 * - `file`: the file alone; `ask`: the extension, but nobody says where it is;
 * - `none`: this instance takes nothing from FACEIT.
 */
export type FaceitWay =
  | "import"
  | "unused"
  | "install"
  | "either"
  | "only"
  | "file"
  | "ask"
  | "none";

export function faceitWay(extension: ExtensionState | null, uploadsOff: boolean): FaceitWay {
  if (!extension?.enabled) return uploadsOff ? "none" : "file";
  if (extension.linked_at) return extension.last_used_at ? "import" : "unused";
  const shops = shopsOf(safeInstall(extension.install)).length;
  if (shops === 2) return "install";
  if (shops === 1) return uploadsOff ? "only" : "either";
  return uploadsOff ? "ask" : "file";
}
