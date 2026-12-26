// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// What each browser is told of the extension. Apart from the build, so that a test can read it.

const INSTANCE = "https://app.untraded.gg/*";

/** Each permission is explained in README.md. */
export function manifest(target, version) {
  return {
    manifest_version: 3,
    name: "__MSG_name__",
    description: "__MSG_description__",
    version,
    default_locale: "en",
    homepage_url: "https://github.com/untraded/untraded",
    icons: Object.fromEntries([16, 32, 48, 128].map((size) => [size, `icons/${size}.png`])),
    action: { default_popup: "popup.html", default_title: "__MSG_name__" },
    permissions: ["alarms", "downloads", "scripting", "storage"],
    host_permissions: [INSTANCE],
    optional_host_permissions: ["https://*/*", "http://*/*"],
    content_scripts: [
      { matches: ["https://www.faceit.com/*"], js: ["box.js"], run_at: "document_idle" },
      { matches: [INSTANCE], js: ["link.js"], run_at: "document_start" },
    ],
    // Written out: Firefox's default would turn a self-hosted http:// instance into https://.
    content_security_policy: {
      extension_pages: "default-src 'self'; connect-src http: https:; object-src 'none'",
    },
    ...(target === "firefox"
      ? {
          background: { scripts: ["background.js"] },
          browser_specific_settings: {
            gecko: {
              id: "faceit@untraded.gg",
              strict_min_version: "140.0",
              data_collection_permissions: { required: ["authenticationInfo", "websiteContent"] },
            },
          },
        }
      : { background: { service_worker: "background.js" }, minimum_chrome_version: "120" }),
  };
}
