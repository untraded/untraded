// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { Check, X } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import type { Trend } from "@/lib/format";

/** The mark of a judged figure, a check when it is better and a cross when it is worse: the shape
 * says it, the colour only helps. */
export function JudgedMark({ trend, className }: { trend: Trend; className?: string }) {
  if (trend === "same") return null;
  const Icon = trend === "better" ? Check : X;
  return (
    <Icon
      aria-hidden="true"
      strokeWidth={3}
      className={cn(
        "size-3 shrink-0 self-center",
        trend === "better" ? "text-win" : "text-loss",
        className,
      )}
    />
  );
}

/** A word or a gap that says whether a figure is better or worse. It is read in the text's own
 * colour: red and green stay on its mark. */
export function Judged({
  trend,
  className,
  children,
}: {
  trend: Trend;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-baseline gap-1",
        trend === "same" ? "text-muted-foreground" : "text-foreground",
        className,
      )}
    >
      <JudgedMark trend={trend} />
      <span>{children}</span>
    </span>
  );
}
