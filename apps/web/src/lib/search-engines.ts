// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// What search engines may show of the site. Nothing unless the instance says so: every page is
// `noindex` (`app/layout.tsx`), and only the public ones lift it, with `UNTRADED_SEARCH_ENGINES=on`.
// `/robots.txt` closes the pages to them in neither case: a page they may not open can still be
// listed by its address when a link leads to it, since they never read its `noindex`.

import type { Metadata } from "next";
import { noesisPageEnabled } from "./noesis";
import { siteUrl } from "./site";

type Env = Record<string, string | undefined>;

/** `UNTRADED_SEARCH_ENGINES`: `on` lets search engines list the public pages; anything else (the
 * default) keeps the whole instance out of them. */
export function searchable(env: Env = process.env): boolean {
  return env.UNTRADED_SEARCH_ENGINES?.trim().toLowerCase() === "on";
}

/** For the metadata of a public page: whether it may be listed, and its one address, without what
 * a search or a way back from Steam adds to it. */
export function publicPage(
  path: string,
  env: Env = process.env,
): Pick<Metadata, "robots" | "alternates"> {
  if (!searchable(env)) return {};
  return {
    robots: { index: true, follow: true },
    ...(siteUrl(env) && { alternates: { canonical: path } }),
  };
}

/** The pages anyone can read without an account. */
export function publicPages(metrics: string[], env: Env = process.env): string[] {
  return [
    "/",
    ...(noesisPageEnabled(env) ? ["/from-noesis"] : []),
    "/formulas",
    ...metrics.map((id) => `/formulas/${encodeURIComponent(id)}`),
  ];
}

/** `/robots.txt`. The API is never worth a visit: it holds the ways to sign in and into the demo. */
export function robotsTxt(env: Env = process.env): string {
  const site = searchable(env) ? siteUrl(env) : undefined;
  return [
    "User-agent: *",
    "Disallow: /api/",
    ...(site ? ["", `Sitemap: ${new URL("/sitemap.xml", site)}`] : []),
    "",
  ].join("\n");
}

/** `/sitemap.xml`, or null where there is none: search engines are kept out, or the site does not
 * know its own address. */
export function sitemapXml(metrics: string[], env: Env = process.env): string | null {
  const site = siteUrl(env);
  if (!searchable(env) || !site) return null;
  const urls = publicPages(metrics, env).map(
    (path) => `  <url><loc>${escapeXml(new URL(path, site).toString())}</loc></url>`,
  );
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...urls,
    "</urlset>",
    "",
  ].join("\n");
}

function escapeXml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
