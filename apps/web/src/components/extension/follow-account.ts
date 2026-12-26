// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { refreshWhenUp } from "@/components/upload/refresh-while";
import type { ExtensionState } from "@/lib/api";
import { PUBLIC_API_PATH } from "@/lib/api-path";
import { extensionMessage } from "@/lib/extension";

type Router = { refresh: () => void };

const ANSWER_MS = 5000;

/** Renders the page again when the player comes back to it, and once the extension is linked: the
 * account signed in and its link may have changed in another tab. Only if the API answers: files
 * may be on their way on the same page. Gives back what stops it. */
export function followAccount(router: Router): () => void {
  const onShow = () => {
    if (!document.hidden) void refreshWhenUp(router);
  };
  const onMessage = (event: MessageEvent) => {
    const said = extensionMessage(event, { origin: window.location.origin, window });
    if (said?.type === "untraded:linked") void refreshWhenUp(router);
  };
  document.addEventListener("visibilitychange", onShow);
  window.addEventListener("message", onMessage);
  return () => {
    document.removeEventListener("visibilitychange", onShow);
    window.removeEventListener("message", onMessage);
  };
}

/**
 * Whether the extension refused the page's `mark` because the page is out of date: the account was
 * linked again, or another one signed in, in a window beside this one, which was never hidden. The
 * page is then rendered again, name and mark together, if the API still answers: what is said must
 * not claim it. Asked once for each refusal, and nothing
 * starts by itself: the player first sees which account it is.
 */
export async function isOutOfDate(mark: string | null, router: Router): Promise<boolean> {
  try {
    const response = await fetch(`${PUBLIC_API_PATH}/extension`, {
      cache: "no-store",
      signal: AbortSignal.timeout(ANSWER_MS),
    });
    // Signed out is a change too: the page leads back to signing in.
    if (response.status !== 401) {
      if (!response.ok) return false;
      const { link_mark = null } = (await response.json()) as Partial<ExtensionState>;
      if (link_mark === mark) return false;
    }
  } catch {
    return false; // no answer: the extension's word stands
  }
  await refreshWhenUp(router);
  return true;
}
