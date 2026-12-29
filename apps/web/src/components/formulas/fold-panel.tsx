// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { PANEL_TITLE } from "@/components/ui/panel";

/**
 * A panel one can fold, in the look of `Panel`: its title line is the `<summary>` (a chevron, the
 * title as an `h2`, a short note at its right), with the rule under it. No script: the browser's own `<details>`, which a search in the page also opens.
 */
export function FoldPanel({
  title,
  aside,
  open = false,
  id,
  bodyClassName,
  children,
}: {
  title: ReactNode;
  /** At the right of the title: a short note, such as a count. */
  aside?: ReactNode;
  open?: boolean;
  id?: string;
  bodyClassName?: string;
  children: ReactNode;
}) {
  return (
    <details id={id} open={open} className="group scroll-mt-4">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2.5 border-b border-border select-none hover:border-foreground [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none"
        />
        <h2 className={PANEL_TITLE}>{title}</h2>
        {aside && (
          <span className="ml-auto text-xs text-muted-foreground tabular-nums">{aside}</span>
        )}
      </summary>
      <div className={bodyClassName}>{children}</div>
    </details>
  );
}
