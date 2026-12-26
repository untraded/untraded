// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The messages between the extension's own parts.

import type { Theme } from "./state";
import type { Page, View } from "./view";

/** From the popup. The token goes in, and never comes back out. */
export type PopupRequest =
  | { type: "state" | "matches" | "stop" | "skip" | "resume" | "dismiss" | "unlink" | "read" }
  /** The first `count` matches, in the order of an import. */
  | { type: "start"; count: number }
  | { type: "always"; on: boolean }
  | { type: "link"; instance: string; token: string | null };

/** From a page of the instance. */
export type InstanceRequest =
  | { type: "link"; token: string }
  /** The theme it shows. */
  | { type: "theme"; theme: Theme }
  /** The player pressed its "Import my matches". `link`: the mark of the link of the account signed
   * in there (`mark.ts`), null when the page gave none. */
  | { type: "start"; link: string | null };

/** What the instance's page hears of it, and no more. `ok`: an import is running. `reason`: why
 * none is, as a code. */
export interface StartAnswer {
  ok: boolean;
  reason: string | null;
}

/** From a FACEIT page. `url`: its address, which changes without a new page. `opened`: the player
 * just came to it. */
export type FaceitRequest =
  | { type: "box"; url: string; opened: boolean }
  | { type: "stop" | "skip" | "resume" | Page };

export interface BoxAnswer {
  view: View | null;
  theme: Theme | null;
}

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
