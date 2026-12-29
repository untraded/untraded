// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only

import { cn } from "@/lib/cn";
import type { Side } from "@/lib/replay";

/** How much further a square on its corner reaches than a disc of the same weight. */
export const DIAMOND = 1.25;

/** Who did something, told by its form before its colour, as the pieces on the model: a disc for
 * the counter-terrorists, a square on its corner for the terrorists, a square for the bomb. A death
 * without a killer is a bar. */
export function Shape({ of, className }: { of: Side | "bomb" | null; className?: string }) {
  return (
    <i
      aria-hidden="true"
      className={cn(
        "inline-block size-2 shrink-0 forced-colors:bg-[CanvasText]",
        of === "CT" && "rounded-full bg-side-ct",
        of === "T" && "rotate-45 bg-side-t",
        of === "bomb" && "bg-foreground",
        of === null && "h-0.5 bg-foreground",
        className,
      )}
    />
  );
}
