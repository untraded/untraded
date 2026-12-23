// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { getTranslations } from "next-intl/server";

/** A match's mode in words, as the API names it when the site does not know it. */
export function modeName(
  t: Awaited<ReturnType<typeof getTranslations<"match">>>,
  mode: string,
): string {
  const key = `modes.${mode}` as Parameters<typeof t.has>[0];
  return t.has(key) ? t(key as "modes.premier") : mode;
}

/** The mode of a match beside its map, in a list: a neutral tag, never a colour of its own. */
export async function ModeTag({ mode }: { mode: string }) {
  return (
    <span className="shrink-0 rounded-sm border border-border px-1.5 text-[0.6875rem] leading-4 font-medium whitespace-nowrap text-muted-foreground">
      {modeName(await getTranslations("match"), mode)}
    </span>
  );
}
