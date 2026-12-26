// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The linked Untraded instance: its address, the token, and the few calls of its API the
// extension makes. The token goes to that address only, and a redirect is never followed.

import { isFaceitId, roomUrl } from "./faceit";

export const DEFAULT_INSTANCE = "https://app.untraded.gg";
const TOKEN = /^utx_[\w-]{16,200}$/;
const TIMEOUT = 10_000;
const MOST = 300; // matches an instance lists (faceit.py)

export interface Link {
  instance: string; // an origin
  token: string;
}

export interface Match {
  id: string;
  url: string;
  map: string | null;
  finished: string | null;
  /** The numbers of the maps still missing, once one map of a best-of-three is on the instance;
   * empty otherwise. Absent when the instance does not say (an older one). */
  maps?: number[];
}

export interface Matches {
  faceit: "ok" | "off" | "not_found" | "unavailable";
  refusal: string | null;
  items: Match[];
}

export type UploadState = "fetching" | "processing" | "ready" | "refused" | "failed";

export interface Upload {
  state: UploadState;
  reason: string | null;
}

/** Why a call failed: a code of the API (`busy`, `quota`...), or `unauthorized`, `unreachable`
 * (no answer, or not Untraded's) or `no_access` (the browser has not allowed the address). */
export class Refused extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}

export function isToken(text: unknown): text is string {
  return typeof text === "string" && TOKEN.test(text);
}

/** The origin of an address typed by hand, or null. `https://` may be left out. */
export function instanceOrigin(typed: string): string | null {
  const text = typed.trim();
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
    const web = url.protocol === "https:" || url.protocol === "http:";
    return web && !url.username && !url.password ? url.origin : null;
  } catch {
    return null;
  }
}

/** The host permission an instance needs. A port cannot be part of it (Firefox). */
export function instancePattern(instance: string): string {
  const url = new URL(instance);
  return `${url.protocol}//${url.hostname}/*`;
}

/** Whether the token would travel unencrypted over a network. */
export function isPlainHttp(instance: string): boolean {
  const url = new URL(instance);
  return url.protocol === "http:" && !/^(localhost|127\.0\.0\.1|\[::1\])$/.test(url.hostname);
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

/** A code of the API, and no more: an instance cannot have the extension keep a long text. */
const codeOf = (value: unknown): string | null =>
  typeof value === "string" ? (/^\w{1,40}$/.exec(value)?.[0] ?? "unknown") : null;

/** Map numbers, as an instance gives them: `null` for none. */
const mapsOf = (value: unknown): number[] =>
  Array.isArray(value)
    ? [...new Set(value)]
        .filter((map) => Number.isInteger(map) && map >= 1 && map <= 99)
        .sort((a, b) => a - b)
        .slice(0, 9)
    : [];

async function call(link: Link, path: string, body?: unknown): Promise<Record<string, unknown>> {
  if (!(await chrome.permissions.contains({ origins: [instancePattern(link.instance)] }))) {
    throw new Refused("no_access");
  }
  let response: Response;
  let answer: Record<string, unknown>;
  try {
    response = await fetch(`${link.instance}/api${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${link.token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? null : JSON.stringify(body),
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT),
    });
    answer = record(await response.json().catch(() => null));
  } catch {
    throw new Refused("unreachable");
  }
  if (response.ok) return answer;
  if (response.status === 401) throw new Refused("unauthorized");
  throw new Refused(codeOf(record(answer.detail).reason) ?? "unreachable");
}

export async function getMatches(link: Link): Promise<Matches> {
  const answer = await call(link, "/faceit/matches");
  if (!Array.isArray(answer.items)) throw new Refused("unreachable"); // not Untraded's answer
  const faceit = (["ok", "off", "not_found"] as const).find((known) => known === answer.faceit);
  return {
    faceit: faceit ?? "unavailable",
    refusal: codeOf(answer.refusal),
    items: answer.items
      .slice(0, MOST)
      .map(record)
      .flatMap((item) =>
        isFaceitId(item.faceit_id)
          ? [
              {
                id: item.faceit_id,
                url: roomUrl(item.faceit_id, item.url),
                map: typeof item.map === "string" ? item.map : null,
                finished: typeof item.finished_at === "string" ? item.finished_at : null,
                ...("maps_left" in item ? { maps: mapsOf(item.maps_left) } : {}),
              },
            ]
          : [],
      ),
  };
}

/** Hands a demo's signed link over. Returns the upload's id. */
export async function sendLink(link: Link, url: string): Promise<string> {
  const answer = await call(link, "/faceit/links", { url });
  // Without an id, the answer is not the API's (a proxy's page...): nothing was accepted.
  const id = answer.upload_id;
  if (typeof id !== "string" && typeof id !== "number") throw new Refused("unreachable");
  return String(id);
}

export async function getUpload(link: Link, id: string): Promise<Upload> {
  const answer = await call(link, `/faceit/links/${encodeURIComponent(id)}`);
  return {
    state: answer.state as UploadState,
    reason: codeOf(answer.reason),
  };
}
