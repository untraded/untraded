// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// On the linked instance's pages: the "Link" button of its settings hands the token over
// (`untraded:link`), and the site asks whether the extension is there (`untraded:hello`). The theme
// the player chose there is the extension's too.

import { isToken } from "./api";
import { ask } from "./messages";
import { asTheme } from "./state";

/** What an earlier script set on this page: the extension may have been updated since. */
const shared = globalThis as {
  untradedLink?: (event: MessageEvent<unknown>) => void;
  untradedTheme?: MutationObserver;
};

const root = document.documentElement;

async function tellTheme(): Promise<void> {
  await ask({ type: "theme", theme: asTheme(root.getAttribute("data-theme")) });
}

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
      await tellTheme(); // only the linked instance's counts: until now, it did not
    }
  }
}

if (shared.untradedLink) window.removeEventListener("message", shared.untradedLink);
shared.untradedLink = listen;
window.addEventListener("message", listen);

shared.untradedTheme?.disconnect();
if (document.contentType === "text/html") {
  let soon: ReturnType<typeof setTimeout> | undefined;
  shared.untradedTheme = new MutationObserver(() => {
    clearTimeout(soon); // a page that keeps changing it says nothing
    soon = setTimeout(tellTheme, 300);
  });
  shared.untradedTheme.observe(root, { attributeFilter: ["data-theme"] });
  void tellTheme();
}
