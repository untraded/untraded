// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { PUBLIC_API_PATH } from "@/lib/api-path";

/** In memory, for this page load: coming back to the landing page from a link is no new visit. */
let counted = false;

/** The page to come is no new visit: the site sends a player who signs out to the landing page. */
export function sameVisit(): void {
  counted = true;
}

/** Counts the landing page once it is really on screen: a page the browser prepares ahead
 * (prerendering) is counted if the visitor opens it, never before. A browser driven by a program is
 * left out. Returns what stops the wait. */
export function countLanding(
  page: Pick<Document, "addEventListener" | "removeEventListener"> & { prerendering?: boolean },
  browser: Pick<Navigator, "webdriver"> & Partial<Pick<Navigator, "sendBeacon">>,
): (() => void) | undefined {
  if (counted || browser.webdriver) return;
  const count = () => {
    if (counted) return;
    counted = true;
    // Queued by the browser, its answer read by no one: a failure changes nothing on the page.
    browser.sendBeacon?.(`${PUBLIC_API_PATH}/signup/landing`);
  };
  if (!page.prerendering) {
    count();
    return;
  }
  page.addEventListener("prerenderingchange", count, { once: true });
  return () => page.removeEventListener("prerenderingchange", count);
}
