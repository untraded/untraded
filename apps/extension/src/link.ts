// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// On the linked instance's pages: the "Link" button of its settings hands the token over
// (`untraded:link`), and the site asks whether the extension is there (`untraded:hello`).

import { isToken } from "./api";
import { ask } from "./messages";

/** The listener of an earlier script on this page: the extension may have been updated since. */
const shared = globalThis as { untradedLink?: (event: MessageEvent<unknown>) => void };

async function listen(event: MessageEvent<unknown>): Promise<void> {
  // This very page, not a frame in it, an opener or another site.
  if (!event.isTrusted || event.source !== window || event.origin !== location.origin) return;
  const data = event.data;
  if (typeof data !== "object" || data === null || !("type" in data)) return;
  const reply = (message: object) => window.postMessage(message, location.origin);
  if (data.type === "untraded:hello") {
    reply({ type: "untraded:extension", version: chrome.runtime.getManifest().version });
  } else if (data.type === "untraded:link" && "token" in data && isToken(data.token)) {
    if ((await ask<boolean>({ type: "link", token: data.token })) === true) {
      reply({ type: "untraded:linked" });
    }
  }
}

if (shared.untradedLink) window.removeEventListener("message", shared.untradedLink);
shared.untradedLink = listen;
window.addEventListener("message", listen);
