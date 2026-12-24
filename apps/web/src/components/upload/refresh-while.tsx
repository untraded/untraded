// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { PUBLIC_API_PATH } from "@/lib/api-path";

const ANSWER_MS = 5000;
let asking = false;

/** Re-renders the page if the API answers, its database included. A page that fails to render gives
 * way to the error page, and what it held goes with it: a queue of files being sent would not
 * outlive an API that restarts. `path`: what the page shows, when it may go meanwhile (404): the
 * page then stays rather than turn into "not found" under its reader. One question at a time; signed
 * out is an answer (the page redirects). */
export async function refreshWhenUp(router: { refresh: () => void }, path = "/me"): Promise<void> {
  if (asking) return;
  asking = true;
  try {
    const { status } = await fetch(`${PUBLIC_API_PATH}${path}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(ANSWER_MS),
    });
    if (status < 500 && status !== 404) router.refresh();
  } catch {
    // No answer: the page stays as it is.
  } finally {
    asking = false;
  }
}

/** Re-renders the page every `seconds` while `active` (a demo still being analysed), for at most
 * `minutes` when given (a wait that may last days). Renders nothing. A hidden tab skips the refreshes, then refreshes once when it shows again. */
export function RefreshWhile({
  active,
  seconds = 10,
  minutes,
  path,
}: {
  active: boolean;
  seconds?: number;
  minutes?: number;
  /** What the page shows, on the API: no refresh once it is gone. */
  path?: string;
}) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const end = minutes === undefined ? Number.POSITIVE_INFINITY : Date.now() + minutes * 60_000;
    const refresh = () => {
      if (Date.now() > end) window.clearInterval(timer);
      else if (!document.hidden) void refreshWhenUp(router, path);
    };
    const timer = window.setInterval(refresh, seconds * 1000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [active, seconds, minutes, path, router]);
  return null;
}
