// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";
import en from "./messages/en.json";
import fr from "./messages/fr.json";

const config: NextConfig = {
  // A self-contained server for the container image (deployment PR).
  output: "standalone",
  poweredByHeader: false,
  // The words of the error pages (`components/site-down.tsx`), written into their script at build
  // time: they must show when nothing answers, and importing the messages there would send every
  // text of the site, in both languages, to every browser.
  env: { SITE_DOWN_TEXTS: JSON.stringify({ en: en.siteDown, fr: fr.siteDown }) },
  experimental: {
    // The browser keeps a visited dynamic page for 2 minutes, so going back and forth between
    // pages does not ask the server (and the API) again each time. Every server action that
    // changes data calls `revalidatePath` or sets a cookie, which empties this cache in the
    // browser, and `router.refresh()` (upload, time zone) refetches the page: a player's own change
    // never shows stale. Only what is written elsewhere can show up to 2 minutes late on a page
    // already visited: a match the worker just parsed or a new session, a teammate's comment or
    // roster change, an invitation request or the server's health in the admin. A reload settles
    // it. This cache is in the browser's memory, per tab: nothing is shared between players.
    staleTimes: { dynamic: 120 },
  },
  // The formulas pages, and the site map that lists them, read `docs/metrics/` of the repository at
  // run time: ship them beside the standalone server (`src/lib/metric-docs-files.ts`).
  outputFileTracingIncludes: {
    "/formulas": ["../../docs/metrics/*.md"],
    "/formulas/[id]": ["../../docs/metrics/*.md"],
    "/sitemap.xml": ["../../docs/metrics/*.md"],
  },
  // Our radars (`public/radars/`) change only when they are redrawn, after a map update: a day in
  // the browser, then a week served while it checks for a new one (`docs/replay-format.md`). The
  // landing page's screenshots (`public/showcase/`) and the icons (`public/icons/`) change as
  // rarely, and get the same rule.
  async headers() {
    return ["/radars/:file*", "/showcase/:file*", "/icons/:file*"].map((source) => ({
      source,
      headers: [
        { key: "Cache-Control", value: "public, max-age=86400, stale-while-revalidate=604800" },
      ],
    }));
  },
};

export default createNextIntlPlugin("./src/i18n/request.ts")(config);
