// SPDX-FileCopyrightText: 2026 The Untraded Authors
// SPDX-License-Identifier: AGPL-3.0-only
"use client";

import { ChevronDown } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef } from "react";
import { PANEL_HEAD, PANEL_TITLE } from "@/components/ui/panel";
import { followAnchor } from "@/lib/anchors";
import { cn } from "@/lib/cn";

/** Opens what is folded under `id` when a link leads to it, and goes to it if it came after. */
export function useOpenedByLink(id: string, open: () => void) {
  useEffect(() => followAnchor(id, open), [id, open]);
}

/**
 * A panel closed until it is asked for: its title line folds it. A link to its `id` opens it.
 */
export function Fold({
  id,
  title,
  note,
  children,
}: {
  id: string;
  title: ReactNode;
  /** At the right of the title, before the chevron. */
  note?: ReactNode;
  children: ReactNode;
}) {
  const fold = useRef<HTMLDetailsElement>(null);
  useOpenedByLink(
    id,
    useCallback(() => {
      if (fold.current) fold.current.open = true;
    }, []),
  );
  return (
    <details ref={fold} id={id} className="group/fold scroll-mt-4">
      <summary
        className={cn(
          PANEL_HEAD,
          "cursor-pointer list-none hover:text-highlight [&::-webkit-details-marker]:hidden",
        )}
      >
        <h2 className={PANEL_TITLE}>{title}</h2>
        <span className="flex items-center gap-2 text-sm text-muted-foreground tabular-nums">
          {note}
          <ChevronDown
            aria-hidden="true"
            className="size-4 transition-transform group-open/fold:rotate-180 motion-reduce:transition-none"
          />
        </span>
      </summary>
      <div className="flex flex-col gap-3 py-3">{children}</div>
    </details>
  );
}
