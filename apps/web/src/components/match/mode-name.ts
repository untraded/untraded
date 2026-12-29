// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { getTranslations } from "next-intl/server";

/** A match's mode in words, as the API names it when the site does not know it. */
export function modeName(
  t: Awaited<ReturnType<typeof getTranslations<"match">>>,
  mode: string,
): string {
  const key = `modes.${mode}` as Parameters<typeof t.has>[0];
  return t.has(key) ? t(key as "modes.premier") : mode;
}
