// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// Reads `docs/metrics/` from the repository (server only). In development the site runs from
// `apps/web`; in the container, the pages are traced next to the standalone server
// (`outputFileTracingIncludes` in `next.config.ts`) and it runs from the repository's root.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import french from "@/content/metric-docs.fr.json";
import type { Locale } from "@/i18n/locale";
import { shown } from "./hidden-metrics";
import {
  localize,
  type MetricDoc,
  type MetricDocsCatalog,
  type MetricIndex,
  parseMetricIndex,
  parseMetricPage,
  translate,
} from "./metric-docs";
import { bound, boundAll } from "./punctuation";

const CANDIDATES = [join("docs", "metrics"), join("..", "..", "docs", "metrics")];

let cache: { docs: MetricDoc[]; index: MetricIndex } | null = null;

/** Every page and the index, in the registry's English, read once. */
function metricDocs(): { docs: MetricDoc[]; index: MetricIndex } {
  if (cache) return cache;
  const dir = CANDIDATES.map((c) => join(process.cwd(), c)).find((d) =>
    existsSync(join(d, "README.md")),
  );
  if (!dir) throw new Error("docs/metrics not found");
  const docs = readdirSync(dir)
    .filter((f) => f.endsWith(".md") && f !== "README.md" && f !== "parameters.md")
    .map((f) => parseMetricPage(readFileSync(join(dir, f), "utf8")));
  cache = { docs, index: parseMetricIndex(readFileSync(join(dir, "README.md"), "utf8")) };
  return cache;
}

const frenchDocs: MetricDocsCatalog = { ...french, names: boundAll(french.names) };

/** The catalog for a language: `null` for English, the pages' own language. */
export function catalogFor(locale: Locale): MetricDocsCatalog | null {
  return locale === "fr" ? frenchDocs : null;
}

/** A metric's name in the player's language, from its id and the English name the API gives: its
 * units held to their numbers, as in the messages. */
export function metricName(id: string, english: string, locale: Locale): string {
  return catalogFor(locale)?.names[id] ?? bound(english);
}

/** One metric's page in a language, or `null` when there is no such metric or the site does not
 * show it (`HIDDEN_METRICS`). */
export function metricDoc(id: string, locale: Locale): MetricDoc | null {
  const doc = shown(id) ? metricDocs().docs.find((d) => d.id === id) : undefined;
  return doc ? localize(doc, catalogFor(locale)) : null;
}

type MetricCatalog = {
  conventions: string[];
  families: { prefix: string; title: string; docs: MetricDoc[] }[];
};

// The pages only change with a new build, so each language's catalog is localised once.
const catalogs = new Map<Locale, MetricCatalog>();
let english: Map<string, MetricDoc> | null = null;

/** The families, in order, with their pages and title in a language; the shared conventions. */
export function metricCatalog(locale: Locale): MetricCatalog {
  const cached = catalogs.get(locale);
  if (cached) return cached;
  const { docs, index } = metricDocs();
  const catalog = catalogFor(locale);
  const byId = new Map(docs.map((d) => [d.id, localize(d, catalog)]));
  const result = {
    conventions: index.conventions.map((c) => translate(c, catalog)),
    families: index.families.map((f) => ({
      prefix: f.prefix,
      title: catalog?.families[f.prefix] ?? f.title,
      docs: f.ids.filter(shown).flatMap((id) => byId.get(id) ?? []),
    })),
  };
  catalogs.set(locale, result);
  return result;
}

/** Every page in the registry's English, by metric id. */
export function englishDocs(): Map<string, MetricDoc> {
  english ??= new Map(metricDocs().docs.map((d) => [d.id, d]));
  return english;
}
