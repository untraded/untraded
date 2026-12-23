// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The FACEIT extension, the parts that do not need a browser (tested): the messages it exchanges
// with the site, what a refused link means, and the addresses the site may open.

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
