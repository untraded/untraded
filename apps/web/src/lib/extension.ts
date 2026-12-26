// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The FACEIT extension, the parts that do not need a browser (tested): the messages it exchanges
// with the site, what a refused link means, the addresses the site may open, and how a player can
// bring their FACEIT matches in from the browser they are in.

import type { ExtensionState, FaceitMatches } from "./api";
import type { Browser } from "./browser";

/** What the extension says to the page. */
export type ExtensionMessage =
  | { type: "untraded:extension"; version: string | null; starts: boolean }
  | { type: "untraded:linked" }
  | { type: "untraded:started"; ok: boolean; reason: string | null };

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
  const { type, version, can, ok, reason } = event.data as Record<string, unknown>;
  if (type === "untraded:linked") return { type };
  if (type === "untraded:started") {
    const code = typeof reason === "string" && /^\w{1,40}$/.test(reason) ? reason : null;
    return { type, ok: ok === true, reason: code };
  }
  if (type !== "untraded:extension") return null;
  const known = typeof version === "string" && /^\d{1,5}(\.\d{1,5}){0,3}$/.test(version);
  // Said by the extension itself, not guessed from its version: older ones, up to 0.3.0, answer
  // with their version alone, and stay installed for long.
  const starts = Array.isArray(can) && can.includes("start");
  return { type, version: known ? version : null, starts };
}

/** How many matches the extension takes at a time when the page starts it, the most recent ones
 * (`BATCH` in `apps/extension/src/state.ts`, which a test compares). */
export const START_COUNT = 10;

/** What the page made of the extension's refusal to start an import. `list`: said by the list of
 * matches, in the same words. `failed`: nothing to do about it here, the extension's icon is left. */
export type StartProblem =
  | { kind: "refusal"; key: "off" | "consent" | "quota" | "busy" | "disk_full" }
  | { kind: "answer"; key: "off" | "not_found" | "unavailable" }
  | { kind: "nothing" | "unlinked" | "private" | "soon" | "failed" }
  /** The page's account or its link had changed: see `isOutOfDate`. */
  | { kind: "stale" };

/** Why no import started, from the extension's code; `null` when it did not answer at all, or not
 * readably. */
export function startProblem(reason: string | null): StartProblem {
  switch (reason) {
    case "off":
    case "consent":
    case "quota":
    case "busy":
    case "disk_full":
      return { kind: "refusal", key: reason };
    case "faceit_off":
      return { kind: "answer", key: "off" };
    case "faceit_not_found":
      return { kind: "answer", key: "not_found" };
    case "faceit_unavailable":
      return { kind: "answer", key: "unavailable" };
    case "nothing":
    case "private":
      return { kind: reason };
    // Linked to another account, in another browser only, or not at all: it does not say which.
    case "other_link":
    case "unauthorized":
      return { kind: "unlinked" };
    case "too_soon":
      return { kind: "soon" };
    default:
      return { kind: "failed" };
  }
}

/** What asks the extension to start: the mark of the link of the account signed in, for it to start
 * for no other, and nothing else. Neither the token nor a match. `null` without a readable mark:
 * the page then cannot start an import. */
export function startMessage(mark: unknown): { type: "untraded:start"; link: string } | null {
  return typeof mark === "string" && /^[0-9a-f]{16}$/.test(mark)
    ? { type: "untraded:start", link: mark }
    : null;
}

/** What stands over and beside the matches, with an extension the page can start. `button`: over
 * them, and it stays while the server would refuse one for now (`busy`, `quota`, `disk_full`): an
 * import may be going on, and the button leads to it. `links`: to each match's page, once the
 * button is not the way. */
export function startWay(
  canStart: boolean,
  { faceit, refusal, items }: FaceitMatches,
  failed: boolean,
): { button: boolean; links: boolean } {
  const held = refusal === "consent" || refusal === "off"; // FACEIT is not asked at all
  const button = canStart && !held && faceit === "ok" && items.length > 0;
  return { button, links: !button || failed };
}

/** What the list of matches names, to tell whether it changed: a best-of-three stays in it, with
 * fewer maps left. */
export const listKey = (items: FaceitMatches["items"]): string =>
  items.map((item) => [item.faceit_id, ...(item.maps_left ?? [])].join("/")).join();

/** Whether some of the matches or maps got here since: fewer are left, and none is new. Another
 * account's list, or one more match played, is no sign of an import. */
export const someCame = (before: FaceitMatches["items"], now: FaceitMatches["items"]): boolean =>
  listKey(before) !== listKey(now) &&
  now.every((item) => {
    const old = before.find(({ faceit_id }) => faceit_id === item.faceit_id);
    // Without `maps_left`, the whole match is left: a map whose download failed is back.
    const left = old?.maps_left?.length ? old.maps_left : null;
    return !!old && (!left || !!item.maps_left?.every((map) => left.includes(map)));
  });

/** Coming back to the tab asks FACEIT again, but not more often than this. */
const AGAIN_MS = 30_000;
/** The same once an import was started here, which may take a few seconds: two events may tell of
 * one return. */
const STARTED_MS = 1000;

/** Whether the list is asked for again when the player comes back, `since` ms after the last time.
 * `started`: they started an import from this page. */
export const asksAgain = (since: number, started: boolean): boolean =>
  since > (started ? STARTED_MS : AGAIN_MS);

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
export type Found =
  | "checking"
  | "absent"
  /** `starts`: the page may ask it to start the import. */
  | { version: string | null; starts: boolean };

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
