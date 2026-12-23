// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useEffect } from "react";
// Imported for its listeners too: the browser's install offer is kept from the first moment.
import "@/lib/install";
import { answerWorker, registerServiceWorker } from "@/lib/push";

/**
 * Registers the service worker (`app/sw.js/route.ts`) on every page, signed in or not: it lets
 * the browser install the site, shows a page of its own when offline and receives the
 * notifications; it is told what this tab shows when a notification is clicked. Production only: in development nothing is registered (unless one turns the
 * notifications on), so nothing stands between the dev server and the browser.
 */
export function PwaSetup() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    registerServiceWorker().catch(() => {
      // Not served over HTTPS, or blocked by the browser: the site works the same without it.
    });
  }, []);
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const answer = (event: MessageEvent) => answerWorker(event, window.location);
    navigator.serviceWorker.addEventListener("message", answer);
    return () => navigator.serviceWorker.removeEventListener("message", answer);
  }, []);
  return null;
}
