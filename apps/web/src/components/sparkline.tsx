// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only

import { cn } from "@/lib/cn";
import type { Trend } from "@/lib/format";
import { sparkPoints } from "@/lib/sparkline";

/** An indicator over the last sessions: a line, the last point marked in the trend's colour.
 * It stretches to its container's width; the dot is laid over it, so it stays round. */
export function Sparkline({
  values,
  trend,
  className,
}: {
  values: (number | null)[];
  trend: Trend;
  className?: string;
}) {
  const points = sparkPoints(values);
  const last = points.at(-1);
  if (!last) return null;
  return (
    <span aria-hidden="true" className={cn("relative block h-6 w-full", className)}>
      <svg
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        aria-hidden="true"
        className="block size-full overflow-visible"
      >
        <polyline
          points={points.map((p) => `${p.x},${p.y}`).join(" ")}
          fill="none"
          className="stroke-muted-foreground"
          strokeWidth="1.5"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      <span
        className={cn(
          "absolute size-1.5 -translate-1/2 rounded-full",
          trend === "better" ? "bg-win" : trend === "worse" ? "bg-loss" : "bg-muted-foreground",
        )}
        style={{ left: `${last.x}%`, top: `${last.y}%` }}
      />
    </span>
  );
}
