// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// On the linked instance's pages: the "Link" button of its settings hands the token over
// (`untraded:link`), the site asks whether the extension is there (`untraded:hello`), and its
// "Import my matches" starts an import (`untraded:start`). The theme the site shows is the
// extension's too.

import { isToken } from "./api";
import { isMark } from "./mark";
import { ask, type StartAnswer } from "./messages";
import { asTheme } from "./state";

/** What an earlier script set on this page: the extension may have been updated since. */
const shared = globalThis as {
  untradedLink?: (event: MessageEvent<unknown>) => void;
  untradedTheme?: { disconnect(): void };
};

const root = document.documentElement;

const systemDark = matchMedia("(prefers-color-scheme: dark)");

/** The theme this page shows: the player's choice, or else the browser's. Not left to the popup to
 * find out: a browser may give it another one than the pages (Firefox's follows the toolbar). */
async function tellTheme(): Promise<void> {
  if (document.visibilityState !== "visible") return; // it may be out of date: once it is seen
  const theme = asTheme(root.getAttribute("data-theme")) ?? (systemDark.matches ? "dark" : "light");
  await ask({ type: "theme", theme });
}

/** What a page may ask of this version besides linking. A list rather than the version: the site
 * need not know which version brought what, and older ones, which stay installed for long, do not
 * send it. */
const CAN = ["start"];

/** Right after a click or a key in this page, as a browser asks before a pop-up: a script alone does
 * nothing. Null in a browser that cannot tell. */
const pressed = (): boolean | null => navigator.userActivation?.isActive ?? null;

async function listen(event: MessageEvent<unknown>): Promise<void> {
  // This very page, not a frame in it, an opener or another site.
  if (!event.isTrusted || event.source !== window || event.origin !== location.origin) return;
  const data = event.data;
  if (typeof data !== "object" || data === null || !("type" in data)) return;
  const reply = (message: object) => window.postMessage(message, location.origin);
  if (data.type === "untraded:hello") {
    reply({ type: "untraded:extension", version: chrome.runtime.getManifest().version, can: CAN });
  } else if (data.type === "untraded:link" && "token" in data && isToken(data.token)) {
    // The site asks its API for the token between the click and this: a browser counts about 5 s.
    // Past them, the extension keeps quiet, and the site shows the code to copy.
    if (pressed() === false) return;
    if ((await ask<boolean>({ type: "link", token: data.token })) === true) {
      reply({ type: "untraded:linked" });
      await tellTheme(); // only the linked instance's counts: until now, it did not
    }
  } else if (data.type === "untraded:start") {
    if (!pressed()) return;
    const link = "link" in data && isMark(data.link) ? data.link : null;
    // No answer on a page that is not the linked instance's.
    const answer = await ask<StartAnswer>({ type: "start", link });
    if (typeof answer?.ok !== "boolean") return;
    reply({ type: "untraded:started", ok: answer.ok, reason: answer.reason });
  }
}

if (shared.untradedLink) window.removeEventListener("message", shared.untradedLink);
shared.untradedLink = listen;
window.addEventListener("message", listen);

shared.untradedTheme?.disconnect();
if (document.contentType === "text/html") {
  let soon: ReturnType<typeof setTimeout> | undefined;
  const later = () => {
    clearTimeout(soon); // a page that keeps changing it says nothing
    soon = setTimeout(tellTheme, 300);
  };
  const observer = new MutationObserver(later);
  observer.observe(root, { attributeFilter: ["data-theme"] });
  systemDark.addEventListener("change", later);
  document.addEventListener("visibilitychange", later);
  shared.untradedTheme = {
    disconnect() {
      clearTimeout(soon);
      observer.disconnect();
      systemDark.removeEventListener("change", later);
      document.removeEventListener("visibilitychange", later);
    },
  };
  void tellTheme();
}
