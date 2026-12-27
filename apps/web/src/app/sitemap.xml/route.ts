// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { metricCatalog } from "@/lib/metric-docs-files";
import { searchable, sitemapXml } from "@/lib/search-engines";

// The instance's settings are read as it runs: never written when the image is built.
export const dynamic = "force-dynamic";

export function GET(): Response {
  const metrics = searchable()
    ? metricCatalog("en").families.flatMap((family) => family.docs.map((doc) => doc.id))
    : [];
  const xml = sitemapXml(metrics);
  if (xml === null) return new Response(null, { status: 404 });
  return new Response(xml, { headers: { "Content-Type": "application/xml; charset=utf-8" } });
}
