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

/** The match a download is the FACEIT demo of, or null when it is anything else. The server
 * applies the same rule to the hosts. */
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

/** Whether a download may come from FACEIT: from its pages, or from a place the browser does not
 * tell. Another site must not pass its files off as a match's demo. */
export function mayComeFromFaceit(referrer: string | undefined): boolean {
  if (!referrer) return true;
  const host = parse(referrer)?.hostname ?? "";
  return host === "faceit.com" || host.endsWith(".faceit.com");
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
