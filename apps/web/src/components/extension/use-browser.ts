// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useSyncExternalStore } from "react";
import { type Browser, thisBrowser } from "@/lib/browser";
import { FACEIT_PATH } from "@/lib/go";

const never = () => () => {};
const unknown = () => null;

/** The browser showing the page; `null` on the server and until the page has loaded, so that both
 * render the same. */
export function useBrowser(): Browser | null {
  return useSyncExternalStore(never, thisBrowser, unknown);
}

const site = () => window.location.origin;
const nowhere = () => "";

/** Where to go on with the FACEIT steps in another browser or on another device, signed in there or
 * not: this very site, at an address short enough to type.
 * Empty on the server, which does not know its address. */
export function useStepsAddress(): string {
  const origin = useSyncExternalStore(never, site, nowhere);
  return origin && `${origin}${FACEIT_PATH}`;
}
