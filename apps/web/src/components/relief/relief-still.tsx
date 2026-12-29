// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { Theme } from "@/i18n/locale";
import { cn } from "@/lib/cn";
import { modelStoreys, stillSrc } from "@/lib/relief/model";

/**
 * The bare model of a map, as a picture (`bake/README.md`): what a page shows without JavaScript and
 * before the model is there. It fills its frame, which gives it its size. Nothing for a map we have
 * not drawn. The theme may be the system's: both pictures are then offered, one is fetched.
 */
export function ReliefStill({
  map,
  theme,
  lazy = false,
  className,
}: {
  map: string | null | undefined;
  theme: Theme;
  lazy?: boolean;
  className?: string;
}) {
  if (!map || modelStoreys(map).length === 0) return null;
  return (
    <picture className={cn("absolute inset-0", className)}>
      {theme === "system" && (
        <source media="(prefers-color-scheme: dark)" srcSet={stillSrc(map, "dark")} />
      )}
      <img
        src={stillSrc(map, theme === "dark" ? "dark" : "light")}
        alt=""
        width={720}
        height={600}
        loading={lazy ? "lazy" : "eager"}
        fetchPriority={lazy ? "auto" : "high"}
        className="size-full object-cover"
      />
    </picture>
  );
}
