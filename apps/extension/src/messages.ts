// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The messages between the extension's own parts.

/** From the popup. The token goes in, and never comes back out. */
export type PopupRequest =
  | { type: "state" | "matches" | "start" | "stop" | "skip" | "resume" | "unlink" }
  | { type: "always"; on: boolean }
  | { type: "link"; instance: string; token: string | null };

/** From a page of the instance. */
export interface InstanceRequest {
  type: "link";
  token: string;
}

/** From a FACEIT page. `url`: its address, which changes without a new page. */
export type FaceitRequest =
  | { type: "box"; url: string }
  | { type: "stop" | "skip" | "resume" | "open" };

export interface Failure {
  error: string;
}

/** Asks the background script. Null when it is gone (the extension was updated). */
export async function ask<T>(
  request: PopupRequest | InstanceRequest | FaceitRequest,
): Promise<T | null> {
  try {
    return ((await chrome.runtime.sendMessage(request)) as T | undefined) ?? null;
  } catch {
    return null;
  }
}
