// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Which browser shows the page, for the steps that differ from one to the next (installing the
// FACEIT extension). Read in the browser and used in the page alone: it is never sent.

import { isIos } from "./install";

export interface Browser {
  /** Which extensions it runs: Firefox's, those of Chrome's shop, or neither. */
  family: "firefox" | "chromium" | "other";
  /** Its name, when the page can say it; Vivaldi and others pass for Chrome. */
  name: string | null;
  /** A phone or a tablet, which runs no such extension. */
  mobile: boolean;
}

export interface BrowserFacts {
  userAgent: string;
  platform: string;
  maxTouchPoints: number;
  /** The main pointer is a finger, and nothing there can hover: no mouse or trackpad (a stylus is a
   * fine pointer too, and says nothing). */
  touchOnly: boolean;
  /** Brave says it is Chrome, but for its own `navigator.brave`. */
  brave: boolean;
}

export function readBrowser({
  userAgent,
  platform,
  maxTouchPoints,
  touchOnly,
  brave,
}: BrowserFacts): Browser {
  // An Android tablet asking for desktop sites says it is a Linux computer, but has only its
  // screen to touch; a Linux laptop with a touch screen has a trackpad too.
  const tablet = /X11; Linux/.test(userAgent) && maxTouchPoints > 0 && touchOnly;
  const mobile =
    /Android|Mobile/.test(userAgent) || isIos(userAgent, platform, maxTouchPoints) || tablet;
  if (/ Firefox\//.test(userAgent)) return { family: "firefox", name: "Firefox", mobile };
  // The old Edge had an engine of its own.
  if (/ Chrome\//.test(userAgent) && !/ Edge\//.test(userAgent)) {
    const name = / Edg\//.test(userAgent)
      ? "Edge"
      : / OPR\//.test(userAgent)
        ? "Opera"
        : brave
          ? "Brave"
          : "Chrome";
    return { family: "chromium", name, mobile };
  }
  return { family: "other", name: null, mobile };
}

let known: Browser | null = null;

/** This browser, the same object at each call. In the browser only. */
export function thisBrowser(): Browser {
  known ??= readBrowser({
    userAgent: navigator.userAgent,
    platform: navigator.platform,
    maxTouchPoints: navigator.maxTouchPoints,
    touchOnly: matchMedia("(pointer: coarse)").matches && !matchMedia("(any-hover: hover)").matches,
    brave: "brave" in navigator,
  });
  return known;
}
