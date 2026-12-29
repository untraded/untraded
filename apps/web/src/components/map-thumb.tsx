// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { Theme } from "@/i18n/locale";
import { cn } from "@/lib/cn";
import { isDrawn } from "@/lib/proof-view";

const src = (map: string, tone: "dark" | "light") => `/relief/thumbs/${map}-${tone}.webp`;

/**
 * The small model of a map, beside its name in a list of matches (`dev/map_thumbs.py` makes them):
 * the same place for every map, kept empty for one we have not drawn. Fetched as the list scrolls.
 */
export function MapThumb({
  map,
  theme,
  className,
}: {
  map: string | null;
  theme: Theme;
  className?: string;
}) {
  return (
    <span aria-hidden="true" className={cn("block h-10 w-[3.75rem] shrink-0", className)}>
      {isDrawn(map) && (
        <picture>
          {theme === "system" && (
            <source media="(prefers-color-scheme: dark)" srcSet={src(map, "dark")} />
          )}
          <img
            src={src(map, theme === "dark" ? "dark" : "light")}
            alt=""
            width={136}
            height={92}
            loading="lazy"
            decoding="async"
            className="size-full object-contain"
          />
        </picture>
      )}
    </span>
  );
}
