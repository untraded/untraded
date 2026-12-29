// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only

import { cn } from "@/lib/cn";
import type { Trend } from "@/lib/format";
import { sparkPoints } from "@/lib/sparkline";

/** An indicator over the last sessions: a line, its last step thicker, since the words beside it
 * speak of that step (a figure may be better than last time while the line as a whole went the other
 * way), and the last point marked in the trend's colour.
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
  const draw = (part: typeof points) => part.map((p) => `${p.x},${p.y}`).join(" ");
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
          points={draw(points)}
          fill="none"
          className="stroke-muted-foreground"
          strokeWidth="1"
          vectorEffect="non-scaling-stroke"
        />
        {points.length > 2 && (
          <polyline
            points={draw(points.slice(-2))}
            fill="none"
            className="stroke-foreground"
            strokeWidth="2.5"
            vectorEffect="non-scaling-stroke"
          />
        )}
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
