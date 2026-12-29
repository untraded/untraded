// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from "react";
import { ReliefStill } from "@/components/relief/relief-still";
import type { Theme } from "@/i18n/locale";

/**
 * A wide band at the top of a match's page, edge to edge: the page's title and its map. The words
 * line up with the page's, in a column of their own at the left; the model of the map stands at the
 * right of it, never under them. A map we have not drawn leaves the page's ground. The band keeps
 * its ratio whatever the picture; long words may only make it taller (`overflow-clip`: a box that
 * hides what overflows would keep the ratio, and lose its padding).
 */
export function MapBand({
  map = null,
  theme,
  children,
}: {
  map?: string | null;
  theme: Theme;
  children: ReactNode;
}) {
  return (
    // Its padding is the page's own inset, which the picture ignores: that one is placed.
    <header className="relative mx-[calc(50%-50cqw)] -mt-6 mb-7 flex aspect-[2/1] flex-col justify-center overflow-clip border-b border-border px-[calc(50cqw-50%)] py-5 sm:aspect-[3/1] md:-mt-8 md:mb-9 lg:aspect-[9/2]">
      {/* Whole on a phone; larger than its place elsewhere, and fading at its edges. */}
      <div
        aria-hidden="true"
        className="absolute inset-y-0 right-0 w-[42%] max-sm:[&_img]:object-contain sm:w-[54%] sm:mask-[linear-gradient(90deg,transparent,black_38%),linear-gradient(180deg,transparent,black_14%,black_82%,transparent)] sm:mask-intersect"
      >
        <ReliefStill map={map} theme={theme} />
      </div>
      {/* What the picture leaves, less the inset: 58% of the band on a phone, 46% elsewhere. */}
      <div className="relative w-[calc(50%+8cqw)] min-w-0 sm:w-[calc(50%-4cqw)]">{children}</div>
    </header>
  );
}
