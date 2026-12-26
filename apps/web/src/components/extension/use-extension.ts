// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { type RefObject, useEffect, useRef, useState } from "react";
import { extensionMessage, type Found } from "@/lib/extension";

/** When the page asks whether the extension is there: its script may start after the page. */
const HELLO_MS = [0, 300, 1000, 2000];
/** Past this, no answer means no extension in this browser. */
const ABSENT_MS = 2500;

/**
 * Whether the FACEIT extension is in this browser: it answers the page's `untraded:hello`, asked
 * again when the player comes back to the tab. `present` says the same, to read after a wait.
 */
export function useExtension(): { found: Found; present: RefObject<boolean> } {
  const [found, setFound] = useState<Found>("checking");
  const present = useRef(false);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const said = extensionMessage(event, { origin: window.location.origin, window });
      if (said?.type !== "untraded:extension") return;
      present.current = true;
      // The same answer again changes nothing.
      setFound((f) =>
        typeof f === "object" && f.version === said.version && f.starts === said.starts
          ? f
          : { version: said.version, starts: said.starts },
      );
    };
    const hello = () => window.postMessage({ type: "untraded:hello" }, window.location.origin);
    // Back from installing it in another tab.
    const onShow = () => {
      if (!document.hidden) hello();
    };
    window.addEventListener("message", onMessage);
    document.addEventListener("visibilitychange", onShow);
    // From another window, the tab was never hidden.
    window.addEventListener("focus", onShow);
    const timers = HELLO_MS.map((ms) => window.setTimeout(hello, ms));
    timers.push(
      window.setTimeout(() => setFound((f) => (f === "checking" ? "absent" : f)), ABSENT_MS),
    );
    return () => {
      window.removeEventListener("message", onMessage);
      document.removeEventListener("visibilitychange", onShow);
      window.removeEventListener("focus", onShow);
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, []);

  return { found, present };
}
