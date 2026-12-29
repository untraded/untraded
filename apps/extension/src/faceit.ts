// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// What a FACEIT demo and a FACEIT match page look like. Addresses only: nothing here talks to
// FACEIT.

const ID = "1-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const FACEIT_ID = new RegExp(`^${ID}$`);
const DEMO_FILE = new RegExp(`/(${ID})-[\\w-]+\\.dem\\.(?:zst|gz)$`, "i");
const ROOM = new RegExp(`^/[a-z-]{2,7}/cs2/room/(${ID})(?:/|$)`, "i");

export function isFaceitId(text: unknown): text is string {
  return typeof text === "string" && FACEIT_ID.test(text);
}

function parse(text: string): URL | null {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

/** Where FACEIT keeps its demos outside its own domain: whole names, the server's list
 * (`STORAGE_HOSTS` in `faceit_fetch.py`). */
export const STORAGE: ReadonlySet<string> = new Set([
  "demos-europe-central-faceit-cdn.s3.eu-central-003.backblazeb2.com",
  "demos-us-east-faceit-cdn.s3.us-east-005.backblazeb2.com",
]);

/** Whether an address is on one of FACEIT's demo hosts we know. */
export function isKnownHost(text: string): boolean {
  const host = parse(text)?.hostname ?? "";
  return STORAGE.has(host) || host.endsWith(".faceit-cdn.net");
}

/** The match a download looks like the FACEIT demo of, or null when it is anything else. The host
 * may be one we do not know yet (another region): that alone never has it sent (`onDownload`). */
export function demoMatch(text: string): string | null {
  const url = parse(text);
  if (url?.protocol !== "https:" || url.port || url.username || url.password) return null;
  const host = url.hostname;
  const storage = host.endsWith(".backblazeb2.com") && host.includes("faceit");
  if (!storage && !host.endsWith(".faceit-cdn.net")) return null;
  return DEMO_FILE.exec(url.pathname)?.[1]?.toLowerCase() ?? null;
}

/** The file a link leads to, without what makes the link a secret. */
export const demoFile = (text: string): string => parse(text)?.pathname.split("/").pop() ?? "";

/** The match of such a file. */
export const fileMatch = (file: string): string | null =>
  DEMO_FILE.exec(`/${file}`)?.[1]?.toLowerCase() ?? null;

/** Which of the match's demos such a file is, as the server counts them: 2 for the second map of a
 * best-of-three, 1 unless the name says otherwise. */
export const fileMap = (file: string): number =>
  Number(/^1-[0-9a-f-]{36}-(\d{1,2})-\d{1,2}\.dem/i.exec(file)?.[1] ?? 1);

/** The match a page of FACEIT is about, from its address alone. */
export function roomMatch(text: string): string | null {
  const url = parse(text);
  if (url?.origin !== "https://www.faceit.com") return null;
  return ROOM.exec(url.pathname)?.[1]?.toLowerCase() ?? null;
}

/** Where a download comes from: FACEIT's pages, another site, or `null`, a place the browser does
 * not tell. */
export function cameFrom(referrer: string | undefined): "faceit" | "other" | null {
  if (!referrer) return null;
  const page = parse(referrer);
  if (page?.protocol !== "https:") return "other";
  return /(?:^|\.)faceit\.com$/.test(page.hostname) ? "faceit" : "other";
}

/** The match page to open: the one the instance gave when it is that match's FACEIT page, else
 * ours. An instance can never make the extension open another site. */
export function roomUrl(faceitId: string, given: unknown): string {
  const url = typeof given === "string" ? parse(given) : null;
  if (
    url?.origin === "https://www.faceit.com" &&
    !url.username &&
    new RegExp(`^/[a-z-]{2,7}/cs2/room/${faceitId}$`, "i").test(url.pathname)
  ) {
    return url.origin + url.pathname;
  }
  return `https://www.faceit.com/en/cs2/room/${faceitId}`;
}
