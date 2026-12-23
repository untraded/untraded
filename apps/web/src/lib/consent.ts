// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// How a version of the consent text is laid out (`messages/*.json`, `consent.v<version>`), and
// which of its lines this site shows. A line that depends on the instance has variants beside it,
// named after it: `i1Kept` replaces `i1` when no retention is set.

import type { Me } from "./api";
import type { operator } from "./site";

type Section = Record<string, string>;
type Site = Pick<ReturnType<typeof operator>, "hosting" | "retentionDays">;

/** The sections of a text, in order: `s1`, `s2`… */
export function consentSections(text: Record<string, unknown>): string[] {
  return Object.keys(text).filter((name) => /^s\d+$/.test(name));
}

/** The items of a section, in order: `i1`, `i2`… or the variant the site's settings choose. */
export function consentItems(section: Section, site: Site): string[] {
  const variants = (name: string) => [
    ...(site.hosting ? [] : [`${name}Unknown`]),
    ...(site.retentionDays === null ? [`${name}Kept`] : []),
    ...(site.retentionDays === 0 ? [`${name}Parsed`] : []),
  ];
  return Object.keys(section)
    .filter((name) => /^i\d+$/.test(name))
    .map((name) => variants(name).find((variant) => variant in section) ?? name);
}

/** Whether the player's agreement stands, but to another text than the current one: they are told
 * what changed. Not someone who withdrew it, nor the public demo, which is asked nothing. */
export function agreedToAnother(me: Pick<Me, "consent" | "consent_version" | "demo">): boolean {
  return (
    !me.demo && me.consent?.analysis === true && me.consent.text_version !== me.consent_version
  );
}
