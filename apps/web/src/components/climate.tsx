// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import type { ReactNode } from "react";
import { hasClimate } from "@/lib/climates";
import { cn } from "@/lib/cn";

export { ClimateKept } from "./climate-kept";

/**
 * Gives the whole page, shell included, the light of a map: `<Climate map="de_cache" />`, once,
 * anywhere in the page. Calm by default, for a page read for long; `full` where the map's model is
 * the proof all along (landing), `full="evening"` where it is read beside the model (round): calm by
 * day, when a whole page of the map's colour tires, but for the model's own part, which takes the
 * map's full light with `data-tint`. It draws nothing: `climates.css` reads it from the root
 * (`:has()`), so there is no script. Without it, or for a map we do not know, the page keeps the
 * neutral climate.
 */
export function Climate({
  map,
  full = false,
}: {
  map: string | null | undefined;
  full?: boolean | "evening";
}) {
  return hasClimate(map) ? <span hidden data-climate={map} data-full={full || undefined} /> : null;
}

/**
 * The first screen of a page that is then read for long (home, report): its first priority and the
 * proof on the model, in the map's full light, over a calm page. Edge to edge of the content area,
 * its content in line with the page's (`cqw`, as `ContextBar`); it ends on a straight edge. It
 * touches the top of the area: the page takes its own padding back with `className`.
 */
export function FirstScreen({
  map,
  className,
  children,
}: {
  map: string | null | undefined;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      data-tint={hasClimate(map) ? map : undefined}
      className={cn(
        "mx-[calc(50%-50cqw)] flex flex-col gap-4 border-b border-border bg-background px-[calc(50cqw-50%)] pt-5 pb-5 text-foreground sm:gap-5 sm:pb-7",
        className,
      )}
    >
      {children}
    </div>
  );
}
