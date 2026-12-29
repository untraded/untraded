// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
//
// The picture of a page's first screen, asked for with the first bytes the server sends. It is
// otherwise found last: its tag comes after the skeleton, once the page's own data is there, when
// the scripts already share the line. Called by the layouts above the pages' `loading.tsx`.
import { cookies } from "next/headers";
import { preload } from "react-dom";
import { pickTheme, THEME_COOKIE, type Theme } from "@/i18n/locale";
import { stillSrc } from "@/lib/relief/model";
import { isDocument } from "./document-request";
import { isDrawn } from "./proof-view";

/** How long the first bytes wait for the map, in milliseconds: past it, the page starts without
 * the picture, which then comes with its tag. */
export const PICTURE_WAIT = 300;

/** As `ReliefStill` fetches it: for the system's theme, both pictures, each for its own case. */
function preloadStill(map: string, theme: Theme): void {
  const system = theme === "system";
  for (const tone of system ? (["dark", "light"] as const) : [theme]) {
    preload(stillSrc(map, tone), {
      as: "image",
      fetchPriority: "high",
      ...(system && { media: `(prefers-color-scheme: ${tone})` }),
    });
  }
}

/**
 * Asks for the still picture of the map `find` gives, if it gives it in time and we have drawn it.
 * Only for a page opened as a document: a link that prefetches the page, or a move from one page to
 * another, would fetch a picture (and call the API) for nothing. `find` may fail: the page then says
 * so itself.
 */
export async function firstPicture(find: () => Promise<string | null | undefined>): Promise<void> {
  const [opened, store] = await Promise.all([isDocument(), cookies()]);
  if (!opened) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(resolve, PICTURE_WAIT, null);
  });
  const map = await Promise.race([find().catch(() => null), late]);
  clearTimeout(timer);
  if (isDrawn(map)) preloadStill(map, pickTheme(store.get(THEME_COOKIE)?.value));
}
