// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Re-renders the page every `seconds` while `active` (a demo still being analysed), for at most
 * `minutes` when given (a wait that may last days). Renders nothing. A hidden tab skips the refreshes, then refreshes once when it shows again. */
export function RefreshWhile({
  active,
  seconds = 10,
  minutes,
}: {
  active: boolean;
  seconds?: number;
  minutes?: number;
}) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const end = minutes === undefined ? Number.POSITIVE_INFINITY : Date.now() + minutes * 60_000;
    const refresh = () => {
      if (Date.now() > end) window.clearInterval(timer);
      else if (!document.hidden) router.refresh();
    };
    const timer = window.setInterval(refresh, seconds * 1000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [active, seconds, minutes, router]);
  return null;
}
