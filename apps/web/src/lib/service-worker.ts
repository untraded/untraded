// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only

import { SHOWS } from "@/lib/push";

/**
 * The service worker's code (`app/sw.js/route.ts`, registered by `components/pwa/pwa-setup.tsx`).
 * Minimal on purpose:
 * - it keeps one file, the offline page (`/offline`), the same for everyone;
 * - it answers page loads only (navigations): from the network, always, and with the offline
 *   page when the network fails. It never stores a response, so no page and no API answer (a
 *   player's data) is ever kept in the browser's cache;
 * - every other request (the API relay, scripts, images, uploads) never reaches it;
 * - it shows the notifications the player turned on (`push`): "your session is analysed", sent by
 *   the instance's worker and decrypted by the browser. The text is shown and not kept. Whatever its
 *   `kind`, a message with a title is shown: a browser told of a push that shows nothing puts up a
 *   notice of its own, or ends the subscription;
 * - a click on one opens its report (`notificationclick`): the tab that shows it now comes to the
 *   front, else a new one opens. No tab is ever loaded again or sent elsewhere: a demo may be on
 *   its way there. The address is the site's own, whatever the message says;
 * - a new version takes over at once (`skipWaiting`, `clients.claim`): it holds nothing that
 *   could go stale, so no tab stays on an old worker after a deployment. The browser checks for
 *   one at each visit (`updateViaCache: "none"`, and `Cache-Control: no-cache` on the script).
 *
 * `version` names the cache: a new offline page comes with a new worker that drops the old copy.
 */
export function serviceWorkerSource(version: string): string {
  return `// Untraded's service worker: the offline page (nothing else is cached) and the notifications.
"use strict";
const CACHE = ${JSON.stringify(`untraded-offline-${version}`)};
const OFFLINE = "/offline";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.add(new Request(OFFLINE, { cache: "reload" })))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key.startsWith("untraded-") && key !== CACHE) await caches.delete(key);
      }
      // The page request starts while the worker wakes up, not after.
      if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.mode !== "navigate" || request.method !== "GET") return;
  event.respondWith(
    (async () => {
      try {
        const preloaded = await event.preloadResponse;
        if (preloaded) return preloaded;
        return await fetch(request);
      } catch {
        const offline = await caches.match(OFFLINE, { cacheName: CACHE });
        return offline || Response.error();
      }
    })(),
  );
});

// A page of this site, or null: a message never leads anywhere else.
function pageOf(url) {
  if (typeof url !== "string") return null;
  try {
    const page = new URL(url, self.location.origin);
    return page.href.startsWith(self.location.origin + "/") ? page.href : null;
  } catch {
    return null;
  }
}

self.addEventListener("push", (event) => {
  let message = null;
  try {
    message = event.data && event.data.json();
  } catch {
    return;
  }
  if (!message || typeof message.title !== "string") return;
  event.waitUntil(
    self.registration.showNotification(message.title, {
      body: typeof message.body === "string" ? message.body : "",
      icon: "/icons/icon-192.png",
      // One notification per session: the same one sent again replaces the first.
      tag: typeof message.tag === "string" ? message.tag : "session",
      data: { url: pageOf(message.url) || self.location.origin + "/sessions" },
    }),
  );
});

// Whether a tab shows this page now. Only the tab knows (lib/push.ts, answerWorker): the address
// here is the one it was opened on. One that does not answer is left alone.
function shows(tab, page) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = (event) => resolve(event.data === true);
    setTimeout(() => resolve(false), 400);
    tab.postMessage({ kind: ${JSON.stringify(SHOWS)}, page }, [channel.port2]);
  });
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data;
  const page = pageOf(data && data.url) || self.location.origin + "/";
  event.waitUntil(
    (async () => {
      const tabs = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const answers = await Promise.all(tabs.map((tab) => shows(tab, page)));
      const open = tabs[answers.indexOf(true)];
      if (open) await open.focus();
      else await self.clients.openWindow(page);
    })(),
  );
});
`;
}
